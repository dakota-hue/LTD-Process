import { createHmac, createPublicKey, randomBytes, timingSafeEqual, verify as verifySignature } from "node:crypto";
import { one, run } from "./db.js";
import { appOrigin } from "./handoff-email.js";
import { HBS, HBS_EMAIL, RETIRED_REPS, UNLISTED_REPS, isDeskManagerEmail } from "./fields.js";
import { httpError } from "./logic.js";
import { allowRate, knownRepIdentity, setSession } from "./access.js";

const STATE_COOKIE = "ltd_google_oauth";
const STATE_MS = 10 * 60 * 1000;
const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_CERTS = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_USERINFO = "https://openidconnect.googleapis.com/v1/userinfo";
const REJECTED = "That Google account isn't on the active LTD Process team list.";
const DOMAIN_REJECTED = "Only @selltoltd.com Google accounts can sign in.";
const STATE_REJECTED = "Google sign-in could not be verified. Try again.";
const ALLOWED_DOMAIN = "@selltoltd.com";

let certCache = { at: 0, keys: [] };

export function googleConfigured() {
  return !!(googleClientId() && googleClientSecret());
}

function googleClientId() {
  return String(process.env.GOOGLE_CLIENT_ID || "").trim();
}

function googleClientSecret() {
  return String(process.env.GOOGLE_CLIENT_SECRET || "").trim();
}

function cookieFlags() {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `HttpOnly; SameSite=Lax; Path=/${secure}`;
}

function readCookie(req, name) {
  const header = String(req.headers.cookie || "");
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return "";
}

function clientKey(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.ip || "anon";
}

export function requestOrigin(req) {
  if (process.env.NODE_ENV === "production") return appOrigin();
  const host = String(req.headers.host || "").trim();
  if (host) {
    const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() || "http";
    return `${proto}://${host}`;
  }
  return appOrigin();
}

export function googleCallbackUrl(req) {
  return `${requestOrigin(req)}/api/auth/google/callback`;
}

export function safeReturnTo(value) {
  const text = String(value || "").trim();
  if (!text.startsWith("/") || text.startsWith("//") || text.includes("\\") || text.includes("://")) return "/";
  if (text.length > 500) return "/";
  return text;
}

function loginRedirect(returnTo, error) {
  const path = safeReturnTo(returnTo);
  const url = new URL(path, "https://ltd-process.apps.grok.bot");
  if (error) url.searchParams.set("google_error", error);
  return `${url.pathname}${url.search.replace(/\+/g, "%20")}${url.hash}`;
}

