import { asBuffer, one } from "./db.js";
import { HBS_EMAIL } from "./fields.js";
import { acqView, arvUnderwrittenLabel, readHttpUrl } from "./logic.js";

const DEFAULT_APP_URL = "https://ltd-process.apps.grok.bot";

export function appOrigin() {
  return String(process.env.APP_URL || process.env.LTD_APP_URL || DEFAULT_APP_URL).trim().replace(/\/$/, "") || DEFAULT_APP_URL;
}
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
  if (kind === "photos") {
    if (step.values?.sellerUnavailable === "yes") return "Seller not available for photos";
    if (step.values?.datetime) return when(step.values.datetime);
    if (step.values?.answer === "yes") return step.values.datetime ? when(step.values.datetime) : "Scheduled";
    if (step.values?.answer === "no") {
      const asked = step.values.asked === "yes" ? "Yes" : step.values.asked === "no" ? "No" : "";
      return asked ? `No — Did you ask? ${asked}` : "No";
    }
    return "";
  }
  if (kind === "openhouse") {
    if (step.values?.sellerUnavailable === "yes") return "Seller not available for open house";
    if (step.values?.datetime) return when(step.values.datetime);
    if (step.values?.asked === "yes" || step.values?.asked === "no" || step.values?.answer === "no") {
      return "Asked seller, not scheduled yet";
    }
    if (step.values?.answer === "yes") return "Scheduled";
    return "";
  }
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
    ["Additional Notes", deal.additionalNotes],
    ["ARV sheet", readHttpUrl(deal.arvSheetUrl)],
    ["Underwritten within last 2 weeks", arvUnderwrittenLabel(deal)],
    ["Photos", stepLine(photos, "photos") || (readHttpUrl(deal.photosUrl) ? "Provided via Photos link" : "")],
    ["Photos link", readHttpUrl(deal.photosUrl)],
    ["Open house", stepLine(house, "openhouse")],
  ].filter(([, value]) => String(value || "").trim());
}

export function formatHandoffEmail(deal) {
  const subject = `TC Handoff: ${deal.address} (${deal.rep || "Unassigned"})`;
  const items = rows(deal);
  const cancelUrl = deal.openHouseCalendarEventId && deal.openHouseCancelUrl
    ? String(deal.openHouseCancelUrl)
    : "";
  const text = [
    subject,
    "",
    ...items.flatMap(([label, value]) => {
      const line = `${label}: ${value}`;
      if (label === "Open house" && cancelUrl) return [line, `Cancel Open House: ${cancelUrl}`];
      return [line];
    }),
    "",
    `Open LTD Process: ${appOrigin()}`,
  ].join("\n");
  const htmlRows = items.map(([label, value]) => {
    const safe = esc(value);
    const linked = /^https?:\/\//i.test(value)
      ? `<a href="${safe}" style="color:#1d4f91">${safe}</a>`
      : safe;
    const extra = label === "Open house" && cancelUrl
      ? `<div style="margin-top:6px"><a href="${esc(cancelUrl)}" style="color:#1d4f91">Cancel Open House</a></div>`
      : "";
    return `<tr><td style="padding:6px 12px 6px 0;color:#5c6570;vertical-align:top">${esc(label)}</td><td style="padding:6px 0">${linked}${extra}</td></tr>`;
  }).join("");
  const html = `<!DOCTYPE html><html><body style="margin:0;background:#f4f6f8;font-family:Arial,sans-serif;color:#1b1f24">
    <div style="max-width:640px;margin:24px auto;background:#fff;border:1px solid #e3e7ec;border-radius:12px;padding:24px">
      <p style="margin:0 0 4px;font-size:12px;letter-spacing:.08em;color:#5c6570">LTD PROPERTY GROUP</p>
      <h1 style="margin:0 0 16px;font-size:22px">TC Handoff</h1>
      <table style="border-collapse:collapse;width:100%">${htmlRows}</table>
      <p style="margin:20px 0 0"><a href="${appOrigin()}" style="color:#1d4f91">Open this deal in LTD Process</a></p>
    </div>
  </body></html>`;
  return { subject, text, html };
}

