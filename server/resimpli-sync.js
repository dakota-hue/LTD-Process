import { createHmac } from "node:crypto";
import { asBuffer, many, one, run } from "./db.js";
import { appOrigin } from "./handoff-email.js";

const WEBHOOK_TIMEOUT_MS = 15000;
const DEFAULT_RETRY_DELAYS_MS = [30_000, 120_000, 300_000, 900_000, 1_800_000, 3_600_000];
const DEFAULT_MAX_ATTEMPTS = 10;
const DEFAULT_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SWEEP_MS = 60_000;
const DEFAULT_STARTUP_DELAY_MS = 2_000;
const LOCK_MS = 45_000;

const inFlight = new Set();
let sweepRunning = false;
let retryLoopStarted = false;

function envNumber(name, fallback) {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
}

function retryDelaysMs() {
  const raw = String(process.env.RESIMPLI_SYNC_RETRY_DELAYS_MS || "").trim();
  if (!raw) return DEFAULT_RETRY_DELAYS_MS;
  const parsed = raw.split(",").map((part) => Number(part.trim())).filter((value) => Number.isFinite(value) && value >= 0);
  return parsed.length ? parsed : DEFAULT_RETRY_DELAYS_MS;
}

function maxAttempts() {
  return Math.max(1, Math.floor(envNumber("RESIMPLI_SYNC_MAX_ATTEMPTS", DEFAULT_MAX_ATTEMPTS)));
}

function retryWindowMs() {
  return envNumber("RESIMPLI_SYNC_RETRY_WINDOW_MS", DEFAULT_RETRY_WINDOW_MS);
}

function sweepIntervalMs() {
  return envNumber("RESIMPLI_SYNC_SWEEP_MS", DEFAULT_SWEEP_MS);
}

function startupDelayMs() {
  return envNumber("RESIMPLI_SYNC_STARTUP_DELAY_MS", DEFAULT_STARTUP_DELAY_MS);
}

function backoffMs(failedAttempts) {
  const delays = retryDelaysMs();
  const index = Math.min(Math.max(failedAttempts, 1), delays.length) - 1;
  return delays[index];
}

function nullable(value) {
  const text = String(value ?? "").trim();
  return text || null;
}

function nowIso(nowMs = Date.now()) {
  return new Date(nowMs).toISOString();
}

function parseTime(value) {
  const ms = Date.parse(String(value || ""));
  return Number.isFinite(ms) ? ms : 0;
}

export function resimpliWebhookConfig() {
  const url = String(process.env.RESIMPLI_SYNC_WEBHOOK_URL || "").trim();
  const secret = String(process.env.RESIMPLI_SYNC_WEBHOOK_SECRET || "").trim();
  if (!url || !secret) return null;
  try {
    const parsed = new URL(url);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) return null;
    return { url: parsed.toString(), secret };
  } catch {
    return null;
  }
}

