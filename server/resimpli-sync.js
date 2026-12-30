import { createHmac } from "node:crypto";
import { asBuffer, many, one, run } from "./db.js";
import { appOrigin } from "./handoff-email.js";

const WEBHOOK_TIMEOUT_MS = 15000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs() {
  const raw = Number(process.env.RESIMPLI_SYNC_RETRY_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 2000;
}

function nullable(value) {
  const text = String(value ?? "").trim();
  return text || null;
}

function nowIso() {
  return new Date().toISOString();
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
      retryable: response.status >= 500,
    };
  } catch {
    return { ok: false, status: 0, retryable: true, network: true };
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

export async function deliverResimpliWebhook(dealId) {
  const config = resimpliWebhookConfig();
  if (!config) return { skipped: true };
  const payload = await buildResimpliPayload(dealId);
  const rawBody = JSON.stringify(payload);
  let result = await postWebhook(config, rawBody);
  if (!result.ok && result.retryable) {
    await sleep(retryDelayMs());
    result = await postWebhook(config, rawBody);
  }
  if (!result.ok) {
    const message = result.network
      ? "Could not reach the REsimpli sync webhook."
      : `REsimpli sync webhook returned ${result.status}.`;
    console.error("REsimpli sync webhook failed", message);
    return { ok: false, error: message };
  }
  return { ok: true };
}

export async function queueResimpliSync(dealId) {
  const deal = await one("SELECT id FROM deals WHERE id = ?", [Number(dealId)]);
  if (!deal) return { skipped: true };
  await run(
    "UPDATE deals SET resimpli_sync_status = 'pending', resimpli_sync_error = NULL, updated_at = ? WHERE id = ?",
    [nowIso(), Number(dealId)],
  );
  if (!resimpliWebhookConfig()) return { pending: true };
  void deliverResimpliWebhook(dealId).catch((error) => {
    console.error("REsimpli sync webhook failed", error?.message || "unknown error");
  });
  return { pending: true };
}

export async function applyResimpliCallback(dealId, body) {
  const { acqView, httpError, readHttpUrl } = await import("./logic.js");
  const deal = await one("SELECT id FROM deals WHERE id = ?", [Number(dealId)]);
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
  await run(
    `UPDATE deals SET
      resimpli_lead_id = COALESCE(?, resimpli_lead_id),
      resimpli_url = COALESCE(?, resimpli_url),
      resimpli_sync_status = ?,
      resimpli_synced_at = ?,
      resimpli_sync_error = ?,
      updated_at = ?
    WHERE id = ?`,
    [leadId, url, status, syncedAt, error, nowIso(), Number(dealId)],
  );
  return acqView(Number(dealId));
}