async function oauthSecret() {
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

async function signState(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", await oauthSecret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

async function readStateCookie(req) {
  const token = readCookie(req, STATE_COOKIE);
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
  if (!payload?.exp || payload.exp < Date.now() || !payload.state) return null;
  const expected = createHmac("sha256", await oauthSecret()).update(body).digest("base64url");
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  return payload;
}

function setStateCookie(res, value) {
  res.setHeader("Set-Cookie", `${STATE_COOKIE}=${value}; ${cookieFlags()}; Max-Age=${Math.floor(STATE_MS / 1000)}`);
}

function clearStateCookie(res) {
  const current = res.getHeader("Set-Cookie");
  const cleared = `${STATE_COOKIE}=; ${cookieFlags()}; Max-Age=0`;
  if (!current) {
    res.setHeader("Set-Cookie", cleared);
    return;
  }
  const list = Array.isArray(current) ? current : [current];
  res.setHeader("Set-Cookie", [...list, cleared]);
}

function sameState(given, expected) {
  const left = Buffer.from(String(given || ""), "utf8");
  const right = Buffer.from(String(expected || ""), "utf8");
  if (!left.length || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function retiredEmail(email) {
  const clean = String(email || "").trim().toLowerCase();
  if (!clean) return true;
  if (RETIRED_REPS.some((rep) => String(rep.email || "").toLowerCase() === clean)) return true;
  return false;
}

function retiredName(name) {
  const clean = String(name || "").trim().toLowerCase();
  if (!clean) return false;
  if (UNLISTED_REPS.some((rep) => rep.toLowerCase() === clean)) return true;
  return RETIRED_REPS.some((rep) => rep.name.toLowerCase() === clean);
}

function emailVerified(value) {
  return value === true || value === "true";
}

function sellToLtdEmail(email) {
  return String(email || "").trim().toLowerCase().endsWith(ALLOWED_DOMAIN);
}

function decodeJwtPart(part) {
  return JSON.parse(Buffer.from(String(part || ""), "base64url").toString("utf8"));
}

async function googleCerts() {
  if (certCache.keys.length && Date.now() - certCache.at < 60 * 60 * 1000) return certCache.keys;
  const res = await fetch(GOOGLE_CERTS);
  if (!res.ok) throw httpError(502, "Google sign-in is unavailable right now.");
  const body = await res.json();
  const keys = Array.isArray(body?.keys) ? body.keys : [];
  certCache = { at: Date.now(), keys };
  return keys;
}

async function verifyGoogleIdToken(idToken, nonce) {
  const parts = String(idToken || "").split(".");
  if (parts.length !== 3) throw httpError(401, STATE_REJECTED);
  const header = decodeJwtPart(parts[0]);
  const payload = decodeJwtPart(parts[1]);
  const keys = await googleCerts();
  const jwk = keys.find((key) => key.kid === header.kid) || keys[0];
  if (!jwk) throw httpError(401, STATE_REJECTED);
  const key = createPublicKey({ key: jwk, format: "jwk" });
  const ok = verifySignature(
    "RSA-SHA256",
    Buffer.from(`${parts[0]}.${parts[1]}`),
    key,
    Buffer.from(parts[2], "base64url"),
  );
  if (!ok) throw httpError(401, STATE_REJECTED);
  const issuer = String(payload.iss || "");
  if (issuer !== "https://accounts.google.com" && issuer !== "accounts.google.com") {
    throw httpError(401, STATE_REJECTED);
  }
  if (String(payload.aud || "") !== googleClientId()) throw httpError(401, STATE_REJECTED);
  if (!payload.exp || Number(payload.exp) * 1000 < Date.now()) throw httpError(401, STATE_REJECTED);
  if (nonce && payload.nonce && payload.nonce !== nonce) throw httpError(401, STATE_REJECTED);
  return payload;
}

async function exchangeGoogleCode(code, redirectUri) {
  const body = new URLSearchParams({
    code: String(code || ""),
    client_id: googleClientId(),
    client_secret: googleClientSecret(),
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  const res = await fetch(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw httpError(401, STATE_REJECTED);
  return data;
}

async function googleUserInfo(accessToken) {
  const res = await fetch(GOOGLE_USERINFO, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw httpError(401, STATE_REJECTED);
  return data;
}

async function ensureGoogleUser(identity) {
  const email = String(identity.email || "").trim().toLowerCase();
  const existing = await one("SELECT * FROM users WHERE lower(email) = ?", [email]);
  if (existing) return existing;
  const manager = identity.role === "manager" || isDeskManagerEmail(email) || email === "dakota@selltoltd.com";
  const role = manager ? "manager" : "team";
  const display = String(identity.name || "").trim() || email;
  const hbsName = role === "manager" ? "" : String(identity.hbsName || "").trim();
  await run(
    "INSERT INTO users (name, email, role, title, hbs_name, tc_name, dispo_code) VALUES (?, ?, ?, ?, ?, ?, '')",
    [display, email, role, role === "manager" ? "Manager" : "Team", hbsName, role === "manager" && email === "rocelie@selltoltd.com" ? "Rocelie" : ""],
  );
  return one("SELECT * FROM users WHERE lower(email) = ?", [email]);
}

export async function activeGoogleAccount(email) {
  const clean = String(email || "").trim().toLowerCase();
  if (!sellToLtdEmail(clean) || retiredEmail(clean)) return null;
  const existing = await one("SELECT * FROM users WHERE lower(email) = ?", [clean]);
  if (existing) {
    if (retiredName(existing.hbs_name) || retiredName(existing.name)) return null;
    return existing;
  }
  const identity = await knownRepIdentity(clean);
  if (!identity) return null;
  if (retiredName(identity.hbsName) || retiredName(identity.name)) return null;
  const rosterEmail = Object.values(HBS_EMAIL).some((value) => String(value).toLowerCase() === clean);
  const listed = HBS.some((name) => name === identity.hbsName || name === identity.name);
  if (!rosterEmail && !listed && identity.role !== "manager") {
    const saved = await one("SELECT name, email FROM reps WHERE lower(email) = ?", [clean]);
    if (!saved || retiredName(saved.name)) return null;
  }
  return ensureGoogleUser(identity);
}

export async function startGoogleSignIn(req, res) {
  if (!await allowRate(`google-start:${clientKey(req)}`, 20)) throw httpError(429, "Too many attempts. Wait a few minutes.");
  const returnTo = safeReturnTo(req.query?.returnTo || req.query?.return_to || "/");
  if (!googleConfigured()) {
    res.redirect(302, loginRedirect(returnTo, "Google sign-in is not configured yet."));
    return;
  }
  const state = randomBytes(24).toString("base64url");
  const nonce = randomBytes(24).toString("base64url");
  const cookie = await signState({
    state,
    nonce,
    returnTo,
    exp: Date.now() + STATE_MS,
  });
  setStateCookie(res, cookie);
  const params = new URLSearchParams({
    client_id: googleClientId(),
    redirect_uri: googleCallbackUrl(req),
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    prompt: "select_account",
    hd: "selltoltd.com",
  });
  res.redirect(302, `${GOOGLE_AUTH}?${params.toString()}`);
}

export async function finishGoogleSignIn(req, res) {
  if (!await allowRate(`google-callback:${clientKey(req)}`, 20)) throw httpError(429, "Too many attempts. Wait a few minutes.");
  const saved = await readStateCookie(req);
  const returnTo = safeReturnTo(saved?.returnTo || "/");
  const fail = (message) => {
    clearStateCookie(res);
    res.redirect(302, loginRedirect(returnTo, message));
  };
  if (!googleConfigured()) {
    fail("Google sign-in is not configured yet.");
    return;
  }
  if (req.query?.error) {
    fail(STATE_REJECTED);
    return;
  }
  const givenState = String(req.query?.state || "");
  const code = String(req.query?.code || "");
  if (!saved || !givenState || !code || !sameState(givenState, saved.state)) {
    fail(STATE_REJECTED);
    return;
  }
  try {
    const tokens = await exchangeGoogleCode(code, googleCallbackUrl(req));
    const idPayload = tokens.id_token ? await verifyGoogleIdToken(tokens.id_token, saved.nonce) : null;
    const profile = await googleUserInfo(tokens.access_token);
    const email = String(profile.email || idPayload?.email || "").trim();
    const verified = emailVerified(profile.email_verified) && (!idPayload || emailVerified(idPayload.email_verified));
    if (!email || !verified) {
      fail(REJECTED);
      return;
    }
    if (!email.toLowerCase().endsWith("@selltoltd.com")) {
      fail(DOMAIN_REJECTED);
      return;
    }
    if (idPayload?.email && String(idPayload.email).trim().toLowerCase() !== email.toLowerCase()) {
      fail(STATE_REJECTED);
      return;
    }
    const account = await activeGoogleAccount(email);
    if (!account) {
      fail(REJECTED);
      return;
    }
    await setSession(res, account.id);
    clearStateCookie(res);
    res.redirect(302, returnTo);
  } catch (error) {
    console.error("Google sign-in failed", error?.message || error);
    fail(error?.status === 401 ? (error.message || STATE_REJECTED) : STATE_REJECTED);
  }
}

export function googleAuthStatus() {
  return { configured: googleConfigured() };
}

export { REJECTED as GOOGLE_TEAM_REJECTED, DOMAIN_REJECTED as GOOGLE_DOMAIN_REJECTED, STATE_REJECTED as GOOGLE_STATE_REJECTED };
