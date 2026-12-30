import { createHash, randomBytes } from "node:crypto";
import { one, run } from "./db.js";
import { HBS, HBS_EMAIL, RETIRED_REPS, UNLISTED_REPS, isDeskManagerEmail } from "./fields.js";
import { httpError } from "./logic.js";
import { allowRate, knownRepIdentity, setSession } from "./access.js";

const MAGIC_MS = 15 * 60 * 1000;
const DOMAIN_REJECTED = "Only active @selltoltd.com team accounts can sign in.";
const LINK_REJECTED = "That sign-in link has expired or was already used — request a fresh one.";

function clientKey(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.ip || "anon";
}

function hashToken(token) {
  return createHash("sha256").update(String(token || ""), "utf8").digest("hex");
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
  if (error) url.searchParams.set("magic_error", error);
  return `${url.pathname}${url.search.replace(/\+/g, "%20")}${url.hash}`;
}

function sellToLtdEmail(email) {
  return String(email || "").trim().toLowerCase().endsWith("@selltoltd.com");
}

function retiredEmail(email) {
  const clean = String(email || "").trim().toLowerCase();
  if (!clean) return true;
  return RETIRED_REPS.some((rep) => String(rep.email || "").toLowerCase() === clean);
}

function retiredName(name) {
  const clean = String(name || "").trim().toLowerCase();
  if (!clean) return false;
  if (UNLISTED_REPS.some((rep) => rep.toLowerCase() === clean)) return true;
  return RETIRED_REPS.some((rep) => rep.name.toLowerCase() === clean);
}

async function ensureMagicUser(identity) {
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

export async function activeMagicAccount(email) {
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
  return ensureMagicUser(identity);
}

export async function requestMagicLink(req) {
  if (!await allowRate(`magic-link:${clientKey(req)}`, 8)) throw httpError(429, "Too many attempts. Wait a few minutes.");
  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!sellToLtdEmail(email)) throw httpError(400, DOMAIN_REJECTED);
  const emailKey = `magic-link-email:${createHash("sha256").update(email).digest("hex")}`;
  if (!await allowRate(emailKey, 3)) throw httpError(429, "Too many attempts. Wait a few minutes.");
  const account = await activeMagicAccount(email);
  if (!account) throw httpError(400, DOMAIN_REJECTED);
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + MAGIC_MS).toISOString();
  const returnTo = safeReturnTo(req.body?.returnTo || req.body?.return_to || "/");
  await run(
    "UPDATE auth_tokens SET used_at = ? WHERE lower(email) = ? AND purpose = 'magic' AND used_at IS NULL",
    [new Date().toISOString(), email],
  );
  await run(
    "INSERT INTO auth_tokens (email, token_hash, purpose, expires_at, return_to) VALUES (?, ?, 'magic', ?, ?)",
    [email, hashToken(token), expires, returnTo],
  );
  try {
    const { sendMagicLinkEmail } = await import("./handoff-email.js");
    await sendMagicLinkEmail({
      to: account.email,
      name: account.name,
      token,
    });
  } catch (error) {
    console.error("Magic link email failed", error);
  }
  return { ok: true, message: "Check your inbox for a 1-click sign-in link." };
}

export async function consumeMagicLink(req, res) {
  if (!await allowRate(`magic-consume:${clientKey(req)}`, 20)) throw httpError(429, "Too many attempts. Wait a few minutes.");
  const token = String(req.query?.token || "").trim();
  const fail = (returnTo = "/") => {
    res.redirect(302, loginRedirect(returnTo, LINK_REJECTED));
  };
  if (token.length < 20) {
    fail("/");
    return;
  }
  const row = await one(
    "SELECT id, email, purpose, expires_at, used_at, return_to FROM auth_tokens WHERE token_hash = ?",
    [hashToken(token)],
  );
  const returnTo = safeReturnTo(row?.return_to || "/");
  if (!row || row.purpose !== "magic" || row.used_at) {
    fail(returnTo);
    return;
  }
  const expires = Date.parse(row.expires_at);
  if (!Number.isFinite(expires) || expires <= Date.now()) {
    await run("UPDATE auth_tokens SET used_at = ? WHERE id = ?", [new Date().toISOString(), row.id]);
    fail(returnTo);
    return;
  }
  await run("UPDATE auth_tokens SET used_at = ? WHERE id = ?", [new Date().toISOString(), row.id]);
  const account = await activeMagicAccount(row.email);
  if (!account) {
    fail(returnTo);
    return;
  }
  await setSession(res, account.id);
  res.redirect(302, returnTo);
}

export { DOMAIN_REJECTED as MAGIC_DOMAIN_REJECTED, LINK_REJECTED as MAGIC_LINK_REJECTED };
