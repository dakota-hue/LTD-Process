import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { one, run } from "./db.js";
import { dealByRepToken, emailForRep, httpError } from "./logic.js";
import { HBS_EMAIL, RETIRED_REPS, UNLISTED_REPS, isDeskManagerEmail, isSellToLtdEmail } from "./fields.js";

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

const DOMAIN_ONLY = "Only active @selltoltd.com team accounts can sign in.";

function requireSellToLtdEmail(email) {
  const clean = cleanEmail(email);
  if (!isSellToLtdEmail(clean)) throw httpError(400, DOMAIN_ONLY);
  return clean;
}

function retiredAccount(user) {
  const email = cleanEmail(user?.email);
  const name = String(user?.hbs_name || user?.name || "").trim().toLowerCase();
  if (RETIRED_REPS.some((rep) => String(rep.email || "").toLowerCase() === email || rep.name.toLowerCase() === name)) return true;
  return UNLISTED_REPS.some((rep) => rep.toLowerCase() === name);
}

function requirePassword(password) {
  const text = String(password || "");
  if (text.length < 10) throw httpError(400, "Use a password of at least 10 characters.");
  return text;
}

export async function createFirstManager({ name, email, password }) {
  if (await passwordAccountCount()) throw httpError(409, "The manager account is already set up.");
  const clean = requireSellToLtdEmail(email);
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
  const clean = requireSellToLtdEmail(email);
  if (retiredAccount({ email: clean, name })) throw httpError(400, DOMAIN_ONLY);
  const found = await one("SELECT id FROM users WHERE lower(email) = ?", [clean]);
  if (found) throw httpError(409, "That email already has an account.");
  const secret = hashPassword(requirePassword(password));
  const accountRole = role === "manager" || isDeskManagerEmail(clean) ? "manager" : "team";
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
    "SELECT id, name, email, role, title, hbs_name FROM users WHERE id = ?",
    [Number(payload.uid)],
  );
  if (!user) return null;
  if (!isSellToLtdEmail(user.email) || retiredAccount(user)) return null;
  return { ...user, source: "account" };
}

export async function setSession(res, userId) {
  const exp = Date.now() + WEEK * 1000;
  const body = Buffer.from(JSON.stringify({ uid: userId, exp })).toString("base64url");
  const sig = createHmac("sha256", await sessionSecret()).update(body).digest("base64url");
  res.setHeader("Set-Cookie", `${COOKIE}=${body}.${sig}; ${cookieFlags()}; Max-Age=${WEEK}`);
}

