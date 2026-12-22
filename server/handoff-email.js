import { asBuffer, one } from "./db.js";
import { acqView, readHttpUrl } from "./logic.js";

const APP_URL = "https://ltd-process.apps.grok.bot";
const DOMAIN_CACHE_MS = 10 * 60 * 1000;
let domainCache = { at: 0, domains: null };

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function money(value) {
  if (value === null || value === undefined || value === "") return "";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Number(value));
}

function when(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  return text.replace("T", " ");
}

function stepLine(step, kind) {
  if (!step) return "";
  if (step.values?.answer === "yes") {
    return `Yes${step.values.datetime ? ` — ${when(step.values.datetime)}` : ""}`;
  }
  if (step.values?.answer === "no") {
    const asked = step.values.asked === "yes" ? "Yes" : step.values.asked === "no" ? "No" : "";
    return asked ? `No — Did you ask? ${asked}` : "No";
  }
  return kind;
}

function rows(deal) {
  const photos = deal.steps?.find((step) => step.key === "acq.photos");
  const house = deal.steps?.find((step) => step.key === "acq.openhouse");
  const rep = [deal.rep, deal.repEmail].filter(Boolean).join(" · ");
  return [
    ["Property address", deal.address],
    ["Acquisitions rep", rep],
    ["Seller", deal.seller],
    ["Seller email", deal.sellerEmail],
    ["Purchase price", money(deal.price)],
    ["Signed date", deal.date],
    ["Contract type", deal.contractType],
    ["Buyer entity", deal.buyer],
    ["Earnest money", money(deal.earnestMoney)],
    ["Closing timeline", deal.closing],
    ["Due diligence", deal.dueDiligence],
    ["Occupancy", deal.occupancy],
    ["Additional terms", deal.additionalTerms],
    ["ARV sheet", readHttpUrl(deal.arvSheetUrl)],
    ["Photos", stepLine(photos, "")],
    ["Photos link", readHttpUrl(deal.photosUrl)],
    ["Open house", stepLine(house, "")],
  ].filter(([, value]) => String(value || "").trim());
}

export function formatHandoffEmail(deal) {
  const subject = `TC Handoff: ${deal.address} (${deal.rep || "Unassigned"})`;
  const items = rows(deal);
  const text = [
    subject,
    "",
    ...items.map(([label, value]) => `${label}: ${value}`),
    "",
    `Open LTD Process: ${APP_URL}`,
  ].join("\n");
  const htmlRows = items.map(([label, value]) => {
    const safe = esc(value);
    const linked = /^https?:\/\//i.test(value)
      ? `<a href="${safe}" style="color:#1d4f91">${safe}</a>`
      : safe;
    return `<tr><td style="padding:6px 12px 6px 0;color:#5c6570;vertical-align:top">${esc(label)}</td><td style="padding:6px 0">${linked}</td></tr>`;
  }).join("");
  const html = `<!DOCTYPE html><html><body style="margin:0;background:#f4f6f8;font-family:Arial,sans-serif;color:#1b1f24">
    <div style="max-width:640px;margin:24px auto;background:#fff;border:1px solid #e3e7ec;border-radius:12px;padding:24px">
      <p style="margin:0 0 4px;font-size:12px;letter-spacing:.08em;color:#5c6570">LTD PROPERTY GROUP</p>
      <h1 style="margin:0 0 16px;font-size:22px">TC Handoff</h1>
      <table style="border-collapse:collapse;width:100%">${htmlRows}</table>
      <p style="margin:20px 0 0"><a href="${APP_URL}" style="color:#1d4f91">Open this deal in LTD Process</a></p>
    </div>
  </body></html>`;
  return { subject, text, html };
}

export function handoffRecipient() {
  return String(process.env.TC_HANDOFF_EMAIL || "dakota@selltoltd.com").trim();
}

async function signedContract(dealId) {
  const file = await one(
    "SELECT display_name, content, size FROM files WHERE deal_id = ? AND doc_type = 'Signed Contract' AND placeholder = 0 ORDER BY id DESC LIMIT 1",
    [dealId],
  );
  if (!file?.content) return null;
  const buffer = asBuffer(file.content);
  if (!buffer.length || buffer.length > 8 * 1024 * 1024) return null;
  return { filename: file.display_name || "Signed Contract.pdf", content: buffer };
}

