import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { one, run } from "./db.js";
import { httpError } from "./logic.js";

const COOKIE = "ltd_session";
const WEEK = 14 * 24 * 60 * 60;

export function sameSecret(given, expected) {
  const left = createHash("sha256").update(String(given ?? ""), "utf8").digest();
  const right = createHash("sha256").update(String(expected ?? ""), "utf8").digest();
  return timingSafeEqual(left, right);
}

export async function allowRate(key, limit, windowMs = 10 * 60 * 1000) {
  const now = Date.now();
  const since = now - windowMs;
  await run("DELETE FROM rate_hits WHERE at < ?", [since]);
  const row = await one("SELECT COUNT(*)::int AS n FROM rate_hits WHERE bucket = ? AND at >= ?", [key, since]);
  if (Number(row?.n || 0) >= limit) return false;
  await run("INSERT INTO rate_hits (bucket, at) VALUES (?, ?)", [key, now]);
  return true;
}

function clientKey(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.ip || "anon";
}

export function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  return { salt, hash: scryptSync(String(password), salt, 64).toString("hex") };
}

export function passwordMatches(password, salt, hash) {
  if (!salt || !hash) return false;
  const given = scryptSync(String(password ?? ""), salt, 64);
  const expected = Buffer.from(String(hash), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function passwordAccountCount() {
  const row = await one("SELECT COUNT(*)::int AS n FROM users WHERE password_hash IS NOT NULL AND password_hash <> ''");
  return Number(row?.n || 0);
}

function cleanEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function requirePassword(password) {
  const text = String(password || "");
  if (text.length < 10) throw httpError(400, "Use a password of at least 10 characters.");
  return text;
}

export async function createFirstManager({ name, email, password }) {
  if (await passwordAccountCount()) throw httpError(409, "The manager account is already set up.");
  const clean = cleanEmail(email);
  if (!clean || !clean.includes("@")) throw httpError(400, "Enter an email address.");
  const secret = hashPassword(requirePassword(password));
  const display = String(name || "").trim() || clean;
  const existing = await one("SELECT id FROM users WHERE lower(email) = ?", [clean]);
  if (existing) {
    await run(
      "UPDATE users SET name = ?, role = 'manager', title = 'Manager', password_hash = ?, password_salt = ? WHERE id = ?",
      [display, secret.hash, secret.salt, existing.id],
    );
    return existing.id;
  }
  const info = await run(
    "INSERT INTO users (name, email, role, title, hbs_name, tc_name, dispo_code, password_hash, password_salt) VALUES (?, ?, 'manager', 'Manager', '', '', '', ?, ?)",
    [display, clean, secret.hash, secret.salt],
  );
  return Number(info.lastInsertRowid);
}

export async function addTeamAccount(actor, { name, email, password, role }) {
  if (actor?.role !== "manager") throw httpError(403, "Only a manager can add an account.");
  const clean = cleanEmail(email);
  if (!clean || !clean.includes("@")) throw httpError(400, "Enter an email address.");
  const found = await one("SELECT id FROM users WHERE lower(email) = ?", [clean]);
  if (found) throw httpError(409, "That email already has an account.");
  const secret = hashPassword(requirePassword(password));
  const accountRole = role === "manager" ? "manager" : "team";
  const display = String(name || "").trim() || clean;
  const { HBS, HBS_EMAIL } = await import("./fields.js");
  const emailRep = Object.entries(HBS_EMAIL).find(([, value]) => String(value).toLowerCase() === clean)?.[0] || "";
  const nameRep = HBS.includes(display) ? display : HBS.includes(display.split(/\s+/)[0]) ? display.split(/\s+/)[0] : "";
  const hbsName = accountRole === "manager" ? "" : (emailRep || nameRep);
  const info = await run(
    "INSERT INTO users (name, email, role, title, hbs_name, tc_name, dispo_code, password_hash, password_salt) VALUES (?, ?, ?, ?, ?, '', '', ?, ?)",
    [display, clean, accountRole, accountRole === "manager" ? "Manager" : "Team", hbsName, secret.hash, secret.salt],
  );
  return { id: Number(info.lastInsertRowid), name: display, email: clean, role: accountRole };
}

async function sessionSecret() {
  const existing = await one("SELECT value FROM settings WHERE key = 'session_secret'");
  if (existing?.value) return existing.value;
  const created = randomBytes(32).toString("base64url");
  await run(
    "INSERT INTO settings (key, value) VALUES ('session_secret', ?) ON CONFLICT (key) DO NOTHING",
    [created],
  );
  const saved = await one("SELECT value FROM settings WHERE key = 'session_secret'");
  return saved?.value || created;
}

function readCookie(req, name) {
  const header = String(req.headers.cookie || "");
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return "";
}

function cookieFlags() {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `HttpOnly; SameSite=Lax; Path=/${secure}`;
}

export async function actorFromCookie(req) {
  const token = readCookie(req, COOKIE);
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!payload?.exp || payload.exp < Date.now() || !payload.uid) return null;
  const expected = createHmac("sha256", await sessionSecret()).update(body).digest("base64url");
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  const user = await one(
    "SELECT id, name, email, role, title, hbs_name FROM users WHERE id = ? AND password_hash IS NOT NULL AND password_hash <> ''",
    [Number(payload.uid)],
  );
  if (!user) return null;
  return { ...user, source: "account" };
}

async function setSession(res, userId) {
  const exp = Date.now() + WEEK * 1000;
  const body = Buffer.from(JSON.stringify({ uid: userId, exp })).toString("base64url");
  const sig = createHmac("sha256", await sessionSecret()).update(body).digest("base64url");
  res.setHeader("Set-Cookie", `${COOKIE}=${body}.${sig}; ${cookieFlags()}; Max-Age=${WEEK}`);
}

export async function startAccountSession(req, res) {
  if (!await allowRate(`login:${clientKey(req)}`, 8)) throw httpError(429, "Too many attempts. Wait a few minutes.");
  const email = cleanEmail(req.body?.email);
  const user = email ? await one("SELECT * FROM users WHERE lower(email) = ?", [email]) : null;
  if (!user || !passwordMatches(req.body?.password, user.password_salt, user.password_hash)) {
    throw httpError(401, "Email or password is not right.");
  }
  await setSession(res, user.id);
  return { id: user.id, name: user.name, email: user.email, role: user.role, title: user.title };
}

export function requireSetupCode(given) {
  const expected = process.env.MANAGER_SETUP_CODE?.trim() || "";
  if (!expected) throw httpError(503, "Manager setup is not configured.");
  if (!sameSecret(String(given ?? ""), expected)) throw httpError(401, "That setup code is not right.");
}

export async function finishSetup(req, res) {
  if (!await allowRate(`setup:${clientKey(req)}`, 5)) throw httpError(429, "Too many attempts. Wait a few minutes.");
  if (await passwordAccountCount()) throw httpError(409, "The manager account is already set up.");
  requireSetupCode(req.body?.setupCode);
  const id = await createFirstManager(req.body || {});
  await setSession(res, id);
}

export function clearAccountSession(res) {
  res.setHeader("Set-Cookie", `${COOKIE}=; ${cookieFlags()}; Max-Age=0`);
}

export async function requireIntakeKey(req) {
  const expected = process.env.INTAKE_API_KEY?.trim() || "";
  if (!expected) throw httpError(503, "Contract intake is not configured.");
  const header = String(req.headers["x-intake-key"] || "");
  const authorization = String(req.headers.authorization || "");
  const bearer = authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : "";
  const given = header || bearer;
  if (!await allowRate(`intake-ip:${clientKey(req)}`, 20) || !await allowRate(`intake-key:${createHash("sha256").update(given).digest("hex")}`, 20)) {
    throw httpError(429, "Too many contract uploads. Wait a few minutes.");
  }
  if (!given || !sameSecret(given, expected)) throw httpError(401, "Contract intake was not accepted.");
}

export async function requireFileBudget(req) {
  if (!await allowRate(`files:${clientKey(req)}`, 40)) throw httpError(429, "Too many file requests. Wait a few minutes.");
}

export async function requireZipBudget(req) {
  if (!await allowRate(`zip:${clientKey(req)}`, 4)) throw httpError(429, "Too many folder downloads. Wait a few minutes.");
}

export async function requireRepBudget(req) {
  if (!await allowRate(`rep:${clientKey(req)}`, 30)) throw httpError(429, "Too many checklist updates. Wait a few minutes.");
}

export function contractPdf(body) {
  const raw = String(body?.signed_contract_pdf_base64 || "");
  if (!raw) return null;
  if (raw.length > 11_000_000) throw httpError(413, "The contract file must be 8 MB or smaller.");
  const buffer = Buffer.from(raw, "base64");
  if (!buffer.length || buffer.length > 8 * 1024 * 1024) {
    throw httpError(413, "The contract file must be 8 MB or smaller.");
  }
  return {
    buffer,
    filename: String(body.signed_contract_filename || "Signed Contract.pdf").slice(0, 180),
  };
}

export function isFileToken(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ""));
}