export async function startAccountSession(req, res) {
  if (!await allowRate(`login:${clientKey(req)}`, 8)) throw httpError(429, "Too many attempts. Wait a few minutes.");
  const email = cleanEmail(req.body?.email);
  if (!isSellToLtdEmail(email)) throw httpError(400, DOMAIN_ONLY);
  const user = email ? await one("SELECT * FROM users WHERE lower(email) = ?", [email]) : null;
  if (!user || retiredAccount(user) || !passwordMatches(req.body?.password, user.password_salt, user.password_hash)) {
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

function bearerToken(req) {
  const authorization = String(req.headers.authorization || "");
  return authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : "";
}

function givenIntakeKey(req) {
  const header = String(req.headers["x-intake-key"] || "").trim();
  return header || bearerToken(req);
}

function givenResimpliSyncSecret(req) {
  const header = String(req.headers["x-resimpli-sync-secret"] || "").trim();
  return header || bearerToken(req);
}

export async function requireIntakeKey(req) {
  const expected = process.env.INTAKE_API_KEY?.trim() || "";
  if (!expected) throw httpError(503, "Contract intake is not configured.");
  const given = givenIntakeKey(req);
  if (!await allowRate(`intake-ip:${clientKey(req)}`, 20) || !await allowRate(`intake-key:${createHash("sha256").update(given).digest("hex")}`, 20)) {
    throw httpError(429, "Too many contract uploads. Wait a few minutes.");
  }
  if (!given || !sameSecret(given, expected)) throw httpError(401, "Contract intake was not accepted.");
}

export async function requireIntegrationKey(req) {
  const expected = process.env.RESIMPLI_SYNC_WEBHOOK_SECRET?.trim() || "";
  if (!expected) throw httpError(503, "REsimpli sync is not configured.");
  const given = givenResimpliSyncSecret(req);
  if (!await allowRate(`integration-ip:${clientKey(req)}`, 40) || !await allowRate(`integration-key:${createHash("sha256").update(given).digest("hex")}`, 40)) {
    throw httpError(429, "Too many integration requests. Wait a few minutes.");
  }
  if (!given || !sameSecret(given, expected)) throw httpError(401, "Integration request was not accepted.");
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

export async function requireLoginStatusBudget(req) {
  if (!await allowRate(`task-login:${clientKey(req)}`, 20)) throw httpError(429, "Too many attempts. Wait a few minutes.");
}

export async function requireOpenHouseCancelBudget(req) {
  if (!await allowRate(`oh-cancel:${clientKey(req)}`, 8)) throw httpError(429, "Too many cancel attempts. Wait a few minutes.");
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

const AUTH_LINK_MS = 60 * 60 * 1000;
const GENERIC_SETUP = "If that email is on the team list, we sent a setup link. Check your inbox.";
const GENERIC_RESET = "If that email is on the team list, we sent a password reset link. Check your inbox.";

function hasPassword(user) {
  return !!(user?.password_hash && String(user.password_hash).trim());
}

function requireMatchingPassword(password, confirm) {
  const text = requirePassword(password);
  if (text !== String(confirm || "")) throw httpError(400, "Passwords do not match.");
  return text;
}

function hashToken(token) {
  return createHash("sha256").update(String(token || ""), "utf8").digest("hex");
}

async function userByEmail(email) {
  const clean = cleanEmail(email);
  if (!clean) return null;
  return one("SELECT * FROM users WHERE lower(email) = ?", [clean]);
}

export async function knownRepIdentity(email) {
  const clean = cleanEmail(email);
  if (!isSellToLtdEmail(clean)) return null;
  const user = await userByEmail(clean);
  if (user) {
    if (retiredAccount(user)) return null;
    return {
      email: clean,
      name: String(user.name || "").trim() || clean,
      hbsName: String(user.hbs_name || "").trim(),
      role: user.role === "manager" ? "manager" : "team",
      hasPassword: hasPassword(user),
    };
  }
  const mapped = Object.entries(HBS_EMAIL).find(([, value]) => String(value).toLowerCase() === clean);
  if (mapped) {
    return { email: clean, name: mapped[0], hbsName: mapped[0], role: "team", hasPassword: false };
  }
  const saved = await one("SELECT name, email FROM reps WHERE lower(email) = ?", [clean]);
  if (saved?.name) {
    return { email: clean, name: saved.name, hbsName: saved.name, role: "team", hasPassword: false };
  }
  const deal = await one(
    "SELECT hbs_name FROM deals WHERE lower(acquisitions_rep_email) = ? AND hbs_name IS NOT NULL AND hbs_name <> '' ORDER BY id DESC LIMIT 1",
    [clean],
  );
  if (deal?.hbs_name) {
    return { email: clean, name: deal.hbs_name, hbsName: deal.hbs_name, role: "team", hasPassword: false };
  }
  return null;
}

async function saveRepPassword({ name, email, hbsName, password, allowReset }) {
  const clean = requireSellToLtdEmail(email);
  const secret = hashPassword(requirePassword(password));
  const display = String(name || "").trim() || clean;
  const existing = await userByEmail(clean);
  if (existing && hasPassword(existing) && !allowReset) {
    throw httpError(409, "This login is already set up. Sign in instead.");
  }
  if (existing) {
    const role = existing.role === "manager" || isDeskManagerEmail(clean) ? "manager" : "team";
    const linked = role === "manager" ? "" : (String(hbsName || existing.hbs_name || "").trim());
    await run(
      "UPDATE users SET name = ?, role = ?, title = ?, hbs_name = ?, password_hash = ?, password_salt = ? WHERE id = ?",
      [display, role, role === "manager" ? "Manager" : "Team", linked, secret.hash, secret.salt, existing.id],
    );
    return existing.id;
  }
  const role = isDeskManagerEmail(clean) ? "manager" : "team";
  const info = await run(
    "INSERT INTO users (name, email, role, title, hbs_name, tc_name, dispo_code, password_hash, password_salt) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)",
    [display, clean, role, role === "manager" ? "Manager" : "Team", role === "manager" ? "" : String(hbsName || "").trim(), role === "manager" ? "Rocelie" : "", secret.hash, secret.salt],
  );
  return Number(info.lastInsertRowid);
}

export async function taskLoginStatus(token) {
  const deal = await dealByRepToken(token);
  const name = String(deal.hbs_name || "").trim();
  const email = cleanEmail(await emailForRep(name, deal.acquisitions_rep_email));
  const user = email ? await userByEmail(email) : null;
  return {
    needsSetup: !!email && !hasPassword(user),
    name,
    email,
  };
}

export function publicTaskLoginStatus(status) {
  return {
    needsSetup: !!status?.needsSetup,
    name: String(status?.name || ""),
    email: String(status?.email || ""),
  };
}

async function issueAuthToken(email, purpose) {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + AUTH_LINK_MS).toISOString();
  await run(
    "UPDATE auth_tokens SET used_at = ? WHERE lower(email) = ? AND used_at IS NULL",
    [new Date().toISOString(), email],
  );
  await run(
    "INSERT INTO auth_tokens (email, token_hash, purpose, expires_at) VALUES (?, ?, ?, ?)",
    [email, hashToken(token), purpose, expires],
  );
  return token;
}

export async function requestAuthLink(req) {
  if (!await allowRate(`auth-link:${clientKey(req)}`, 5)) throw httpError(429, "Too many attempts. Wait a few minutes.");
  const purpose = req.body?.purpose === "reset" ? "reset" : "setup";
  const generic = purpose === "reset" ? GENERIC_RESET : GENERIC_SETUP;
  const email = cleanEmail(req.body?.email);
  if (email && !isSellToLtdEmail(email)) throw httpError(400, DOMAIN_ONLY);
  if (email) {
    const emailKey = `auth-link-email:${createHash("sha256").update(email).digest("hex")}`;
    if (!await allowRate(emailKey, 3)) throw httpError(429, "Too many attempts. Wait a few minutes.");
  }
  const identity = email ? await knownRepIdentity(email) : null;
  if (identity && retiredAccount(identity)) {
    return { ok: true, message: generic };
  }
  if (identity) {
    const sendPurpose = purpose === "reset" && identity.hasPassword
      ? "reset"
      : (!identity.hasPassword ? "setup" : "");
    if (sendPurpose) {
      try {
        const token = await issueAuthToken(identity.email, sendPurpose);
        const { sendAuthEmail } = await import("./handoff-email.js");
        await sendAuthEmail({
          to: identity.email,
          name: identity.name,
          purpose: sendPurpose,
          token,
        });
      } catch (error) {
        console.error("Auth link email failed", error);
      }
    }
  }
  return { ok: true, message: generic };
}

async function authTokenRow(token) {
  const value = String(token || "").trim();
  if (value.length < 20) return null;
  return one(
    "SELECT id, email, purpose, expires_at, used_at FROM auth_tokens WHERE token_hash = ?",
    [hashToken(value)],
  );
}

function tokenIsOpen(row) {
  if (!row || row.used_at) return false;
  const expires = Date.parse(row.expires_at);
  return Number.isFinite(expires) && expires > Date.now();
}

export async function peekAuthLink(token) {
  const row = await authTokenRow(token);
  if (!tokenIsOpen(row)) throw httpError(404, "This setup link is invalid or has expired.");
  if (!isSellToLtdEmail(row.email)) throw httpError(404, "This setup link is invalid or has expired.");
  const identity = await knownRepIdentity(row.email);
  if (!identity) throw httpError(404, "This setup link is invalid or has expired.");
  return {
    ok: true,
    purpose: row.purpose === "reset" ? "reset" : "setup",
    email: row.email,
    name: identity?.name || row.email,
  };
}

export async function claimAuthLink(req, res) {
  if (!await allowRate(`auth-claim:${clientKey(req)}`, 8)) throw httpError(429, "Too many attempts. Wait a few minutes.");
  const row = await authTokenRow(req.body?.token);
  if (!tokenIsOpen(row)) throw httpError(404, "This setup link is invalid or has expired.");
  if (!isSellToLtdEmail(row.email)) throw httpError(404, "This setup link is invalid or has expired.");
  const identity = await knownRepIdentity(row.email);
  if (!identity) throw httpError(404, "This setup link is invalid or has expired.");
  const password = requireMatchingPassword(req.body?.password, req.body?.confirm ?? req.body?.passwordConfirm);
  const allowReset = row.purpose === "reset";
  if (!allowReset && identity.hasPassword) throw httpError(409, "This login is already set up. Sign in instead.");
  const userId = await saveRepPassword({
    name: String(req.body?.name || identity.name || "").trim() || identity.name,
    email: identity.email,
    hbsName: identity.hbsName,
    password,
    allowReset,
  });
  await run("UPDATE auth_tokens SET used_at = ? WHERE id = ?", [new Date().toISOString(), row.id]);
  await run(
    "UPDATE auth_tokens SET used_at = ? WHERE lower(email) = ? AND used_at IS NULL",
    [new Date().toISOString(), identity.email],
  );
  await setSession(res, userId);
  return one("SELECT id, name, email, role, title, hbs_name FROM users WHERE id = ?", [userId]);
}

export function isPublicAuthPath(routePath) {
  if (
    routePath === "/api/health"
    || routePath === "/api/auth/session"
    || routePath === "/api/auth/setup"
    || routePath === "/api/auth/setup-status"
    || routePath === "/api/auth/request-link"
    || routePath === "/api/auth/setup-link"
    || routePath === "/api/auth/magic-link"
    || routePath === "/api/intake/signed-contract"
  ) {
    return true;
  }
  if (routePath === "/api/integrations/deals/pending-resimpli-sync") return true;
  if (/^\/api\/integrations\/deals\/\d+\/(contract|resimpli-sync)$/.test(routePath)) return true;
  if (/^\/api\/open-house\/cancel\/[a-z0-9._~-]+$/.test(routePath)) return true;
  if (/^\/api\/auth\/setup-link\/[a-z0-9._~-]+$/.test(routePath)) return true;
  return /^\/api\/(task|checklist)\/[^/]+\/(login|setup)$/.test(routePath);
}
