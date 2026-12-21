import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { one, run } from "./db.js";
import { httpError } from "./logic.js";

const COOKIE = "ltd_manager";
const WEEK = 14 * 24 * 60 * 60;
const hits = new Map();

export const MANAGER = {
  id: null,
  name: "Manager",
  email: "",
  role: "manager",
  title: "Manager",
  source: "passcode",
};

export function sameSecret(given, expected) {
  const left = createHash("sha256").update(String(given ?? ""), "utf8").digest();
  const right = createHash("sha256").update(String(expected ?? ""), "utf8").digest();
  return timingSafeEqual(left, right);
}

export function allowRate(key, limit, windowMs = 10 * 60 * 1000) {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((at) => now - at < windowMs);
  if (recent.length >= limit) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  return true;
}

function clientKey(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.ip || "anon";
}

async function sessionSecret() {
  const existing = await one("SELECT value FROM settings WHERE key = 'session_secret'");
  if (existing?.value) return existing.value;
  const { randomBytes } = await import("node:crypto");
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

export async function managerFromCookie(req) {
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
  if (!payload?.exp || payload.exp < Date.now()) return null;
  const expected = createHmac("sha256", await sessionSecret()).update(body).digest("base64url");
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  return MANAGER;
}

export async function startManagerSession(req, res) {
  if (!allowRate(`login:${clientKey(req)}`, 8)) throw httpError(429, "Too many attempts. Wait a few minutes.");
  const expected = process.env.MANAGER_PASSCODE?.trim() || "";
  if (!expected) throw httpError(503, "Manager access is not configured.");
  if (!sameSecret(String(req.body?.passcode ?? ""), expected)) throw httpError(401, "That passcode is not right.");
  const exp = Date.now() + WEEK * 1000;
  const body = Buffer.from(JSON.stringify({ exp })).toString("base64url");
  const sig = createHmac("sha256", await sessionSecret()).update(body).digest("base64url");
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${body}.${sig}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${WEEK}${secure}`,
  );
}

export function clearManagerSession(res) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
}

export function requireIntakeKey(req) {
  const expected = process.env.INTAKE_API_KEY?.trim() || "";
  if (!expected) throw httpError(503, "Contract intake is not configured.");
  const header = String(req.headers["x-intake-key"] || "");
  const authorization = String(req.headers.authorization || "");
  const bearer = authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : "";
  const given = header || bearer;
  if (!allowRate(`intake-ip:${clientKey(req)}`, 20) || !allowRate(`intake-key:${createHash("sha256").update(given).digest("hex")}`, 20)) {
    throw httpError(429, "Too many contract uploads. Wait a few minutes.");
  }
  if (!given || !sameSecret(given, expected)) throw httpError(401, "Contract intake was not accepted.");
}

export function requireFileBudget(req) {
  if (!allowRate(`files:${clientKey(req)}`, 40)) throw httpError(429, "Too many file requests. Wait a few minutes.");
}

export function requireZipBudget(req) {
  if (!allowRate(`zip:${clientKey(req)}`, 4)) throw httpError(429, "Too many folder downloads. Wait a few minutes.");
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
