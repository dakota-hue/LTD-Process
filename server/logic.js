import crypto from "node:crypto";
import path from "node:path";
import { FILE_COLUMNS, many, one, run } from "./db.js";
import {
  COLUMN_MAP,
  DISPO_EMAIL,
  DISPO_LABEL,
  HBS,
  HBS_EMAIL,
  RETIRED_REPS,
  UNLISTED_REPS,
  PURCHASE_EXITS,
  SALE_EXITS,
  TC_EMAIL,
  isTcCategory,
  sectionLabel,
} from "./fields.js";
import { decorateFields, evaluateForm } from "./gates.js";
import { buildPdf } from "./pdf.js";
import { DEFAULT_TEMPLATE, STAGES } from "./template.js";
import {
  CALENDAR_UNAVAILABLE,
  SLOT_UNAVAILABLE,
  bookNathanSlot,
  cancelNathanSlot,
  formatLocalDatetime,
  formatPhotoBadge,
  parsePhotoSlot,
  sameSlot,
} from "./nathan-calendar.js";
import {
  CALENDAR_UNAVAILABLE as OPEN_HOUSE_CALENDAR_UNAVAILABLE,
  DAY_FULL,
  MAX_PER_DAY as OPEN_HOUSE_MAX_PER_DAY,
  SLOT_UNAVAILABLE as OPEN_HOUSE_SLOT_UNAVAILABLE,
  bookOpenHouseSlot,
  calendarConfigured as openHouseCalendarConfigured,
  cancelOpenHouseSlot,
  etDateFromIso,
  formatOpenHouseBadge,
  parseOpenHouseSlot,
} from "./kane-calendar.js";

export function nowIso() {
  return new Date().toISOString();
}

export function todayISO(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Indiana/Indianapolis" }).format(now);
}

export function addBusinessDays(iso, count) {
  if (!iso) return "";
  const date = new Date(`${iso}T12:00:00Z`);
  let left = count;
  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const day = date.getUTCDay();
    if (day !== 0 && day !== 6) left -= 1;
  }
  return date.toISOString().slice(0, 10);
}

export function daysBetween(start, end) {
  if (!start || !end) return null;
  const ms = Date.parse(`${end}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`);
  if (Number.isNaN(ms)) return null;
  return Math.round(ms / 86400000);
}

export function normKey(street, zip) {
  const streetKey = String(street || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const zipKey = String(zip || "").replace(/\D/g, "");
  return `${streetKey}|${zipKey}`;
}

export function httpError(status, message, extra = {}) {
  const error = new Error(message);
  error.status = status;
  Object.assign(error, extra);
  return error;
}

function parseJson(value, fallback) {
  try {
    return JSON.parse(value || "");
  } catch {
    return fallback;
  }
}

export async function userByEmail(email) {
  if (!email) return null;
  return await one("SELECT * FROM users WHERE lower(email) = ?", [String(email).toLowerCase()]) || null;
}

export async function rememberRep(name, email) {
  const cleanName = String(name || "").trim();
  if (!cleanName) return;
  const cleanEmail = String(email || HBS_EMAIL[cleanName] || "").trim();
  await run(
    `INSERT INTO reps (name, email) VALUES (?, ?)
     ON CONFLICT (name) DO UPDATE SET email = CASE WHEN excluded.email <> '' THEN excluded.email ELSE reps.email END
     RETURNING name`,
    [cleanName, cleanEmail],
  );
}

function hiddenRepName(name) {
  const clean = String(name || "").trim().toLowerCase();
  if (!clean) return true;
  if (UNLISTED_REPS.some((rep) => rep.toLowerCase() === clean)) return true;
  return RETIRED_REPS.some((rep) => rep.name.toLowerCase() === clean);
}

export async function listReps() {
  const names = [];
  const seen = new Set();
  const add = (name) => {
    const clean = String(name || "").trim();
    if (!clean || hiddenRepName(clean) || seen.has(clean.toLowerCase())) return;
    seen.add(clean.toLowerCase());
    names.push(clean);
  };
  for (const name of HBS) add(name);
  const saved = await many("SELECT name FROM reps ORDER BY name");
  for (const row of saved) add(row.name);
  const dealReps = await many("SELECT DISTINCT hbs_name FROM deals WHERE hbs_name IS NOT NULL AND hbs_name <> ''");
  for (const row of dealReps) add(row.hbs_name);
  return names;
}

export async function ensureListedReps() {
  for (const name of HBS) {
    await rememberRep(name, HBS_EMAIL[name] || "");
  }
}

export async function emailForRep(name, givenEmail) {
  const direct = String(givenEmail || "").trim();
  if (direct.includes("@")) return direct;
  const cleanName = String(name || "").trim();
  if (HBS_EMAIL[cleanName]) return HBS_EMAIL[cleanName];
  const saved = await one("SELECT email FROM reps WHERE lower(name) = lower(?)", [cleanName]);
  if (saved?.email) return saved.email;
  const deal = await one(
    "SELECT acquisitions_rep_email FROM deals WHERE lower(hbs_name) = lower(?) AND acquisitions_rep_email IS NOT NULL AND acquisitions_rep_email <> '' ORDER BY id DESC LIMIT 1",
    [cleanName],
  );
  return deal?.acquisitions_rep_email || "";
}

export async function assigneesFor(dealLike) {
  const acq = await userByEmail(await emailForRep(dealLike.hbs_name || dealLike.hbsName));
  const tc = await userByEmail(TC_EMAIL[dealLike.tc_name || dealLike.tcName]);
  const dispo = await userByEmail(DISPO_EMAIL[dealLike.dispo_code || dealLike.dispoCode]);
  return {
    acqUserId: acq?.id || null,
    tcUserId: tc?.id || null,
    dispoUserId: dispo?.id || null,
  };
}

async function loadDeal(id) {
  const deal = await one("SELECT * FROM deals WHERE id = ?", [id]);
  if (!deal) throw httpError(404, "Deal not found.");
  return deal;
}

async function loadTasks(dealId) {
  return await many("SELECT * FROM tasks WHERE deal_id = ? ORDER BY sort, id", [dealId]);
}

async function loadFiles(dealId) {
  return await many(`SELECT ${FILE_COLUMNS} FROM files WHERE deal_id = ? ORDER BY id`, [dealId]);
}

export function isFallout(deal) {
  return Boolean(
    deal.mr_status ||
      deal.fror_status ||
      deal.exit_strategy === "Mutual Release" ||
      deal.exit_strategy === "FROR",
  );
}

export function applies(task, deal) {
  const branch = task.branch || "all";
  if (branch === "all") return true;
  if (branch === "purchase") return PURCHASE_EXITS.has(deal.exit_strategy);
  if (branch === "sale") return SALE_EXITS.has(deal.exit_strategy);
  if (branch === "novation") return deal.exit_strategy === "Novation";
  if (branch === "rental") return deal.exit_strategy === "Rental";
  if (branch === "financing") return deal.deal_type === "Financing";
  if (branch === "reschedule") return !!deal.closing_rescheduled;
  if (branch === "tenant_paying") return !!deal.has_tenant && Number(deal.tenant_paying) === 1;
  if (branch === "tenant_not_paying") return !!deal.has_tenant && Number(deal.tenant_paying) === 0;
  if (branch === "fallout_mr") return Boolean(deal.mr_status || deal.exit_strategy === "Mutual Release");
  if (branch === "fallout_fror") return Boolean(deal.fror_status || deal.exit_strategy === "FROR");
  return true;
}

export function isWaived(task, deal) {
  if (!isFallout(deal)) return false;
  if (task.branch === "fallout_mr" || task.branch === "fallout_fror") return false;
  if (task.status === "complete" || task.status === "overridden") return false;
  return true;
}

function isDone(task) {
  return task.status === "complete" || task.status === "overridden";
}

function blocks(prior, task) {
  if (prior.id === task.id) return false;
  if (!prior.applies || prior.waived || prior.optional || !prior.required) return false;
  if (isDone(prior)) return false;
  if (task.parallel && prior.parallel && prior.parallel === task.parallel) return false;
  if (task.skip_dispo && prior.stage === "dispo") return false;
  return prior.sort < task.sort;
}

export function isLocked(task, tasks) {
  if (!task.applies || task.waived || isDone(task)) return false;
  if (task.unlock_with) {
    const anchor = tasks.find((item) => item.template_key === task.unlock_with);
    if (!anchor || !anchor.applies) return false;
    return isLocked(anchor, tasks);
  }
  return tasks.some((prior) => blocks(prior, task));
}

export function photoFiles(files) {
  return files.filter((file) => !file.placeholder && file.doc_type === "Photos");
}

function filesForGate(task, files) {
  const docType = task.config?.file?.docType || task.doc_type;
  return files.filter((file) => {
    if (file.placeholder) return false;
    if (file.task_id === task.id) return true;
    return docType && file.doc_type === docType;
  });
}

export function readHttpUrl(value) {
  const text = String(value ?? "").trim();
  if (!text || text.length > 2048) return "";
  try {
    const parsed = new URL(text);
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname) return parsed.toString();
  } catch {
    return "";
  }
  return "";
}

function requireHttpUrl(value, label) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const safe = readHttpUrl(text);
  if (!safe) throw httpError(400, `${label} must be an http or https link.`);
  return safe;
}

function sellerUnavailable(values) {
  return values?.sellerUnavailable === "yes" || values?.sellerUnavailable === true;
}

function unmarkingSellerUnavailable(incoming) {
  if (!incoming || !Object.prototype.hasOwnProperty.call(incoming, "sellerUnavailable")) return false;
  return incoming.sellerUnavailable !== "yes" && incoming.sellerUnavailable !== true;
}

export function openHouseStepSatisfied(task) {
  const values = parseJson(task?.gate_json, {});
  if (sellerUnavailable(values)) return true;
  if (String(values.datetime || "").trim()) return true;
  if (values.asked === "yes" || values.asked === "no") return true;
  if (values.answer === "yes" && String(values.datetime || "").trim()) return true;
  if (values.answer === "no" && (values.asked === "yes" || values.asked === "no")) return true;
  return false;
}

export function arvUnderwrittenAnswer(deal) {
  const value = String(deal?.arv_underwritten || deal?.arvUnderwritten || "").trim().toLowerCase();
  return value === "yes" || value === "no" ? value : "";
}

export function arvUnderwrittenLabel(deal) {
  const answer = arvUnderwrittenAnswer(deal);
  if (!answer) return "";
  if (answer === "no" && (deal?.arv_underwrite_email_sent_at || deal?.arvUnderwriteEmailSentAt)) {
    return "No — sent to Kane";
  }
  return answer === "yes" ? "Yes" : "No";
}

export function arvStepSatisfied(deal) {
  return !!readHttpUrl(deal?.arv_sheet_url || deal?.arvSheetUrl) && !!arvUnderwrittenAnswer(deal);
}

export function photosStepSatisfied(task, deal = null) {
  const values = parseJson(task?.gate_json, {});
  if (sellerUnavailable(values)) return true;
  if (deal?.photo_slot_start_iso || values.photoSlotStartIso) return true;
  if (readHttpUrl(deal?.photos_url)) return true;
  if (values.answer === "yes" && String(values.datetime || "").trim()) return true;
  if (values.answer === "no" && (values.asked === "yes" || values.asked === "no")) return true;
  return false;
}

export function evaluateTask(task, files, deal = null) {
  if (task.template_key === "acq.arv") {
    if (arvStepSatisfied(deal)) return { satisfied: true, missing: [], auto: false };
    if (!readHttpUrl(deal?.arv_sheet_url)) {
      return {
        satisfied: false,
        missing: [{ severity: "red", message: "Paste the ARV sheet link." }],
        auto: false,
      };
    }
    return {
      satisfied: false,
      missing: [{ severity: "red", message: "Answer whether it has been underwritten within the last 2 weeks." }],
      auto: false,
    };
  }
  if (task.template_key === "acq.photos") {
    if (photosStepSatisfied(task, deal)) return { satisfied: true, missing: [], auto: false };
    return {
      satisfied: false,
      missing: [{ severity: "amber", message: "Pick a scheduled photo date, paste a photos link, or mark the seller not available for photos." }],
      auto: false,
    };
  }
  if (task.template_key === "acq.openhouse") {
    if (openHouseStepSatisfied(task)) return { satisfied: true, missing: [], auto: false };
    return {
      satisfied: false,
      missing: [{ severity: "amber", message: "Schedule the open house, record that the seller was asked, or mark the seller not available for open house." }],
      auto: false,
    };
  }
  if (task.gate === "photos_received") {
    const photos = photoFiles(files);
    if (photos.length) return { satisfied: true, missing: [], auto: true };
    return {
      satisfied: false,
      missing: [{ severity: "red", message: "Photos have not been uploaded on the ACQ photos step." }],
      auto: false,
    };
  }
  const values = parseJson(task.gate_json, {});
  return evaluateForm(task.config || {}, values, filesForGate(task, files));
}

