const PHOTO_TZ = "America/Indiana/Indianapolis";
const SLOT_MINUTES = 60;
const LEAD_MINUTES = 30;
const DAY_COUNT = 14;
const DAY_START_HOUR = 8;
const LAST_START_HOUR = 17;
const CALENDAR_UNAVAILABLE = "Could not load Nathan's live schedule right now. Please try refreshing.";
const SLOT_UNAVAILABLE = "That time is no longer open on Nathan's schedule. Please pick another open time.";
const FETCH_TIMEOUT_MS = 12000;

export { PHOTO_TZ, CALENDAR_UNAVAILABLE, SLOT_UNAVAILABLE };

function calendarConfig() {
  const url = String(process.env.NATHAN_CALENDAR_BRIDGE_URL || "").trim();
  const secret = String(process.env.NATHAN_CALENDAR_BRIDGE_SECRET || "").trim();
  if (!url || !secret) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  return { url: parsed.toString(), secret };
}

export function calendarConfigured() {
  return !!calendarConfig();
}

function tzParts(instant, timeZone = PHOTO_TZ) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = {};
  for (const part of dtf.formatToParts(instant)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  if (parts.hour === "24") parts.hour = "00";
  return parts;
}

function tzOffsetMs(instant, timeZone = PHOTO_TZ) {
  const parts = tzParts(instant, timeZone);
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - instant.getTime();
}

export function zonedWallTimeToUtc(year, month, day, hour, minute, timeZone = PHOTO_TZ) {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0);
  let instant = new Date(utcGuess - tzOffsetMs(new Date(utcGuess), timeZone));
  instant = new Date(utcGuess - tzOffsetMs(instant, timeZone));
  return instant;
}

export function etDateString(instant = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: PHOTO_TZ }).format(instant);
}

function addEtDays(dateStr, days) {
  const [year, month, day] = dateStr.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day + days, 12, 0, 0));
  return `${utc.getUTCFullYear()}-${String(utc.getUTCMonth() + 1).padStart(2, "0")}-${String(utc.getUTCDate()).padStart(2, "0")}`;
}

export function formatDayLabel(dateStr) {
  const [year, month, day] = dateStr.split("-").map(Number);
  const instant = zonedWallTimeToUtc(year, month, day, 12, 0);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: PHOTO_TZ,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(instant);
}

export function formatTimeLabel(iso) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: PHOTO_TZ,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(iso));
}

export function formatPhotoBadge(iso) {
  if (!iso) return "";
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return "";
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: PHOTO_TZ,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(instant);
  return `${day} at ${formatTimeLabel(iso)} ET`;
}

export function formatLocalDatetime(iso) {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return "";
  const parts = tzParts(instant);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function parsePhotoSlot(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/.test(text) && /Z|[+-]\d{2}:\d{2}$/.test(text)) {
    const instant = new Date(text);
    return Number.isNaN(instant.getTime()) ? "" : instant.toISOString();
  }
  const local = text.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (local) {
    return zonedWallTimeToUtc(Number(local[1]), Number(local[2]), Number(local[3]), Number(local[4]), Number(local[5])).toISOString();
  }
  const instant = new Date(text);
  return Number.isNaN(instant.getTime()) ? "" : instant.toISOString();
}

export function sameSlot(left, right) {
  const a = parsePhotoSlot(left);
  const b = parsePhotoSlot(right);
  return !!a && !!b && a === b;
}

function overlaps(busyStart, busyEnd, slotStart, slotEnd) {
  return busyStart < slotEnd && busyEnd > slotStart;
}

export function candidateSlots(now = new Date(), days = DAY_COUNT) {
  const today = etDateString(now);
  const earliest = now.getTime() + LEAD_MINUTES * 60 * 1000;
  const slots = [];
  for (let offset = 0; offset < days; offset += 1) {
    const date = addEtDays(today, offset);
    const [year, month, day] = date.split("-").map(Number);
    for (let hour = DAY_START_HOUR; hour <= LAST_START_HOUR; hour += 1) {
      for (const minute of [0, 30]) {
        if (hour === LAST_START_HOUR && minute === 30) continue;
        const start = zonedWallTimeToUtc(year, month, day, hour, minute);
        if (start.getTime() < earliest) continue;
        const end = new Date(start.getTime() + SLOT_MINUTES * 60 * 1000);
        slots.push({
          date,
          startIso: start.toISOString(),
          endIso: end.toISOString(),
          label: formatTimeLabel(start.toISOString()),
        });
      }
    }
  }
  return slots;
}

