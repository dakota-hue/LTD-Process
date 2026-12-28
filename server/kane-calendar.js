import {
  etDateString,
  formatDayLabel,
  formatLocalDatetime,
  formatPhotoBadge,
  formatTimeLabel,
  parsePhotoSlot,
  sameSlot,
  zonedWallTimeToUtc,
} from "./nathan-calendar.js";

const OPEN_HOUSE_TZ = "America/Indiana/Indianapolis";
const SLOT_MINUTES = 60;
const LEAD_MINUTES = 30;
const DAY_COUNT = 30;
const MAX_PER_DAY = 3;
const SLOT_HOURS = [12, 13, 14, 15];
const OPEN_WEEKDAYS = new Set([2, 4]);
const CALENDAR_UNAVAILABLE = "Could not load Kane's live schedule right now. Please try refreshing.";
const SLOT_UNAVAILABLE = "That time is no longer open on Kane's schedule. Please pick another open time.";
const DAY_FULL = "That day already has 3 open houses. Please pick another day.";
const FETCH_TIMEOUT_MS = 12000;

export {
  OPEN_HOUSE_TZ,
  DAY_COUNT,
  MAX_PER_DAY,
  CALENDAR_UNAVAILABLE,
  SLOT_UNAVAILABLE,
  DAY_FULL,
  formatLocalDatetime,
  parsePhotoSlot as parseOpenHouseSlot,
  sameSlot,
};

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

function addEtDays(dateStr, days) {
  const [year, month, day] = dateStr.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day + days, 12, 0, 0));
  return `${utc.getUTCFullYear()}-${String(utc.getUTCMonth() + 1).padStart(2, "0")}-${String(utc.getUTCDate()).padStart(2, "0")}`;
}

