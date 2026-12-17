import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import express from "express";
import multer from "multer";
import { fileURLToPath } from "node:url";
import { dataDir, getDb } from "./db.js";
import { publicActor, actorFromRequest } from "./identity.js";
import { CATEGORIES, PROFILE_FIELDS, SECTIONS } from "./fields.js";
import {
  addContact,
  addExpense,
  assertNoLiveWrite,
  createDeal,
  ensureTemplate,
  externalWritesEnabled,
  httpError,
  inboxCsv,
  listDeals,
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } });
const listeners = new Set();

function broadcast() {
  for (const res of listeners) res.write("event: update\ndata: {}\n\n");
}

function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function parsePayload(body) {
  if (!body?.payload) return body || {};
  try {
    return JSON.parse(body.payload);
  } catch {
    return {};
  }
}

export function buildApp() {
  ensureTemplate();
  seed();
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    next();
  });

  app.use(asyncRoute(async (req, res, next) => {
    if (!req.path.startsWith("/api/") || req.path === "/api/health" || req.path.startsWith("/api/portal/")) {
      next();
      return;
    }
    req.actor = await actorFromRequest(req, getDb());
    res.setHeader("Cache-Control", "private, no-store");
    next();
  }));

  app.get("/api/health", (req, res) => {
    res.json({ ok: true, name: "LTD Step-by-Step Process", externalWrites: externalWritesEnabled() });
  });

  app.get("/api/me", (req, res) => res.json(publicActor(req.actor)));

  app.get("/api/meta", (req, res) => {
    res.json({
      sections: SECTIONS.map(([id, label]) => ({ id, label })),
      categories: CATEGORIES.map(([id, label]) => ({ id, label })),
      stages: STAGES,
      fields: PROFILE_FIELDS,
      settings: settingsView(),
    });
  });

  app.get("/api/deals", (req, res) => res.json({ deals: listDeals() }));
  app.get("/api/deals/:id", (req, res) => res.json(presentDeal(Number(req.params.id))));

  app.post("/api/deals", upload.single("file"), asyncRoute((req, res) => {
    const deal = createDeal(req.body, req.file, req.actor);
    broadcast();
    res.status(201).json(deal);
  }));

  app.patch("/api/deals/:id", asyncRoute((req, res) => {
    const deal = updateDeal(Number(req.params.id), req.body, req.actor);
    broadcast();
    res.json(deal);
  }));

  app.post("/api/deals/:id/tasks/:taskId/submit", upload.array("files", 12), asyncRoute((req, res) => {
    const result = submitTask(Number(req.params.id), Number(req.params.taskId), req.actor, parsePayload(req.body), req.files || []);
    broadcast();
    res.status(result.ok ? 200 : 422).json(result);
  }));

  app.post("/api/deals/:id/tasks/:taskId/override", asyncRoute((req, res) => {
    const deal = overrideTask(Number(req.params.id), Number(req.params.taskId), req.actor, req.body?.note);
    broadcast();
    res.json(deal);
  }));

  app.post("/api/deals/:id/expenses", asyncRoute((req, res) => {
    res.status(201).json(addExpense(Number(req.params.id), req.body, req.actor));
  }));

  app.post("/api/deals/:id/utilities", asyncRoute((req, res) => {
    res.json(saveUtilities(Number(req.params.id), req.body?.utilities || req.body, req.actor));
  }));

  app.post("/api/deals/:id/contacts", asyncRoute((req, res) => {
    res.status(201).json(addContact(Number(req.params.id), req.body));
  }));

  app.post("/api/deals/:id/files", upload.single("file"), asyncRoute((req, res) => {
    if (!req.file) throw httpError(400, "Choose a file.");
    const deal = getDb().prepare("SELECT * FROM deals WHERE id = ?").get(Number(req.params.id));
    if (!deal) throw httpError(404, "Deal not found.");
    saveBufferFile({
      deal,
      actor: req.actor,
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      docType: req.body.docType || "Document",
      category: req.body.category || "contract",
      mime: req.file.mimetype,
    });
    recompute(deal.id, req.actor);
    broadcast();
    res.status(201).json(presentDeal(deal.id));
  }));

  app.post("/api/deals/:id/amendment", asyncRoute((req, res) => {
    const deal = getDb().prepare("SELECT * FROM deals WHERE id = ?").get(Number(req.params.id));
    if (!deal) throw httpError(404, "Deal not found.");
    const count = getDb().prepare("SELECT COUNT(*) AS n FROM files WHERE deal_id = ? AND doc_type LIKE 'Amendment%'").get(deal.id).n;
    const docType = `Amendment #${count + 1} to Purchase Agreement`;
    saveBufferFile({
      deal,
      actor: req.actor,
      buffer: Buffer.from(`Amendment ${count + 1} for ${deal.street}\n`),
      originalName: "amendment.txt",
      docType,
      category: "contract",
      mime: "text/plain",
    });
    broadcast();
    res.status(201).json(presentDeal(deal.id));
  }));

  app.get("/api/deals/:id/zip", (req, res) => {
    const deal = getDb().prepare("SELECT * FROM deals WHERE id = ?").get(Number(req.params.id));
    if (!deal) return res.status(404).json({ error: "Deal not found." });
    const folder = path.join(dataDir(), "uploads", String(deal.id));
    if (!fs.existsSync(folder)) return res.status(404).json({ error: "This deal has no files yet." });
    const zipPath = path.join(dataDir(), `deal-${deal.id}.zip`);
    const result = spawnSync("zip", ["-r", "-q", zipPath, "."], { cwd: folder });
    if (result.status !== 0) return res.status(500).json({ error: "Could not build the zip." });
    res.download(zipPath, `${deal.street} Property Folder.zip`, () => fs.rmSync(zipPath, { force: true }));
  });

  app.get("/api/files/:id", (req, res) => {
    const file = getDb().prepare("SELECT * FROM files WHERE id = ?").get(Number(req.params.id));
    if (!file) return res.status(404).json({ error: "File not found." });
    const full = path.join(dataDir(), file.rel_path);
    if (!fs.existsSync(full)) return res.status(404).json({ error: "File missing on disk." });
    res.setHeader("Content-Type", file.mime || "application/octet-stream");
    res.setHeader("Content-Disposition", `inline; filename="${file.display_name.replace(/"/g, "")}"`);
    fs.createReadStream(full).pipe(res);
  });

  app.get("/api/tasks/mine", (req, res) => res.json(myTasks(req.actor.id)));
  app.get("/api/portal/:token", (req, res) => res.json(taskByToken(req.params.token)));

  app.get("/api/notifications", (req, res) => {
    const me = req.actor;
    const rows = me.role === "manager"
      ? getDb().prepare(`
        SELECT notifications.*, users.name AS recipient, deals.street
        FROM notifications
        LEFT JOIN users ON users.id = notifications.user_id
        LEFT JOIN deals ON deals.id = notifications.deal_id
        ORDER BY notifications.id DESC LIMIT 40
      `).all()
      : getDb().prepare(`
        SELECT notifications.*, users.name AS recipient, deals.street
        FROM notifications
        LEFT JOIN users ON users.id = notifications.user_id
        LEFT JOIN deals ON deals.id = notifications.deal_id
        WHERE notifications.user_id = ? ORDER BY notifications.id DESC LIMIT 40
      `).all(me.id);
    res.json({
      notifications: rows.map((row) => ({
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
  });

  app.post("/api/notifications/:id/read", (req, res) => {
    getDb().prepare("UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ?").run(new Date().toISOString(), Number(req.params.id));
    res.json({ ok: true });
  });

  app.get("/api/template", (req, res) => {
    res.json({
      tasks: templateRows().map((task) => ({
        ...task,
        config: JSON.parse(task.config || "{}"),
      })),
    });
  });

  app.patch("/api/template/:id", (req, res, next) => {
    try {
    if (req.actor.role !== "manager") throw httpError(403, "Workflow edits are limited to managers.");
    const current = getDb().prepare("SELECT * FROM template_tasks WHERE id = ?").get(Number(req.params.id));
    if (!current) throw httpError(404, "Template step not found.");
    const title = req.body.title ?? current.title;
    const instructions = req.body.instructions ?? current.instructions;
    const required = req.body.required === undefined ? current.required : req.body.required ? 1 : 0;
    const optional = required ? 0 : current.optional;
    getDb().prepare("UPDATE template_tasks SET title = ?, instructions = ?, required = ?, optional = ? WHERE id = ?")
      .run(title, instructions, required, optional, current.id);
    res.json({ ok: true });
    } catch (error) { next(error); }
  });

  app.post("/api/template/:id/move", (req, res, next) => {
    try {
    if (req.actor.role !== "manager") throw httpError(403, "Workflow edits are limited to managers.");
    const current = getDb().prepare("SELECT * FROM template_tasks WHERE id = ?").get(Number(req.params.id));
    if (!current) throw httpError(404, "Template step not found.");
    const direction = req.body.direction === "up" ? -1 : 1;
    const sibling = getDb().prepare(`
      SELECT * FROM template_tasks WHERE stage = ? AND sort ${direction < 0 ? "<" : ">"} ? ORDER BY sort ${direction < 0 ? "DESC" : "ASC"} LIMIT 1
    `).get(current.stage, current.sort);
    if (sibling) {
      getDb().prepare("UPDATE template_tasks SET sort = ? WHERE id = ?").run(sibling.sort, current.id);
      getDb().prepare("UPDATE template_tasks SET sort = ? WHERE id = ?").run(current.sort, sibling.id);
    }
    res.json({ ok: true });
    } catch (error) { next(error); }
  });

  app.post("/api/template", (req, res, next) => {
    try {
    if (req.actor.role !== "manager") throw httpError(403, "Workflow edits are limited to managers.");
    const stage = req.body.stage || "dispo";
    const max = getDb().prepare("SELECT COALESCE(MAX(sort), 0) AS n FROM template_tasks WHERE stage = ?").get(stage).n;
    const key = `custom.${Date.now()}`;
    const config = req.body.gate === "upload"
      ? { file: { label: req.body.docType || "Document", docType: req.body.docType || "Document", category: req.body.category || "dispo", require: true } }
      : { fields: [{ key: "answer", type: "yesno", label: req.body.question || req.body.title || "Done?" }] };
    getDb().prepare(`
      INSERT INTO template_tasks (
        template_key, stage, phase, sort, title, instructions, gate, config, required, optional, branch,
        parallel, skip_dispo, unlock_with, category, doc_type
      ) VALUES (?, ?, ?, ?, ?, ?, 'form', ?, 1, 0, 'all', NULL, ?, NULL, ?, ?)
    `).run(
      key, stage, req.body.phase || "Custom", max + 5, req.body.title || "New step",
      req.body.instructions || "Added from the workflow builder.", JSON.stringify(config),
      stage === "tc" ? 1 : 0, req.body.category || "dispo", req.body.docType || null,
    );
    res.status(201).json({ ok: true });
    } catch (error) { next(error); }
  });

  app.get("/api/settings", (req, res) => res.json(settingsView()));
  app.put("/api/settings", (req, res, next) => {
    try {
      if (req.actor.role !== "manager") throw httpError(403, "Only a manager can change write settings.");
      setExternalWrites(!!req.body.externalWrites);
      res.json(settingsView());
    } catch (error) {
      next(error);
    }
  });

  const blockedWrite = (res) => {
    try {
      assertNoLiveWrite();
    } catch (error) {
      res.json({ ok: false, blocked: true, error: error.message });
    }
  };
  app.post("/api/integrations/drive-sync", (_req, res) => blockedWrite(res));
  app.post("/api/integrations/sheet-write", (_req, res) => blockedWrite(res));

  app.get("/api/export/inbox.csv", (req, res) => {
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=\"new-contracts-inbox.csv\"");
    res.send(inboxCsv());
  });

  app.get("/api/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    res.write("event: ready\ndata: {}\n\n");
    listeners.add(res);
    req.on("close", () => listeners.delete(res));
  });

  app.use(express.static(path.join(__dirname, "..", "public")));

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status || 500;
    if (status >= 500) console.error(error);
    res.status(status).json({ error: error.message || "Something went wrong.", missing: error.missing || undefined });
  });

  return app;
}

export function start(port = process.env.PORT || 8787) {
  const app = buildApp();
  return app.listen(port, "0.0.0.0");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 8787);
  start(port);
  console.log(`LTD Step-by-Step Process listening on ${port}`);
}