export function handoffRecipient() {
  return String(process.env.TC_HANDOFF_EMAIL || "rocelie@selltoltd.com").trim();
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

export async function sendWithResend({ to, from, subject, text, html, attachment }) {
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

export async function sendWithSmtp({ to, from, subject, text, html, attachment }) {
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
  if (deal.openHouseCalendarEventId) {
    const { ensureOpenHouseCancelToken } = await import("./logic.js");
    const token = await ensureOpenHouseCancelToken(dealId);
    if (token) deal.openHouseCancelUrl = `${appOrigin()}/open-house/cancel/${encodeURIComponent(token)}`;
  }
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

export function repReadyRecipient(deal) {
  const direct = String(deal?.repEmail || deal?.acquisitions_rep_email || "").trim();
  if (direct.includes("@")) return direct;
  const fallback = String(HBS_EMAIL[deal?.rep || deal?.hbs_name] || "").trim();
  return fallback.includes("@") ? fallback : "";
}

export function formatRepReadyEmail(deal) {
  const address = deal.address || deal.street || "the property";
  const taskUrl = `${appOrigin()}/task/${deal.repToken || deal.rep_token || ""}`;
  const subject = `New Signed Contract Ready: ${address}`;
  const details = [
    ["Property address", address],
    ["Seller", deal.seller || deal.seller_name || ""],
    ["Purchase price", deal.price != null && deal.price !== "" ? money(deal.price) : money(deal.purchase_price)],
    ["Signed date", deal.date || deal.signed_date || ""],
    ["Acquisitions rep", deal.rep || deal.hbs_name || ""],
  ].filter(([, value]) => String(value || "").trim());
  const text = [
    subject,
    "",
    "Your signed contract from LTD AutoDoc is now in LTD Process and ready for your Acquisitions checklist: ARV Sheet, Photos, and Open House.",
    "",
    ...details.map(([label, value]) => `${label}: ${value}`),
    "",
    `Open your checklist: ${taskUrl}`,
  ].join("\n");
  const htmlRows = details.map(([label, value]) => (
    `<tr><td style="padding:6px 12px 6px 0;color:#5c6570;vertical-align:top">${esc(label)}</td><td style="padding:6px 0">${esc(value)}</td></tr>`
  )).join("");
  const html = `<!DOCTYPE html><html><body style="margin:0;background:#f4f6f8;font-family:Arial,sans-serif;color:#1b1f24">
    <div style="max-width:640px;margin:24px auto;background:#fff;border:1px solid #e3e7ec;border-radius:12px;padding:24px">
      <p style="margin:0 0 4px;font-size:12px;letter-spacing:.08em;color:#5c6570">LTD PROPERTY GROUP</p>
      <h1 style="margin:0 0 16px;font-size:22px">New Signed Contract Ready</h1>
      <p style="margin:0 0 16px">Your signed contract from LTD AutoDoc is now in <strong>LTD Process</strong> and ready for you to complete your Acquisitions checklist: ARV Sheet, Photos, and Open House.</p>
      <table style="border-collapse:collapse;width:100%">${htmlRows}</table>
      <p style="margin:24px 0 0"><a href="${esc(taskUrl)}" style="display:inline-block;background:#1d4f91;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px">Open your checklist</a></p>
      <p style="margin:12px 0 0"><a href="${esc(taskUrl)}" style="color:#1d4f91">${esc(taskUrl)}</a></p>
    </div>
  </body></html>`;
  return { subject, text, html, taskUrl };
}

const capturedAuthMail = [];

export function takeCapturedAuthMail() {
  return capturedAuthMail.splice(0, capturedAuthMail.length);
}

export function formatAuthEmail({ name, purpose, token }) {
  const setupUrl = `${appOrigin()}/setup/${token}`;
  const reset = purpose === "reset";
  const subject = reset ? "Reset your LTD Process password" : "Set up your LTD Process login";
  const greeting = name ? `Hi ${name},` : "Hi,";
  const action = reset ? "Reset your password" : "Set your password";
  const intro = reset
    ? "Use this one-time link to choose a new LTD Process password. It expires in 60 minutes."
    : "Use this one-time link to create your LTD Process login. It expires in 60 minutes.";
  const text = [greeting, "", intro, "", `${action}: ${setupUrl}`].join("\n");
  const html = `<!DOCTYPE html><html><body style="margin:0;background:#f4f6f8;font-family:Arial,sans-serif;color:#1b1f24">
    <div style="max-width:640px;margin:24px auto;background:#fff;border:1px solid #e3e7ec;border-radius:12px;padding:24px">
      <p style="margin:0 0 4px;font-size:12px;letter-spacing:.08em;color:#5c6570">LTD PROPERTY GROUP</p>
      <h1 style="margin:0 0 16px;font-size:22px">${esc(subject)}</h1>
      <p style="margin:0 0 16px">${esc(greeting)}</p>
      <p style="margin:0 0 16px">${esc(intro)}</p>
      <p style="margin:24px 0 0"><a href="${esc(setupUrl)}" style="display:inline-block;background:#1d4f91;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px">${esc(action)}</a></p>
      <p style="margin:12px 0 0"><a href="${esc(setupUrl)}" style="color:#1d4f91">${esc(setupUrl)}</a></p>
    </div>
  </body></html>`;
  return { subject, text, html, setupUrl };
}

export async function sendAuthEmail({ to, name, purpose, token }) {
  const message = formatAuthEmail({ name, purpose, token });
  if (process.env.LTD_CAPTURE_MAIL === "1") {
    capturedAuthMail.push({ to, purpose, token, ...message });
    return { sent: true, to };
  }
  const smtpHost = process.env.SMTP_HOST?.trim() || "";
  const resendKey = process.env.RESEND_API_KEY?.trim() || "";
  if (!smtpHost && !resendKey) {
    return { sent: false, reason: "Email is not configured." };
  }
  const from = smtpHost
    ? (process.env.SMTP_FROM?.trim() || process.env.SMTP_USER || "LTD Process <docs@selltoltd.com>")
    : await handoffFromAddress();
  if (smtpHost) await sendWithSmtp({ to, from, subject: message.subject, text: message.text, html: message.html });
  else await sendWithResend({ to, from, subject: message.subject, text: message.text, html: message.html });
  return { sent: true, to };
}

const capturedMagicMail = [];

export function takeCapturedMagicMail() {
  return capturedMagicMail.splice(0, capturedMagicMail.length);
}

export function formatMagicLinkEmail({ name, token }) {
  const signInUrl = `${appOrigin()}/api/auth/magic-link?token=${encodeURIComponent(token)}`;
  const subject = "Sign in to LTD Process";
  const greeting = name ? `Hi ${name},` : "Hi,";
  const intro = "Use this one-time link to sign in to LTD Process. It expires in 15 minutes.";
  const text = [greeting, "", intro, "", `Sign in to LTD Process: ${signInUrl}`].join("\n");
  const html = `<!DOCTYPE html><html><body style="margin:0;background:#f4f6f8;font-family:Arial,sans-serif;color:#1b1f24">
    <div style="max-width:640px;margin:24px auto;background:#fff;border:1px solid #e3e7ec;border-radius:12px;padding:24px">
      <p style="margin:0 0 4px;font-size:12px;letter-spacing:.08em;color:#5c6570">LTD PROPERTY GROUP</p>
      <h1 style="margin:0 0 16px;font-size:22px">Sign in to LTD Process</h1>
      <p style="margin:0 0 16px">${esc(greeting)}</p>
      <p style="margin:0 0 16px">${esc(intro)}</p>
      <p style="margin:24px 0 0"><a href="${esc(signInUrl)}" style="display:inline-block;background:#1d4f91;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px">Sign in to LTD Process</a></p>
      <p style="margin:12px 0 0"><a href="${esc(signInUrl)}" style="color:#1d4f91">${esc(signInUrl)}</a></p>
    </div>
  </body></html>`;
  return { subject, text, html, signInUrl };
}

export async function sendMagicLinkEmail({ to, name, token }) {
  const message = formatMagicLinkEmail({ name, token });
  if (process.env.LTD_CAPTURE_MAIL === "1") {
    capturedMagicMail.push({ to, token, ...message });
    return { sent: true, to };
  }
  const smtpHost = process.env.SMTP_HOST?.trim() || "";
  const resendKey = process.env.RESEND_API_KEY?.trim() || "";
  if (!smtpHost && !resendKey) {
    return { sent: false, reason: "Email is not configured." };
  }
  const from = smtpHost
    ? (process.env.SMTP_FROM?.trim() || process.env.SMTP_USER || "LTD Process <docs@selltoltd.com>")
    : await handoffFromAddress();
  if (smtpHost) await sendWithSmtp({ to, from, subject: message.subject, text: message.text, html: message.html });
  else await sendWithResend({ to, from, subject: message.subject, text: message.text, html: message.html });
  return { sent: true, to };
}

const capturedUnderwriteMail = [];

export function takeCapturedUnderwriteMail() {
  return capturedUnderwriteMail.splice(0, capturedUnderwriteMail.length);
}

export function arvUnderwriteRecipient() {
  return "kane@selltoltd.com";
}

export function formatArvUnderwriteEmail(deal) {
  const address = deal.address || deal.street || "the property";
  const arvLink = readHttpUrl(deal.arvSheetUrl || deal.arv_sheet_url);
  const rep = [deal.rep || deal.hbs_name, deal.repEmail || deal.acquisitions_rep_email].filter(Boolean).join(" · ");
  const subject = `Please underwrite: ${address}`;
  const details = [
    ["ARV sheet", arvLink],
    ["Property address", address],
    ["Acquisitions rep", rep],
    ["Seller", deal.seller || deal.seller_name || ""],
    ["Purchase price", deal.price != null && deal.price !== "" ? money(deal.price) : money(deal.purchase_price)],
    ["Additional Notes", deal.additionalNotes || deal.additional_notes || ""],
  ].filter(([, value]) => String(value || "").trim());
  const text = [
    subject,
    "",
    "Please underwrite this property. It has not been underwritten within the last 2 weeks.",
    "",
    `ARV sheet: ${arvLink}`,
    "",
    ...details.filter(([label]) => label !== "ARV sheet").map(([label, value]) => `${label}: ${value}`),
    "",
    `Open LTD Process: ${appOrigin()}`,
  ].join("\n");
  const htmlRows = details.map(([label, value]) => {
    const safe = esc(value);
    const linked = /^https?:\/\//i.test(value)
      ? `<a href="${safe}" style="color:#1d4f91">${safe}</a>`
      : safe;
    const weight = label === "ARV sheet" ? "font-weight:700" : "";
    return `<tr><td style="padding:6px 12px 6px 0;color:#5c6570;vertical-align:top;${weight}">${esc(label)}</td><td style="padding:6px 0;${weight}">${linked}</td></tr>`;
  }).join("");
  const html = `<!DOCTYPE html><html><body style="margin:0;background:#f4f6f8;font-family:Arial,sans-serif;color:#1b1f24">
    <div style="max-width:640px;margin:24px auto;background:#fff;border:1px solid #e3e7ec;border-radius:12px;padding:24px">
      <p style="margin:0 0 4px;font-size:12px;letter-spacing:.08em;color:#5c6570">LTD PROPERTY GROUP</p>
      <h1 style="margin:0 0 16px;font-size:22px">Please underwrite this property</h1>
      <p style="margin:0 0 16px">It has not been underwritten within the last 2 weeks.</p>
      <p style="margin:0 0 16px"><strong>ARV sheet:</strong> <a href="${esc(arvLink)}" style="color:#1d4f91">${esc(arvLink)}</a></p>
      <table style="border-collapse:collapse;width:100%">${htmlRows}</table>
      <p style="margin:20px 0 0"><a href="${appOrigin()}" style="color:#1d4f91">Open this deal in LTD Process</a></p>
    </div>
  </body></html>`;
  return { subject, text, html, arvLink };
}

export async function sendArvUnderwriteEmail(dealId) {
  const to = arvUnderwriteRecipient();
  const deal = await acqView(dealId);
  const arvLink = readHttpUrl(deal.arvSheetUrl);
  if (!arvLink) return { sent: false, reason: "Add the ARV sheet link to send to Kane for underwriting" };
  const message = formatArvUnderwriteEmail(deal);
  if (process.env.LTD_CAPTURE_MAIL === "1") {
    capturedUnderwriteMail.push({ to, from: process.env.SMTP_FROM?.trim() || "LTD Process <docs@selltoltd.com>", ...message });
    return { sent: true, to };
  }
  if (process.env.LTD_UNDERWRITE_MAIL_FAIL === "1") {
    return { sent: false, reason: "Could not email Kane to underwrite. The No answer is saved." };
  }
  const smtpHost = process.env.SMTP_HOST?.trim() || "";
  if (!smtpHost) {
    return { sent: false, reason: "Email is not configured. The No answer is saved." };
  }
  try {
    const from = process.env.SMTP_FROM?.trim() || "LTD Process <docs@selltoltd.com>";
    await sendWithSmtp({ to, from, subject: message.subject, text: message.text, html: message.html });
    return { sent: true, to };
  } catch (error) {
    console.error("ARV underwrite email failed", error);
    return { sent: false, reason: "Could not email Kane to underwrite. The No answer is saved." };
  }
}

export async function sendRepReadyEmail(dealId) {
  const deal = await acqView(dealId);
  const to = repReadyRecipient(deal);
  if (!to) return { sent: false, reason: "No acquisitions rep email is available." };
  const message = formatRepReadyEmail(deal);
  const resendKey = process.env.RESEND_API_KEY?.trim() || "";
  const smtpHost = process.env.SMTP_HOST?.trim() || "";
  if (!resendKey && !smtpHost) {
    return { sent: false, reason: "Add a Resend API key before the rep email can be sent." };
  }
  try {
    const from = resendKey
      ? await handoffFromAddress()
      : (process.env.SMTP_FROM?.trim() || process.env.TC_HANDOFF_FROM?.trim() || process.env.SMTP_USER || "LTD Process <onboarding@resend.dev>");
    if (resendKey) await sendWithResend({ to, from, subject: message.subject, text: message.text, html: message.html });
    else await sendWithSmtp({ to, from, subject: message.subject, text: message.text, html: message.html });
    return { sent: true, to };
  } catch (error) {
    console.error("Rep ready email failed", error);
    return { sent: false, reason: String(error?.message || "The rep email could not be sent.") };
  }
}
