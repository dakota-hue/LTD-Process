import { many, one, run } from "./db.js";
import { ensureListedReps, ensureTemplate, retireRemovedReps, upgradeRepTokens } from "./logic.js";
import { isDeskManagerEmail } from "./fields.js";
import { calendarConfigured, cancelNathanSlot } from "./nathan-calendar.js";
import { cancelOpenHouseSlot } from "./kane-calendar.js";
import { randomUUID } from "node:crypto";

const SEEDED_ENVELOPE = "02AE7E60-06B3-884D-83F2-CF612F2DFACC";
const CITY_STATE_ZIP = new Set(["fort", "wayne", "in", "indiana", "46815"]);

export async function seed() {
  await ensureTemplate();
  await removeSeededContract();
  await retireRemovedReps();
  await upgradeRepTokens();
  await assignFileIds();
  await ensureDeskManagers();
  await ensureListedReps();
  return false;
}

const DESK_MANAGERS = [
  { email: "kane@selltoltd.com", name: "Kane", tcName: "" },
  { email: "rocelie@selltoltd.com", name: "Rocelie", tcName: "Rocelie" },
];

export async function ensureDeskManagers() {
  for (const manager of DESK_MANAGERS) {
    if (!isDeskManagerEmail(manager.email)) continue;
    const existing = await one("SELECT id, role, name, tc_name FROM users WHERE lower(email) = ?", [manager.email]);
    if (!existing) {
      await run(
        "INSERT INTO users (name, email, role, title, hbs_name, tc_name, dispo_code) VALUES (?, ?, 'manager', 'Manager', '', ?, '')",
        [manager.name, manager.email, manager.tcName],
      );
      continue;
    }
    const nextName = String(existing.name || "").trim() || manager.name;
    const nextTc = String(existing.tc_name || "").trim() || manager.tcName;
    if (existing.role === "manager" && String(existing.tc_name || "").trim() === nextTc && String(existing.name || "").trim()) continue;
    await run(
      "UPDATE users SET role = 'manager', title = 'Manager', name = ?, tc_name = ? WHERE id = ?",
      [nextName, nextTc, existing.id],
    );
  }
}

export function isLiveTestDealStreet(street) {
  const tokens = streetTokens(street);
  if (tokens.length < 2) return false;
  if (tokens[0] === "2210" && tokens[1] === "inwood") {
    return restIsSameProperty(tokens.slice(2), new Set(["dr", "drive"]));
  }
  if (tokens[0] === "123" && tokens[1] === "main") {
    return restIsSameProperty(tokens.slice(2), new Set(["st", "street"]));
  }
  return false;
}

export async function removeLiveTestDeals() {
  const rows = await many(
    "SELECT id, street, photo_calendar_event_id, open_house_calendar_event_id FROM deals",
  );
  const removed = [];
  for (const row of rows) {
    if (!isLiveTestDealStreet(row.street)) continue;
    const calendarsCleared = await cancelTestDealCalendars(row);
    if (!calendarsCleared) {
      console.error(`startup cleanup kept test deal ${row.id} until calendar cancel succeeds`);
      continue;
    }
    await deleteDealRecords(row.id);
    removed.push({ id: row.id, street: row.street });
    console.log(`startup cleanup removed test deal ${row.id}`);
  }
  return removed;
}

function streetTokens(street) {
  return String(street || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function restIsSameProperty(rest, suffixes) {
  const leftover = rest[0] && suffixes.has(rest[0]) ? rest.slice(1) : rest;
  return leftover.every((token) => CITY_STATE_ZIP.has(token) || /^\d{5}$/.test(token));
}

async function cancelTestDealCalendars(deal) {
  if (deal.photo_calendar_event_id) {
    const canceled = await cancelNathanSlot(deal.photo_calendar_event_id);
    if (calendarConfigured() && !canceled.ok) return false;
  }
  if (deal.open_house_calendar_event_id) {
    const canceled = await cancelOpenHouseSlot(deal.open_house_calendar_event_id);
    if (calendarConfigured() && !canceled.ok) return false;
  }
  return true;
}

async function deleteDealRecords(dealId) {
  await run("DELETE FROM files WHERE deal_id = ?", [dealId]);
  await run("DELETE FROM tasks WHERE deal_id = ?", [dealId]);
  await run("DELETE FROM activity WHERE deal_id = ?", [dealId]);
  await run("DELETE FROM notifications WHERE deal_id = ?", [dealId]);
  await run("DELETE FROM contacts WHERE deal_id = ?", [dealId]);
  await run("DELETE FROM utilities WHERE deal_id = ?", [dealId]);
  await run("DELETE FROM expenses WHERE deal_id = ?", [dealId]);
  await run("DELETE FROM deals WHERE id = ?", [dealId]);
}

async function removeSeededContract() {
  const rows = await many(
    "SELECT id FROM deals WHERE lower(docusign_envelope_id) = lower(?)",
    [SEEDED_ENVELOPE],
  );
  for (const row of rows) {
    await deleteDealRecords(row.id);
  }
}

async function assignFileIds() {
  const rows = await many("SELECT id FROM files WHERE public_id IS NULL OR public_id = ''");
  for (const row of rows) {
    await run("UPDATE files SET public_id = ? WHERE id = ?", [randomUUID(), row.id]);
  }
}
