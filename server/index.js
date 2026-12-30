import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import express from "express";
import multer from "multer";
import { fileURLToPath } from "node:url";
import { asBuffer, many, one, run } from "./db.js";
import { publicActor } from "./identity.js";
import {
  allowRate,
  actorFromCookie,
  addTeamAccount,
  claimAuthLink,
  clearAccountSession,
  contractPdf,
  isFileToken,
  isPublicAuthPath,
  peekAuthLink,
  requestAuthLink,
  requireFileBudget,
  requireIntakeKey,
  requireIntegrationKey,
  requireLoginStatusBudget,
  requireOpenHouseCancelBudget,
  requireRepBudget,
  requireZipBudget,
  startAccountSession,
  publicTaskLoginStatus,
  taskLoginStatus,
} from "./access.js";
import {
  finishGoogleSignIn,
  googleAuthStatus,
  startGoogleSignIn,
} from "./google-auth.js";
import { CATEGORIES, PROFILE_FIELDS, SECTIONS } from "./fields.js";
import { HBS } from "./fields.js";
import {
  acqBoard,
  acqView,
  requireDealAccess,
  requireManager,
  addContact,
  addExpense,
  assertNoLiveWrite,
  createDeal,
  dealByRepToken,
  importSignedContract,
  listReps,
  setAcqRep,
  saveDealLinks,
  saveAdditionalNotes,
  openHouseDbBookings,
  ensureTemplate,
  externalWritesEnabled,
  httpError,
  inboxCsv,
  canAccessDeal,
  cancelDealOpenHouse,
  markSentToTc,
  openHouseCancelByToken,
  setTcCategory,
  undoSentToTc,
  myTasks,
  overrideTask,
  presentDeal,
  recompute,
  saveBufferFile,
  saveUtilities,
  setExternalWrites,
  settingsView,
  submitTask,
  taskByToken,
  templateRows,
  updateDeal,
} from "./logic.js";
import { seed } from "./seed.js";
import { STAGES } from "./template.js";
import { CALENDAR_UNAVAILABLE, nathanAvailability } from "./nathan-calendar.js";
import { CALENDAR_UNAVAILABLE as OPEN_HOUSE_CALENDAR_UNAVAILABLE, openHouseAvailability } from "./kane-calendar.js";
import { renderOpenHouseCancelPage } from "./open-house-cancel-page.js";
import { applyResimpliCallback, listPendingResimpliDeals, queueResimpliSync, startResimpliRetryLoop, storedSignedContract } from "./resimpli-sync.js";
import { extractUploadedContract, saveUploadedContract } from "./contract-upload.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
});
const contractUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 12 },
});
function acceptContractFiles(req, res, next) {
  contractUpload.array("files", 12)(req, res, (error) => {
    if (error) {
      const message = error.code === "LIMIT_FILE_SIZE"
        ? "Each file must be 8 MB or smaller."
        : error.code === "LIMIT_FILE_COUNT"
          ? "Upload 12 pages or fewer."
          : "Upload a PDF or photos of the signed Purchase Agreement.";
      res.status(400).json({ error: message });
      return;
    }
    const key = String(req.actor?.id || req.ip || "anon");
    allowRate(`contract-upload:${key}`, 8).then((allowed) => {
      if (!allowed) {
        res.status(429).json({ error: "Too many uploads. Wait a few minutes and try again." });
        return;
      }
      next();
    }).catch(next);
  });
}
function acceptFile(req, res, next) {
  upload.array("files", 1)(req, res, (error) => {
    if (error) {
      const message = error.code === "LIMIT_FILE_SIZE"
        ? "Each file must be 8 MB or smaller."
        : "Upload one file at a time.";
      res.status(400).json({ error: message });
      return;
    }
    const files = req.files?.length || (req.file ? 1 : 0);
    if (!files) {
      next();
      return;
    }
    const key = String(req.actor?.id || req.ip || "anon");
    allowRate(`upload:${key}`, 8).then((allowed) => {
      if (!allowed) {
        res.status(429).json({ error: "Too many uploads. Wait a few minutes and try again." });
        return;
      }
      req.file = req.files?.[0];
      next();
    }).catch(next);
  });
}
const listeners = new Set();

function broadcast() {
  for (const res of listeners) res.write("event: update\ndata: {}\n\n");
}