function dateKey(year, month, day) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function utcWeekday(year, month, day) {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function nthWeekday(year, month, weekday, n) {
  const first = utcWeekday(year, month, 1);
  return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
}

function lastWeekday(year, month, weekday) {
  const lastDate = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const last = utcWeekday(year, month, lastDate);
  return lastDate - ((last - weekday + 7) % 7);
}

function observedDate(year, month, day) {
  const weekday = utcWeekday(year, month, day);
  if (weekday === 6) {
    const prev = new Date(Date.UTC(year, month - 1, day - 1));
    return dateKey(prev.getUTCFullYear(), prev.getUTCMonth() + 1, prev.getUTCDate());
  }
  if (weekday === 0) {
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    return dateKey(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
  }
  return dateKey(year, month, day);
}

function addHoliday(map, date, name) {
  if (!date || map[date]) return;
  map[date] = name;
}

function addFederalHoliday(map, year, month, day, name) {
  const actual = dateKey(year, month, day);
  addHoliday(map, actual, name);
  const observed = observedDate(year, month, day);
  if (observed !== actual) addHoliday(map, observed, `${name} (observed)`);
}

export function holidaysForYear(year) {
  const holidays = {};
  addFederalHoliday(holidays, year, 1, 1, "New Year's Day");
  addHoliday(holidays, dateKey(year, 1, nthWeekday(year, 1, 1, 3)), "MLK Day");
  addHoliday(holidays, dateKey(year, 2, nthWeekday(year, 2, 1, 3)), "Presidents' Day");
  addHoliday(holidays, dateKey(year, 5, lastWeekday(year, 5, 1)), "Memorial Day");
  addFederalHoliday(holidays, year, 6, 19, "Juneteenth");
  addFederalHoliday(holidays, year, 7, 4, "Independence Day");
  addHoliday(holidays, dateKey(year, 9, nthWeekday(year, 9, 1, 1)), "Labor Day");
  addHoliday(holidays, dateKey(year, 10, nthWeekday(year, 10, 1, 2)), "Columbus/Indigenous Peoples' Day");
  addFederalHoliday(holidays, year, 11, 11, "Veterans Day");
  const thanksgiving = nthWeekday(year, 11, 4, 4);
  addHoliday(holidays, dateKey(year, 11, thanksgiving), "Thanksgiving");
  addHoliday(holidays, dateKey(year, 11, thanksgiving + 1), "Day After Thanksgiving");
  addHoliday(holidays, dateKey(year, 12, 24), "Christmas Eve");
  addFederalHoliday(holidays, year, 12, 25, "Christmas Day");
  addHoliday(holidays, dateKey(year, 12, 31), "New Year's Eve");
  const nextNewYearObserved = observedDate(year + 1, 1, 1);
  if (nextNewYearObserved.startsWith(`${year}-`)) {
    addHoliday(holidays, nextNewYearObserved, "New Year's Day (observed)");
  }
  return holidays;
}

export function holidaysForRange(startDate, endDate) {
  const startYear = Number(String(startDate).slice(0, 4));
  const endYear = Number(String(endDate).slice(0, 4));
  const holidays = {};
  for (let year = startYear - 1; year <= endYear + 1; year += 1) {
    Object.assign(holidays, holidaysForYear(year));
  }
  const filtered = {};
  for (const [date, name] of Object.entries(holidays)) {
    if (date >= startDate && date <= endDate) filtered[date] = name;
  }
  return filtered;
}

export function weekdayForDate(dateStr) {
  const [year, month, day] = dateStr.split("-").map(Number);
  return utcWeekday(year, month, day);
}

export function isOpenHouseWeekday(dateStr) {
  return OPEN_WEEKDAYS.has(weekdayForDate(dateStr));
}

export function formatOpenHouseBadge(iso) {
  return formatPhotoBadge(iso);
}

function overlaps(busyStart, busyEnd, slotStart, slotEnd) {
  return busyStart < slotEnd && busyEnd > slotStart;
}

export function candidateOpenHouseSlots(now = new Date(), days = DAY_COUNT) {
  const today = etDateString(now);
  const earliest = now.getTime() + LEAD_MINUTES * 60 * 1000;
  const slots = [];
  for (let offset = 0; offset < days; offset += 1) {
    const date = addEtDays(today, offset);
    if (!isOpenHouseWeekday(date)) continue;
    const [year, month, day] = date.split("-").map(Number);
    for (const hour of SLOT_HOURS) {
      const start = zonedWallTimeToUtc(year, month, day, hour, 0);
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
  return slots;
}

export function bookedCountForDay(date, bridgeBooked = {}, dbBooked = {}) {
  const bridge = Number(bridgeBooked?.[date] || 0);
  const local = Number(dbBooked?.[date] || 0);
  return Math.max(Number.isFinite(bridge) ? bridge : 0, Number.isFinite(local) ? local : 0);
}

export function openHouseDaysFromBusy({
  busy = [],
  bookedPerDay = {},
  dbBookedPerDay = {},
  now = new Date(),
  days = DAY_COUNT,
} = {}) {
  const blocks = (Array.isArray(busy) ? busy : [])
    .map((block) => ({
      start: Date.parse(block?.start),
      end: Date.parse(block?.end),
    }))
    .filter((block) => Number.isFinite(block.start) && Number.isFinite(block.end));
  const today = etDateString(now);
  const endDate = addEtDays(today, days - 1);
  const holidays = holidaysForRange(today, endDate);
  const slotsByDate = new Map();
  for (const slot of candidateOpenHouseSlots(now, days)) {
    const slotStart = Date.parse(slot.startIso);
    const slotEnd = Date.parse(slot.endIso);
    const taken = blocks.some((block) => overlaps(block.start, block.end, slotStart, slotEnd));
    if (taken) continue;
    if (!slotsByDate.has(slot.date)) slotsByDate.set(slot.date, []);
    slotsByDate.get(slot.date).push({ startIso: slot.startIso, endIso: slot.endIso, label: slot.label });
  }
  const result = [];
  for (let offset = 0; offset < days; offset += 1) {
    const date = addEtDays(today, offset);
    const bookedCount = bookedCountForDay(date, bookedPerDay, dbBookedPerDay);
    const remainingForDay = Math.max(0, MAX_PER_DAY - bookedCount);
    const isFull = remainingForDay <= 0;
    const holidayName = holidays[date] || "";
    const openDay = isOpenHouseWeekday(date);
    result.push({
      date,
      label: formatDayLabel(date),
      isHoliday: !!holidayName,
      holidayName,
      bookedCount,
      remainingForDay,
      isFull,
      slots: openDay && !isFull ? (slotsByDate.get(date) || []) : [],
    });
  }
  return { days: result, holidays };
}

function busyWindow(now = new Date(), days = DAY_COUNT) {
  const today = etDateString(now);
  const [year, month, day] = today.split("-").map(Number);
  const start = zonedWallTimeToUtc(year, month, day, 0, 0);
  const endDate = addEtDays(today, days);
  const [endYear, endMonth, endDay] = endDate.split("-").map(Number);
  const end = zonedWallTimeToUtc(endYear, endMonth, endDay, 0, 0);
  return { startIso: start.toISOString(), endIso: end.toISOString(), startDate: today, endDate: addEtDays(today, days - 1) };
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

export async function fetchOpenHouseBusy({ startIso, endIso, excludeEventId } = {}) {
  const config = calendarConfig();
  if (!config) {
    const error = new Error(CALENDAR_UNAVAILABLE);
    error.calendar = true;
    throw error;
  }
  const target = new URL(config.url);
  target.searchParams.set("action", "open_house_busy");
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
  return {
    ...body,
    bookedPerDay: body.bookedPerDay && typeof body.bookedPerDay === "object" ? body.bookedPerDay : {},
    maxPerDay: Number(body.maxPerDay) || MAX_PER_DAY,
  };
}

export async function bookOpenHouseSlot(payload) {
  const config = calendarConfig();
  if (!config) return { ok: false, error: "calendar_unavailable", message: CALENDAR_UNAVAILABLE };
  let response;
  try {
    response = await bridgeFetch(config.url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        secret: config.secret,
        action: "open_house_book",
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
  if (body?.ok === false && (body.error === "slot_unavailable" || body.error === "day_full")) {
    return {
      ok: false,
      error: body.error,
      message: body.message || (body.error === "day_full" ? DAY_FULL : SLOT_UNAVAILABLE),
    };
  }
  if (!response.ok || !body || body.ok !== true || !body.eventId) {
    return { ok: false, error: "calendar_unavailable", message: CALENDAR_UNAVAILABLE };
  }
  return body;
}

export async function cancelOpenHouseSlot(eventId) {
  const config = calendarConfig();
  if (!config || !eventId) return { ok: false, canceled: false };
  try {
    const response = await bridgeFetch(config.url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ secret: config.secret, action: "open_house_cancel", eventId }),
    });
    const body = await readJson(response);
    return { ok: body?.ok === true, canceled: !!body?.canceled };
  } catch {
    return { ok: false, canceled: false };
  }
}

export async function openHouseAvailability({
  excludeEventId,
  dbBookedPerDay = {},
  days = DAY_COUNT,
  now = new Date(),
} = {}) {
  const window = busyWindow(now, days);
  const busy = await fetchOpenHouseBusy({
    startIso: window.startIso,
    endIso: window.endIso,
    excludeEventId,
  });
  const built = openHouseDaysFromBusy({
    busy: busy.busy,
    bookedPerDay: busy.bookedPerDay,
    dbBookedPerDay,
    now,
    days,
  });
  return {
    ok: true,
    timezone: OPEN_HOUSE_TZ,
    maxPerDay: MAX_PER_DAY,
    days: built.days,
    holidays: built.holidays,
  };
}

export function etDateFromIso(iso) {
  const parsed = parsePhotoSlot(iso);
  if (!parsed) return "";
  return etDateString(new Date(parsed));
}