function annotate(tasks, deal) {
  for (const task of tasks) {
    task.config = typeof task.config === "string" ? parseJson(task.config, {}) : task.config || {};
    task.applies = applies(task, deal);
    task.waived = isWaived(task, deal);
    task.required = !!task.required;
    task.optional = !!task.optional;
  }
  for (const task of tasks) task.locked = isLocked(task, tasks);
  return tasks;
}

function requiredActive(tasks) {
  return tasks.filter((task) => task.applies && !task.waived && task.required && !task.optional);
}

function frontierOf(tasks) {
  return requiredActive(tasks).filter((task) => !isDone(task) && !task.locked);
}

function lockReason(task, tasks) {
  if (task.template_key === "dispo.marketing") {
    const access = tasks.find((item) => item.template_key === "dispo.access");
    const photos = tasks.find((item) => item.template_key === "dispo.photos");
    const waiting = [];
    if (access && !isDone(access)) waiting.push("access");
    if (photos && !isDone(photos)) waiting.push("photos");
    if (waiting.length) return `Waiting on ${waiting.join(" and ")}.`;
  }
  const blocker = tasks.find((prior) => blocks(prior, task));
  return blocker ? `Waiting on ${blocker.title}.` : "";
}

function stageDone(tasks, stage) {
  const list = requiredActive(tasks).filter((task) => task.stage === stage);
  return list.length > 0 && list.every(isDone);
}

function introDone(tasks) {
  const list = requiredActive(tasks).filter((task) => task.stage === "tc" && task.sort <= 420);
  return list.length > 0 && list.every(isDone);
}