export async function storedSignedContract(dealId) {
  const file = await one(
    "SELECT display_name, content, mime FROM files WHERE deal_id = ? AND doc_type = 'Signed Contract' AND placeholder = 0 AND content IS NOT NULL ORDER BY id DESC LIMIT 1",
    [Number(dealId)],
  );
  if (!file?.content) return null;
  const buffer = asBuffer(file.content);
  if (!buffer.length) return null;
  return {
    filename: String(file.display_name || "Signed Contract.pdf").replace(/["\r\n\\]/g, "") || "Signed Contract.pdf",
    mime: file.mime || "application/pdf",
    content: buffer,
  };
}

function photosStatus(deal) {
  const step = deal.steps?.find((item) => item.key === "acq.photos");
  if (step?.values?.sellerUnavailable === "yes") return "Seller not available for photos";
  if (deal.photoSlotStartIso || step?.values?.datetime) return "Scheduled";
  if (deal.photosUrl) return "Provided via Photos link";
  return null;
}

function openHouseStatus(deal) {
  const step = deal.steps?.find((item) => item.key === "acq.openhouse");
  if (deal.openHouseCanceledAt && !deal.openHouseCalendarEventId) return "Canceled";
  if (step?.values?.sellerUnavailable === "yes") return "Seller not available for open house";
  if (deal.openHouseSlotStartIso || step?.values?.datetime) return "Scheduled";
  if (step?.values?.asked === "yes" || step?.values?.asked === "no" || step?.values?.answer === "no") {
    return "Asked seller, not scheduled yet";
  }
  return null;
}

async function sellerPhone(dealId) {
  const row = await one(
    `SELECT phone FROM contacts
     WHERE deal_id = ? AND phone IS NOT NULL AND phone <> ''
       AND (lower(role) LIKE '%seller%' OR lower(role) = 'seller')
     ORDER BY id DESC LIMIT 1`,
    [Number(dealId)],
  );
  return nullable(row?.phone);
}

export async function buildResimpliPayload(dealId) {
  const { acqView, arvUnderwrittenLabel } = await import("./logic.js");
  const deal = await acqView(dealId);
  const origin = appOrigin();
  const contract = await storedSignedContract(dealId);
  const photos = deal.steps?.find((item) => item.key === "acq.photos");
  const house = deal.steps?.find((item) => item.key === "acq.openhouse");
  const payload = {
    event: "deal_pushed_to_tc",
    dealId: String(deal.id),
    address: nullable(deal.address),
    sellerName: nullable(deal.seller),
    sellerPhone: await sellerPhone(dealId),
    sellerEmail: nullable(deal.sellerEmail),
    repName: nullable(deal.rep),
    repEmail: nullable(deal.repEmail),
    arvLink: nullable(deal.arvSheetUrl),
    arvWarning: nullable(deal.arvAddressWarning),
    underwrittenWithinLast2Weeks: nullable(arvUnderwrittenLabel(deal)),
    photosStatus: photosStatus(deal),
    photosScheduledAt: nullable(deal.photoSlotStartIso || photos?.values?.datetime),
    photosLink: nullable(deal.photosUrl),
    openHouseStatus: openHouseStatus(deal),
    openHouseScheduledAt: nullable(deal.openHouseSlotStartIso || house?.values?.datetime),
    additionalNotes: nullable(deal.additionalNotes),
    pushedAt: nullable(deal.sentAt),
    callbackUrl: `${origin}/api/integrations/deals/${deal.id}/resimpli-sync`,
  };
  if (contract) {
    payload.contractFilename = contract.filename;
    payload.contractDownloadUrl = `${origin}/api/integrations/deals/${deal.id}/contract`;
  }
  return payload;
}

export function signResimpliWebhook(rawBody, secret, nowMs = Date.now()) {
  const t = Math.floor(nowMs / 1000);
  const v1 = createHmac("sha256", String(secret || "")).update(`${t}.${rawBody}`).digest("hex");
  return { t, v1, header: `t=${t},v1=${v1}` };
}

async function postWebhook(config, rawBody) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
  try {
    const secret = String(config.secret || "").trim();
    const signature = signResimpliWebhook(rawBody, secret);
    const response = await fetch(config.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${secret}`,
        "X-LTD-Signature": signature.header,
      },
      body: rawBody,
      signal: controller.signal,
    });
    return {
      ok: response.ok,
      status: response.status,
    };
  } catch {
    return { ok: false, status: 0, network: true };
  } finally {
    clearTimeout(timer);
  }
}

function dealWasPushed(extras) {
  try {
    const parsed = extras && typeof extras === "object" ? extras : JSON.parse(String(extras || "{}"));
    return parsed?.sentToTc === true;
  } catch {
    return false;
  }
}

function deliverySettled(status) {
  const value = String(status || "").trim();
  return value === "delivered" || value === "failed" || value === "settled";
}

export async function listPendingResimpliDeals() {
  const rows = await many("SELECT id, extras, resimpli_sync_status FROM deals ORDER BY id");
  const deals = [];
  for (const row of rows) {
    if (!dealWasPushed(row.extras)) continue;
    const status = String(row.resimpli_sync_status || "").trim();
    if (status && status !== "pending") continue;
    deals.push(await buildResimpliPayload(row.id));
  }
  return deals;
}

async function loadDelivery(dealId) {
  return one(
    `SELECT id, extras, resimpli_sync_status, resimpli_delivery_status, resimpli_delivery_attempts,
            resimpli_delivery_last_attempt_at, resimpli_delivery_next_retry_at, resimpli_delivery_last_error,
            resimpli_delivery_lock_until, resimpli_delivery_first_attempt_at
     FROM deals WHERE id = ?`,
    [Number(dealId)],
  );
}

async function persistPendingDelivery(dealId, nowMs = Date.now()) {
  const stamp = nowIso(nowMs);
  await run(
    `UPDATE deals SET
      resimpli_sync_status = 'pending',
      resimpli_sync_error = NULL,
      resimpli_delivery_status = 'pending',
      resimpli_delivery_attempts = 0,
      resimpli_delivery_last_attempt_at = NULL,
      resimpli_delivery_next_retry_at = ?,
      resimpli_delivery_last_error = NULL,
      resimpli_delivery_lock_until = NULL,
      resimpli_delivery_first_attempt_at = NULL,
      updated_at = ?
    WHERE id = ?`,
    [stamp, stamp, Number(dealId)],
  );
}

async function claimDelivery(dealId, nowMs = Date.now()) {
  const stamp = nowIso(nowMs);
  const lockUntil = nowIso(nowMs + LOCK_MS);
  const rows = await many(
    `UPDATE deals SET
      resimpli_delivery_lock_until = ?,
      updated_at = ?
    WHERE id = ?
      AND resimpli_delivery_status = 'pending'
      AND (resimpli_delivery_next_retry_at IS NULL OR resimpli_delivery_next_retry_at <= ?)
      AND (resimpli_delivery_lock_until IS NULL OR resimpli_delivery_lock_until <= ?)
    RETURNING id, resimpli_delivery_attempts, resimpli_delivery_first_attempt_at`,
    [lockUntil, stamp, Number(dealId), stamp, stamp],
  );
  return rows[0] || null;
}

async function releaseLock(dealId) {
  await run(
    "UPDATE deals SET resimpli_delivery_lock_until = NULL, updated_at = ? WHERE id = ?",
    [nowIso(), Number(dealId)],
  );
}

async function markDelivered(dealId, nowMs = Date.now()) {
  const stamp = nowIso(nowMs);
  await run(
    `UPDATE deals SET
      resimpli_sync_status = CASE WHEN resimpli_sync_status = 'synced' THEN 'synced' ELSE 'delivered' END,
      resimpli_sync_error = NULL,
      resimpli_delivery_status = 'delivered',
      resimpli_delivery_next_retry_at = NULL,
      resimpli_delivery_last_error = NULL,
      resimpli_delivery_lock_until = NULL,
      updated_at = ?
    WHERE id = ? AND resimpli_delivery_status = 'pending'`,
    [stamp, Number(dealId)],
  );
}

async function markRetryOrFailed(dealId, attempts, firstAttemptAt, error, nowMs = Date.now()) {
  const stamp = nowIso(nowMs);
  const firstMs = parseTime(firstAttemptAt) || nowMs;
  const exhausted = attempts >= maxAttempts() || (nowMs - firstMs) >= retryWindowMs();
  if (exhausted) {
    await run(
      `UPDATE deals SET
        resimpli_sync_status = CASE WHEN resimpli_sync_status = 'synced' THEN 'synced' ELSE 'failed' END,
        resimpli_sync_error = ?,
        resimpli_delivery_status = 'failed',
        resimpli_delivery_attempts = ?,
        resimpli_delivery_last_attempt_at = ?,
        resimpli_delivery_next_retry_at = NULL,
        resimpli_delivery_last_error = ?,
        resimpli_delivery_lock_until = NULL,
        resimpli_delivery_first_attempt_at = COALESCE(resimpli_delivery_first_attempt_at, ?),
        updated_at = ?
      WHERE id = ? AND resimpli_delivery_status = 'pending'`,
      [error, attempts, stamp, error, stamp, stamp, Number(dealId)],
    );
    return { failed: true };
  }
  const nextRetry = nowIso(nowMs + backoffMs(attempts));
  await run(
    `UPDATE deals SET
      resimpli_sync_status = CASE WHEN resimpli_sync_status IN ('synced', 'delivered') THEN resimpli_sync_status ELSE 'pending' END,
      resimpli_sync_error = NULL,
      resimpli_delivery_status = 'pending',
      resimpli_delivery_attempts = ?,
      resimpli_delivery_last_attempt_at = ?,
      resimpli_delivery_next_retry_at = ?,
      resimpli_delivery_last_error = ?,
      resimpli_delivery_lock_until = NULL,
      resimpli_delivery_first_attempt_at = COALESCE(resimpli_delivery_first_attempt_at, ?),
      updated_at = ?
    WHERE id = ? AND resimpli_delivery_status = 'pending'`,
    [attempts, stamp, nextRetry, error, stamp, stamp, Number(dealId)],
  );
  return { pending: true, nextRetryAt: nextRetry };
}

export async function deliverResimpliWebhook(dealId) {
  const id = Number(dealId);
  if (inFlight.has(id)) return { skipped: true, inFlight: true };
  const current = await loadDelivery(id);
  if (!current) return { skipped: true };
  const syncStatus = String(current.resimpli_sync_status || "").trim();
  const deliveryStatus = String(current.resimpli_delivery_status || "").trim();
  if (syncStatus === "synced" || syncStatus === "delivered" || deliverySettled(deliveryStatus)) {
    return { skipped: true, settled: true };
  }
  if (deliveryStatus && deliveryStatus !== "pending") return { skipped: true };

  const claimed = await claimDelivery(id);
  if (!claimed) return { skipped: true, locked: true };

  inFlight.add(id);
  try {
    const latest = await loadDelivery(id);
    const latestSync = String(latest?.resimpli_sync_status || "").trim();
    const latestDelivery = String(latest?.resimpli_delivery_status || "").trim();
    if (latestSync === "synced" || latestSync === "delivered" || deliverySettled(latestDelivery)) {
      await releaseLock(id);
      return { skipped: true, settled: true };
    }

    const config = resimpliWebhookConfig();
    if (!config) {
      await run(
        `UPDATE deals SET
          resimpli_sync_status = 'pending',
          resimpli_delivery_status = 'pending',
          resimpli_delivery_next_retry_at = ?,
          resimpli_delivery_lock_until = NULL,
          updated_at = ?
        WHERE id = ?`,
        [nowIso(Date.now() + backoffMs(1)), nowIso(), id],
      );
      return { pending: true, skipped: true };
    }

    const attempts = Number(claimed.resimpli_delivery_attempts || 0) + 1;
    const firstAttemptAt = claimed.resimpli_delivery_first_attempt_at || nowIso();
    await run(
      `UPDATE deals SET
        resimpli_delivery_attempts = ?,
        resimpli_delivery_last_attempt_at = ?,
        resimpli_delivery_first_attempt_at = COALESCE(resimpli_delivery_first_attempt_at, ?),
        updated_at = ?
      WHERE id = ?`,
      [attempts, nowIso(), firstAttemptAt, nowIso(), id],
    );

    const payload = await buildResimpliPayload(id);
    const rawBody = JSON.stringify(payload);
    const result = await postWebhook(config, rawBody);
    if (result.ok) {
      await markDelivered(id);
      return { ok: true, delivered: true };
    }
    const message = result.network
      ? "Could not reach the REsimpli sync webhook."
      : `REsimpli sync webhook returned ${result.status}.`;
    console.error("REsimpli sync webhook failed", message);
    const outcome = await markRetryOrFailed(id, attempts, firstAttemptAt, message);
    return { ok: false, error: message, ...outcome };
  } catch (error) {
    const message = String(error?.message || "REsimpli sync webhook failed.");
    console.error("REsimpli sync webhook failed", message);
    const latest = await loadDelivery(id);
    const attempts = Number(latest?.resimpli_delivery_attempts || 1);
    await markRetryOrFailed(id, attempts, latest?.resimpli_delivery_first_attempt_at, message);
    return { ok: false, error: message, pending: true };
  } finally {
    inFlight.delete(id);
  }
}

export async function queueResimpliSync(dealId) {
  const deal = await one("SELECT id FROM deals WHERE id = ?", [Number(dealId)]);
  if (!deal) return { skipped: true };
  await persistPendingDelivery(dealId);
  if (!resimpliWebhookConfig()) return { pending: true };
  void deliverResimpliWebhook(dealId).catch((error) => {
    console.error("REsimpli sync webhook failed", error?.message || "unknown error");
  });
  return { pending: true };
}

export async function applyResimpliCallback(dealId, body) {
  const { acqView, httpError, readHttpUrl } = await import("./logic.js");
  const deal = await one("SELECT id, resimpli_sync_status, resimpli_delivery_status FROM deals WHERE id = ?", [Number(dealId)]);
  if (!deal) throw httpError(404, "Deal not found.");
  const status = String(body?.status || "").trim();
  if (status !== "synced" && status !== "failed") {
    throw httpError(400, "Status must be synced or failed.");
  }
  let url = null;
  if (body?.resimpliUrl != null && String(body.resimpliUrl).trim()) {
    url = readHttpUrl(body.resimpliUrl);
    if (!url) throw httpError(400, "The REsimpli link must be an http or https URL.");
  }
  const leadId = nullable(body?.resimpliLeadId);
  const error = status === "failed" ? (nullable(body?.error) || "REsimpli sync failed.") : null;
  const syncedAt = status === "synced" ? nowIso() : null;
  const deliveryStatus = status === "synced" ? "delivered" : "failed";
  await run(
    `UPDATE deals SET
      resimpli_lead_id = COALESCE(?, resimpli_lead_id),
      resimpli_url = COALESCE(?, resimpli_url),
      resimpli_sync_status = ?,
      resimpli_synced_at = ?,
      resimpli_sync_error = ?,
      resimpli_delivery_status = ?,
      resimpli_delivery_next_retry_at = NULL,
      resimpli_delivery_lock_until = NULL,
      resimpli_delivery_last_error = ?,
      updated_at = ?
    WHERE id = ?`,
    [leadId, url, status, syncedAt, error, deliveryStatus, error, nowIso(), Number(dealId)],
  );
  return acqView(Number(dealId));
}

export async function settleHistoricalResimpliDeliveries() {
  const rows = await many(
    "SELECT id, extras, section, resimpli_delivery_status FROM deals ORDER BY id",
  );
  let settled = 0;
  for (const row of rows) {
    const delivery = String(row.resimpli_delivery_status || "").trim();
    if (delivery) continue;
    if (!dealWasPushed(row.extras) && String(row.section || "") !== "sent_to_tc") continue;
    await run(
      "UPDATE deals SET resimpli_delivery_status = 'settled', resimpli_delivery_next_retry_at = NULL, resimpli_delivery_lock_until = NULL, updated_at = ? WHERE id = ? AND (resimpli_delivery_status IS NULL OR resimpli_delivery_status = '')",
      [nowIso(), Number(row.id)],
    );
    settled += 1;
  }
  return { settled };
}

export async function sweepPendingResimpliDeliveries() {
  if (sweepRunning) return { skipped: true, busy: true };
  sweepRunning = true;
  try {
    await settleHistoricalResimpliDeliveries();
    const now = nowIso();
    const rows = await many(
      `SELECT id, extras, section, resimpli_sync_status, resimpli_delivery_status, resimpli_delivery_next_retry_at
       FROM deals
       WHERE resimpli_delivery_status = 'pending'
       ORDER BY id`,
    );
    const attempted = [];
    for (const row of rows) {
      if (!dealWasPushed(row.extras) && String(row.section || "") !== "sent_to_tc") continue;
      const syncStatus = String(row.resimpli_sync_status || "").trim();
      if (syncStatus === "synced" || syncStatus === "delivered") continue;
      const nextRetry = String(row.resimpli_delivery_next_retry_at || "").trim();
      if (nextRetry && nextRetry > now) continue;
      attempted.push(Number(row.id));
      await deliverResimpliWebhook(row.id);
    }
    return { attempted };
  } finally {
    sweepRunning = false;
  }
}

export function startResimpliRetryLoop() {
  if (retryLoopStarted) return;
  if (String(process.env.RESIMPLI_SYNC_DISABLE_SWEEP || "").trim() === "1") return;
  retryLoopStarted = true;
  const startup = setTimeout(() => {
    void sweepPendingResimpliDeliveries().catch((error) => {
      console.error("REsimpli retry sweep failed", error?.message || "unknown error");
    });
  }, startupDelayMs());
  startup.unref?.();
  const interval = setInterval(() => {
    void sweepPendingResimpliDeliveries().catch((error) => {
      console.error("REsimpli retry sweep failed", error?.message || "unknown error");
    });
  }, sweepIntervalMs());
  interval.unref?.();
}