export function openDaysFromBusy(busy, now = new Date(), days = DAY_COUNT) {
  const blocks = (Array.isArray(busy) ? busy : [])
    .map((block) => ({
      start: Date.parse(block?.start),
      end: Date.parse(block?.end),
    }))
    .filter((block) => Number.isFinite(block.start) && Number.isFinite(block.end));
  const grouped = new Map();
  for (const slot of candidateSlots(now, days)) {
    const slotStart = Date.parse(slot.startIso);
    const slotEnd = Date.parse(slot.endIso);
    const taken = blocks.some((block) => overlaps(block.start, block.end, slotStart, slotEnd));
    if (taken) continue;
    if (!grouped.has(slot.date)) grouped.set(slot.date, []);
    grouped.get(slot.date).push({ startIso: slot.startIso, endIso: slot.endIso, label: slot.label });
  }
  return [...grouped.entries()].map(([date, slots]) => ({
    date,
    label: formatDayLabel(date),
    slots,
  }));
}

function busyWindow(now = new Date(), days = DAY_COUNT) {
  const today = etDateString(now);
  const [year, month, day] = today.split("-").map(Number);
  const start = zonedWallTimeToUtc(year, month, day, 0, 0);
  const endDate = addEtDays(today, days);
  const [endYear, endMonth, endDay] = endDate.split("-").map(Number);
  const end = zonedWallTimeToUtc(endYear, endMonth, endDay, 0, 0);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

async function readJson(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function bridgeFetch(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, redirect: "follow", signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchNathanBusy({ startIso, endIso, excludeEventId } = {}) {
  const config = calendarConfig();
  if (!config) {
    const error = new Error(CALENDAR_UNAVAILABLE);
    error.calendar = true;
    throw error;
  }
  const target = new URL(config.url);
  target.searchParams.set("action", "busy");
  target.searchParams.set("start", startIso);
  target.searchParams.set("end", endIso);
  target.searchParams.set("secret", config.secret);
  if (excludeEventId) target.searchParams.set("excludeEventId", String(excludeEventId));
  let response;
  try {
    response = await bridgeFetch(target.toString(), { method: "GET" });
  } catch {
    const error = new Error(CALENDAR_UNAVAILABLE);
    error.calendar = true;
    throw error;
  }
  const body = await readJson(response);
  if (!response.ok || !body || body.ok !== true || !Array.isArray(body.busy)) {
    const error = new Error(CALENDAR_UNAVAILABLE);
    error.calendar = true;
    throw error;
  }
  return body;
}

export async function bookNathanSlot(payload) {
  const config = calendarConfig();
  if (!config) return { ok: false, error: "calendar_unavailable", message: CALENDAR_UNAVAILABLE };
  let response;
  try {
    response = await bridgeFetch(config.url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        secret: config.secret,
        action: "book",
        startIso: payload.startIso,
        endIso: payload.endIso,
        address: payload.address || "",
        repName: payload.repName || "",
        repEmail: payload.repEmail || "",
        notes: payload.notes || "",
        existingEventId: payload.existingEventId || "",
      }),
    });
  } catch {
    return { ok: false, error: "calendar_unavailable", message: CALENDAR_UNAVAILABLE };
  }
  const body = await readJson(response);
  if (body?.ok === false && body.error === "slot_unavailable") {
    return { ok: false, error: "slot_unavailable", message: body.message || SLOT_UNAVAILABLE };
  }
  if (!response.ok || !body || body.ok !== true || !body.eventId) {
    return { ok: false, error: "calendar_unavailable", message: CALENDAR_UNAVAILABLE };
  }
  return body;
}

export async function cancelNathanSlot(eventId) {
  const config = calendarConfig();
  if (!config || !eventId) return { ok: false, canceled: false };
  try {
    const response = await bridgeFetch(config.url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ secret: config.secret, action: "cancel", eventId }),
    });
    const body = await readJson(response);
    return { ok: body?.ok === true, canceled: !!body?.canceled };
  } catch {
    return { ok: false, canceled: false };
  }
}

export async function nathanAvailability({ excludeEventId, days = DAY_COUNT, now = new Date() } = {}) {
  const window = busyWindow(now, days);
  const busy = await fetchNathanBusy({
    startIso: window.startIso,
    endIso: window.endIso,
    excludeEventId,
  });
  return {
    ok: true,
    timezone: PHOTO_TZ,
    days: openDaysFromBusy(busy.busy, now, days),
  };
}