export async function ensureTemplate() {
  const count = Number((await one("SELECT COUNT(*)::int AS n FROM template_tasks", [])).n);
  if (!count) {
  const insert = `
    INSERT INTO template_tasks (
      template_key, stage, phase, sort, title, instructions, gate, config, required, optional,
      branch, parallel, skip_dispo, unlock_with, category, doc_type
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  for (const task of DEFAULT_TEMPLATE) {
    await run(insert, [task.key, task.stage, task.phase, task.sort, task.title, task.instructions, task.gate, JSON.stringify(task.config || {}), task.required ? 1 : 0, task.optional ? 1 : 0, task.branch, task.parallel, task.skipDispo ? 1 : 0, task.unlockWith, task.category, task.docType]);
  }
  }
  await run("UPDATE template_tasks SET parallel = 'acq', instructions = ?, config = ? WHERE template_key = 'acq.arv'", [DEFAULT_TEMPLATE[0].instructions, JSON.stringify(DEFAULT_TEMPLATE[0].config || {})]);
  await run("UPDATE tasks SET instructions = ? WHERE template_key = 'acq.arv'", [DEFAULT_TEMPLATE[0].instructions]);
  await run("UPDATE template_tasks SET parallel = 'acq', title = ?, instructions = ?, config = ? WHERE template_key = 'acq.photos'", [DEFAULT_TEMPLATE[1].title, DEFAULT_TEMPLATE[1].instructions, JSON.stringify(DEFAULT_TEMPLATE[1].config || {})]);
  await run("UPDATE tasks SET title = ?, instructions = ?, config = ? WHERE template_key = 'acq.photos'", [DEFAULT_TEMPLATE[1].title, DEFAULT_TEMPLATE[1].instructions, JSON.stringify(DEFAULT_TEMPLATE[1].config || {})]);
  await run("UPDATE template_tasks SET parallel = 'acq', title = ?, instructions = ?, config = ? WHERE template_key = 'acq.openhouse'", [DEFAULT_TEMPLATE[2].title, DEFAULT_TEMPLATE[2].instructions, JSON.stringify(DEFAULT_TEMPLATE[2].config || {})]);
  await run("UPDATE tasks SET title = ?, instructions = ?, config = ? WHERE template_key = 'acq.openhouse'", [DEFAULT_TEMPLATE[2].title, DEFAULT_TEMPLATE[2].instructions, JSON.stringify(DEFAULT_TEMPLATE[2].config || {})]);
  await run("UPDATE template_tasks SET parallel = 'acq' WHERE template_key IN ('acq.photos', 'acq.openhouse')");
  await run("UPDATE tasks SET parallel = 'acq' WHERE template_key IN ('acq.arv', 'acq.photos', 'acq.openhouse')");
}

export async function templateRows() {
  await ensureTemplate();
  return await many("SELECT * FROM template_tasks ORDER BY sort, id", []);
}

function assigneeForStage(deal, stage) {
  if (stage === "acq") return deal.acq_user_id;
  if (stage === "tc") return deal.tc_user_id;
  if (stage === "dispo") return deal.dispo_user_id;
  return null;
}

async function insertTaskFromTemplate(deal, template) {
  const token = crypto.randomBytes(9).toString("hex");
  const info = await run(`
    INSERT INTO tasks (
      deal_id, template_key, token, stage, phase, sort, title, instructions, gate, config, gate_json,
      status, required, optional, branch, parallel, skip_dispo, unlock_with, category, doc_type, assignee_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [deal.id, template.template_key, token, template.stage, template.phase, template.sort, template.title, template.instructions, template.gate, template.config, template.required ? 1 : 0, template.optional ? 1 : 0, template.branch, template.parallel, template.skip_dispo ? 1 : 0, template.unlock_with, template.category, template.doc_type, assigneeForStage(deal, template.stage)]);
  return Number(info.lastInsertRowid);
}

export async function materializeStage(deal, stage) {
  const existing = new Set((await loadTasks(deal.id)).map((task) => task.template_key));
  let added = 0;
  for (const template of await templateRows()) {
    if (template.stage !== stage || existing.has(template.template_key)) continue;
    if (!applies(template, deal)) continue;
    await insertTaskFromTemplate(deal, template);
    added += 1;
  }
  return added;
}

async function syncOpened(deal, tasks) {
  const opened = new Set(String(deal.opened_stages || "acq").split(",").filter(Boolean));
  let added = 0;
  for (const stage of opened) {
    for (const template of await templateRows()) {
      if (template.stage !== stage) continue;
      if (tasks.some((task) => task.template_key === template.template_key)) continue;
      if (!applies(template, deal)) continue;
      await insertTaskFromTemplate(deal, template);
      added += 1;
    }
  }
  return added;
}

async function logActivity(dealId, actorId, kind, message, at = nowIso()) {
  await run(
    "INSERT INTO activity (deal_id, actor_id, kind, message, created_at) VALUES (?, ?, ?, ?, ?)",
  [dealId, actorId || null, kind, message, at]);
}

async function notify(userId, dealId, taskId, title, body) {
  if (!userId) return;
  await run(
    "INSERT INTO notifications (user_id, deal_id, task_id, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  [userId, dealId, taskId || null, title, body, nowIso()]);
}

export function drivePathFor(street, docType) {
  return `Property Folders/${street} Property Folder/${street} ${docType}`;
}

export function displayName(street, docType, originalName) {
  const ext = path.extname(originalName || "").toLowerCase();
  const safeExt = /^\.[a-z0-9]{1,5}$/.test(ext) ? ext : ".pdf";
  return `${street} ${docType}${safeExt}`;
}

async function uniqueDisplayName(dealId, desired) {
  const ext = path.extname(desired);
  const base = desired.slice(0, desired.length - ext.length);
  let name = desired;
  let n = 2;
  while (await one("SELECT id FROM files WHERE deal_id = ? AND display_name = ?", [dealId, name])) {
    name = `${base} ${n}${ext}`;
    n += 1;
  }
  return name;
}

export async function saveBufferFile({ deal, task, actor, buffer, originalName, docType, category, placeholder = false, mime }) {
  const stored = `${crypto.randomBytes(8).toString("hex")}${path.extname(originalName || "") || ".pdf"}`;
  const type = docType || task?.doc_type || "Document";
  const cat = category || task?.category || "contract";
  const display = await uniqueDisplayName(deal.id, displayName(deal.street, type, originalName || `${type}.pdf`));
  const info = await run(`
    INSERT INTO files (
      deal_id, task_id, category, doc_type, display_name, stored_name, rel_path, drive_path, mime, size,
      placeholder, uploaded_by, uploaded_at, content, public_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    deal.id, task?.id || null, cat, type, display, stored, "", drivePathFor(deal.street, type),
    mime || "application/pdf", buffer.length, placeholder ? 1 : 0, actor?.id || null, nowIso(), buffer, crypto.randomUUID(),
  ]);
  return await one(`SELECT ${FILE_COLUMNS} FROM files WHERE id = ?`, [Number(info.lastInsertRowid)]);
}

async function placeholderSet(deal, actor) {
  const docs = [
    ["Property Profile", "acquisitions"],
    ["Closing Checklist", "closing"],
    ["Utility Sheet", "utilities"],
    ["Expense Sheet", "expenses"],
    ["ARV", "acquisitions"],
  ];
  for (const [docType, category] of docs) {
    const pdf = buildPdf([
      "LTD Step-by-Step Process",
      "LTD Property Group",
      "",
      `${deal.street} ${docType}`,
      `${deal.city}, ${deal.state} ${deal.zip}`,
      "",
      "Prepared for the deal file.",
      "Replace this sheet by submitting the matching task.",
    ]);
    await saveBufferFile({
      deal, actor, buffer: pdf, originalName: `${docType}.pdf`, docType, category, placeholder: docType === "ARV",
    });
  }
}

async function ensureUtilities(dealId) {
  const count = Number((await one("SELECT COUNT(*)::int AS n FROM utilities WHERE deal_id = ?", [dealId])).n);
  if (count) return;
  const insert = "INSERT INTO utilities (deal_id, kind, company, call_date, meters, account_no, turn_on, turn_off) VALUES (?, ?, '', '', '', '', '', '')";
  for (const kind of ["water", "electric", "gas"]) await run(insert, [dealId, kind]);
}

async function writeHandoff(deal, tasks, actor) {
  const lines = [
    "LTD Step-by-Step Process",
    "TC handoff packet",
    "",
    deal.street,
    `${deal.city}, ${deal.state} ${deal.zip}`,
    `Home Buying Specialist: ${deal.hbs_name || "—"}`,
    `Date UC: ${deal.date_uc || "—"}`,
    `Purchase price: ${deal.purchase_price ? money(deal.purchase_price) : "—"}`,
    `Exit: ${deal.exit_strategy || "—"}`,
    `Deal type: ${deal.deal_type || "—"}`,
    "",
  ];
  for (const key of ["acq.arv", "acq.photos", "acq.openhouse"]) {
    const task = tasks.find((item) => item.template_key === key);
    if (!task) continue;
    const gate = parseJson(task.gate_json, {});
    lines.push(task.title);
    if (gate.answer) lines.push(`Answer: ${gate.answer}`);
    if (gate.datetime) lines.push(`When: ${gate.datetime.replace("T", " ")}`);
    if (gate.asked) lines.push(`Did you ask? ${gate.asked}`);
    lines.push("");
  }
  lines.push("Signed contract, ARV sheet, photo status, and open house status are filed on this deal.");
  const pdf = buildPdf(lines);
  await saveBufferFile({
    deal, actor, buffer: pdf, originalName: "TC Handoff.pdf", docType: "TC Handoff", category: "acquisitions",
  });
}

async function markComplete(task, gateState, actor, message) {
  await run(`
    UPDATE tasks SET status = 'complete', gate_json = ?, completed_by = ?, completed_at = ? WHERE id = ?
  `, [JSON.stringify(gateState || parseJson(task.gate_json, {})), actor?.id || null, nowIso(), task.id]);
  if (message) await logActivity(task.deal_id, actor?.id, "task", message);
}

function suggestedSection(deal, tasks, flags) {
  if (deal.date_sold) return "sold";
  if (deal.fror_status || deal.exit_strategy === "FROR") return "fror";
  if (deal.mr_status || deal.exit_strategy === "Mutual Release") return "releases";
  if (deal.date_buy_closing_set && !deal.date_sold) return "scheduled_close";
  if (deal.date_listed && !deal.date_sold) return "on_market";
  if (deal.date_rehab_start || deal.date_npc) return "project_mgmt";
  if (flags.stuck || flags.dispoOpen) return "in_dispo";
  const photos = tasks.find((task) => task.template_key === "acq.photos");
  const arv = tasks.find((task) => task.template_key === "acq.arv");
  if (arv && isDone(arv) && photos && !photosStepSatisfied(photos, deal) && !isDone(photos)) return "needs_photos";
  if (photos && (photosStepSatisfied(photos, deal) || isDone(photos)) && (deal.photo_slot_start_iso || parseJson(photos.gate_json, {}).answer === "yes" || parseJson(photos.gate_json, {}).datetime)) return "photos_scheduled";
  if (photos && (photosStepSatisfied(photos, deal) || isDone(photos))) return "needs_photos";
  return "new_contracts";
}

function summarize(deal, tasks, files) {
  const required = requiredActive(tasks);
  const doneCount = required.filter(isDone).length;
  const percent = required.length ? Math.round((100 * doneCount) / required.length) : 100;
  const frontier = frontierOf(tasks);
  const opened = new Set(String(deal.opened_stages || "acq").split(",").filter(Boolean));
  const access = tasks.find((task) => task.template_key === "dispo.access");
  const photos = tasks.find((task) => task.template_key === "dispo.photos");
  const dispoOpen = opened.has("dispo");
  const accessOk = access && isDone(access);
  const photosOk = (photos && isDone(photos)) || photoFiles(files).length > 0;
  const stuck = dispoOpen && (!accessOk || !photosOk);
  const dispoFrontier = frontier.filter((task) => task.stage === "dispo");
  const headline = stuck && dispoFrontier.length ? dispoFrontier : frontier;
  const missing = [];
  for (const task of headline) {
    const evaluation = evaluateTask(task, files, deal);
    for (const item of evaluation.missing) missing.push({ ...item, taskId: task.id, title: task.title });
  }
  const today = todayISO();
  const overdue = [];
  if (deal.contract_exp && deal.contract_exp < today && !deal.date_sold && !isFallout(deal)) {
    overdue.push({ label: "Contract exp.", date: deal.contract_exp });
  }
  if (deal.sale_contract_exp && deal.sale_contract_exp < today && !deal.date_sold) {
    overdue.push({ label: "Sale contract exp.", date: deal.sale_contract_exp });
  }
  let appStage = "acq";
  if (!frontier.length && required.length && required.every(isDone)) appStage = "closed";
  else if (headline[0]) appStage = headline[0].stage;
  else if (frontier[0]) appStage = frontier[0].stage;
  const severity = missing.some((item) => item.severity === "red") ? "red" : missing.length ? "amber" : "";
  return {
    percent,
    missing,
    missingCount: missing.length,
    missingSeverity: severity,
    stuck,
    overdue,
    appStage,
    frontier,
    dispoOpen,
    nextAction: headline.map((task) => task.title).join(" · "),
  };
}

export async function recompute(dealId, actor = null) {
  for (let guard = 0; guard < 6; guard += 1) {
    const deal = await loadDeal(dealId);
    let tasks = annotate(await loadTasks(dealId), deal);
    const files = await loadFiles(dealId);
    const summary = summarize(deal, tasks, files);
    let section = deal.section;
    if (deal.section_mode !== "manual") section = suggestedSection(deal, tasks, summary);
    await run(`
      UPDATE deals SET
        app_stage = ?, percent = ?, missing_count = ?, missing_severity = ?, stuck = ?,
        next_action = ?, overdue_count = ?, section = ?, updated_at = ?
      WHERE id = ?
    `, [summary.appStage, summary.percent, summary.missingCount, summary.missingSeverity, summary.stuck ? 1 : 0, summary.nextAction, summary.overdue.length, section, nowIso(), dealId]);
    return summary;
  }
  return summarize(await loadDeal(dealId), annotate(await loadTasks(dealId), await loadDeal(dealId)), await loadFiles(dealId));
}

function money(value) {
  if (value === null || value === undefined || value === "") return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Number(value));
}

function presentFile(file) {
  return {
    id: file.id,
    taskId: file.task_id,
    category: file.category,
    docType: file.doc_type,
    name: file.display_name,
    drivePath: file.drive_path,
    mime: file.mime,
    size: file.size,
    placeholder: !!file.placeholder,
    uploadedAt: file.uploaded_at,
    url: `/api/files/${file.public_id || file.id}`,
  };
}

function presentTask(task, tasks, files, users, deal = null) {
  const values = parseJson(task.gate_json, {});
  const evaluation = evaluateTask(task, files, deal);
  const assignee = users.find((user) => user.id === task.assignee_id);
  let ui = "locked";
  if (!task.applies) ui = "hidden";
  else if (task.waived) ui = "waived";
  else if (task.status === "overridden") ui = "overridden";
  else if (task.status === "complete") ui = task.gate === "photos_received" && values.auto ? "auto" : "complete";
  else if (task.optional) ui = task.locked ? "locked" : "optional";
  else if (!task.locked && evaluation.satisfied) ui = "ready";
  else if (!task.locked) ui = "missing";
  const relevant = filesForGate(task, files).concat(
    files.filter((file) => file.task_id === task.id && file.placeholder),
  );
  const seen = new Set();
  const taskFiles = [];
  for (const file of relevant) {
    if (seen.has(file.id)) continue;
    seen.add(file.id);
    taskFiles.push(presentFile(file));
  }
  return {
    id: task.id,
    key: task.template_key,
    token: task.token,
    href: `/#/t/${task.token}`,
    stage: task.stage,
    phase: task.phase,
    sort: task.sort,
    title: task.title,
    instructions: task.instructions,
    gate: task.gate,
    required: task.required,
    optional: !!task.optional,
    branch: task.branch,
    status: task.status,
    ui,
    applies: task.applies,
    waived: task.waived,
    locked: task.locked && ui === "locked",
    lockReason: ui === "locked" ? lockReason(task, tasks) : "",
    missing: ui === "missing" || ui === "ready" ? evaluation.missing : [],
    satisfied: evaluation.satisfied,
    auto: !!values.auto,
    fields: task.gate === "photos_received" ? [] : decorateFields(task.config || {}, values),
    file: task.config?.file ? { ...task.config.file, files: taskFiles.filter((file) => !file.placeholder) } : null,
    files: taskFiles,
    assigneeId: task.assignee_id,
    assigneeName: assignee?.name || "",
    overrideNote: task.override_note || "",
    completedAt: task.completed_at,
  };
}

export async function presentDeal(dealId) {
  const deal = await loadDeal(dealId);
  const tasks = annotate(await loadTasks(dealId), deal);
  const files = await loadFiles(dealId);
  const users = await many("SELECT * FROM users", []);
  const summary = summarize(deal, tasks, files);
  const opened = new Set(String(deal.opened_stages || "acq").split(",").filter(Boolean));
  const upcoming = (await templateRows())
    .filter((template) => !opened.has(template.stage) && applies(template, deal) && template.required && !template.optional)
    .map((template) => ({
      key: template.template_key,
      stage: template.stage,
      phase: template.phase,
      title: template.title,
      sort: template.sort,
    }));
  const stages = STAGES.map((stage) => {
    const list = requiredActive(tasks).filter((task) => task.stage === stage.key);
    let state = "upcoming";
    if (!list.length) state = "upcoming";
    else if (list.every(isDone)) state = "done";
    else if (list.every((task) => task.locked && !isDone(task))) state = "upcoming";
    else state = "current";
    return { ...stage, state };
  });
  const extras = parseJson(deal.extras, {});
  const profit = deal.sold_price != null && deal.all_in_cost != null ? deal.sold_price - deal.all_in_cost - 3000 : null;
  const utilities = (await many("SELECT * FROM utilities WHERE deal_id = ? ORDER BY id", [dealId])).map((row) => ({
    id: row.id,
    kind: row.kind,
    company: row.company,
    callDate: row.call_date,
    meters: row.meters,
    accountNo: row.account_no,
    turnOn: row.turn_on,
    turnOff: row.turn_off,
    suggestedTurnOn: deal.date_bought || "",
    suggestedTurnOff: deal.date_sold ? addBusinessDays(deal.date_sold, 2) : "",
  }));
  const expenses = (await many("SELECT * FROM expenses WHERE deal_id = ? ORDER BY id", [dealId])).map((row) => ({
    id: row.id,
    label: row.label,
    amount: row.amount_cents / 100,
    date: row.incurred_on,
    note: row.note,
  }));
  const contacts = await many("SELECT * FROM contacts WHERE deal_id = ? ORDER BY id", [dealId]);
  const activity = (await many(`
    SELECT activity.*, users.name AS actor_name
    FROM activity LEFT JOIN users ON users.id = activity.actor_id
    WHERE activity.deal_id = ? ORDER BY activity.id DESC LIMIT 80
  `, [dealId])).map((row) => ({
    id: row.id,
    kind: row.kind,
    message: row.message,
    actor: row.actor_name || "LTD",
    at: row.created_at,
  }));
  const profile = {
    street: deal.street,
    city: deal.city,
    state: deal.state,
    county: deal.county,
    zip: deal.zip,
    sheetStage: deal.sheet_stage || "",
    section: deal.section,
    dealType: deal.deal_type,
    exitStrategy: deal.exit_strategy,
    referralName: deal.referral_name || "",
    leadCreated: deal.lead_created || "",
    dateUc: deal.date_uc || "",
    contractExp: deal.contract_exp || "",
    leadSource: deal.lead_source || "",
    leadQualifier: deal.lead_qualifier || "",
    hbsName: deal.hbs_name || "",
    purchasePrice: deal.purchase_price,
    arvLink: deal.arv_link || "",
    photosLink: deal.photos_link || "",
    acqIntroEmail: deal.acq_intro_email || "",
    tcName: deal.tc_name || "",
    dispoCode: deal.dispo_code || "",
    saleContractDate: deal.sale_contract_date || "",
    saleContractExp: deal.sale_contract_exp || "",
    listPrice: deal.list_price,
    dateListed: deal.date_listed || "",
    dateOfAccess: deal.date_of_access || "",
    accessDetails: deal.access_details || "",
    offersCount: deal.offers_count,
    highestOffer: deal.highest_offer,
    walkthroughs: deal.walkthroughs,
    buyerFeedback: deal.buyer_feedback || "",
    dispoNotes: deal.dispo_notes || "",
    actionSteps: deal.action_steps || "",
    soldPrice: deal.sold_price,
    allInCost: deal.all_in_cost,
    payoff: deal.payoff,
    cashAtClosing: deal.cash_at_closing,
    dateBuyClosingSet: deal.date_buy_closing_set || "",
    dateBought: deal.date_bought || "",
    dateSold: deal.date_sold || "",
    dateReleased: deal.date_released || "",
    commissionSheetLink: deal.commission_sheet_link || "",
    dateNpc: deal.date_npc || "",
    dateRehabStart: deal.date_rehab_start || "",
    mrStatus: deal.mr_status || "",
    mrReason: deal.mr_reason || "",
    frorStatus: deal.fror_status || "",
    hasTenant: deal.has_tenant ? "1" : "0",
    tenantPaying: deal.tenant_paying === null || deal.tenant_paying === undefined ? "" : String(deal.tenant_paying),
    closingRescheduled: deal.closing_rescheduled ? "1" : "0",
    ...extras,
  };
  return {
    id: deal.id,
    profile,
    sectionLabel: sectionLabel(deal.section),
    sectionMode: deal.section_mode,
    appStage: deal.app_stage,
    percent: deal.percent,
    missingCount: deal.missing_count,
    missing: summary.missing,
    missingSeverity: deal.missing_severity,
    stuck: !!deal.stuck,
    nextAction: deal.next_action,
    overdue: summary.overdue,
    profit,
    durations: {
      leadToUc: daysBetween(deal.lead_created, deal.date_uc),
      ucToBought: daysBetween(deal.date_uc, deal.date_bought),
      listedToSold: daysBetween(deal.date_listed, deal.date_sold),
    },
    owners: {
      acq: users.find((user) => user.id === deal.acq_user_id)?.name || deal.hbs_name || "Unassigned",
      tc: users.find((user) => user.id === deal.tc_user_id)?.name || deal.tc_name || "Unassigned",
      dispo: users.find((user) => user.id === deal.dispo_user_id)?.name || DISPO_LABEL[deal.dispo_code] || "Unassigned",
    },
    drive: {
      writesEnabled: false,
      parentName: "Property Folders",
      folderName: `${deal.street} Property Folder`,
      path: `Property Folders/${deal.street} Property Folder`,
    },
    stages,
    tasks: tasks.filter((task) => task.applies).map((task) => presentTask(task, tasks, files, users, deal)),
    upcoming,
    files: files.map(presentFile),
    utilities,
    expenses,
    expenseTotal: expenses.reduce((sum, row) => sum + row.amount, 0),
    contacts,
    activity,
  };
}

export async function listDeals(actor) {
  const rows = await many("SELECT * FROM deals ORDER BY stuck DESC, overdue_count DESC, missing_count DESC, street", []);
  return rows.filter((deal) => canAccessDeal(actor, deal)).map((deal) => ({
    id: deal.id,
    street: deal.street,
    city: deal.city,
    state: deal.state,
    zip: deal.zip,
    section: deal.section,
    sectionLabel: sectionLabel(deal.section),
    appStage: deal.app_stage,
    percent: deal.percent,
    missingCount: deal.missing_count,
    missingSeverity: deal.missing_severity,
    stuck: !!deal.stuck,
    nextAction: deal.next_action,
    overdueCount: deal.overdue_count,
    contractExp: deal.contract_exp,
    dealType: deal.deal_type,
    exitStrategy: deal.exit_strategy,
    hbsName: deal.hbs_name,
    tcName: deal.tc_name,
    dispoCode: deal.dispo_code,
    owner: deal.app_stage === "acq" ? deal.hbs_name : deal.app_stage === "dispo" ? (DISPO_LABEL[deal.dispo_code] || deal.dispo_code) : (deal.tc_name || deal.hbs_name),
    purchasePrice: deal.purchase_price,
    updatedAt: deal.updated_at,
  }));
}

const NUMBER_KEYS = new Set([
  "purchasePrice", "listPrice", "offersCount", "highestOffer", "walkthroughs", "soldPrice", "allInCost", "payoff", "cashAtClosing",
]);

function intOrNull(value) {
  if (value === "" || value === null || value === undefined) return null;
  const number = Number(String(value).replace(/[$,]/g, ""));
  if (Number.isNaN(number)) return null;
  return Math.round(number);
}

function activeRepName(value) {
  const name = String(value || "").trim();
  const retired = RETIRED_REPS.some((rep) => rep.name.toLowerCase() === name.toLowerCase());
  if (retired) return "Andrew";
  return name;
}

export async function retireRemovedReps() {
  const names = [...RETIRED_REPS.map((rep) => rep.name), ...UNLISTED_REPS];
  // Dakota is an active acquisitions rep again; do not reassign those deals.
  const emails = RETIRED_REPS.map((rep) => rep.email);
  const andrew = await userByEmail("andrew@selltoltd.com");
  const deals = await many("SELECT id, hbs_name, acquisitions_rep_email FROM deals");
  for (const deal of deals) {
    const retired = names.includes(deal.hbs_name) || emails.includes(String(deal.acquisitions_rep_email || "").toLowerCase());
    if (!retired) continue;
    await run(
      "UPDATE deals SET hbs_name = 'Andrew', acquisitions_rep_email = 'andrew@selltoltd.com', acq_user_id = ?, updated_at = ? WHERE id = ?",
      [andrew?.id || null, nowIso(), deal.id],
    );
    await run(
      "UPDATE tasks SET assignee_id = ? WHERE deal_id = ? AND template_key LIKE 'acq.%'",
      [andrew?.id || null, deal.id],
    );
  }
  const retiredUsers = await many(
    "SELECT id FROM users WHERE lower(email) IN (?, ?, ?)",
    emails,
  );
  for (const user of retiredUsers) {
    await run("UPDATE tasks SET assignee_id = ? WHERE assignee_id = ?", [andrew?.id || null, user.id]);
    await run("UPDATE files SET uploaded_by = NULL WHERE uploaded_by = ?", [user.id]);
    await run("UPDATE deals SET acq_user_id = ? WHERE acq_user_id = ?", [andrew?.id || null, user.id]);
    await run("DELETE FROM users WHERE id = ?", [user.id]);
  }
}

export async function createDeal(input, file, actor, options = {}) {
  const street = String(input.street || input.address || "").trim();
  const zip = String(input.zip || "46802").trim();
  if (!street) throw httpError(400, "Property address is required.");
  if (!input.hbsName) throw httpError(400, "Choose the acquisitions rep.");
  input = { ...input, hbsName: activeRepName(input.hbsName) };
  const dateUc = input.dateUc || todayISO();
  let key = normKey(street, zip);
  if (options.allowDuplicateAddress) {
    const suffix = String(options.duplicateKey || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (suffix) key = `${key}|${suffix}`;
  } else if (await one("SELECT id FROM deals WHERE norm_key = ?", [key])) {
    throw httpError(409, "A deal with this address is already on the board.");
  }
  const assigned = await assigneesFor({ hbsName: input.hbsName });
  const repToken = crypto.randomBytes(24).toString("base64url");
  const info = await run(`
    INSERT INTO deals (
      street, city, state, county, zip, norm_key, sheet_stage, section, section_mode, deal_type, exit_strategy,
      lead_created, date_uc, contract_exp, lead_source, lead_qualifier, hbs_name, acq_user_id, purchase_price,
      tc_name, tc_user_id, dispo_code, dispo_user_id, opened_stages, rep_token, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'nc', 'new_contracts', 'auto', 'Cash', 'TBD', ?, ?, NULL, '', '', ?, ?, ?, '', NULL, '', NULL, 'acq', ?, ?, ?)
  `, [street, input.city || "Fort Wayne", input.state || "IN", input.county || "Allen", zip, key, dateUc, dateUc, input.hbsName, assigned.acqUserId, intOrNull(input.purchasePrice), repToken, nowIso(), nowIso()]);
  const deal = await loadDeal(Number(info.lastInsertRowid));
  await materializeStage(deal, "acq");
  if (file) {
    await saveBufferFile({
      deal,
      actor,
      buffer: file.buffer,
      originalName: file.originalname || "PA.pdf",
      docType: "PA",
      category: "contract",
      mime: file.mimetype,
    });
  }
  await recompute(deal.id, actor);
  return await acqView(deal.id);
}

export async function updateDeal(dealId, patch, actor) {
  const deal = await loadDeal(dealId);
  const extras = parseJson(deal.extras, {});
  const assignments = { ...deal };
  let sectionMode = deal.section_mode;
  for (const [key, value] of Object.entries(patch || {})) {
    if (key === "section") sectionMode = "manual";
    if (COLUMN_MAP[key]) {
      const column = COLUMN_MAP[key];
      let stored = value;
      if (NUMBER_KEYS.has(key)) stored = intOrNull(value);
      if (key === "hasTenant" || key === "closingRescheduled") stored = value === "1" || value === 1 || value === true ? 1 : 0;
      if (key === "tenantPaying") stored = value === "" || value === null ? null : value === "1" || value === 1 ? 1 : 0;
      assignments[column] = stored;
    } else if (/^[a-zA-Z][a-zA-Z0-9]{0,40}$/.test(key)) {
      extras[key] = value;
    }
  }
  const assigned = await assigneesFor(assignments);
  await run(`
    UPDATE deals SET
      street=@street, city=@city, state=@state, county=@county, zip=@zip, norm_key=@norm_key,
      sheet_stage=@sheet_stage, section=@section, section_mode=@section_mode, deal_type=@deal_type,
      exit_strategy=@exit_strategy, lead_created=@lead_created, date_uc=@date_uc, contract_exp=@contract_exp,
      lead_source=@lead_source, lead_qualifier=@lead_qualifier, hbs_name=@hbs_name, acq_user_id=@acq_user_id,
      purchase_price=@purchase_price, tc_name=@tc_name, tc_user_id=@tc_user_id, dispo_code=@dispo_code,
      dispo_user_id=@dispo_user_id, sale_contract_date=@sale_contract_date, sale_contract_exp=@sale_contract_exp,
      list_price=@list_price, date_listed=@date_listed, date_of_access=@date_of_access, access_details=@access_details,
      offers_count=@offers_count, highest_offer=@highest_offer, walkthroughs=@walkthroughs, buyer_feedback=@buyer_feedback,
      dispo_notes=@dispo_notes, action_steps=@action_steps, sold_price=@sold_price, all_in_cost=@all_in_cost,
      payoff=@payoff, cash_at_closing=@cash_at_closing, date_buy_closing_set=@date_buy_closing_set,
      date_bought=@date_bought, date_sold=@date_sold, date_released=@date_released,
      commission_sheet_link=@commission_sheet_link, date_npc=@date_npc, date_rehab_start=@date_rehab_start,
      referral_name=@referral_name, arv_link=@arv_link, photos_link=@photos_link, acq_intro_email=@acq_intro_email,
      mr_status=@mr_status, mr_reason=@mr_reason, fror_status=@fror_status, has_tenant=@has_tenant,
      tenant_paying=@tenant_paying, closing_rescheduled=@closing_rescheduled, extras=@extras, updated_at=@updated_at
    WHERE id=@id
  `, {
    street: assignments.street,
    city: assignments.city,
    state: assignments.state,
    county: assignments.county,
    zip: assignments.zip,
    norm_key: normKey(assignments.street, assignments.zip),
    sheet_stage: assignments.sheet_stage,
    section: assignments.section,
    section_mode: sectionMode,
    deal_type: assignments.deal_type,
    exit_strategy: assignments.exit_strategy,
    lead_created: assignments.lead_created,
    date_uc: assignments.date_uc,
    contract_exp: assignments.contract_exp,
    lead_source: assignments.lead_source,
    lead_qualifier: assignments.lead_qualifier,
    hbs_name: assignments.hbs_name,
    acq_user_id: assigned.acqUserId,
    purchase_price: assignments.purchase_price,
    tc_name: assignments.tc_name,
    tc_user_id: assigned.tcUserId,
    dispo_code: assignments.dispo_code,
    dispo_user_id: assigned.dispoUserId,
    sale_contract_date: assignments.sale_contract_date,
    sale_contract_exp: assignments.sale_contract_exp,
    list_price: assignments.list_price,
    date_listed: assignments.date_listed,
    date_of_access: assignments.date_of_access,
    access_details: assignments.access_details,
    offers_count: assignments.offers_count,
    highest_offer: assignments.highest_offer,
    walkthroughs: assignments.walkthroughs,
    buyer_feedback: assignments.buyer_feedback,
    dispo_notes: assignments.dispo_notes,
    action_steps: assignments.action_steps,
    sold_price: assignments.sold_price,
    all_in_cost: assignments.all_in_cost,
    payoff: assignments.payoff,
    cash_at_closing: assignments.cash_at_closing,
    date_buy_closing_set: assignments.date_buy_closing_set,
    date_bought: assignments.date_bought,
    date_sold: assignments.date_sold,
    date_released: assignments.date_released,
    commission_sheet_link: assignments.commission_sheet_link,
    date_npc: assignments.date_npc,
    date_rehab_start: assignments.date_rehab_start,
    referral_name: assignments.referral_name,
    arv_link: assignments.arv_link,
    photos_link: assignments.photos_link,
    acq_intro_email: assignments.acq_intro_email,
    mr_status: assignments.mr_status,
    mr_reason: assignments.mr_reason,
    fror_status: assignments.fror_status,
    has_tenant: assignments.has_tenant,
    tenant_paying: assignments.tenant_paying,
    closing_rescheduled: assignments.closing_rescheduled,
    extras: JSON.stringify(extras),
    updated_at: nowIso(),
    id: dealId,
  });
  const fresh = await loadDeal(dealId);
  await run("UPDATE tasks SET assignee_id = ? WHERE deal_id = ? AND stage = 'acq' AND status = 'open'", [fresh.acq_user_id, dealId]);
  await run("UPDATE tasks SET assignee_id = ? WHERE deal_id = ? AND stage = 'tc' AND status = 'open'", [fresh.tc_user_id, dealId]);
  await run("UPDATE tasks SET assignee_id = ? WHERE deal_id = ? AND stage = 'dispo' AND status = 'open'", [fresh.dispo_user_id, dealId]);
  await logActivity(dealId, actor?.id, "profile", `${actor?.name || "LTD"} updated the deal profile.`);
  await recompute(dealId, actor);
  return await presentDeal(dealId);
}

function calendarUnavailableError() {
  return httpError(503, CALENDAR_UNAVAILABLE, {
    payload: { ok: false, error: "calendar_unavailable", message: CALENDAR_UNAVAILABLE },
  });
}

function slotUnavailableError(message = SLOT_UNAVAILABLE) {
  return httpError(409, message, {
    payload: { error: "slot_unavailable", message },
  });
}

function openHouseCalendarUnavailableError() {
  return httpError(503, OPEN_HOUSE_CALENDAR_UNAVAILABLE, {
    payload: { ok: false, error: "calendar_unavailable", message: OPEN_HOUSE_CALENDAR_UNAVAILABLE },
  });
}

function openHouseConflictError(error, message) {
  return httpError(409, message, {
    payload: { error, message },
  });
}

export async function openHouseDbBookings(excludeDealId = 0) {
  const rows = await many(
    "SELECT id, open_house_slot_start_iso, open_house_canceled_at, open_house_calendar_event_id FROM deals WHERE open_house_slot_start_iso IS NOT NULL AND open_house_slot_start_iso <> ''",
  );
  const counts = {};
  const slots = [];
  for (const row of rows) {
    if (excludeDealId && Number(row.id) === Number(excludeDealId)) continue;
    if (row.open_house_canceled_at && !row.open_house_calendar_event_id) continue;
    const startIso = parseOpenHouseSlot(row.open_house_slot_start_iso) || String(row.open_house_slot_start_iso || "");
    const date = etDateFromIso(startIso);
    if (!date || !startIso) continue;
    counts[date] = (counts[date] || 0) + 1;
    slots.push(startIso);
  }
  return { counts, slots };
}

async function clearOpenHouseSchedule(deal, gateState) {
  if (deal.open_house_calendar_event_id) {
    await cancelOpenHouseSlot(deal.open_house_calendar_event_id);
  }
  await run(
    "UPDATE deals SET open_house_calendar_event_id = NULL, open_house_slot_start_iso = NULL, open_house_cancel_token = NULL, updated_at = ? WHERE id = ?",
    [nowIso(), deal.id],
  );
  gateState.openHouseSlotStartIso = "";
  gateState.datetime = "";
  gateState.calendly = "";
  if (gateState.answer === "yes" || gateState.answer === "clear") gateState.answer = "";
  delete gateState.clear;
  return gateState;
}

async function applyOpenHouseSchedule(deal, previous, gateState, incoming = {}) {
  const markingUnavailable = incoming.sellerUnavailable === "yes" || incoming.sellerUnavailable === true;
  if (markingUnavailable) {
    const cleared = await clearOpenHouseSchedule(deal, gateState);
    cleared.sellerUnavailable = "yes";
    cleared.asked = "";
    return cleared;
  }
  if (unmarkingSellerUnavailable(incoming)) {
    gateState.sellerUnavailable = "";
    gateState.asked = "";
    gateState.datetime = "";
    gateState.openHouseSlotStartIso = "";
    if (gateState.answer === "yes" || gateState.answer === "clear") gateState.answer = "";
    return gateState;
  }
  const clearing = gateState.clear === true || incoming.clear === true;
  if (clearing) {
    const cleared = await clearOpenHouseSchedule(deal, gateState);
    cleared.sellerUnavailable = "";
    cleared.asked = "";
    return cleared;
  }
  if (incoming.asked === "yes" || incoming.asked === "no") {
    gateState.asked = incoming.asked;
    gateState.sellerUnavailable = "";
    return gateState;
  }
  const startIso = parseOpenHouseSlot(
    incoming.openHouseSlotStartIso
    || incoming.open_house_slot_start_iso
    || gateState.openHouseSlotStartIso
    || (String(incoming.datetime || "").trim() ? incoming.datetime : ""),
  );
  if (!startIso) return gateState;
  const bookedIso = deal.open_house_slot_start_iso || previous.openHouseSlotStartIso || previous.open_house_slot_start_iso || "";
  if (deal.open_house_calendar_event_id && sameSlot(bookedIso, startIso)) {
    gateState.datetime = formatLocalDatetime(startIso);
    gateState.openHouseSlotStartIso = startIso;
    gateState.sellerUnavailable = "";
    gateState.asked = "";
    gateState.answer = "yes";
    return gateState;
  }
  const bookingDate = etDateFromIso(startIso);
  const otherBookings = await openHouseDbBookings(deal.id);
  if (bookingDate && Number(otherBookings.counts[bookingDate] || 0) >= OPEN_HOUSE_MAX_PER_DAY) {
    throw openHouseConflictError("day_full", DAY_FULL);
  }
  const endIso = new Date(Date.parse(startIso) + 60 * 60 * 1000).toISOString();
  const booked = await bookOpenHouseSlot({
    startIso,
    endIso,
    address: deal.street || "",
    repName: deal.hbs_name || "",
    repEmail: deal.acquisitions_rep_email || "",
    notes: deal.additional_notes || "",
    existingEventId: deal.open_house_calendar_event_id || "",
  });
  if (!booked.ok && booked.error === "slot_unavailable") {
    throw openHouseConflictError("slot_unavailable", booked.message || OPEN_HOUSE_SLOT_UNAVAILABLE);
  }
  if (!booked.ok && booked.error === "day_full") {
    throw openHouseConflictError("day_full", booked.message || DAY_FULL);
  }
  if (!booked.ok && booked.error === "calendar_unavailable") {
    if (!deal.open_house_calendar_event_id && String(incoming.datetime || "").trim() && !incoming.openHouseSlotStartIso) {
      gateState.datetime = formatLocalDatetime(startIso) || String(incoming.datetime).trim();
      gateState.answer = "yes";
      gateState.asked = "";
      gateState.sellerUnavailable = "";
      return gateState;
    }
    throw openHouseCalendarUnavailableError();
  }
  if (!booked.ok || !booked.eventId) throw openHouseCalendarUnavailableError();
  const savedStart = parseOpenHouseSlot(booked.start) || startIso;
  const cancelToken = (!deal.open_house_cancel_token || deal.open_house_canceled_at)
    ? strongOpenHouseCancelToken()
    : deal.open_house_cancel_token;
  await run(
    "UPDATE deals SET open_house_calendar_event_id = ?, open_house_slot_start_iso = ?, open_house_cancel_token = ?, open_house_canceled_at = NULL, open_house_canceled_note = NULL, open_house_canceled_slot_start_iso = NULL, updated_at = ? WHERE id = ?",
    [String(booked.eventId), savedStart, cancelToken, nowIso(), deal.id],
  );
  gateState.datetime = formatLocalDatetime(savedStart);
  gateState.openHouseSlotStartIso = savedStart;
  gateState.answer = "yes";
  gateState.asked = "";
  gateState.sellerUnavailable = "";
  gateState.calendly = "";
  return gateState;
}

async function clearPhotoSchedule(deal, gateState) {
  if (deal.photo_calendar_event_id) {
    await cancelNathanSlot(deal.photo_calendar_event_id);
  }
  await run(
    "UPDATE deals SET photo_calendar_event_id = NULL, photo_slot_start_iso = NULL, updated_at = ? WHERE id = ?",
    [nowIso(), deal.id],
  );
  gateState.photoSlotStartIso = "";
  gateState.datetime = "";
  if (gateState.answer === "yes" || gateState.answer === "clear") gateState.answer = "";
  delete gateState.clear;
  return gateState;
}

async function applyPhotoSchedule(deal, previous, gateState, incoming = {}) {
  const markingUnavailable = incoming.sellerUnavailable === "yes" || incoming.sellerUnavailable === true;
  if (markingUnavailable) {
    const cleared = await clearPhotoSchedule(deal, gateState);
    cleared.sellerUnavailable = "yes";
    cleared.asked = "";
    return cleared;
  }
  if (unmarkingSellerUnavailable(incoming)) {
    gateState.sellerUnavailable = "";
    gateState.asked = "";
    gateState.datetime = "";
    gateState.photoSlotStartIso = "";
    if (gateState.answer === "yes" || gateState.answer === "clear") gateState.answer = "";
    return gateState;
  }
  const clearing = gateState.clear === true || gateState.answer === "no" || gateState.answer === "clear";
  if (clearing) {
    const cleared = await clearPhotoSchedule(deal, gateState);
    cleared.sellerUnavailable = "";
    return cleared;
  }
  const startIso = parsePhotoSlot(gateState.photoSlotStartIso || gateState.photo_slot_start_iso || (gateState.answer === "yes" ? gateState.datetime : ""));
  if (!startIso) return gateState;
  const bookedIso = deal.photo_slot_start_iso || previous.photoSlotStartIso || previous.photo_slot_start_iso || "";
  if (deal.photo_calendar_event_id && sameSlot(bookedIso, startIso)) {
    gateState.datetime = formatLocalDatetime(startIso);
    gateState.photoSlotStartIso = startIso;
    gateState.sellerUnavailable = "";
    return gateState;
  }
  const endIso = new Date(Date.parse(startIso) + 60 * 60 * 1000).toISOString();
  const booked = await bookNathanSlot({
    startIso,
    endIso,
    address: deal.street || "",
    repName: deal.hbs_name || "",
    repEmail: deal.acquisitions_rep_email || "",
    notes: deal.additional_notes || "",
    existingEventId: deal.photo_calendar_event_id || "",
  });
  if (!booked.ok && booked.error === "slot_unavailable") throw slotUnavailableError(booked.message);
  if (!booked.ok || !booked.eventId) throw calendarUnavailableError();
  const savedStart = parsePhotoSlot(booked.start) || startIso;
  await run(
    "UPDATE deals SET photo_calendar_event_id = ?, photo_slot_start_iso = ?, updated_at = ? WHERE id = ?",
    [String(booked.eventId), savedStart, nowIso(), deal.id],
  );
  gateState.datetime = formatLocalDatetime(savedStart);
  gateState.photoSlotStartIso = savedStart;
  gateState.answer = "yes";
  gateState.sellerUnavailable = "";
  return gateState;
}

export async function submitTask(dealId, taskId, actor, values, uploads) {
  let deal = await loadDeal(dealId);
  let tasks = annotate(await loadTasks(dealId), deal);
  const task = tasks.find((item) => item.id === Number(taskId));
  if (!task || !task.applies) throw httpError(404, "Task not found on this deal.");
  if (task.waived) throw httpError(409, "This step is waived because the file is in fallout.");
  if (isLocked(task, tasks)) throw httpError(409, lockReason(task, tasks) || "This step is still locked.");
  const filed = [];
  for (const upload of uploads || []) {
    const docType = task.config?.file?.docType || task.doc_type || "Document";
    const category = task.config?.file?.category || task.category || "contract";
    const saved = await saveBufferFile({
      deal, task, actor, buffer: upload.buffer, originalName: upload.originalname, docType, category, mime: upload.mimetype,
    });
    filed.push(saved.display_name);
  }
  let gateState = { ...parseJson(task.gate_json, {}), ...values };
  if (values.checks && typeof values.checks === "object") gateState.checks = values.checks;
  if (task.template_key === "acq.arv" && Object.prototype.hasOwnProperty.call(values || {}, "underwritten")) {
    await saveArvUnderwritten(dealId, values.underwritten);
    deal = await loadDeal(dealId);
    gateState.underwritten = arvUnderwrittenAnswer(deal);
  }
  if (task.template_key === "acq.photos") {
    gateState = await applyPhotoSchedule(deal, parseJson(task.gate_json, {}), gateState, values);
    deal = await loadDeal(dealId);
  }
  if (task.template_key === "acq.openhouse") {
    gateState = await applyOpenHouseSchedule(deal, parseJson(task.gate_json, {}), gateState, values);
    deal = await loadDeal(dealId);
    delete gateState.clear;
    if (String(gateState.datetime || "").trim()) gateState.answer = "yes";
  }
  await run("UPDATE tasks SET gate_json = ? WHERE id = ?", [JSON.stringify(gateState), task.id]);
  deal = await loadDeal(dealId);
  const freshTask = { ...task, gate_json: JSON.stringify(gateState) };
  const evaluation = evaluateTask(freshTask, await loadFiles(dealId), deal);
  if (!evaluation.satisfied) {
    if ((task.template_key === "acq.arv" || task.template_key === "acq.photos" || task.template_key === "acq.openhouse") && isDone(freshTask)) {
      await run("UPDATE tasks SET status = 'open', completed_by = NULL, completed_at = NULL WHERE id = ?", [freshTask.id]);
    }
    await recompute(dealId, actor);
    return { ok: false, missing: evaluation.missing, filed, deal: await presentDeal(dealId) };
  }
  await markComplete(freshTask, gateState, actor, null);
  if (task.template_key === "dispo.access") {
    const tenant = gateState.method === "Tenant occupied" ? 1 : deal.has_tenant;
    await run("UPDATE deals SET access_details = ?, date_of_access = COALESCE(NULLIF(date_of_access, ''), ?), has_tenant = ? WHERE id = ?", [`${gateState.method || ""}${gateState.details ? ` — ${gateState.details}` : ""}`, todayISO(), tenant, dealId]);
  }
  if (task.template_key === "dispo.marketing" && gateState.date) {
    await run("UPDATE deals SET date_listed = COALESCE(NULLIF(date_listed, ''), ?) WHERE id = ?", [gateState.date, dealId]);
  }
  if (task.template_key === "fallout.mr") {
    await run("UPDATE deals SET mr_status = ?, mr_reason = ?, section = 'releases', section_mode = 'manual' WHERE id = ?", [gateState.status || deal.mr_status, gateState.reason || deal.mr_reason, dealId]);
  }
  if (task.template_key === "fallout.fror") {
    await run("UPDATE deals SET fror_status = ?, section = 'fror', section_mode = 'manual' WHERE id = ?", [gateState.status || "", dealId]);
  }
  const fileNote = filed.length ? ` Filed ${filed.join(", ")}.` : "";
  await logActivity(dealId, actor?.id, "submit", `${actor?.name || "LTD"} submitted ${task.title}.${fileNote}`);
  await recompute(dealId, actor);
  const after = await presentDeal(dealId);
  const next = (after.tasks || []).find((item) => item.ui === "missing" || item.ui === "ready");
  return {
    ok: true,
    filed,
    missingCount: after.missingCount,
    next: next ? { title: next.title, href: next.href, token: next.token } : null,
    deal: after,
  };
}

export async function overrideTask(dealId, taskId, actor, note) {
  if (actor?.role !== "manager") throw httpError(403, "A manager note is required to override a gate.");
  if (!String(note || "").trim()) throw httpError(400, "Add an audit note for the override.");
  const deal = await loadDeal(dealId);
  const tasks = annotate(await loadTasks(dealId), deal);
  const task = tasks.find((item) => item.id === Number(taskId));
  if (!task) throw httpError(404, "Task not found.");
  await run(`
    UPDATE tasks SET status = 'overridden', override_note = ?, completed_by = ?, completed_at = ? WHERE id = ?
  `, [String(note).trim(), actor.id, nowIso(), task.id]);
  await logActivity(dealId, actor.id, "override", `${actor.name} overrode ${task.title}. Note: ${String(note).trim()}`);
  await recompute(dealId, actor);
  return await presentDeal(dealId);
}

export async function addExpense(dealId, input, actor) {
  const label = String(input.label || "").trim();
  if (!label) throw httpError(400, "Name the expense.");
  if (/(earnest|\bemd\b|commission|lender|\bloan\b)/i.test(label)) {
    throw httpError(400, "The expense sheet leaves out earnest money, commissions, and lender loans.");
  }
  const amount = Number(input.amount);
  if (Number.isNaN(amount)) throw httpError(400, "Enter an amount. Refunds are negative.");
  await run(
    "INSERT INTO expenses (deal_id, label, amount_cents, incurred_on, note) VALUES (?, ?, ?, ?, ?)",
  [dealId, label, Math.round(amount * 100), input.date || todayISO(), input.note || ""]);
  await logActivity(dealId, actor?.id, "expense", `${actor?.name || "LTD"} added ${label} (${amount < 0 ? "refund" : "expense"}).`);
  return await presentDeal(dealId);
}

export async function saveUtilities(dealId, rows, actor) {
  await ensureUtilities(dealId);
  const update = `
    UPDATE utilities SET company = ?, call_date = ?, meters = ?, account_no = ?, turn_on = ?, turn_off = ?
    WHERE deal_id = ? AND kind = ?
  `;
  for (const row of rows || []) {
    await run(update, [row.company || "", row.callDate || "", row.meters || "", row.accountNo || "", row.turnOn || "", row.turnOff || "", dealId, row.kind]);
  }
  await logActivity(dealId, actor?.id, "utilities", `${actor?.name || "LTD"} updated utilities.`);
  return await presentDeal(dealId);
}

export async function addContact(dealId, input) {
  await run("INSERT INTO contacts (deal_id, role, name, email, phone, note) VALUES (?, ?, ?, ?, ?, ?)", [dealId, input.role || "Contact", input.name || "", input.email || "", input.phone || "", input.note || ""]);
  return await presentDeal(dealId);
}

export async function myTasks(actor) {
  const deals = await many("SELECT id, hbs_name, acq_user_id, acquisitions_rep_email FROM deals");
  const mine = [];
  const team = [];
  for (const deal of deals) {
    if (!canAccessDeal(actor, deal)) continue;
    const full = await presentDeal(deal.id);
    for (const task of full.tasks) {
      if (!(task.ui === "missing" || task.ui === "ready")) continue;
      const row = {
        dealId: full.id,
        street: full.profile.street,
        city: full.profile.city,
        zip: full.profile.zip,
        section: full.sectionLabel,
        task: task.title,
        href: task.href,
        token: task.token,
        assignee: task.assigneeName,
        severity: task.missing.some((item) => item.severity === "red") ? "red" : "amber",
        overdue: full.overdue,
        stuck: full.stuck,
      };
      team.push(row);
      if (task.assigneeId === actor.id) mine.push(row);
    }
  }
  return { mine, team };
}

export async function taskByToken(token) {
  const row = await one("SELECT * FROM tasks WHERE token = ?", [token]);
  if (!row) throw httpError(404, "This task link is not on a deal.");
  const deal = await presentDeal(row.deal_id);
  const task = deal.tasks.find((item) => item.token === token);
  return {
    deal: {
      id: deal.id,
      street: deal.profile.street,
      city: deal.profile.city,
      state: deal.profile.state,
      zip: deal.profile.zip,
      exitStrategy: deal.profile.exitStrategy,
      percent: deal.percent,
      missingCount: deal.missingCount,
      nextAction: deal.nextAction,
    },
    task,
  };
}

export async function inboxCsv() {
  const deals = await many("SELECT * FROM deals ORDER BY id", []);
  const lines = [[
    "#", "Address", "Stage", "County", "City", "State", "Zip", "Lead created date", "Date UC to Buy",
    "Contract Exp. Date", "Lead Source", "Lead Qualifier", "Home Buying Specialist", "TC", "Dispo rep",
    "Exit Strategy / How Sold", "Purchase Price",
  ]];
  deals.forEach((deal, index) => {
    lines.push([
      index + 1, deal.street, deal.sheet_stage || "", deal.county || "", deal.city || "", deal.state || "",
      deal.zip || "", deal.lead_created || "", deal.date_uc || "", deal.contract_exp || "", deal.lead_source || "",
      deal.lead_qualifier || "", deal.hbs_name || "", deal.tc_name || "", deal.dispo_code || "",
      deal.exit_strategy || "", deal.purchase_price ?? "",
    ]);
  });
  return lines.map((row) => row.map(csvCell).join(",")).join("\n");
}

function csvCell(value) {
  const text = String(value ?? "");
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export async function externalWritesEnabled() {
  const row = await one("SELECT value FROM settings WHERE key = 'external_writes'", []);
  return row?.value === "1";
}

export async function setExternalWrites(enabled) {
  await run(`
    INSERT INTO settings (key, value) VALUES ('external_writes', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `, [enabled ? "1" : "0"]);
}

export async function assertNoLiveWrite() {
  if (!await externalWritesEnabled()) {
    throw httpError(403, "Live Google Sheet and Drive writes are off. Dakota turns this on after review. Nothing was sent.");
  }
  throw httpError(409, "The write connector is not configured. Nothing was sent to Google.");
}

export async function settingsView() {
  return {
    externalWrites: await externalWritesEnabled(),
    driveParentId: "1hlPEd0k5ZYbSzb0XFAwOufqLJ5JTKPkU",
    driveParentName: "Property Folders",
    inboxTab: "New Contracts Inbox",
  };
}

const ACQ_KEYS = ["acq.arv", "acq.photos", "acq.openhouse"];

export function strongRepToken() {
  return crypto.randomBytes(24).toString("base64url");
}

export function strongOpenHouseCancelToken() {
  return crypto.randomBytes(32).toString("base64url");
}

export function isOpenHouseCancelToken(value) {
  return /^[A-Za-z0-9_-]{32,128}$/.test(String(value || ""));
}

export async function upgradeRepTokens() {
  const rows = await many("SELECT id, rep_token FROM deals");
  for (const row of rows) {
    if (row.rep_token && String(row.rep_token).length >= 32) continue;
    await run("UPDATE deals SET rep_token = ? WHERE id = ?", [strongRepToken(), row.id]);
  }
}

export async function ensureRepToken(deal) {
  if (deal.rep_token && String(deal.rep_token).length >= 32) return deal.rep_token;
  const token = strongRepToken();
  await run("UPDATE deals SET rep_token = ? WHERE id = ?", [token, deal.id]);
  return token;
}

export async function acqView(dealId, scopeToken = "") {
  const deal = await loadDeal(dealId);
  const repToken = await ensureRepToken(deal);
  const token = String(scopeToken || "");
  const fileUrl = (id) => (token ? `/api/checklist/${encodeURIComponent(token)}/files/${id}` : `/api/files/${id}`);
  const tasks = annotate((await loadTasks(dealId)).filter((task) => ACQ_KEYS.includes(task.template_key)), deal);
  const files = await loadFiles(dealId);
  const steps = ACQ_KEYS.map((key) => {
    const task = tasks.find((item) => item.template_key === key);
    if (!task) return null;
    const values = parseJson(task.gate_json, {});
    const file = [...files].reverse().find((item) => !item.placeholder && (item.task_id === task.id || (key === "acq.arv" && item.doc_type === "ARV")));
    const link = key === "acq.arv" ? readHttpUrl(deal.arv_sheet_url) : key === "acq.photos" ? readHttpUrl(deal.photos_url) : "";
    return {
      id: task.id,
      key,
      title: task.title,
      instructions: task.instructions,
      done: key === "acq.arv" ? arvStepSatisfied(deal) : key === "acq.photos" ? (photosStepSatisfied(task, deal) || isDone(task)) : key === "acq.openhouse" ? (openHouseStepSatisfied(task) || isDone(task)) : isDone(task),
      values: {
        answer: values.answer || "",
        datetime: values.datetime || "",
        asked: values.asked || "",
        sellerUnavailable: values.sellerUnavailable || "",
        underwritten: key === "acq.arv" ? arvUnderwrittenAnswer(deal) : "",
        photoSlotStartIso: key === "acq.photos" ? (deal.photo_slot_start_iso || values.photoSlotStartIso || "") : "",
        openHouseSlotStartIso: key === "acq.openhouse" ? (deal.open_house_slot_start_iso || values.openHouseSlotStartIso || "") : "",
      },
      file: file ? { id: file.public_id, name: file.display_name, url: fileUrl(file.public_id) } : null,
      url: key === "acq.arv" ? readHttpUrl(deal.arv_sheet_url) : key === "acq.photos" ? readHttpUrl(deal.photos_url) : "",
    };
  }).filter(Boolean);
  const complete = steps.filter((step) => step.done).length;
  const extras = parseJson(deal.extras, {});
  const sent = extras.sentToTc === true;
  const sentAt = sent ? (extras.sentAt || deal.updated_at || "") : "";
  const signed = [...files].reverse().find((item) => !item.placeholder && item.doc_type === "Signed Contract");
  return {
    id: deal.id,
    address: deal.street,
    rep: deal.hbs_name || "",
    repEmail: deal.acquisitions_rep_email || "",
    repSource: deal.rep_source || "",
    price: deal.purchase_price,
    date: deal.signed_date || deal.date_uc || "",
    seller: deal.seller_name || "",
    sellerEmail: deal.seller_email || "",
    buyer: deal.buyer_entity || "",
    earnestMoney: deal.earnest_money,
    closing: deal.closing_timeline || "",
    dueDiligence: deal.due_diligence_period || "",
    offerValidUntil: deal.offer_valid_until || "",
    contractType: deal.contract_type || "",
    occupancy: deal.occupancy || "",
    additionalTerms: deal.additional_terms || "",
    additionalNotes: deal.additional_notes || "",
    envelopeId: deal.docusign_envelope_id || "",
    signedContract: signed?.public_id ? { id: signed.public_id, name: signed.display_name, url: fileUrl(signed.public_id) } : null,
    arvSheetUrl: readHttpUrl(deal.arv_sheet_url),
    arvUnderwritten: arvUnderwrittenAnswer(deal),
    arvUnderwriteEmailSentAt: deal.arv_underwrite_email_sent_at || "",
    arvUnderwriteEmailError: deal.arv_underwrite_email_error || "",
    photosUrl: readHttpUrl(deal.photos_url),
    photoCalendarEventId: deal.photo_calendar_event_id || "",
    photoSlotStartIso: deal.photo_slot_start_iso || "",
    photoSlotLabel: formatPhotoBadge(deal.photo_slot_start_iso) || formatPhotoBadge(parsePhotoSlot(steps.find((step) => step.key === "acq.photos")?.values?.datetime)),
    openHouseCalendarEventId: deal.open_house_calendar_event_id || "",
    openHouseSlotStartIso: deal.open_house_slot_start_iso || "",
    openHouseSlotLabel: formatOpenHouseBadge(deal.open_house_slot_start_iso) || formatOpenHouseBadge(parseOpenHouseSlot(steps.find((step) => step.key === "acq.openhouse")?.values?.datetime)),
    openHouseCanceledAt: deal.open_house_canceled_at || "",
    openHouseCanceledNote: deal.open_house_canceled_note || "",
    openHouseCanceledSlotStartIso: deal.open_house_canceled_slot_start_iso || "",
    openHouseCanceledSlotLabel: formatOpenHouseBadge(deal.open_house_canceled_slot_start_iso) || "",
    complete,
    total: steps.length || 3,
    ready: complete === 3 && !sent,
    sent,
    sentAt,
    tcCategory: sent ? resolveTcCategory(deal, steps) : "",
    resimpliLeadId: deal.resimpli_lead_id || "",
    resimpliUrl: readHttpUrl(deal.resimpli_url),
    resimpliSyncStatus: deal.resimpli_sync_status || "",
    resimpliSyncedAt: deal.resimpli_synced_at || "",
    resimpliSyncError: deal.resimpli_sync_error || "",
    repToken,
    steps,
  };
}

export async function saveDealLinks(dealId, input, actor) {
  await loadDeal(dealId);
  const hasArv = Object.prototype.hasOwnProperty.call(input || {}, "arvSheetUrl") || Object.prototype.hasOwnProperty.call(input || {}, "arv_sheet_url");
  const hasPhotos = Object.prototype.hasOwnProperty.call(input || {}, "photosUrl") || Object.prototype.hasOwnProperty.call(input || {}, "photos_url");
  if (!hasArv && !hasPhotos) throw httpError(400, "Paste a link to save.");
  let arvAddressWarningText = "";
  if (hasArv) {
    const url = requireHttpUrl(input.arvSheetUrl ?? input.arv_sheet_url, "The ARV sheet link");
    if (url) {
      const { assertPubliclyShared, inspectArvAddress, arvAddressWarning } = await import("./public-link.js");
      await assertPubliclyShared(url);
      const current = await loadDeal(dealId);
      const inspection = await inspectArvAddress(url, current.street || "");
      if (inspection.readable && !inspection.matched) {
        arvAddressWarningText = arvAddressWarning(inspection.title || inspection.detectedTitle);
      }
    }
    await run("UPDATE deals SET arv_sheet_url = ?, updated_at = ? WHERE id = ?", [url || null, nowIso(), dealId]);
  }
  if (hasPhotos) {
    const url = requireHttpUrl(input.photosUrl ?? input.photos_url, "The photos link");
    await run("UPDATE deals SET photos_url = ?, updated_at = ? WHERE id = ?", [url || null, nowIso(), dealId]);
  }
  const deal = await loadDeal(dealId);
  const tasks = annotate(await loadTasks(dealId), deal);
  if (hasArv) {
    const arv = tasks.find((task) => task.template_key === "acq.arv");
    if (arv) {
      const evaluation = evaluateTask(arv, await loadFiles(dealId), deal);
      if (evaluation.satisfied) {
        if (!isDone(arv)) await markComplete(arv, parseJson(arv.gate_json, {}), actor, null);
      } else if (arv.status === "complete") {
        await run("UPDATE tasks SET status = 'open', completed_by = NULL, completed_at = NULL WHERE id = ?", [arv.id]);
      }
    }
  }
  if (hasPhotos) {
    const photos = tasks.find((task) => task.template_key === "acq.photos");
    if (photos) {
      const evaluation = evaluateTask(photos, await loadFiles(dealId), deal);
      if (evaluation.satisfied) {
        if (!isDone(photos)) await markComplete(photos, parseJson(photos.gate_json, {}), actor, null);
      } else if (photos.status === "complete") {
        await run("UPDATE tasks SET status = 'open', completed_by = NULL, completed_at = NULL WHERE id = ?", [photos.id]);
      }
    }
  }
  await maybeSendArvUnderwriteEmail(dealId);
  await recompute(dealId, actor);
  const view = await acqView(dealId);
  if (hasArv) view.arvAddressWarning = arvAddressWarningText;
  return view;
}

function normalizeArvUnderwritten(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (text === "yes" || text === "no") return text;
  return "";
}

export async function saveArvUnderwritten(dealId, value) {
  await loadDeal(dealId);
  const answer = normalizeArvUnderwritten(value);
  await run(
    "UPDATE deals SET arv_underwritten = ?, updated_at = ? WHERE id = ?",
    [answer || null, nowIso(), dealId],
  );
  const task = await one("SELECT id, gate_json, status FROM tasks WHERE deal_id = ? AND template_key = 'acq.arv'", [dealId]);
  if (task) {
    const gate = parseJson(task.gate_json, {});
    gate.underwritten = answer;
    await run("UPDATE tasks SET gate_json = ? WHERE id = ?", [JSON.stringify(gate), task.id]);
  }
  await maybeSendArvUnderwriteEmail(dealId);
  const deal = await loadDeal(dealId);
  const arv = await one("SELECT * FROM tasks WHERE deal_id = ? AND template_key = 'acq.arv'", [dealId]);
  if (arv) {
    const evaluation = evaluateTask(arv, await loadFiles(dealId), deal);
    if (evaluation.satisfied) {
      if (!isDone(arv)) await markComplete(arv, parseJson(arv.gate_json, {}), null, null);
    } else if (arv.status === "complete") {
      await run("UPDATE tasks SET status = 'open', completed_by = NULL, completed_at = NULL WHERE id = ?", [arv.id]);
    }
  }
  await recompute(dealId);
  return acqView(dealId);
}

export async function maybeSendArvUnderwriteEmail(dealId) {
  const deal = await loadDeal(dealId);
  if (arvUnderwrittenAnswer(deal) !== "no") return { sent: false, skipped: true };
  if (deal.arv_underwrite_email_sent_at) return { sent: false, alreadySent: true };
  if (!readHttpUrl(deal.arv_sheet_url)) return { sent: false, waitingForArv: true };
  const { sendArvUnderwriteEmail } = await import("./handoff-email.js");
  const result = await sendArvUnderwriteEmail(dealId);
  if (result?.sent) {
    await run(
      "UPDATE deals SET arv_underwrite_email_sent_at = ?, arv_underwrite_email_error = NULL, updated_at = ? WHERE id = ? AND (arv_underwrite_email_sent_at IS NULL OR arv_underwrite_email_sent_at = '')",
      [nowIso(), nowIso(), dealId],
    );
    return result;
  }
  await run(
    "UPDATE deals SET arv_underwrite_email_error = ?, updated_at = ? WHERE id = ?",
    [String(result?.reason || "Could not email Kane to underwrite. The No answer is saved.").slice(0, 400), nowIso(), dealId],
  );
  return result || { sent: false };
}

export async function saveAdditionalNotes(dealId, notes) {
  await loadDeal(dealId);
  const text = String(notes ?? "").trim();
  if (text.length > 4000) throw httpError(400, "Additional notes must be 4000 characters or fewer.");
  await run("UPDATE deals SET additional_notes = ?, updated_at = ? WHERE id = ?", [text || null, nowIso(), dealId]);
  return acqView(dealId);
}

export function actorRepName(actor) {
  const stored = String(actor?.hbs_name || "").trim();
  if (stored) return stored;
  const email = String(actor?.email || "").trim().toLowerCase();
  const byEmail = Object.entries(HBS_EMAIL).find(([, value]) => String(value).toLowerCase() === email);
  if (byEmail) return byEmail[0];
  const name = String(actor?.name || "").trim();
  if (name) return name;
  return "";
}

export function canAccessDeal(actor, deal) {
  if (!actor || !deal) return false;
  if (actor.role === "manager") return true;
  if (deal.acq_user_id && Number(deal.acq_user_id) === Number(actor.id)) return true;
  const email = String(actor.email || "").trim().toLowerCase();
  if (email && String(deal.acquisitions_rep_email || "").trim().toLowerCase() === email) return true;
  const rep = actorRepName(actor);
  return !!rep && String(deal.hbs_name || "").toLowerCase() === rep.toLowerCase();
}

export async function requireDealAccess(actor, dealId) {
  const deal = await one(
    "SELECT id, hbs_name, acq_user_id, acquisitions_rep_email FROM deals WHERE id = ?",
    [Number(dealId)],
  );
  if (!deal) throw httpError(404, "Deal not found.");
  if (!canAccessDeal(actor, deal)) throw httpError(403, "You can only open deals assigned to you.");
  return deal;
}

export function requireManager(actor) {
  if (actor?.role !== "manager") throw httpError(403, "Only a manager can do that.");
}

export async function acqBoard(actor) {
  const rows = await many("SELECT id, hbs_name, acq_user_id, acquisitions_rep_email FROM deals ORDER BY date_uc DESC, id DESC");
  const deals = [];
  for (const row of rows) {
    if (canAccessDeal(actor, row)) deals.push(await acqView(row.id));
  }
  return deals;
}

export async function dealByRepToken(token) {
  const value = String(token || "");
  if (value.length < 32) throw httpError(404, "This rep link is not on a deal.");
  const deal = await one("SELECT * FROM deals WHERE rep_token = ?", [value]);
  if (!deal) throw httpError(404, "This rep link is not on a deal.");
  return deal;
}

function moneyInt(value) {
  if (value === "" || value === null || value === undefined) return null;
  const number = Number(String(value).replace(/[$,]/g, ""));
  if (Number.isNaN(number)) return null;
  return Math.round(number);
}

function isoDate(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!match) return text;
  return `${match[3]}-${match[1].padStart(2, "0")}-${match[2].padStart(2, "0")}`;
}

export async function setAcqRep(dealId, hbsName) {
  const name = String(hbsName || "").trim();
  if (!name) throw httpError(400, "Choose the acquisitions rep.");
  const known = await listReps();
  if (!known.some((rep) => rep.toLowerCase() === name.toLowerCase())) throw httpError(400, "Choose an active acquisitions rep.");
  const assigned = await assigneesFor({ hbsName: name });
  await rememberRep(name, await emailForRep(name));
  await run(
    "UPDATE deals SET hbs_name = ?, acq_user_id = ?, acquisitions_rep_email = ?, rep_source = 'Manual', updated_at = ? WHERE id = ?",
    [name, assigned.acqUserId, await emailForRep(name), nowIso(), dealId],
  );
  await run("UPDATE tasks SET assignee_id = ? WHERE deal_id = ? AND template_key LIKE 'acq.%' AND status = 'open'", [assigned.acqUserId, dealId]);
  return acqView(dealId);
}

export async function importSignedContract(input, pdf) {
  const envelope = String(input.docusign_envelope_id || input.docusignEnvelopeId || "").trim();
  if (!envelope) throw httpError(400, "DocuSign envelope id is required.");
  const existing = await one("SELECT id FROM deals WHERE lower(docusign_envelope_id) = lower(?)", [envelope]);
  if (existing) {
    const deal = await acqView(existing.id);
    return { deal, rep_link: `/task/${deal.repToken}`, created: false };
  }
  const address = String(input.property_address || input.propertyAddress || "").trim();
  if (!address) throw httpError(400, "Property address is required.");
  const rep = activeRepName(input.acquisitions_rep || input.acquisitionsRep);
  if (!rep) throw httpError(400, "Acquisitions rep is required.");
  const signed = isoDate(input.signed_date || input.signedDate);
  const source = ["AutoDoc", "REsimpli", "Manual"].includes(input.rep_source || input.repSource)
    ? (input.rep_source || input.repSource)
    : "AutoDoc";
  const repEmail = await emailForRep(rep, input.acquisitions_rep_email || input.acquisitionsRepEmail);
  await rememberRep(rep, repEmail);
  const created = await createDeal({
    street: address,
    hbsName: rep,
    purchasePrice: input.purchase_price ?? input.purchasePrice,
    dateUc: signed || todayISO(),
  }, null, null, { allowDuplicateAddress: true, duplicateKey: envelope });
  await run(`
    UPDATE deals SET
      contract_type = ?, acquisitions_rep_email = ?, rep_source = ?, seller_name = ?, seller_email = ?,
      buyer_entity = ?, earnest_money = ?, closing_timeline = ?, due_diligence_period = ?, offer_valid_until = ?,
      signed_date = ?, occupancy = ?, additional_terms = ?, docusign_envelope_id = ?, purchase_price = ?, updated_at = ?
    WHERE id = ?
  `, [
    input.contract_type || input.contractType || "",
    repEmail,
    source,
    input.seller_name || input.sellerName || "",
    input.seller_email || input.sellerEmail || "",
    input.buyer_entity || input.buyerEntity || "",
    moneyInt(input.earnest_money ?? input.earnestMoney),
    input.closing_timeline || input.closingTimeline || "",
    input.due_diligence_period || input.dueDiligencePeriod || "",
    input.offer_valid_until || input.offerValidUntil || "",
    signed,
    input.occupancy || "",
    input.additional_terms || input.additionalTerms || "",
    envelope,
    moneyInt(input.purchase_price ?? input.purchasePrice),
    nowIso(),
    created.id,
  ]);
  if (pdf?.buffer?.length) {
    const deal = await loadDeal(created.id);
    await saveBufferFile({
      deal,
      actor: null,
      buffer: pdf.buffer,
      originalName: pdf.filename || "Signed Contract.pdf",
      docType: "Signed Contract",
      category: "contract",
      mime: "application/pdf",
    });
  }
  return { deal: await acqView(created.id), rep_link: `/task/${created.repToken}`, created: true };
}

export async function importManualContract(input, pdf, actor) {
  const address = String(input.property_address || input.propertyAddress || "").trim();
  if (!address) throw httpError(400, "Property address is required.");
  const requested = String(input.acquisitions_rep || input.acquisitionsRep || input.hbsName || "").trim();
  const roster = await listReps();
  const actorRep = actorRepName(actor);
  let rep = requested;
  if (actor?.role !== "manager") {
    const own = roster.find((name) => name.toLowerCase() === actorRep.toLowerCase()) || actorRep;
    if (!own) throw httpError(403, "You can only upload a contract for deals assigned to you.");
    if (requested && requested.toLowerCase() !== own.toLowerCase()) {
      throw httpError(403, "You can only upload a contract for deals assigned to you.");
    }
    rep = own;
  }
  if (!rep) throw httpError(400, "Choose the acquisitions rep.");
  if (!roster.some((name) => name.toLowerCase() === rep.toLowerCase())) {
    throw httpError(400, "Choose an active acquisitions rep.");
  }
  const signed = isoDate(input.signed_date || input.signedDate) || todayISO();
  const envelope = `MANUAL-${crypto.randomUUID()}`;
  const created = await importSignedContract({
    ...input,
    property_address: address,
    acquisitions_rep: rep,
    signed_date: signed,
    docusign_envelope_id: envelope,
    rep_source: "Manual",
    contract_type: input.contract_type || input.contractType || "Purchase Agreement",
  }, pdf);
  const photos = String(input.photos_link || input.photosLink || input.photosUrl || "").trim();
  if (photos) {
    await saveDealLinks(created.deal.id, { photosUrl: photos }, actor);
    created.deal = await acqView(created.deal.id);
  }
  return created;
}

function publicOpenHouseCancelView(deal) {
  const canceled = !!deal.open_house_canceled_at && !deal.open_house_calendar_event_id;
  const slot = deal.open_house_slot_start_iso || deal.open_house_canceled_slot_start_iso || "";
  return {
    address: deal.street || "",
    when: formatOpenHouseBadge(slot) || formatLocalDatetime(parseOpenHouseSlot(slot) || slot) || "",
    canceled,
    active: !!deal.open_house_calendar_event_id,
  };
}

export async function ensureOpenHouseCancelToken(dealId) {
  const deal = await loadDeal(dealId);
  if (!deal.open_house_calendar_event_id && !deal.open_house_canceled_at) return "";
  if (isOpenHouseCancelToken(deal.open_house_cancel_token)) return deal.open_house_cancel_token;
  const token = strongOpenHouseCancelToken();
  await run("UPDATE deals SET open_house_cancel_token = ? WHERE id = ?", [token, deal.id]);
  return token;
}

export async function openHouseCancelByToken(token) {
  if (!isOpenHouseCancelToken(token)) throw httpError(404, "This cancel link is not valid.");
  const deal = await one("SELECT * FROM deals WHERE open_house_cancel_token = ?", [String(token)]);
  if (!deal) throw httpError(404, "This cancel link is not valid.");
  return { dealId: deal.id, view: publicOpenHouseCancelView(deal) };
}

export async function cancelDealOpenHouse(dealId, { note = "Canceled by Transaction Coordinator" } = {}) {
  const deal = await loadDeal(dealId);
  if (deal.open_house_canceled_at && !deal.open_house_calendar_event_id) {
    return {
      alreadyCanceled: true,
      message: "Already canceled",
      view: publicOpenHouseCancelView(deal),
      deal: await acqView(dealId),
    };
  }
  if (!deal.open_house_calendar_event_id) {
    throw httpError(409, "No Open House is scheduled on Kane's calendar.");
  }
  const eventId = String(deal.open_house_calendar_event_id);
  const slot = deal.open_house_slot_start_iso || "";
  const canceled = await cancelOpenHouseSlot(eventId);
  if (openHouseCalendarConfigured() && !canceled.ok) {
    throw httpError(503, "Could not cancel the Open House on Kane's calendar. Please try again.");
  }
  const at = nowIso();
  const cancelNote = String(note || "Canceled by Transaction Coordinator").trim() || "Canceled by Transaction Coordinator";
  await run(
    `UPDATE deals SET
      open_house_calendar_event_id = NULL,
      open_house_slot_start_iso = NULL,
      open_house_canceled_at = ?,
      open_house_canceled_note = ?,
      open_house_canceled_slot_start_iso = ?,
      updated_at = ?
    WHERE id = ?`,
    [at, cancelNote, slot, at, dealId],
  );
  const task = await one(
    "SELECT id, gate_json FROM tasks WHERE deal_id = ? AND template_key = 'acq.openhouse'",
    [dealId],
  );
  if (task) {
    const gate = parseJson(task.gate_json, {});
    gate.datetime = "";
    gate.openHouseSlotStartIso = "";
    gate.answer = "";
    gate.canceled = "yes";
    gate.canceledAt = at;
    gate.canceledNote = cancelNote;
    await run(
      "UPDATE tasks SET gate_json = ? WHERE id = ?",
      [JSON.stringify(gate), task.id],
    );
  }
  await ensureOpenHouseCancelToken(dealId);
  const fresh = await loadDeal(dealId);
  return {
    alreadyCanceled: false,
    message: "Open House canceled and removed from Kane's calendar",
    view: publicOpenHouseCancelView(fresh),
    deal: await acqView(dealId),
  };
}

export function startingTcCategory(deal, steps = []) {
  const photos = steps.find((step) => step.key === "acq.photos");
  const photosLink = readHttpUrl(deal?.photos_url || deal?.photosUrl);
  const scheduled = !!(
    deal?.photo_slot_start_iso
    || deal?.photoSlotStartIso
    || photos?.values?.photoSlotStartIso
    || String(photos?.values?.datetime || "").trim()
  );
  const unavailable = photos?.values?.sellerUnavailable === "yes" || photos?.values?.sellerUnavailable === true;
  if (scheduled && !photosLink) return "Photos Scheduled";
  if (unavailable && !photosLink) return "Needs photos";
  return "New Contracts";
}

export function resolveTcCategory(deal, steps = []) {
  const stored = String(deal?.tc_category || deal?.tcCategory || "").trim();
  if (isTcCategory(stored)) return stored;
  return startingTcCategory(deal, steps);
}

export async function setTcCategory(dealId, category) {
  const current = await acqView(dealId);
  if (!current.sent) throw httpError(409, "Move a deal between categories after it is pushed to TC.");
  const name = String(category ?? "").trim();
  if (!isTcCategory(name)) throw httpError(400, "Choose a Sent to TC Docs category.");
  await run("UPDATE deals SET tc_category = ?, updated_at = ? WHERE id = ?", [name, nowIso(), dealId]);
  return acqView(dealId);
}

export async function markSentToTc(dealId) {
  const current = await acqView(dealId);
  if (current.complete < 3) throw httpError(409, "Finish all 3 acquisitions items first.");
  const deal = await loadDeal(dealId);
  const extras = parseJson(deal.extras, {});
  extras.sentToTc = true;
  extras.sentAt = nowIso();
  const tcCategory = startingTcCategory(deal, current.steps);
  await run(
    "UPDATE deals SET extras = ?, section = 'sent_to_tc', section_mode = 'manual', tc_category = ?, updated_at = ? WHERE id = ?",
    [JSON.stringify(extras), tcCategory, extras.sentAt, dealId],
  );
  const view = await acqView(dealId);
  if (view.openHouseCalendarEventId) await ensureOpenHouseCancelToken(dealId);
  const { sendHandoffEmail } = await import("./handoff-email.js");
  view.emailStatus = await sendHandoffEmail(dealId);
  try {
    const { queueResimpliSync } = await import("./resimpli-sync.js");
    await queueResimpliSync(dealId);
    const synced = await acqView(dealId);
    synced.emailStatus = view.emailStatus;
    return synced;
  } catch (error) {
    console.error("REsimpli sync could not start", error?.message || "unknown error");
    return view;
  }
}

export async function undoSentToTc(dealId) {
  const deal = await loadDeal(dealId);
  const extras = parseJson(deal.extras, {});
  extras.sentToTc = false;
  extras.sentAt = "";
  await run("UPDATE deals SET extras = ?, section = 'new_contracts', section_mode = 'auto', updated_at = ? WHERE id = ?", [JSON.stringify(extras), nowIso(), dealId]);
  return acqView(dealId);
}

export { STAGES, money, logActivity };
