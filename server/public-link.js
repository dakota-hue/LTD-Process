import dns from "node:dns/promises";
import net from "node:net";
import { httpError } from "./logic.js";

export const UNSHARED_ARV_MESSAGE = "Not saved — this ARV link isn't shared with everyone yet. In Google Sheets/Drive, change Share settings to 'Anyone with the link', then try saving again.";

const FETCH_TIMEOUT_MS = 5000;
const BODY_LIMIT = 64 * 1024;
const INSPECT_LIMIT = 50 * 1024;
const MAX_REDIRECTS = 5;
const PRIVATE_PAGE = /you need access|request access|access denied|sign in to continue|accounts\.google\.com\/(?:servicelogin|signin)/i;
const DIRECTIONALS = new Set(["n", "s", "e", "w", "ne", "nw", "se", "sw", "north", "south", "east", "west"]);
const SUFFIXES = new Set(["st", "street", "ave", "avenue", "rd", "road", "dr", "drive", "ln", "lane", "blvd", "boulevard", "ct", "court", "pl", "place", "way", "cir", "circle", "pkwy", "parkway", "trl", "trail", "ter", "terrace", "apt", "unit"]);
const ORDINAL_WORDS = {
  first: "1", second: "2", third: "3", fourth: "4", fifth: "5", sixth: "6", seventh: "7", eighth: "8", ninth: "9", tenth: "10",
  eleventh: "11", twelfth: "12", thirteenth: "13", fourteenth: "14", fifteenth: "15", sixteenth: "16", seventeenth: "17", eighteenth: "18", nineteenth: "19", twentieth: "20",
};
const NUM_TO_ORDINAL = Object.fromEntries(Object.entries(ORDINAL_WORDS).map(([word, num]) => [num, word]));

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

async function readLimited(response, limit = BODY_LIMIT) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    const slice = value.byteLength + size > limit ? value.subarray(0, limit - size) : value;
    chunks.push(slice);
    size += slice.byteLength;
    if (size >= limit) {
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

async function fetchPublicUrl(url, { limit = BODY_LIMIT, accept = "text/html,application/xhtml+xml,application/pdf,*/*;q=0.8", requireBody = true } = {}) {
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
        headers: { Accept: accept },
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
    const body = await readLimited(response, limit);
    if (PRIVATE_PAGE.test(body) || PRIVATE_PAGE.test(parsed.toString())) {
      throw httpError(400, UNSHARED_ARV_MESSAGE);
    }
    if (requireBody && !body.trim()) throw httpError(400, UNSHARED_ARV_MESSAGE);
    return { url: parsed.toString(), body };
  }
  throw httpError(400, UNSHARED_ARV_MESSAGE);
}

export async function assertPubliclyShared(url) {
  const fetched = await fetchPublicUrl(url);
  return fetched.url;
}

function decodeEntities(value) {
  return String(value || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

export function extractHtmlTitle(html) {
  const match = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return decodeEntities(match?.[1] || "").replace(/\s+/g, " ").trim();
}

function extractHtmlText(html) {
  return decodeEntities(String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim());
}

function googleFileId(url, kind) {
  const pattern = kind === "spreadsheet"
    ? /docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/i
    : /docs\.google\.com\/document\/d\/([a-zA-Z0-9-_]+)/i;
  return String(url || "").match(pattern)?.[1] || "";
}

function derivedGoogleUrls(url) {
  const sheetId = googleFileId(url, "spreadsheet");
  if (sheetId) {
    return [
      `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv`,
      `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv`,
    ];
  }
  const docId = googleFileId(url, "document");
  if (docId) return [`https://docs.google.com/document/d/${docId}/export?format=txt`];
  return [];
}

async function readOptionalPublicText(url) {
  try {
    const fetched = await fetchPublicUrl(url, {
      limit: INSPECT_LIMIT,
      accept: "text/csv,text/plain,text/html,*/*;q=0.8",
      requireBody: false,
    });
    return fetched.body || "";
  } catch {
    return "";
  }
}

function normalizeHaystack(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function ordinalSuffix(num) {
  const value = Number(num);
  const mod100 = value % 100;
  if (mod100 >= 11 && mod100 <= 13) return "th";
  if (value % 10 === 1) return "st";
  if (value % 10 === 2) return "nd";
  if (value % 10 === 3) return "rd";
  return "th";
}

function tokenVariants(token) {
  const variants = new Set([token]);
  const numbered = token.match(/^(\d+)(st|nd|rd|th)$/);
  if (numbered) {
    variants.add(numbered[1]);
    if (NUM_TO_ORDINAL[numbered[1]]) variants.add(NUM_TO_ORDINAL[numbered[1]]);
  } else if (/^\d+$/.test(token)) {
    variants.add(`${token}${ordinalSuffix(token)}`);
    if (NUM_TO_ORDINAL[token]) variants.add(NUM_TO_ORDINAL[token]);
  } else if (ORDINAL_WORDS[token]) {
    const num = ORDINAL_WORDS[token];
    variants.add(num);
    variants.add(`${num}${ordinalSuffix(num)}`);
  }
  return [...variants];
}

export function parseDealStreet(street) {
  const tokens = normalizeHaystack(street).split(" ").filter(Boolean);
  const number = tokens.find((token) => /^\d+[a-z]?$/.test(token)) || "";
  const core = tokens.filter((token) => token !== number && !DIRECTIONALS.has(token) && !SUFFIXES.has(token));
  return {
    number,
    core,
    line: [number, ...core].filter(Boolean).join(" "),
    raw: normalizeHaystack(street),
  };
}

function haystackHasToken(haystack, token) {
  return tokenVariants(token).some((variant) => new RegExp(`(?:^| )${variant}(?: |$)`).test(haystack));
}

export function arvTextMatchesStreet(street, haystack) {
  const parsed = parseDealStreet(street);
  const text = normalizeHaystack(haystack);
  if (!text) return false;
  if (parsed.raw && text.includes(parsed.raw)) return true;
  if (parsed.line && text.includes(parsed.line)) return true;
  if (!parsed.number || !haystackHasToken(text, parsed.number)) return false;
  return parsed.core.some((token) => haystackHasToken(text, token));
}

export function arvAddressWarning(detectedTitle) {
  const title = String(detectedTitle || "").trim();
  if (title) {
    return `Possible error: this might be the wrong property or wrong address (sheet title: "${title}"). Please double-check the link.`;
  }
  return "Possible error — this might be the wrong property or wrong address";
}

export async function inspectArvAddress(url, street) {
  let html = "";
  let title = "";
  try {
    const fetched = await fetchPublicUrl(url, { limit: INSPECT_LIMIT, requireBody: false });
    html = fetched.body || "";
    title = extractHtmlTitle(html);
  } catch {
    html = "";
  }
  const extras = [];
  for (const derived of derivedGoogleUrls(url)) {
    extras.push(await readOptionalPublicText(derived));
  }
  const text = extractHtmlText(html);
  const extraText = extras.map((item) => (/<[a-z][\s\S]*>/i.test(item) ? extractHtmlText(item) : String(item || "").trim()));
  const combined = [title, text, url, ...extraText].filter(Boolean).join("\n");
  const readable = Boolean(title || text || extraText.some((item) => item));
  return {
    readable,
    matched: readable ? arvTextMatchesStreet(street, combined) : true,
    detectedTitle: title,
    title,
  };
}
