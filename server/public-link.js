import dns from "node:dns/promises";
import net from "node:net";
import { httpError } from "./logic.js";

export const UNSHARED_ARV_MESSAGE = "Not saved — this ARV link isn't shared with everyone yet. In Google Sheets/Drive, change Share settings to 'Anyone with the link', then try saving again.";

const FETCH_TIMEOUT_MS = 5000;
const BODY_LIMIT = 64 * 1024;
const MAX_REDIRECTS = 5;
const PRIVATE_PAGE = /you need access|request access|access denied|sign in to continue|accounts\.google\.com\/(?:servicelogin|signin)/i;

function blockedHostname(hostname) {
  const host = String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "metadata.google.internal") return true;
  return false;
}

function blockedIpv4(ip) {
  const parts = ip.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function blockedIpv6(ip) {
  const value = ip.toLowerCase();
  if (value === "::1" || value === "::") return true;
  if (value.startsWith("fc") || value.startsWith("fd") || value.startsWith("fe80:")) return true;
  if (value.startsWith("::ffff:")) return blockedIpv4(value.slice(7));
  return false;
}

function blockedIp(ip) {
  if (net.isIP(ip) === 4) return blockedIpv4(ip);
  if (net.isIP(ip) === 6) return blockedIpv6(ip);
  return true;
}

export function parsePublicHttpUrl(value) {
  const text = String(value || "").trim();
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw httpError(400, "The ARV sheet link must be an http or https link.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw httpError(400, "The ARV sheet link must be an http or https link.");
  }
  if (parsed.username || parsed.password) {
    throw httpError(400, UNSHARED_ARV_MESSAGE);
  }
  if (blockedHostname(parsed.hostname) || (net.isIP(parsed.hostname) && blockedIp(parsed.hostname))) {
    throw httpError(400, "That ARV link is not a public web address.");
  }
  return parsed;
}

async function assertPublicHost(hostname) {
  if (blockedHostname(hostname) || (net.isIP(hostname) && blockedIp(hostname))) {
    throw httpError(400, "That ARV link is not a public web address.");
  }
  if (net.isIP(hostname)) return;
  let records;
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw httpError(400, UNSHARED_ARV_MESSAGE);
  }
  if (!records.length || records.some((record) => blockedIp(record.address))) {
    throw httpError(400, "That ARV link is not a public web address.");
  }
}

async function readLimited(response) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (size < BODY_LIMIT) {
    const { done, value } = await reader.read();
    if (done) break;
    const slice = value.byteLength + size > BODY_LIMIT ? value.subarray(0, BODY_LIMIT - size) : value;
    chunks.push(slice);
    size += slice.byteLength;
    if (size >= BODY_LIMIT) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

function redirectTarget(current, location) {
  try {
    return new URL(location, current).toString();
  } catch {
    return "";
  }
}

export async function assertPubliclyShared(url) {
  let current = parsePublicHttpUrl(url).toString();
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const parsed = parsePublicHttpUrl(current);
    await assertPublicHost(parsed.hostname);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let response;
    try {
      response = await fetch(parsed.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: { Accept: "text/html,application/xhtml+xml,application/pdf,*/*;q=0.8" },
      });
    } catch {
      throw httpError(400, UNSHARED_ARV_MESSAGE);
    } finally {
      clearTimeout(timer);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = redirectTarget(parsed.toString(), response.headers.get("location") || "");
      if (!next) throw httpError(400, UNSHARED_ARV_MESSAGE);
      const nextUrl = parsePublicHttpUrl(next);
      if (blockedHostname(nextUrl.hostname) || /accounts\.google\.com$/i.test(nextUrl.hostname) || /servicelogin|signin/i.test(nextUrl.pathname)) {
        throw httpError(400, UNSHARED_ARV_MESSAGE);
      }
      current = nextUrl.toString();
      continue;
    }
    if (response.status === 401 || response.status === 403 || response.status === 404 || response.status >= 400) {
      throw httpError(400, UNSHARED_ARV_MESSAGE);
    }
    if (response.status < 200 || response.status >= 300) {
      throw httpError(400, UNSHARED_ARV_MESSAGE);
    }
    const finalHost = parsed.hostname.toLowerCase();
    if (finalHost === "accounts.google.com" || /servicelogin|signin/i.test(parsed.pathname)) {
      throw httpError(400, UNSHARED_ARV_MESSAGE);
    }
    const body = await readLimited(response);
    if (PRIVATE_PAGE.test(body) || PRIVATE_PAGE.test(parsed.toString())) {
      throw httpError(400, UNSHARED_ARV_MESSAGE);
    }
    if (!body.trim()) throw httpError(400, UNSHARED_ARV_MESSAGE);
    return parsed.toString();
  }
  throw httpError(400, UNSHARED_ARV_MESSAGE);
}