function resendFailureReason(status, detail) {
  let message = String(detail || "").trim();
  try {
    const parsed = JSON.parse(message);
    message = String(parsed.message || parsed.error || parsed.name || message).trim();
  } catch {
    // Keep the raw Resend body when it is not JSON.
  }
  const clean = message.replace(/\s+/g, " ").slice(0, 400);
  return clean
    ? `Resend rejected the handoff email (${status}): ${clean}`
    : `Resend rejected the handoff email (${status}).`;
}

function resendHeaders() {
  return {
    Authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`,
    "Content-Type": "application/json",
  };
}

function pickVerifiedDomain(domains) {
  const verified = (domains || [])
    .filter((item) => item?.status === "verified" && String(item.name || "").trim())
    .map((item) => String(item.name).trim().toLowerCase());
  return verified.find((name) => name === "selltoltd.com") || verified[0] || "";
}

async function verifiedSendingDomain() {
  const now = Date.now();
  if (domainCache.domains && now - domainCache.at < DOMAIN_CACHE_MS) {
    return pickVerifiedDomain(domainCache.domains);
  }
  const response = await fetch("https://api.resend.com/domains", {
    headers: resendHeaders(),
  });
  const detail = await response.text();
  if (!response.ok) {
    console.error("Resend domain lookup failed", response.status, detail);
    domainCache = { at: now, domains: [] };
    return "";
  }
  let domains = [];
  try {
    const parsed = JSON.parse(detail);
    domains = Array.isArray(parsed?.data) ? parsed.data : Array.isArray(parsed) ? parsed : [];
  } catch {
    console.error("Resend domain lookup returned unreadable JSON", detail);
  }
  domainCache = { at: now, domains };
  return pickVerifiedDomain(domains);
}

export function resetHandoffDomainCache() {
  domainCache = { at: 0, domains: null };
}

export async function handoffFromAddress() {
  const explicit = process.env.TC_HANDOFF_FROM?.trim() || "";
  if (explicit) return explicit;
  const domain = await verifiedSendingDomain();
  if (domain) return `LTD Process <deals@${domain}>`;
  return "LTD Process <onboarding@resend.dev>";
}

async function sendWithResend({ to, from, subject, text, html, attachment }) {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: resendHeaders(),
    body: JSON.stringify({
      from,
      to: [to],
      subject,
      text,
      html,
      attachments: attachment ? [{ filename: attachment.filename, content: attachment.content.toString("base64") }] : undefined,
    }),
  });
  if (!response.ok) {
    const detail = await response.text();
    console.error("Resend rejected the handoff email", response.status, detail);
    const error = new Error(resendFailureReason(response.status, detail));
    error.status = response.status;
    throw error;
  }
}

async function sendWithSmtp({ to, from, subject, text, html, attachment }) {
  const nodemailer = await import("nodemailer");
  const port = Number(process.env.SMTP_PORT || 587);
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || "" } : undefined,
  });
  await transport.sendMail({
    from,
    to,
    subject,
    text,
    html,
    attachments: attachment ? [{ filename: attachment.filename, content: attachment.content }] : undefined,
  });
}

export async function sendHandoffEmail(dealId) {
  const to = handoffRecipient();
  if (!to || !to.includes("@")) return { sent: false, reason: "The handoff email address is not valid." };
  const deal = await acqView(dealId);
  const message = formatHandoffEmail(deal);
  const attachment = await signedContract(dealId);
  const resendKey = process.env.RESEND_API_KEY?.trim() || "";
  const smtpHost = process.env.SMTP_HOST?.trim() || "";
  if (!resendKey && !smtpHost) {
    return { sent: false, reason: "Add a Resend API key before the handoff email can be sent." };
  }
  try {
    const from = resendKey
      ? await handoffFromAddress()
      : (process.env.SMTP_FROM?.trim() || process.env.TC_HANDOFF_FROM?.trim() || process.env.SMTP_USER || "LTD Process <onboarding@resend.dev>");
    if (resendKey) await sendWithResend({ to, from, ...message, attachment });
    else await sendWithSmtp({ to, from, ...message, attachment });
    return { sent: true, to };
  } catch (error) {
    console.error("TC handoff email failed", error);
    const reason = String(error?.message || "").trim();
    return {
      sent: false,
      reason: reason || "The deal was pushed to TC, but the handoff email could not be sent.",
    };
  }
}