function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function sendStoredFile(res, file) {
  const name = String(file.display_name || "file").replace(/["\r\n\\]/g, "");
  const ext = name.split(".").pop()?.toLowerCase();
  const types = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
  res.setHeader("Content-Type", types[ext] || "application/octet-stream");
  res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.send(asBuffer(file.content));
}

function parsePayload(body) {
  if (!body?.payload) return body || {};
  try {
    return JSON.parse(body.payload);
  } catch {
    return {};
  }
}

export async function buildApp() {
  try {
    await ensureTemplate();
    await seed();
  } catch (error) {
    console.error("Startup data setup failed", error);
  }
  const app = express();
  app.use(express.json({ limit: "12mb" }));
  app.use(express.urlencoded({ extended: false, limit: "32kb" }));
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    next();
  });

  app.use(asyncRoute(async (req, res, next) => {
    const routePath = req.path.toLowerCase();
    if (!routePath.startsWith("/api/")) {
      next();
      return;
    }
    res.setHeader("Cache-Control", "private, no-store");
    if (isPublicAuthPath(routePath) || routePath === "/api/auth/logout") {
      next();
      return;
    }
    const actor = await actorFromCookie(req);
    if (!actor) throw httpError(401, "Sign in to open the deal desk.");
    req.actor = actor;
    next();
  }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  function sendCancelHtml(res, status, payload) {
    res.status(status).type("html").send(renderOpenHouseCancelPage(payload));
  }

  async function publicCancelView(token) {
    try {
      return await openHouseCancelByToken(token);
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }

  app.get("/api/open-house/cancel/:token", asyncRoute(async (req, res) => {
    const found = await publicCancelView(req.params.token);
    if (!found) throw httpError(404, "This cancel link is not valid.");
    res.json(found.view);
  }));

  app.post("/api/open-house/cancel/:token", asyncRoute(async (req, res) => {
    await requireOpenHouseCancelBudget(req);
    const found = await publicCancelView(req.params.token);
    if (!found) throw httpError(404, "This cancel link is not valid.");
    if (found.view.canceled) {
      res.json({
        ok: true,
        alreadyCanceled: true,
        message: "Already canceled",
        address: found.view.address,
        when: found.view.when,
      });
      return;
    }
    if (!found.view.active) throw httpError(409, "No Open House is scheduled on Kane's calendar.");
    const result = await cancelDealOpenHouse(found.dealId, { note: "Canceled from the TC handoff email" });
    broadcast();
    res.json({
      ok: true,
      alreadyCanceled: !!result.alreadyCanceled,
      message: result.message,
      address: result.view.address,
      when: result.view.when,
    });
  }));

  app.get("/open-house/cancel/:token", asyncRoute(async (req, res) => {
    const found = await publicCancelView(req.params.token);
    if (!found) {
      sendCancelHtml(res, 404, { state: "invalid" });
      return;
    }
    if (found.view.canceled) {
      sendCancelHtml(res, 200, { state: "already", address: found.view.address, when: found.view.when });
      return;
    }
    if (!found.view.active) {
      sendCancelHtml(res, 200, { state: "missing", address: found.view.address });
      return;
    }
    sendCancelHtml(res, 200, {
      state: "confirm",
      token: req.params.token,
      address: found.view.address,
      when: found.view.when,
    });
  }));

  app.post("/open-house/cancel/:token", asyncRoute(async (req, res) => {
    try {
      await requireOpenHouseCancelBudget(req);
    } catch (error) {
      sendCancelHtml(res, error.status || 429, { state: "error", message: error.message });
      return;
    }
    const found = await publicCancelView(req.params.token);
    if (!found) {
      sendCancelHtml(res, 404, { state: "invalid" });
      return;
    }
    if (found.view.canceled) {
      sendCancelHtml(res, 200, { state: "already", address: found.view.address, when: found.view.when });
      return;
    }
    if (!found.view.active) {
      sendCancelHtml(res, 200, { state: "missing", address: found.view.address });
      return;
    }
    try {
      const result = await cancelDealOpenHouse(found.dealId, { note: "Canceled from the TC handoff email" });
      broadcast();
      if (result.alreadyCanceled) {
        sendCancelHtml(res, 200, { state: "already", address: result.view.address, when: result.view.when });
        return;
      }
      sendCancelHtml(res, 200, {
        state: "done",
        message: result.message,
        address: result.view.address,
        when: result.view.when,
      });
    } catch (error) {
      sendCancelHtml(res, error.status || 500, { state: "error", message: error.message });
    }
  }));

  app.get("/api/auth/setup-status", (_req, res) => {
    res.json({ needsSetup: false });
  });

  app.post("/api/auth/setup", (_req, res) => {
    res.status(404).json({ error: "Not found." });
  });

  app.post("/api/auth/session", asyncRoute(async (req, res) => {
    const account = await startAccountSession(req, res);
    res.json({ ok: true, account: publicActor(account) });
  }));

  app.post("/api/auth/request-link", asyncRoute(async (req, res) => {
    res.json(await requestAuthLink(req));
  }));

  app.get("/api/auth/setup-link/:token", asyncRoute(async (req, res) => {
    res.json(await peekAuthLink(req.params.token));
  }));

  app.post("/api/auth/setup-link", asyncRoute(async (req, res) => {
    const account = await claimAuthLink(req, res);
    res.json({ ok: true, account: publicActor(account) });
  }));

  app.post("/api/auth/logout", (_req, res) => {
    clearAccountSession(res);
    res.json({ ok: true });
  });

  app.get("/api/auth/google/status", (_req, res) => {
    res.json(googleAuthStatus());
  });

  app.get("/api/auth/google", asyncRoute(async (req, res) => {
    await startGoogleSignIn(req, res);
  }));

  app.get("/api/auth/google/callback", asyncRoute(async (req, res) => {
    await finishGoogleSignIn(req, res);
  }));

  app.get("/api/accounts", asyncRoute(async (req, res) => {
    if (req.actor.role !== "manager") throw httpError(403, "Only a manager can view accounts.");
    const rows = await many("SELECT id, name, email, role FROM users WHERE password_hash IS NOT NULL AND password_hash <> '' ORDER BY id");
    res.json({ accounts: rows });
  }));

  app.post("/api/accounts", asyncRoute(async (req, res) => {
    const account = await addTeamAccount(req.actor, req.body || {});
    res.status(201).json({ account });
  }));

  app.get("/api/me", (req, res) => res.json(publicActor(req.actor)));

  app.get("/api/meta", asyncRoute(async (req, res) => {
    res.json({
      sections: SECTIONS.map(([id, label]) => ({ id, label })),
      categories: CATEGORIES.map(([id, label]) => ({ id, label })),
      stages: STAGES,
      fields: PROFILE_FIELDS,
      settings: await settingsView(),
    });
  }));

  app.get("/api/nathan-availability", asyncRoute(async (req, res) => {
    const dealId = Number(req.query.dealId);
    if (!dealId) throw httpError(400, "Choose a deal to load Nathan's schedule.");
    await requireDealAccess(req.actor, dealId);
    const deal = await one("SELECT photo_calendar_event_id FROM deals WHERE id = ?", [dealId]);
    const days = Math.min(14, Math.max(1, Number(req.query.days) || 14));
    try {
      res.json(await nathanAvailability({
        excludeEventId: deal?.photo_calendar_event_id || "",
        days,
      }));
    } catch {
      throw httpError(503, CALENDAR_UNAVAILABLE, {
        payload: { ok: false, error: "calendar_unavailable", message: CALENDAR_UNAVAILABLE },
      });
    }
  }));

  app.get("/api/open-house-availability", asyncRoute(async (req, res) => {
    const dealId = Number(req.query.dealId);
    if (!dealId) throw httpError(400, "Choose a deal to load Kane's schedule.");
    await requireDealAccess(req.actor, dealId);
    const deal = await one("SELECT open_house_calendar_event_id FROM deals WHERE id = ?", [dealId]);
    const days = Math.min(30, Math.max(1, Number(req.query.days) || 30));
    try {
      const dbBookings = await openHouseDbBookings(dealId);
      res.json(await openHouseAvailability({
        excludeEventId: deal?.open_house_calendar_event_id || "",
        dbBookedPerDay: dbBookings.counts,
        days,
      }));
    } catch {
      throw httpError(503, OPEN_HOUSE_CALENDAR_UNAVAILABLE, {
        payload: { ok: false, error: "calendar_unavailable", message: OPEN_HOUSE_CALENDAR_UNAVAILABLE },
      });
    }
  }));

  app.get("/api/deals", asyncRoute(async (req, res) => res.json({ deals: await acqBoard(req.actor), reps: await listReps() })));
  app.get("/api/deals/:id", asyncRoute(async (req, res) => {
    await requireDealAccess(req.actor, Number(req.params.id));
    res.json(await acqView(Number(req.params.id)));
  }));
  app.post("/api/contracts/extract", acceptContractFiles, asyncRoute(async (req, res) => {
    const result = await extractUploadedContract(req.files || [], req.actor);
    res.json(result);
  }));
  app.post("/api/contracts/upload", asyncRoute(async (req, res) => {
    const result = await saveUploadedContract(req.actor, req.body || {});
    let repEmailSent = false;
    let repEmailError = "";
    if (result.created) {
      broadcast();
      try {
        const { sendRepReadyEmail } = await import("./handoff-email.js");
        const email = await sendRepReadyEmail(result.deal.id);
        repEmailSent = !!email.sent;
        if (!email.sent) repEmailError = email.reason || "The rep email could not be sent.";
      } catch (error) {
        console.error("Rep ready email failed", error);
        repEmailError = String(error?.message || "The rep email could not be sent.");
      }
    }
    res.status(201).json({
      deal: result.deal,
      rep_link: result.rep_link,
      rep_email_sent: repEmailSent,
      ...(repEmailError ? { rep_email_error: repEmailError } : {}),
    });
  }));
  app.post("/api/intake/signed-contract", asyncRoute(async (req, res) => {
    await requireIntakeKey(req);
    const pdf = contractPdf(req.body);
    const result = await importSignedContract(req.body || {}, pdf);
    let repEmailSent = false;
    let repEmailError = "";
    if (result.created) {
      broadcast();
      try {
        const { sendRepReadyEmail } = await import("./handoff-email.js");
        const email = await sendRepReadyEmail(result.deal.id);
        repEmailSent = !!email.sent;
        if (!email.sent) repEmailError = email.reason || "The rep email could not be sent.";
      } catch (error) {
        console.error("Rep ready email failed", error);
        repEmailError = String(error?.message || "The rep email could not be sent.");
      }
    }
    res.status(result.created ? 201 : 200).json({
      deal: result.deal,
      rep_link: result.rep_link,
      rep_email_sent: repEmailSent,
      ...(repEmailError ? { rep_email_error: repEmailError } : {}),
    });
  }));
  app.get("/api/integrations/deals/pending-resimpli-sync", asyncRoute(async (req, res) => {
    await requireIntegrationKey(req);
    res.json({ ok: true, deals: await listPendingResimpliDeals() });
  }));
  app.get("/api/integrations/deals/:id/contract", asyncRoute(async (req, res) => {
    await requireIntegrationKey(req);
    const dealId = Number(req.params.id);
    if (!dealId) throw httpError(404, "Deal not found.");
    const deal = await one("SELECT id FROM deals WHERE id = ?", [dealId]);
    if (!deal) throw httpError(404, "Deal not found.");
    const file = await storedSignedContract(dealId);
    if (!file) throw httpError(404, "No signed contract is stored for this deal.");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(file.content);
  }));
  app.post("/api/integrations/deals/:id/resimpli-sync", asyncRoute(async (req, res) => {
    await requireIntegrationKey(req);
    const dealId = Number(req.params.id);
    if (!dealId) throw httpError(404, "Deal not found.");
    const deal = await applyResimpliCallback(dealId, req.body || {});
    broadcast();
    res.json({
      ok: true,
      dealId: deal.id,
      resimpliLeadId: deal.resimpliLeadId,
      resimpliUrl: deal.resimpliUrl,
      resimpliSyncStatus: deal.resimpliSyncStatus,
      resimpliSyncedAt: deal.resimpliSyncedAt,
      resimpliSyncError: deal.resimpliSyncError,
    });
  }));
  app.post("/api/deals/:id/rep", asyncRoute(async (req, res) => {
    requireManager(req.actor);
    await requireDealAccess(req.actor, Number(req.params.id));
    const deal = await setAcqRep(Number(req.params.id), req.body?.hbsName);
    broadcast();
    res.json(deal);
  }));
  app.post("/api/deals/:id/links", asyncRoute(async (req, res) => {
    await requireDealAccess(req.actor, Number(req.params.id));
    const deal = await saveDealLinks(Number(req.params.id), req.body || {}, req.actor);
    broadcast();
    res.json(deal);
  }));
  app.post("/api/deals/:id/notes", asyncRoute(async (req, res) => {
    await requireDealAccess(req.actor, Number(req.params.id));
    const deal = await saveAdditionalNotes(Number(req.params.id), req.body?.additionalNotes ?? req.body?.notes);
    broadcast();
    res.json(deal);
  }));
  app.post("/api/deals/:id/sent", asyncRoute(async (req, res) => {
    await requireDealAccess(req.actor, Number(req.params.id));
    const deal = req.body?.undo
      ? await undoSentToTc(Number(req.params.id))
      : await markSentToTc(Number(req.params.id));
    broadcast();
    res.json(deal);
  }));
  app.post("/api/deals/:id/tc-category", asyncRoute(async (req, res) => {
    await requireDealAccess(req.actor, Number(req.params.id));
    const deal = await setTcCategory(Number(req.params.id), req.body?.tcCategory ?? req.body?.tc_category);
    broadcast();
    res.json(deal);
  }));
  app.post("/api/deals/:id/resimpli-sync", asyncRoute(async (req, res) => {
    await requireDealAccess(req.actor, Number(req.params.id));
    const current = await acqView(Number(req.params.id));
    if (!current.sent) throw httpError(409, "Sync to REsimpli after the deal is pushed to TC.");
    await queueResimpliSync(Number(req.params.id));
    broadcast();
    res.json(await acqView(Number(req.params.id)));
  }));
  app.post("/api/deals/:id/open-house/cancel", asyncRoute(async (req, res) => {
    await requireDealAccess(req.actor, Number(req.params.id));
    const current = await acqView(Number(req.params.id));
    if (!current.sent) throw httpError(409, "Cancel Open House from Sent to TC Docs after the deal is pushed.");
    const result = await cancelDealOpenHouse(Number(req.params.id), {
      note: req.actor?.role === "manager" ? "Canceled by Transaction Coordinator" : "Canceled by acquisitions rep",
    });
    broadcast();
    res.json({
      ...result.deal,
      alreadyCanceled: !!result.alreadyCanceled,
      cancelMessage: result.message,
    });
  }));
  for (const prefix of ["/api/task", "/api/checklist"]) {
    app.get(`${prefix}/:token/login`, asyncRoute(async (req, res) => {
      await requireLoginStatusBudget(req);
      res.json(publicTaskLoginStatus(await taskLoginStatus(req.params.token)));
    }));
    app.post(`${prefix}/:token/setup`, (_req, res) => {
      res.status(404).json({ error: "Not found." });
    });
    app.get(`${prefix}/:token`, asyncRoute(async (req, res) => {
      await requireFileBudget(req);
      const deal = await dealByRepToken(req.params.token);
      await requireDealAccess(req.actor, deal.id);
      res.json(await acqView(deal.id, req.params.token));
    }));
    app.post(`${prefix}/:token/links`, asyncRoute(async (req, res) => {
      await requireRepBudget(req);
      const deal = await dealByRepToken(req.params.token);
      await requireDealAccess(req.actor, deal.id);
      const saved = await saveDealLinks(deal.id, req.body || {}, null);
      broadcast();
      const view = await acqView(deal.id, req.params.token);
      if (saved?.arvAddressWarning) view.arvAddressWarning = saved.arvAddressWarning;
      res.json(view);
    }));
    app.post(`${prefix}/:token/notes`, asyncRoute(async (req, res) => {
      await requireRepBudget(req);
      const deal = await dealByRepToken(req.params.token);
      await requireDealAccess(req.actor, deal.id);
      await saveAdditionalNotes(deal.id, req.body?.additionalNotes ?? req.body?.notes);
      broadcast();
      res.json(await acqView(deal.id, req.params.token));
    }));
    app.post(`${prefix}/:token/sent`, asyncRoute(async (req, res) => {
      await requireRepBudget(req);
      const deal = await dealByRepToken(req.params.token);
      await requireDealAccess(req.actor, deal.id);
      if (req.body?.undo) {
        await undoSentToTc(deal.id);
        broadcast();
        res.json(await acqView(deal.id, req.params.token));
        return;
      }
      const sent = await markSentToTc(deal.id);
      broadcast();
      const view = await acqView(deal.id, req.params.token);
      view.emailStatus = sent.emailStatus;
      res.json(view);
    }));
    app.get(`${prefix}/:token/files/:fileId`, asyncRoute(async (req, res) => {
      await requireFileBudget(req);
      const deal = await dealByRepToken(req.params.token);
      await requireDealAccess(req.actor, deal.id);
      if (!isFileToken(req.params.fileId)) {
        res.status(404).json({ error: "File not found." });
        return;
      }
      const file = await one(
        "SELECT display_name, content, doc_type, deal_id FROM files WHERE public_id = ?",
        [String(req.params.fileId)],
      );
      if (!file?.content || Number(file.deal_id) !== Number(deal.id) || file.doc_type !== "Signed Contract") {
        res.status(404).json({ error: "File not found." });
        return;
      }
      sendStoredFile(res, file);
    }));
    app.post(`${prefix}/:token/submit`, acceptFile, asyncRoute(async (req, res) => {
      await requireRepBudget(req);
      const deal = await dealByRepToken(req.params.token);
      await requireDealAccess(req.actor, deal.id);
      const view = await acqView(deal.id, req.params.token);
      const step = view.steps.find((item) => item.key === (req.body.step || req.body.key) || item.id === Number(req.body.taskId));
      if (!step) throw httpError(404, "Step not found.");
      const result = await submitTask(deal.id, step.id, null, parsePayload(req.body), req.files || []);
      broadcast();
      res.status(result.ok ? 200 : 422).json({ ...result, deal: await acqView(deal.id, req.params.token) });
    }));
  }

  app.post("/api/deals", acceptFile, asyncRoute(async (req, res) => {
    requireManager(req.actor);
    const deal = await createDeal(req.body, req.file, req.actor);
    broadcast();
    res.status(201).json(deal);
  }));

  app.patch("/api/deals/:id", asyncRoute(async (req, res) => {
    await requireDealAccess(req.actor, Number(req.params.id));
    const deal = await updateDeal(Number(req.params.id), req.body, req.actor);
    broadcast();
    res.json(deal);
  }));

  app.post("/api/deals/:id/tasks/:taskId/submit", acceptFile, asyncRoute(async (req, res) => {
    await requireDealAccess(req.actor, Number(req.params.id));
    const result = await submitTask(Number(req.params.id), Number(req.params.taskId), req.actor, parsePayload(req.body), req.files || []);
    broadcast();
    res.status(result.ok ? 200 : 422).json({ ...result, deal: await acqView(Number(req.params.id)) });
  }));

  app.post("/api/deals/:id/tasks/:taskId/override", asyncRoute(async (req, res) => {
    requireManager(req.actor);
    await requireDealAccess(req.actor, Number(req.params.id));
    const deal = await overrideTask(Number(req.params.id), Number(req.params.taskId), req.actor, req.body?.note);
    broadcast();
    res.json(deal);
  }));

  app.post("/api/deals/:id/expenses", asyncRoute(async (req, res) => {
    await requireDealAccess(req.actor, Number(req.params.id));
    res.status(201).json(await addExpense(Number(req.params.id), req.body, req.actor));
  }));

  app.post("/api/deals/:id/utilities", asyncRoute(async (req, res) => {
    await requireDealAccess(req.actor, Number(req.params.id));
    res.json(await saveUtilities(Number(req.params.id), req.body?.utilities || req.body, req.actor));
  }));

  app.post("/api/deals/:id/contacts", asyncRoute(async (req, res) => {
    await requireDealAccess(req.actor, Number(req.params.id));
    res.status(201).json(await addContact(Number(req.params.id), req.body));
  }));

  app.post("/api/deals/:id/files", upload.single("file"), asyncRoute(async (req, res) => {
    if (!req.file) throw httpError(400, "Choose a file.");
    await requireDealAccess(req.actor, Number(req.params.id));
    const deal = await one("SELECT * FROM deals WHERE id = ?", [Number(req.params.id)]);
    if (!deal) throw httpError(404, "Deal not found.");
    await saveBufferFile({
      deal,
      actor: req.actor,
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      docType: req.body.docType || "Document",
      category: req.body.category || "contract",
      mime: req.file.mimetype,
    });
    await recompute(deal.id, req.actor);
    broadcast();
    res.status(201).json(await presentDeal(deal.id));
  }));

  app.post("/api/deals/:id/amendment", asyncRoute(async (req, res) => {
    await requireDealAccess(req.actor, Number(req.params.id));
    const deal = await one("SELECT * FROM deals WHERE id = ?", [Number(req.params.id)]);
    if (!deal) throw httpError(404, "Deal not found.");
    const count = Number((await one("SELECT COUNT(*)::int AS n FROM files WHERE deal_id = ? AND doc_type LIKE 'Amendment%'", [deal.id])).n);
    const docType = `Amendment #${count + 1} to Purchase Agreement`;
    await saveBufferFile({
      deal,
      actor: req.actor,
      buffer: Buffer.from(`Amendment ${count + 1} for ${deal.street}\n`),
      originalName: "amendment.txt",
      docType,
      category: "contract",
      mime: "text/plain",
    });
    broadcast();
    res.status(201).json(await presentDeal(deal.id));
  }));

  app.get("/api/deals/:id/zip", asyncRoute(async (req, res) => {
    await requireZipBudget(req);
    await requireDealAccess(req.actor, Number(req.params.id));
    const deal = await one("SELECT * FROM deals WHERE id = ?", [Number(req.params.id)]);
    if (!deal) return res.status(404).json({ error: "Deal not found." });
    const files = await many("SELECT display_name, content FROM files WHERE deal_id = ?", [deal.id]);
    if (!files.length) return res.status(404).json({ error: "This deal has no files yet." });
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ltd-zip-"));
    const zipPath = path.join(os.tmpdir(), `ltd-deal-${deal.id}-${Date.now()}.zip`);
    try {
      const used = new Set();
      for (const file of files) {
        let name = String(file.display_name || "file").replace(/[\\/]/g, "-");
        while (used.has(name)) name = `copy-${name}`;
        used.add(name);
        fs.writeFileSync(path.join(folder, name), asBuffer(file.content));
      }
      const result = spawnSync("zip", ["-r", "-q", zipPath, "."], { cwd: folder });
      if (result.status !== 0) return res.status(500).json({ error: "Could not build the zip." });
      res.download(zipPath, `${deal.street} Property Folder.zip`, () => {
        fs.rmSync(zipPath, { force: true });
        fs.rmSync(folder, { recursive: true, force: true });
      });
    } catch (error) {
      fs.rmSync(zipPath, { force: true });
      fs.rmSync(folder, { recursive: true, force: true });
      throw error;
    }
  }));

  app.get("/api/files/:id", asyncRoute(async (req, res) => {
    await requireFileBudget(req);
    if (!isFileToken(req.params.id)) return res.status(404).json({ error: "File not found." });
    const file = await one("SELECT display_name, content, deal_id FROM files WHERE public_id = ?", [String(req.params.id)]);
    if (!file?.content) return res.status(404).json({ error: "File not found." });
    await requireDealAccess(req.actor, file.deal_id);
    sendStoredFile(res, file);
  }));

  app.get("/api/tasks/mine", asyncRoute(async (req, res) => res.json(await myTasks(req.actor))));
  app.get("/api/portal/:token", asyncRoute(async (req, res) => {
    const payload = await taskByToken(req.params.token);
    await requireDealAccess(req.actor, payload.deal.id);
    res.json(payload);
  }));

  app.get("/api/notifications", asyncRoute(async (req, res) => {
    const me = req.actor;
    const rows = me.role === "manager"
      ? await many(`
        SELECT notifications.*, users.name AS recipient, deals.street
        FROM notifications
        LEFT JOIN users ON users.id = notifications.user_id
        LEFT JOIN deals ON deals.id = notifications.deal_id
        ORDER BY notifications.id DESC LIMIT 40
      `, [])
      : await many(`
        SELECT notifications.*, users.name AS recipient, deals.street, deals.hbs_name, deals.acq_user_id, deals.acquisitions_rep_email
        FROM notifications
        LEFT JOIN users ON users.id = notifications.user_id
        LEFT JOIN deals ON deals.id = notifications.deal_id
        WHERE notifications.user_id = ? ORDER BY notifications.id DESC LIMIT 40
      `, [me.id]);
    const visible = me.role === "manager"
      ? rows
      : rows.filter((row) => !row.deal_id || canAccessDeal(me, row));
    res.json({
      notifications: visible.map((row) => ({
        id: row.id,
        title: row.title,
        body: row.body,
        street: row.street,
        recipient: row.recipient,
        dealId: row.deal_id,
        at: row.created_at,
        read: !!row.read_at,
      })),
    });
  }));

  app.post("/api/notifications/:id/read", asyncRoute(async (req, res) => {
    const row = await one("SELECT user_id FROM notifications WHERE id = ?", [Number(req.params.id)]);
    if (!row) throw httpError(404, "Notice not found.");
    if (req.actor.role !== "manager" && row.user_id !== req.actor.id) {
      throw httpError(403, "You can only mark your own notices read.");
    }
    await run("UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ?", [new Date().toISOString(), Number(req.params.id)]);
    res.json({ ok: true });
  }));

  app.get("/api/template", asyncRoute(async (req, res) => {
    const tasks = await templateRows();
    res.json({
      tasks: tasks.map((task) => ({
        ...task,
        config: JSON.parse(task.config || "{}"),
      })),
    });
  }));

  app.patch("/api/template/:id", asyncRoute(async (req, res) => {
    if (req.actor.role !== "manager") throw httpError(403, "Workflow edits are limited to managers.");
    const current = await one("SELECT * FROM template_tasks WHERE id = ?", [Number(req.params.id)]);
    if (!current) throw httpError(404, "Template step not found.");
    const title = req.body.title ?? current.title;
    const instructions = req.body.instructions ?? current.instructions;
    const required = req.body.required === undefined ? current.required : req.body.required ? 1 : 0;
    const optional = required ? 0 : current.optional;
    await run("UPDATE template_tasks SET title = ?, instructions = ?, required = ?, optional = ? WHERE id = ?", [title, instructions, required, optional, current.id]);
    res.json({ ok: true });
  }));

  app.post("/api/template/:id/move", asyncRoute(async (req, res) => {
    if (req.actor.role !== "manager") throw httpError(403, "Workflow edits are limited to managers.");
    const current = await one("SELECT * FROM template_tasks WHERE id = ?", [Number(req.params.id)]);
    if (!current) throw httpError(404, "Template step not found.");
    const direction = req.body.direction === "up" ? -1 : 1;
    const sibling = await one(`
      SELECT * FROM template_tasks WHERE stage = ? AND sort ${direction < 0 ? "<" : ">"} ? ORDER BY sort ${direction < 0 ? "DESC" : "ASC"} LIMIT 1
    `, [current.stage, current.sort]);
    if (sibling) {
      await run("UPDATE template_tasks SET sort = ? WHERE id = ?", [sibling.sort, current.id]);
      await run("UPDATE template_tasks SET sort = ? WHERE id = ?", [current.sort, sibling.id]);
    }
    res.json({ ok: true });
  }));

  app.post("/api/template", asyncRoute(async (req, res) => {
    if (req.actor.role !== "manager") throw httpError(403, "Workflow edits are limited to managers.");
    const stage = req.body.stage || "dispo";
    const max = Number((await one("SELECT COALESCE(MAX(sort), 0)::int AS n FROM template_tasks WHERE stage = ?", [stage])).n);
    const key = `custom.${Date.now()}`;
    const config = req.body.gate === "upload"
      ? { file: { label: req.body.docType || "Document", docType: req.body.docType || "Document", category: req.body.category || "dispo", require: true } }
      : { fields: [{ key: "answer", type: "yesno", label: req.body.question || req.body.title || "Done?" }] };
    await run(`
      INSERT INTO template_tasks (
        template_key, stage, phase, sort, title, instructions, gate, config, required, optional, branch,
        parallel, skip_dispo, unlock_with, category, doc_type
      ) VALUES (?, ?, ?, ?, ?, ?, 'form', ?, 1, 0, 'all', NULL, ?, NULL, ?, ?)
    `, [
      key, stage, req.body.phase || "Custom", max + 5, req.body.title || "New step",
      req.body.instructions || "Added from the workflow builder.", JSON.stringify(config),
      stage === "tc" ? 1 : 0, req.body.category || "dispo", req.body.docType || null,
    ]);
    res.status(201).json({ ok: true });
  }));

  app.get("/api/settings", asyncRoute(async (req, res) => res.json(await settingsView())));
  app.put("/api/settings", asyncRoute(async (req, res) => {
    if (req.actor.role !== "manager") throw httpError(403, "Only a manager can change write settings.");
    await setExternalWrites(!!req.body.externalWrites);
    res.json(await settingsView());
  }));

  const blockedWrite = async (res) => {
    try {
      await assertNoLiveWrite();
    } catch (error) {
      res.json({ ok: false, blocked: true, error: error.message });
    }
  };
  app.post("/api/integrations/drive-sync", asyncRoute(async (_req, res) => blockedWrite(res)));
  app.post("/api/integrations/sheet-write", asyncRoute(async (_req, res) => blockedWrite(res)));

  app.get("/api/export/inbox.csv", asyncRoute(async (req, res) => {
    requireManager(req.actor);
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=\"new-contracts-inbox.csv\"");
    res.send(await inboxCsv());
  }));

  app.get("/api/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    res.write("event: ready\ndata: {}\n\n");
    listeners.add(res);
    req.on("close", () => listeners.delete(res));
  });

  app.get(/^\/(task|checklist)\/[^/]+\/?$/, (_req, res) => {
    res.sendFile(path.join(__dirname, "..", "public", "index.html"));
  });

  app.get(/^\/setup\/[^/]+\/?$/, (_req, res) => {
    res.sendFile(path.join(__dirname, "..", "public", "index.html"));
  });

  app.use(express.static(path.join(__dirname, "..", "public")));

  app.use((req, res) => {
    if (req.path.toLowerCase().startsWith("/api/")) {
      res.status(404).json({ error: "Not found." });
      return;
    }
    res.status(404).type("text").send("Not found.");
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status || 500;
    if (status >= 500 && error.payload?.error !== "calendar_unavailable") console.error(error);
    const body = { error: error.message || "Something went wrong.", missing: error.missing || undefined };
    if (error.payload && typeof error.payload === "object") Object.assign(body, error.payload);
    res.status(status).json(body);
  });

  startResimpliRetryLoop();
  return app;
}

export async function start(port = process.env.PORT || 3000) {
  const app = await buildApp();
  return app.listen(port, "0.0.0.0");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  start(port).then(() => {
    console.log(`LTD Step-by-Step Process listening on ${port}`);
  }).catch((error) => {
    console.error(error);
  });
}
