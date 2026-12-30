import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ltd-test-"));
process.env.LTD_PGLITE_DIR = dir;
process.env.PORT = "0";
process.env.INTAKE_API_KEY = "intake-test-key";
delete process.env.MANAGER_PASSCODE;
process.env.MANAGER_SETUP_CODE = "one-time-setup-code";
process.env.LTD_CAPTURE_MAIL = "1";
process.env.RESIMPLI_SYNC_RETRY_DELAYS_MS = "30,40,50,60,70,80";
process.env.RESIMPLI_SYNC_SWEEP_MS = "40";
process.env.RESIMPLI_SYNC_STARTUP_DELAY_MS = "10";
process.env.RESIMPLI_SYNC_MAX_ATTEMPTS = "10";

const { default: app } = await import("../server.js");
const { default: handler, applyRequestUrl } = await import("../api/index.js");
const { createServer } = await import("node:http");
const { buildPdf } = await import("./pdf.js");

const rewritten = { url: "/api/index?__ltd_path=deals/1/tasks/2&x=1", headers: {} };
applyRequestUrl(rewritten);
if (rewritten.url !== "/api/deals/1/tasks/2?x=1") {
  console.error("FAIL rewrite restores nested api path", rewritten.url);
  process.exit(1);
}
const rewrittenTask = { url: "/api/index?__ltd_path=task/abc123tokenvalueabc123tokenvalue/submit", headers: {} };
applyRequestUrl(rewrittenTask);
if (rewrittenTask.url !== "/api/task/abc123tokenvalueabc123tokenvalue/submit") {
  console.error("FAIL rewrite keeps /api/task submit on the API", rewrittenTask.url);
  process.exit(1);
}
const rewrittenChecklist = { url: "/api/index?__ltd_path=checklist/abc123tokenvalueabc123tokenvalue/submit", headers: {} };
applyRequestUrl(rewrittenChecklist);
if (rewrittenChecklist.url !== "/api/checklist/abc123tokenvalueabc123tokenvalue/submit") {
  console.error("FAIL rewrite keeps /api/checklist submit on the API", rewrittenChecklist.url);
  process.exit(1);
}
const rewrittenCancel = { url: "/api/index?__ltd_path=open-house/cancel/abc", headers: {} };
applyRequestUrl(rewrittenCancel);
if (rewrittenCancel.url !== "/open-house/cancel/abc") {
  console.error("FAIL rewrite keeps open house cancel pages outside /api", rewrittenCancel.url);
  process.exit(1);
}

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let failed = 0;

function assert(cond, message) {
  if (!cond) {
    failed += 1;
    console.error("FAIL", message);
  } else {
    console.log("ok", message);
  }
}

async function answerArvUnderwritten(deal, answer = "yes") {
  const step = (deal.steps || []).find((item) => item.key === "acq.arv");
  const response = await fetch(`${base}/api/deals/${deal.id}/tasks/${step.id}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ underwritten: answer }),
  });
  return { response, body: await response.json() };
}

const healthRes = await fetch(`${base}/api/health`);
const health = await healthRes.json();
assert(healthRes.ok && health.ok === true && health.externalWrites === undefined, "health is json");

const routed = createServer(handler);
await new Promise((resolve) => routed.listen(0, "127.0.0.1", resolve));
const routedBase = `http://127.0.0.1:${routed.address().port}`;
const viaRewrite = await fetch(`${routedBase}/api/index?__ltd_path=health`);
assert(viaRewrite.ok && (await viaRewrite.text()).startsWith("{"), "rewritten /api/health is json");
routed.close();

const locked = await fetch(`${base}/api/deals`);
assert(locked.status === 401, "the deal list requires an account");
const guessed = await fetch(`${base}/api/files/1`);
assert(guessed.status === 401, "an unauthenticated file download is rejected");
const signedOutLogout = await fetch(`${base}/api/auth/logout`, { method: "POST" });
assert(signedOutLogout.ok, "sign out still succeeds when the session is already gone");

const status = await fetch(`${base}/api/auth/setup-status`).then((res) => res.json());
assert(status.needsSetup === false, "the public desk does not advertise first-time setup");
const setupClosed = await fetch(`${base}/api/auth/setup`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Desk Manager", email: "desk.manager@selltoltd.com", password: "correct-horse", setupCode: process.env.MANAGER_SETUP_CODE }),
});
assert(setupClosed.status === 404, "public first-time setup is closed");
const { createFirstManager } = await import("./access.js");
await createFirstManager({ name: "Desk Manager", email: "desk.manager@selltoltd.com", password: "correct-horse" });

const wrong = await fetch(`${base}/api/auth/session`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "desk.manager@selltoltd.com", password: "wrong-password" }),
});
assert(wrong.status === 401, "a wrong password is rejected");
const login = await fetch(`${base}/api/auth/session`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "desk.manager@selltoltd.com", password: "correct-horse" }),
});
const cookies = typeof login.headers.getSetCookie === "function" ? login.headers.getSetCookie() : [];
const cookie = cookies.map((item) => item.split(";")[0]).join("; ");
assert(login.ok && cookie.includes("ltd_session="), "login sets a session cookie");
assert(/HttpOnly/i.test(cookies.join(" ")) && /SameSite=Lax/i.test(cookies.join(" ")), "session cookie is HttpOnly and SameSite=Lax");
const nativeFetch = globalThis.fetch;
function mockPublicLink(url) {
  const target = String(url);
  if (target.includes("private-login")) {
    return new Response(null, { status: 302, headers: { Location: "https://accounts.google.com/ServiceLogin?continue=" + encodeURIComponent(target) } });
  }
  if (target.includes("accounts.google.com") || target.includes("ServiceLogin")) {
    return new Response("<html>Sign in to continue</html>", { status: 200, headers: { "content-type": "text/html" } });
  }
  if (target.includes("private-403")) {
    return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain" } });
  }
  if (target.includes("private-access")) {
    return new Response("<html><body>You need access. Request access to this file.</body></html>", { status: 200, headers: { "content-type": "text/html" } });
  }
  if (target.includes("nathan-calendar-bridge.test")) return null;
  if (target.includes("match-title-arv")) {
    return new Response("<html><head><title>ARV 419 W Pontiac St</title></head><body>Public sheet</body></html>", { status: 200, headers: { "content-type": "text/html" } });
  }
  if (target.includes("match-csv-arv") && (target.includes("export?format=csv") || target.includes("gviz/tq"))) {
    return new Response("Address,Notes\n419 West Pontiac Street,comps\n", { status: 200, headers: { "content-type": "text/csv" } });
  }
  if (target.includes("match-csv-arv")) {
    return new Response("<html><head><title>Untitled spreadsheet</title></head><body>Public sheet</body></html>", { status: 200, headers: { "content-type": "text/html" } });
  }
  if (target.includes("mismatch-arv") && (target.includes("export?format=csv") || target.includes("gviz/tq"))) {
    return new Response("Address,Notes\n12 Other Rd,none\n", { status: 200, headers: { "content-type": "text/csv" } });
  }
  if (target.includes("mismatch-arv")) {
    return new Response("<html><head><title>Wrong Property ARV</title></head><body>Comps for another house</body></html>", { status: 200, headers: { "content-type": "text/html" } });
  }
  if (target.includes("unreadable-arv") && (target.includes("/export") || target.includes("gviz/tq"))) {
    return new Response("", { status: 500, headers: { "content-type": "text/plain" } });
  }
  if (target.includes("unreadable-arv")) {
    return new Response("<html><head></head><body></body></html>", { status: 200, headers: { "content-type": "text/html" } });
  }
  if (target.includes("numbered-arv")) {
    return new Response("<html><head><title>ARV for 88 Fourth Street</title></head><body>88 4th</body></html>", { status: 200, headers: { "content-type": "text/html" } });
  }
  if (/^https?:\/\//i.test(target) && !target.startsWith(base) && !target.startsWith("https://api.resend.com")) {
    return new Response("<html><head></head><body></body></html>", { status: 200, headers: { "content-type": "text/html" } });
  }
  return null;
}
globalThis.fetch = (url, options = {}) => {
  const mocked = mockPublicLink(url);
  if (mocked) return Promise.resolve(mocked);
  if (cookie && String(url).startsWith(base)) {
    const headers = new Headers(options.headers || {});
    if (!headers.has("cookie")) headers.set("cookie", cookie);
    options = { ...options, headers };
  }
  return nativeFetch(url, options);
};

const me = await fetch(`${base}/api/me`).then((res) => res.json());
assert(me.role === "manager" && me.email === "desk.manager@selltoltd.com", "login opens the manager account");
const empty = await fetch(`${base}/api/deals`).then((res) => res.json());
assert(Array.isArray(empty.deals) && empty.deals.length === 0, "startup does not seed a real contract");
assert(["Andrew", "LTD", "Kane", "Jonny", "Mike", "Dominick", "Dakota", "Rocelie", "Daphne"].every((name) => empty.reps.includes(name)), "rep list includes the AutoDoc team");
assert(!["Devin", "Nadine", "Ryan", "AE", "DA", "AE & DA"].some((name) => empty.reps.includes(name)), "retired reps are not listed");
const { many: listedMany, one: listedOne, run: listedRun } = await import("./db.js");
const savedReps = await listedMany("SELECT name, email FROM reps");
assert(savedReps.some((row) => row.name === "Dakota" && row.email === "dakota@selltoltd.com"), "startup persists Dakota on the rep list");
assert(savedReps.some((row) => row.name === "Kane" && row.email === "kane@selltoltd.com"), "startup persists Kane on the rep list");
const kaneStartup = await listedOne("SELECT role, email, password_hash FROM users WHERE lower(email) = ?", ["kane@selltoltd.com"]);
assert(kaneStartup?.role === "manager" && kaneStartup?.email === "kane@selltoltd.com" && !kaneStartup?.password_hash, "startup persists Kane as a manager without creating a password");
const rocelieStartup = await listedOne("SELECT role, email, password_hash FROM users WHERE lower(email) = ?", ["rocelie@selltoltd.com"]);
assert(rocelieStartup?.role === "manager" && !rocelieStartup?.password_hash, "startup still persists Rocelie as a manager without creating a password");
await listedMany(
  "INSERT INTO reps (name, email) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET email = excluded.email RETURNING name",
  ["Ryan", "ryan@selltoltd.com"],
);
await listedMany(
  "INSERT INTO reps (name, email) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET email = excluded.email RETURNING name",
  ["AE", ""],
);
const afterRetiredInsert = await fetch(`${base}/api/deals`).then((res) => res.json());
assert(!["Devin", "Nadine", "Ryan", "AE", "DA", "AE & DA"].some((name) => afterRetiredInsert.reps.includes(name)), "retired reps stay off the list even if a leftover row exists");
assert(["Dakota", "Kane"].every((name) => afterRetiredInsert.reps.includes(name)), "Dakota and Kane stay listed when no deal is assigned to them");

const added = await fetch(`${base}/api/accounts`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Team Member", email: "teammate@selltoltd.com", password: "team-password", role: "team" }),
});
assert(added.status === 201, "a manager can add a team account");

const created = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "419 W Pontiac St", hbsName: "Andrew", purchasePrice: "55000", dateUc: "2026-12-17" }),
});
const createdBody = await created.json();
assert(created.status === 201 && createdBody.steps.length === 3, "a signed-in manager can create a deal");
assert(createdBody.repToken.length >= 32, "rep links use a long unguessable token");
const arv = createdBody.steps.find((step) => step.key === "acq.arv");
const photos = createdBody.steps.find((step) => step.key === "acq.photos");
const house = createdBody.steps.find((step) => step.key === "acq.openhouse");
const rewriteApp = createServer(handler);
await new Promise((resolve) => rewriteApp.listen(0, "127.0.0.1", resolve));
const rewriteBase = `http://127.0.0.1:${rewriteApp.address().port}`;
const rewrittenTaskLogin = await nativeFetch(`${rewriteBase}/api/index?__ltd_path=task/${createdBody.repToken}/login`);
const rewrittenTaskLoginBody = await rewrittenTaskLogin.json().catch(() => ({}));
assert(rewrittenTaskLogin.ok && rewrittenTaskLoginBody.email === "andrew@selltoltd.com", "rewritten /api/task login stays on the deal API");
const rewrittenChecklistLogin = await nativeFetch(`${rewriteBase}/api/checklist/${createdBody.repToken}/login`);
assert(rewrittenChecklistLogin.ok, "rewritten /api/checklist login stays on the deal API");
const rewrittenTaskSubmit = await nativeFetch(`${rewriteBase}/api/task/${createdBody.repToken}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json", cookie },
  body: JSON.stringify({ step: "acq.photos", sellerUnavailable: "yes" }),
});
const rewrittenTaskSubmitBody = await rewrittenTaskSubmit.json().catch(() => ({}));
assert(rewrittenTaskSubmit.ok && rewrittenTaskSubmitBody.deal?.steps?.find((step) => step.key === "acq.photos")?.values?.sellerUnavailable === "yes", "rewritten /api/task submit can mark seller not available for photos");
const rewrittenChecklistSubmit = await nativeFetch(`${rewriteBase}/api/checklist/${createdBody.repToken}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json", cookie },
  body: JSON.stringify({ step: "acq.openhouse", sellerUnavailable: "yes" }),
});
const rewrittenChecklistSubmitBody = await rewrittenChecklistSubmit.json().catch(() => ({}));
assert(rewrittenChecklistSubmit.ok && rewrittenChecklistSubmitBody.deal?.steps?.find((step) => step.key === "acq.openhouse")?.values?.sellerUnavailable === "yes", "rewritten /api/checklist submit can mark seller not available for open house");
await fetch(`${base}/api/deals/${createdBody.id}/tasks/${photos.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "" }),
});
await fetch(`${base}/api/deals/${createdBody.id}/tasks/${house.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "" }),
});
rewriteApp.close();

const pdf = buildPdf(["ARV sheet", "419 W Pontiac St", "Property condition is filled out"]);
const upload = new FormData();
upload.set("payload", "{}");
upload.set("files", new Blob([pdf], { type: "application/pdf" }), "ARV.pdf");
const arvSubmit = await fetch(`${base}/api/deals/${createdBody.id}/tasks/${arv.id}/submit`, { method: "POST", body: upload });
const arvBody = await arvSubmit.json();
assert(arvSubmit.status === 422 && !arvBody.deal.steps.find((step) => step.key === "acq.arv").done, "an uploaded file does not complete the ARV step");
const pontiacLink = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/pontiac-arv" }),
});
const pontiacSaved = await pontiacLink.json();
assert(pontiacLink.ok && pontiacSaved.arvSheetUrl && !pontiacSaved.steps.find((step) => step.key === "acq.arv").done, "an ARV link alone does not complete the step until the underwriting question is answered");
const pontiacAnswered = await answerArvUnderwritten(createdBody, "yes");
assert((pontiacAnswered.response.ok || pontiacAnswered.response.status === 422) && pontiacAnswered.body.deal.steps.find((step) => step.key === "acq.arv").done && pontiacAnswered.body.deal.arvUnderwritten === "yes", "answering Yes with an ARV link completes the ARV step");

const photosEarly = await fetch(`${base}/api/deals/${createdBody.id}/tasks/${photos.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({}),
});
const photosEarlyBody = await photosEarly.json();
assert(photosEarly.status === 422 && /Pick a scheduled photo date/.test(photosEarlyBody.missing?.[0]?.message || ""), "photos no longer requires Yes/No or Did you ask");
const photosLink = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photosUrl: "https://photos.example.com/pontiac" }),
});
assert(photosLink.ok && (await photosLink.json()).steps.find((step) => step.key === "acq.photos").done, "an existing photos link completes the Photos step");
const photosOnlyDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "9 Photos Link Ave", hbsName: "Andrew", purchasePrice: "43000", dateUc: "2026-12-17" }),
});
const photosOnlyBody = await photosOnlyDeal.json();
await fetch(`${base}/api/deals/${photosOnlyBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/photos-only-arv" }),
});
await answerArvUnderwritten(photosOnlyBody, "yes");
await fetch(`${base}/api/deals/${photosOnlyBody.id}/tasks/${photosOnlyBody.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ asked: "yes" }),
});
const photosOnlySave = await fetch(`${base}/api/deals/${photosOnlyBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photosUrl: "https://photos.example.com/link-only" }),
});
const photosOnlySaved = await photosOnlySave.json();
assert(photosOnlySave.ok && photosOnlySaved.photosUrl === "https://photos.example.com/link-only" && photosOnlySaved.steps.find((step) => step.key === "acq.photos").done, "pasting a valid photos link auto-saves and completes Photos");
assert(photosOnlySaved.ready && !photosOnlySaved.photoSlotStartIso && photosOnlySaved.steps.find((step) => step.key === "acq.photos").values.sellerUnavailable !== "yes", "a photos link satisfies Push to TC without a Nathan date or seller-unavailable");
assert(photosOnlySaved.photosUrl === "https://photos.example.com/link-only", "the deal view includes the photos link when no date was booked");
const photosOnlyClear = await fetch(`${base}/api/deals/${photosOnlyBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photosUrl: "" }),
});
const photosOnlyCleared = await photosOnlyClear.json();
assert(photosOnlyClear.ok && !photosOnlyCleared.photosUrl && !photosOnlyCleared.steps.find((step) => step.key === "acq.photos").done && !photosOnlyCleared.ready, "clearing the photos link with no date and no seller-unavailable marks Photos incomplete");
await fetch(`${base}/api/deals/${photosOnlyBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photosUrl: "https://photos.example.com/link-only" }),
});
const houseDone = await fetch(`${base}/api/deals/${createdBody.id}/tasks/${house.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "yes", datetime: "2026-12-20T15:30" }),
});
const houseBody = await houseDone.json();
assert(houseDone.ok && houseBody.deal.ready, "all three steps are ready for TC");
const houseBlankDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "8 Open House Ave", hbsName: "Andrew", purchasePrice: "36000", dateUc: "2026-12-17" }),
});
const houseBlankBody = await houseBlankDeal.json();
const houseBlank = await fetch(`${base}/api/deals/${houseBlankBody.id}/tasks/${houseBlankBody.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({}),
});
assert(houseBlank.status === 422, "open house no longer requires Yes/No");
const houseAsked = await fetch(`${base}/api/deals/${houseBlankBody.id}/tasks/${houseBlankBody.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ asked: "yes" }),
});
assert(houseAsked.ok && (await houseAsked.json()).deal.steps.find((step) => step.key === "acq.openhouse").done, "asking the seller without a time still completes Open House");
const sent = await fetch(`${base}/api/deals/${createdBody.id}/sent`, { method: "POST" });
const sentBody = await sent.json();
assert(sent.ok && sentBody.sent && sentBody.sentAt, "mark sent to TC stays in the app");
assert(sentBody.emailStatus?.sent === false && /Resend API key/.test(sentBody.emailStatus.reason || ""), "push to TC reports that the handoff email is not configured");
assert(sent.ok && sentBody.sent && sentBody.resimpliSyncStatus === "pending", "missing REsimpli webhook config still marks Push to TC pending");
const { formatHandoffEmail, handoffRecipient } = await import("./handoff-email.js");
delete process.env.TC_HANDOFF_EMAIL;
assert(handoffRecipient() === "rocelie@selltoltd.com", "Push to TC handoff email defaults to Rocelie");
process.env.TC_HANDOFF_EMAIL = "  override-tc@example.com  ";
assert(handoffRecipient() === "override-tc@example.com", "TC_HANDOFF_EMAIL overrides the default handoff recipient");
delete process.env.TC_HANDOFF_EMAIL;
const photosOnlyMail = formatHandoffEmail(photosOnlySaved);
assert(photosOnlyMail.text.includes("Photos: Provided via Photos link") && photosOnlyMail.text.includes("Photos link: https://photos.example.com/link-only"), "the TC handoff email shows Photos provided via the Photos link when no date was booked");
const houseMail = formatHandoffEmail({
  address: "8 Open House Ave",
  rep: "Andrew",
  steps: [{ key: "acq.openhouse", values: { datetime: "2026-12-30T16:00" } }],
});
assert(houseMail.text.includes("Open house: 2026-12-30 16:00"), "the TC handoff email includes the scheduled open house time");
assert(!houseMail.text.includes("Cancel Open House") && !houseMail.html.includes("Cancel Open House"), "the TC handoff email omits the cancel link when no Kane open house event exists");
const bookedHouseMail = formatHandoffEmail({
  address: "8 Open House Ave",
  rep: "Andrew",
  openHouseCalendarEventId: "evt-house-mail",
  openHouseCancelUrl: "https://ltd-process.apps.grok.bot/open-house/cancel/test-cancel-token-value-32chars",
  steps: [{ key: "acq.openhouse", values: { datetime: "2026-12-30T16:00" } }],
});
assert(bookedHouseMail.text.includes("Open house: 2026-12-30 16:00") && bookedHouseMail.text.includes("Cancel Open House: https://ltd-process.apps.grok.bot/open-house/cancel/test-cancel-token-value-32chars"), "the TC handoff email includes a cancel link under the open house time");
assert(bookedHouseMail.html.includes("Cancel Open House") && bookedHouseMail.html.includes("/open-house/cancel/test-cancel-token-value-32chars"), "the TC handoff HTML places the cancel link with the open house row");
const formatted = formatHandoffEmail({
  address: "419 W Pontiac St",
  rep: "Andrew",
  repEmail: "andrew@selltoltd.com",
  seller: "Sample Seller",
  price: 55000,
  arvSheetUrl: "https://docs.google.com/spreadsheets/d/pontiac-arv",
  arvUnderwritten: "yes",
  steps: [
    { key: "acq.photos", values: { datetime: "2026-12-29T10:00" } },
    { key: "acq.openhouse", values: { answer: "yes", datetime: "2026-12-20T15:30" } },
  ],
});
assert(formatted.subject === "TC Handoff: 419 W Pontiac St (Andrew)", "handoff subject names the property and rep");
assert(formatted.text.includes("ARV sheet: https://docs.google.com/spreadsheets/d/pontiac-arv") && formatted.text.includes("Underwritten within last 2 weeks: Yes") && formatted.text.includes("Photos: 2026-12-29 10:00") && formatted.html.includes("Open this deal in LTD Process"), "handoff email includes the checklist and desk link");
assert(!formatted.text.includes("Seller email:"), "blank handoff fields are omitted");
assert(!formatted.text.includes("Additional Notes:"), "blank additional notes stay out of the handoff email");
const notedMail = formatHandoffEmail({
  address: "419 W Pontiac St",
  rep: "Andrew",
  additionalNotes: "Lockbox is on the side gate.",
  arvSheetUrl: "https://docs.google.com/spreadsheets/d/pontiac-arv",
  steps: [],
});
assert(notedMail.text.includes("Additional Notes: Lockbox is on the side gate.") && notedMail.html.includes("Lockbox is on the side gate."), "filled additional notes appear in the handoff email");
const mocked = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "12 Mock Mail St", hbsName: "Andrew", purchasePrice: "41000", dateUc: "2026-12-17" }),
});
const mockedBody = await mocked.json();
await fetch(`${base}/api/deals/${mockedBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/mock-arv" }),
});
await answerArvUnderwritten(mockedBody, "yes");
const mockPhotos = mockedBody.steps.find((step) => step.key === "acq.photos");
const mockHouse = mockedBody.steps.find((step) => step.key === "acq.openhouse");
await fetch(`${base}/api/deals/${mockedBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photosUrl: "https://photos.example.com/mock" }),
});
await fetch(`${base}/api/deals/${mockedBody.id}/tasks/${mockHouse.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "yes", datetime: "2026-12-20T15:30" }),
});
const priorFetch = globalThis.fetch;
const { resetHandoffDomainCache } = await import("./handoff-email.js");
process.env.RESEND_API_KEY = "re_test_key";
resetHandoffDomainCache();
let domainLookups = 0;
let lastFrom = "";
let lastTo = "";
let lastAttachments = [];
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("https://api.resend.com/domains")) {
    domainLookups += 1;
    return new Response(JSON.stringify({
      object: "list",
      data: [
        { name: "other.example", status: "verified" },
        { name: "selltoltd.com", status: "verified" },
        { name: "pending.example", status: "pending" },
      ],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (target.startsWith("https://api.resend.com/emails")) {
    const payload = JSON.parse(options.body || "{}");
    lastFrom = payload.from || "";
    lastTo = Array.isArray(payload.to) ? payload.to[0] || "" : String(payload.to || "");
    lastAttachments = Array.isArray(payload.attachments) ? payload.attachments : [];
    return new Response(JSON.stringify({
      statusCode: 403,
      name: "validation_error",
      message: "You can only send testing emails to your own email address (owner@example.com). To send emails to other recipients, please verify a domain at resend.com/domains, and change the `from` address to an email using this domain.",
    }), { status: 403, headers: { "Content-Type": "application/json" } });
  }
  return priorFetch(url, options);
};
const rejected = await fetch(`${base}/api/deals/${mockedBody.id}/sent`, { method: "POST" });
const rejectedBody = await rejected.json();
assert(rejected.ok && rejectedBody.sent, "a Resend rejection still leaves the deal pushed to TC");
assert(lastFrom === "LTD Process <deals@selltoltd.com>", "a verified selltoltd.com domain is used as the from address");
assert(lastTo === "rocelie@selltoltd.com", "Push to TC sends the handoff email to Rocelie");
assert(domainLookups === 1, "verified domains are looked up before sending");
const attachPdf = buildPdf(["Signed contract", "18 Attach Mail St"]);
const attachIntake = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-intake-key": process.env.INTAKE_API_KEY },
  body: JSON.stringify({
    property_address: "18 Attach Mail St",
    acquisitions_rep: "Andrew",
    docusign_envelope_id: "ENV-ATTACH-MAIL",
    signed_contract_pdf_base64: Buffer.from(attachPdf).toString("base64"),
    signed_contract_filename: "attach-contract.pdf",
  }),
});
const attachBody = await attachIntake.json();
await fetch(`${base}/api/deals/${attachBody.deal.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    arvSheetUrl: "https://docs.google.com/spreadsheets/d/attach-arv",
    photosUrl: "https://photos.example.com/attach",
  }),
});
await answerArvUnderwritten(attachBody.deal, "yes");
await fetch(`${base}/api/deals/${attachBody.deal.id}/tasks/${attachBody.deal.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ asked: "yes" }),
});
await fetch(`${base}/api/deals/${attachBody.deal.id}/sent`, { method: "POST" });
assert(lastTo === "rocelie@selltoltd.com" && lastAttachments.some((item) => item.filename && item.content), "the TC handoff email keeps the signed contract PDF attached");
assert(
  rejectedBody.emailStatus?.sent === false
    && /Resend rejected the handoff email \(403\)/.test(rejectedBody.emailStatus.reason || "")
    && /You can only send testing emails to your own email address/.test(rejectedBody.emailStatus.reason || ""),
  "push to TC shows the exact Resend rejection",
);

const cachedDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "14 Cache Mail St", hbsName: "Andrew", purchasePrice: "42000", dateUc: "2026-12-17" }),
});
const cachedBody = await cachedDeal.json();
await fetch(`${base}/api/deals/${cachedBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/cache-arv" }),
});
await answerArvUnderwritten(cachedBody, "yes");
await fetch(`${base}/api/deals/${cachedBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photosUrl: "https://photos.example.com/cache" }),
});
await fetch(`${base}/api/deals/${cachedBody.id}/tasks/${cachedBody.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "yes", datetime: "2026-12-20T15:30" }),
});
await fetch(`${base}/api/deals/${cachedBody.id}/sent`, { method: "POST" });
assert(domainLookups === 1, "verified domains stay cached for 10 minutes");

process.env.TC_HANDOFF_FROM = "LTD Process <handoff@selltoltd.com>";
resetHandoffDomainCache();
const explicitDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "16 From Mail St", hbsName: "Andrew", purchasePrice: "43000", dateUc: "2026-12-17" }),
});
const explicitBody = await explicitDeal.json();
await fetch(`${base}/api/deals/${explicitBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/from-arv" }),
});
await answerArvUnderwritten(explicitBody, "yes");
await fetch(`${base}/api/deals/${explicitBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photosUrl: "https://photos.example.com/from" }),
});
await fetch(`${base}/api/deals/${explicitBody.id}/tasks/${explicitBody.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "yes", datetime: "2026-12-20T15:30" }),
});
await fetch(`${base}/api/deals/${explicitBody.id}/sent`, { method: "POST" });
assert(lastFrom === "LTD Process <handoff@selltoltd.com>", "TC_HANDOFF_FROM overrides the verified domain");
assert(domainLookups === 1, "an explicit from address skips the domain lookup");
delete process.env.TC_HANDOFF_FROM;
globalThis.fetch = priorFetch;
delete process.env.RESEND_API_KEY;
resetHandoffDomainCache();

const badArv = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "javascript:alert(1)" }),
});
assert(badArv.status === 400, "javascript ARV links are rejected");
const privateLogin = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/private-login" }),
});
const privateLoginBody = await privateLogin.json();
const afterPrivateLogin = await fetch(`${base}/api/deals/${createdBody.id}`).then((res) => res.json());
assert(privateLogin.status === 400 && /Anyone with the link/.test(privateLoginBody.error || ""), "an ARV link that redirects to Google sign-in is rejected");
assert(afterPrivateLogin.arvSheetUrl === "https://docs.google.com/spreadsheets/d/pontiac-arv", "a rejected private ARV link is not saved");
const private403 = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/private-403" }),
});
assert(private403.status === 400, "an ARV link that returns 403 is rejected");
const privateAccess = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/private-access" }),
});
const afterPrivateAccess = await fetch(`${base}/api/deals/${createdBody.id}`).then((res) => res.json());
assert(privateAccess.status === 400 && afterPrivateAccess.arvSheetUrl === "https://docs.google.com/spreadsheets/d/pontiac-arv", "an ARV page that says You need access is not saved");
const localArv = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "http://127.0.0.1/secret" }),
});
const lanArv = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "http://192.168.1.20/sheet" }),
});
const localhostArv = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "http://localhost/sheet" }),
});
assert(localArv.status === 400 && lanArv.status === 400 && localhostArv.status === 400, "localhost and private IP ARV links are rejected");
const publicAgain = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/pontiac-arv" }),
});
assert(publicAgain.ok && (await publicAgain.json()).arvSheetUrl === "https://docs.google.com/spreadsheets/d/pontiac-arv", "a public ARV link still saves");

const matchTitle = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/match-title-arv" }),
});
const matchTitleBody = await matchTitle.json();
assert(matchTitle.ok && matchTitleBody.arvSheetUrl === "https://docs.google.com/spreadsheets/d/match-title-arv" && !matchTitleBody.arvAddressWarning, "an ARV sheet whose title matches the deal address saves");
const matchCsv = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/match-csv-arv" }),
});
assert(matchCsv.ok && (await matchCsv.json()).arvSheetUrl === "https://docs.google.com/spreadsheets/d/match-csv-arv", "an ARV sheet whose CSV matches the deal address saves");
const mismatch = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/mismatch-arv" }),
});
const mismatchBody = await mismatch.json();
assert(mismatch.ok && mismatchBody.arvSheetUrl === "https://docs.google.com/spreadsheets/d/mismatch-arv", "a mismatched public ARV link still saves");
assert(/Possible error: this might be the wrong property or wrong address/.test(mismatchBody.arvAddressWarning || "") && /Wrong Property ARV/.test(mismatchBody.arvAddressWarning || ""), "a mismatched public ARV link returns the address warning");
const matchAgain = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/match-title-arv" }),
});
const matchAgainBody = await matchAgain.json();
assert(matchAgain.ok && matchAgainBody.arvSheetUrl === "https://docs.google.com/spreadsheets/d/match-title-arv" && !matchAgainBody.arvAddressWarning, "a matching ARV link clears the address warning");
const unreadable = await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/unreadable-arv" }),
});
const unreadableBody = await unreadable.json();
assert(unreadable.ok && unreadableBody.arvSheetUrl === "https://docs.google.com/spreadsheets/d/unreadable-arv" && !unreadableBody.arvAddressWarning, "an unreadable public ARV link still saves without a mismatch warning");
const numberedDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "88 4th St", hbsName: "Andrew", purchasePrice: "42000", dateUc: "2026-12-17" }),
});
const numberedBody = await numberedDeal.json();
const numberedSave = await fetch(`${base}/api/deals/${numberedBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/numbered-arv" }),
});
assert(numberedSave.ok && (await numberedSave.json()).arvSheetUrl === "https://docs.google.com/spreadsheets/d/numbered-arv", "numbered street variants like 4th and Fourth match");
await fetch(`${base}/api/deals/${createdBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/pontiac-arv" }),
});

const intakeClosed = await nativeFetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ property_address: "1 Secret St", acquisitions_rep: "Andrew", docusign_envelope_id: "INTAKE-CLOSED" }),
});
assert(intakeClosed.status === 401, "contract intake requires its own key");
const badKey = await nativeFetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-intake-key": "wrong-key" },
  body: JSON.stringify({ property_address: "1 Secret St", acquisitions_rep: "Andrew", docusign_envelope_id: "INTAKE-BAD" }),
});
assert(badKey.status === 401, "a bad intake key is rejected");
process.env.RESIMPLI_SYNC_WEBHOOK_SECRET = "resimpli-test-secret";
const intakeWithResimpliSecret = await nativeFetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.RESIMPLI_SYNC_WEBHOOK_SECRET}` },
  body: JSON.stringify({ property_address: "1 Secret St", acquisitions_rep: "Andrew", docusign_envelope_id: "INTAKE-RESIMPLI" }),
});
assert(intakeWithResimpliSecret.status === 401, "intake rejects the REsimpli sync secret");
delete process.env.RESIMPLI_SYNC_WEBHOOK_SECRET;

const contract = buildPdf(["Signed contract", "88 Contract Ave"]);
const intakeHeaders = { "Content-Type": "application/json", "x-intake-key": process.env.INTAKE_API_KEY };
const imported = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({
    property_address: "88 Contract Ave",
    acquisitions_rep: "Andrew",
    seller_name: "Sample Seller",
    docusign_envelope_id: "ENV-FILE-1",
    signed_contract_pdf_base64: Buffer.from(contract).toString("base64"),
    signed_contract_filename: "contract.pdf",
  }),
});
const importedBody = await imported.json();
assert(imported.status === 201 && importedBody.deal.signedContract?.url, "intake stores a signed contract");
const dakotaIntake = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({
    property_address: "9 Dakota Test St",
    acquisitions_rep: "Dakota",
    acquisitions_rep_email: "dakota@selltoltd.com",
    docusign_envelope_id: "ENV-DAKOTA-1",
  }),
});
const dakotaBody = await dakotaIntake.json();
assert(dakotaIntake.status === 201 && dakotaBody.deal.rep === "Dakota" && dakotaBody.deal.repEmail === "dakota@selltoltd.com", "an AutoDoc contract keeps Dakota as the acquisitions rep");
const newRepIntake = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({
    property_address: "11 New Rep St",
    acquisitions_rep: "Pat Lee",
    acquisitions_rep_email: "pat@selltoltd.com",
    docusign_envelope_id: "ENV-NEW-REP-1",
  }),
});
const newRepBody = await newRepIntake.json();
const repsAfter = await fetch(`${base}/api/deals`).then((res) => res.json());
assert(newRepIntake.status === 201 && newRepBody.deal.rep === "Pat Lee" && newRepBody.deal.repEmail === "pat@selltoltd.com", "a new AutoDoc rep is kept exactly as sent");
assert(repsAfter.reps.includes("Pat Lee"), "a new AutoDoc rep appears in the rep list");
const checklistUnauth = await nativeFetch(`${base}/api/checklist/${dakotaBody.deal.repToken}`);
assert(checklistUnauth.status === 401 && String(checklistUnauth.headers.get("content-type") || "").includes("json"), "the checklist API returns JSON when signed out");
const checklistPage = await nativeFetch(`${base}/task/${dakotaBody.deal.repToken}`);
assert(checklistPage.ok && (await checklistPage.text()).includes("LTD Process"), "the checklist page is the app shell");
assert(importedBody.rep_email_sent === false && /Resend API key/.test(importedBody.rep_email_error || ""), "a new intake reports when the rep email is not configured");

const { formatRepReadyEmail, repReadyRecipient } = await import("./handoff-email.js");
assert(repReadyRecipient({ repEmail: "dakota@selltoltd.com", rep: "Andrew" }) === "dakota@selltoltd.com", "rep email prefers the intake signer address");
assert(repReadyRecipient({ repEmail: "", rep: "Andrew" }) === "andrew@selltoltd.com", "rep email falls back to the rep mailbox");
assert(repReadyRecipient({ repEmail: "", rep: "" }) === "", "rep email skips cleanly when no address exists");
const readyMail = formatRepReadyEmail({
  address: "88 Contract Ave",
  seller: "Sample Seller",
  price: 55000,
  date: "2026-12-17",
  rep: "Andrew",
  repToken: "abc123tokenvalueabc123tokenvalue",
});
assert(readyMail.subject === "New Signed Contract Ready: 88 Contract Ave", "rep email subject names the property");
assert(readyMail.text.includes("ARV Sheet, Photos, and Open House") && readyMail.html.includes("Open your checklist") && readyMail.taskUrl === "https://ltd-process.apps.grok.bot/task/abc123tokenvalueabc123tokenvalue", "rep email links straight to the checklist");

const mailFetch = globalThis.fetch;
process.env.RESEND_API_KEY = "re_test_key";
resetHandoffDomainCache();
let repMailCount = 0;
let lastRepMail = null;
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("https://api.resend.com/domains")) {
    return new Response(JSON.stringify({ data: [{ name: "selltoltd.com", status: "verified" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (target.startsWith("https://api.resend.com/emails")) {
    const payload = JSON.parse(options.body || "{}");
    if (String(payload.subject || "").startsWith("New Signed Contract Ready:")) {
      repMailCount += 1;
      lastRepMail = payload;
    }
    return new Response(JSON.stringify({ id: "email_1" }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return mailFetch(url, options);
};
const mailed = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({
    property_address: "15 Rep Mail St",
    acquisitions_rep: "Andrew",
    acquisitions_rep_email: "dakota@selltoltd.com",
    seller_name: "Mail Seller",
    purchase_price: 61000,
    signed_date: "2026-12-18",
    docusign_envelope_id: "ENV-REP-MAIL-1",
  }),
});
const mailedBody = await mailed.json();
assert(mailed.status === 201 && mailedBody.rep_email_sent === true, "a new signed contract emails the acquisitions rep");
assert(repMailCount === 1 && lastRepMail?.to?.[0] === "dakota@selltoltd.com" && lastRepMail?.from === "LTD Process <deals@selltoltd.com>", "the rep email uses the signer address and verified from domain");
assert(String(lastRepMail?.subject || "") === "New Signed Contract Ready: 15 Rep Mail St" && String(lastRepMail?.html || "").includes(`/task/${mailedBody.deal.repToken}`), "the rep email includes the checklist link");
const mailedAgain = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({
    property_address: "15 Rep Mail St",
    acquisitions_rep: "Andrew",
    acquisitions_rep_email: "dakota@selltoltd.com",
    docusign_envelope_id: "ENV-REP-MAIL-1",
  }),
});
const mailedAgainBody = await mailedAgain.json();
assert(mailedAgain.status === 200 && mailedAgainBody.rep_email_sent === false && repMailCount === 1, "a duplicate intake does not send another rep email");
globalThis.fetch = async (url, options = {}) => {
  if (String(url).startsWith("https://api.resend.com/emails")) {
    return new Response(JSON.stringify({ statusCode: 403, message: "The selltoltd.com domain is not verified." }), { status: 403, headers: { "Content-Type": "application/json" } });
  }
  if (String(url).startsWith("https://api.resend.com/domains")) {
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return mailFetch(url, options);
};
resetHandoffDomainCache();
const mailFail = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({
    property_address: "16 Rep Fail St",
    acquisitions_rep: "Andrew",
    docusign_envelope_id: "ENV-REP-MAIL-FAIL",
  }),
});
const mailFailBody = await mailFail.json();
assert(mailFail.status === 201 && mailFailBody.deal?.id && mailFailBody.rep_email_sent === false && /domain is not verified/.test(mailFailBody.rep_email_error || ""), "a rejected rep email still leaves the new deal imported");
globalThis.fetch = mailFetch;
delete process.env.RESEND_API_KEY;
resetHandoffDomainCache();
const fileId = importedBody.deal.signedContract.url.split("/").pop();
assert(/^[0-9a-f-]{36}$/i.test(fileId), "file links use an unguessable id");
const openFile = await nativeFetch(`${base}/api/files/${fileId}`);
assert(openFile.status === 401, "a stored file is not downloadable without signing in");
const authedFile = await fetch(`${base}${importedBody.deal.signedContract.url}`);
assert(authedFile.ok && Buffer.from(await authedFile.arrayBuffer()).subarray(0, 4).toString() === "%PDF", "a signed-in account can download the contract");

const firstMain = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({ property_address: "123 main st", acquisitions_rep: "Andrew", seller_name: "test tester", docusign_envelope_id: "ENV-123-MAIN-A" }),
});
const firstMainBody = await firstMain.json();
const secondMain = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({ property_address: "123 main st", acquisitions_rep: "Andrew", seller_name: "test tester", docusign_envelope_id: "ENV-123-MAIN-B" }),
});
const secondMainBody = await secondMain.json();
assert(firstMain.status === 201 && secondMain.status === 201 && firstMainBody.deal.id !== secondMainBody.deal.id, "a new envelope for the same address is created");
const repeatMain = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({ property_address: "123 main st", acquisitions_rep: "Andrew", docusign_envelope_id: "ENV-123-MAIN-A" }),
});
const repeatMainBody = await repeatMain.json();
assert(repeatMain.status === 200 && repeatMainBody.deal.id === firstMainBody.deal.id, "the same envelope stays one deal");

const openTask = await nativeFetch(`${base}/api/task/${importedBody.deal.repToken}`);
const openTaskBody = await openTask.json().catch(() => ({}));
assert(openTask.status === 401 && !openTaskBody.seller && !openTaskBody.address, "a signed-out request cannot read a deal through a rep link");
const openTaskFile = await nativeFetch(`${base}/api/task/${importedBody.deal.repToken}/files/${fileId}`);
assert(openTaskFile.status === 401, "a signed-out request cannot download a contract through a rep link");
const openTaskLinks = await nativeFetch(`${base}/api/task/${importedBody.deal.repToken}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/leaked-arv" }),
});
assert(openTaskLinks.status === 401, "a signed-out request cannot update a checklist through a rep link");
const openTaskSubmit = await nativeFetch(`${base}/api/task/${importedBody.deal.repToken}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ step: "acq.photos", answer: "no", asked: "yes" }),
});
assert(openTaskSubmit.status === 401, "a signed-out request cannot submit a checklist step through a rep link");
const openTaskSent = await nativeFetch(`${base}/api/task/${importedBody.deal.repToken}/sent`, { method: "POST" });
assert(openTaskSent.status === 401, "a signed-out request cannot push a deal to TC through a rep link");

const scoped = await fetch(`${base}/api/task/${importedBody.deal.repToken}`);
const scopedBody = await scoped.json();
assert(scoped.ok && scopedBody.id === importedBody.deal.id, "a signed-in account can open a deal through its rep link");
assert(String(scopedBody.signedContract?.url || "").startsWith(`/api/checklist/${importedBody.deal.repToken}/files/`), "the rep contract link stays on that deal");
const crossed = await fetch(`${base}/api/task/${createdBody.repToken}/files/${fileId}`);
assert(crossed.status === 404, "a rep link cannot download another deal's contract");
const ownFile = await fetch(`${base}${scopedBody.signedContract.url}`);
assert(ownFile.ok, "a signed-in account can download that deal's contract");
const exportCsv = await nativeFetch(`${base}/api/export/inbox.csv`);
const zip = await nativeFetch(`${base}/api/deals/${createdBody.id}/zip`);
assert(exportCsv.status === 401 && zip.status === 401, "a signed-out request cannot export or open another deal");

const andrewAccount = await fetch(`${base}/api/accounts`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Andrew", email: "andrew@selltoltd.com", password: "andrew-password", role: "team" }),
});
assert(andrewAccount.status === 201, "a manager can add rep accounts");
const { hashPassword } = await import("./access.js");
const kaneSecret = hashPassword("kane-password-1");
await listedRun(
  "UPDATE users SET password_hash = ?, password_salt = ? WHERE lower(email) = ?",
  [kaneSecret.hash, kaneSecret.salt, "kane@selltoltd.com"],
);
const kaneAccount = await listedOne("SELECT role, password_hash FROM users WHERE lower(email) = ?", ["kane@selltoltd.com"]);
assert(kaneAccount?.role === "manager" && kaneAccount?.password_hash, "Kane keeps manager access after a password is set");
const dakotaAccount = await fetch(`${base}/api/accounts`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Dakota", email: "dakota@selltoltd.com", password: "dakota-password", role: "manager" }),
});
assert(dakotaAccount.status === 201, "a manager can add Dakota as a manager account");
const dakotaCookie = await loginCookie("dakota@selltoltd.com", "dakota-password");
const dakotaMe = await asUser(dakotaCookie, "/api/me").then((res) => res.json());
assert(dakotaMe.role === "manager" && dakotaMe.email === "dakota@selltoltd.com", "Dakota still has manager access");
const dakotaBoard = await asUser(dakotaCookie, "/api/deals").then((res) => res.json());
assert(["Dakota", "Kane"].every((name) => dakotaBoard.reps.includes(name)), "Dakota and Kane are listed for a manager");
assert(!["Devin", "Nadine", "Ryan", "AE", "DA", "AE & DA"].some((name) => dakotaBoard.reps.includes(name)), "retired reps stay excluded for a manager");
assert(dakotaBoard.deals.some((deal) => deal.id === createdBody.id), "Dakota can see every deal as a manager");
const assignDakota = await asUser(dakotaCookie, `/api/deals/${createdBody.id}/rep`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ hbsName: "Dakota" }),
});
const assignDakotaBody = await assignDakota.json();
assert(assignDakota.ok && assignDakotaBody.rep === "Dakota", "a manager can assign a deal to Dakota");
const assignKane = await asUser(dakotaCookie, `/api/deals/${createdBody.id}/rep`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ hbsName: "Kane" }),
});
const assignKaneBody = await assignKane.json();
assert(assignKane.ok && assignKaneBody.rep === "Kane", "a manager can assign a deal to Kane");
const restoreAndrew = await asUser(dakotaCookie, `/api/deals/${createdBody.id}/rep`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ hbsName: "Andrew" }),
});
assert(restoreAndrew.ok, "the assignment check restores the original Andrew deal");
const kaneDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "77 Kane Ave", hbsName: "Kane", purchasePrice: "48000", dateUc: "2026-12-17" }),
});
const kaneDealBody = await kaneDeal.json();
assert(kaneDeal.status === 201 && kaneDealBody.rep === "Kane", "a manager can create a deal for another rep");

async function loginCookie(email, password) {
  const res = await nativeFetch(`${base}/api/auth/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  return cookies.map((item) => item.split(";")[0]).join("; ");
}
async function asUser(cookieHeader, path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("cookie", cookieHeader);
  return nativeFetch(`${base}${path}`, { ...options, headers });
}

const andrewCookie = await loginCookie("andrew@selltoltd.com", "andrew-password");
const kaneCookie = await loginCookie("kane@selltoltd.com", "kane-password-1");
const andrewBoard = await asUser(andrewCookie, "/api/deals").then((res) => res.json());
assert(andrewBoard.deals.every((deal) => deal.rep === "Andrew") && andrewBoard.deals.some((deal) => deal.id === createdBody.id), "a rep sees only deals assigned to them");
assert(!andrewBoard.deals.some((deal) => deal.id === kaneDealBody.id), "a rep list hides another rep's deal");
const kaneMe = await asUser(kaneCookie, "/api/me").then((res) => res.json());
assert(kaneMe.role === "manager" && kaneMe.email === "kane@selltoltd.com", "Kane signs in with manager-level access");
const kaneBoard = await asUser(kaneCookie, "/api/deals").then((res) => res.json());
assert(kaneBoard.deals.some((deal) => deal.id === createdBody.id) && kaneBoard.deals.some((deal) => deal.id === kaneDealBody.id), "Kane can see every deal as a manager");
assert(["Dakota", "Kane"].every((name) => kaneBoard.reps.includes(name)), "Kane still appears on the reps roster");
const andrewOwn = await asUser(andrewCookie, `/api/deals/${createdBody.id}`);
assert(andrewOwn.ok, "a rep can open their own deal");
const andrewOther = await asUser(andrewCookie, `/api/deals/${kaneDealBody.id}`);
assert(andrewOther.status === 403, "a rep cannot open another rep's deal");
const andrewAccounts = await asUser(andrewCookie, "/api/accounts");
assert(andrewAccounts.status === 403, "a rep cannot view team accounts");
const andrewAddAccount = await asUser(andrewCookie, "/api/accounts", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Nope", email: "nope@example.com", password: "nope-password", role: "team" }),
});
assert(andrewAddAccount.status === 403, "a rep cannot add a team account");
const managerAccounts = await fetch(`${base}/api/accounts`).then((res) => res.json());
assert(Array.isArray(managerAccounts.accounts) && managerAccounts.accounts.some((row) => row.email === "andrew@selltoltd.com"), "a manager can list team accounts");
const kaneContract = buildPdf(["Signed contract", "77 Kane Ave"]);
const kaneIntake = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({
    property_address: "77 Kane Ave",
    acquisitions_rep: "Kane",
    docusign_envelope_id: "ENV-KANE-1",
    signed_contract_pdf_base64: Buffer.from(kaneContract).toString("base64"),
    signed_contract_filename: "kane-contract.pdf",
  }),
});
const kaneIntakeBody = await kaneIntake.json();
const kaneFileId = String(kaneIntakeBody.deal?.signedContract?.url || "").split("/").pop();
const andrewOtherFile = await asUser(andrewCookie, `/api/files/${kaneFileId}`);
assert(kaneIntake.ok && andrewOtherFile.status === 403, "a rep cannot download another deal's contract");
const andrewOwnFile = await asUser(andrewCookie, importedBody.deal.signedContract.url);
assert(andrewOwnFile.ok, "a rep can download their own deal's contract");
const andrewOtherSent = await asUser(andrewCookie, `/api/deals/${kaneDealBody.id}/sent`, { method: "POST" });
assert(andrewOtherSent.status === 403, "a rep cannot push another rep's deal to TC");
const andrewOtherTask = await asUser(andrewCookie, `/api/task/${kaneDealBody.repToken}`);
assert(andrewOtherTask.status === 403, "a rep link for another rep's deal is rejected");
const andrewOwnTask = await asUser(andrewCookie, `/api/task/${createdBody.repToken}`);
assert(andrewOwnTask.ok, "a rep can open their own deal through its rep link");
const andrewTasks = await asUser(andrewCookie, "/api/tasks/mine").then((res) => res.json());
const andrewTaskRows = [...(andrewTasks.mine || []), ...(andrewTasks.team || [])];
assert(andrewTaskRows.every((row) => row.dealId !== kaneDealBody.id && row.street !== "77 Kane Ave"), "a rep task list hides another rep's deal");
assert(andrewTaskRows.some((row) => row.dealId === importedBody.deal.id || row.street === "88 Contract Ave"), "a rep task list still includes their own deal");
const managerTasks = await fetch(`${base}/api/tasks/mine`).then((res) => res.json());
const managerTaskRows = [...(managerTasks.mine || []), ...(managerTasks.team || [])];
assert(managerTaskRows.some((row) => row.street === "77 Kane Ave") && managerTaskRows.some((row) => row.street === "88 Contract Ave"), "a manager task list still includes every deal");
const andrewNotes = await asUser(andrewCookie, "/api/notifications").then((res) => res.json());
assert(!(andrewNotes.notifications || []).some((row) => row.street === "77 Kane Ave"), "a rep notice list hides another rep's address");
const andrewKaneLinks = await asUser(andrewCookie, `/api/deals/${kaneDealBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/stolen-arv" }),
});
assert(andrewKaneLinks.status === 403, "a rep cannot update another rep's checklist");
const andrewKaneZip = await asUser(andrewCookie, `/api/deals/${kaneDealBody.id}/zip`);
assert(andrewKaneZip.status === 403 || andrewKaneZip.status === 404, "a rep cannot download another rep's deal folder");
const andrewExport = await asUser(andrewCookie, "/api/export/inbox.csv");
assert(andrewExport.status === 403, "a rep cannot export the full inbox");
const andrewCreate = await asUser(andrewCookie, "/api/deals", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "1 Nope St", hbsName: "Andrew" }),
});
assert(andrewCreate.status === 403, "a rep cannot create a deal");
const managerBoard = await fetch(`${base}/api/deals`).then((res) => res.json());
assert(managerBoard.deals.some((deal) => deal.id === createdBody.id) && managerBoard.deals.some((deal) => deal.id === kaneDealBody.id), "a manager still sees every deal");
assert(managerBoard.deals.find((deal) => deal.id === createdBody.id)?.sent === true, "a pushed deal stays available for Sent to TC Docs");
assert(managerBoard.deals.filter((deal) => !deal.sent).every((deal) => deal.id !== createdBody.id), "a pushed deal is no longer an active acquisitions file");
const andrewSentBoard = await asUser(andrewCookie, "/api/deals").then((res) => res.json());
assert(andrewSentBoard.deals.some((deal) => deal.id === createdBody.id && deal.sent), "a rep still sees their own pushed deal for Sent to TC Docs");
assert(!andrewSentBoard.deals.some((deal) => deal.rep === "Kane"), "a rep sent list stays scoped to their own deals");

const dominickIntake = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({
    property_address: "21 Setup Ave",
    acquisitions_rep: "Dominick",
    acquisitions_rep_email: "dominick@selltoltd.com",
    seller_name: "Hidden Seller",
    purchase_price: 72000,
    docusign_envelope_id: "ENV-DOMINICK-SETUP",
  }),
});
const dominickBody = await dominickIntake.json();
assert(dominickIntake.status === 201 && dominickBody.deal.rep === "Dominick", "a Dominick contract is stored for first-time setup");
const loginStatus = await nativeFetch(`${base}/api/checklist/${dominickBody.deal.repToken}/login`);
const loginStatusBody = await loginStatus.json();
assert(loginStatus.ok && loginStatusBody.needsSetup === true && loginStatusBody.email === "dominick@selltoltd.com" && loginStatusBody.name === "Dominick", "a first-time rep link offers login setup");
assert(!loginStatusBody.address && !loginStatusBody.seller && !loginStatusBody.price && !loginStatusBody.steps && !loginStatusBody.signedContract, "login setup status hides deal details");
const hiddenDeal = await nativeFetch(`${base}/api/checklist/${dominickBody.deal.repToken}`);
const hiddenDealBody = await hiddenDeal.json().catch(() => ({}));
assert(hiddenDeal.status === 401 && !hiddenDealBody.address && !hiddenDealBody.seller, "deal data stays hidden until the rep creates a login");
const checklistSetup = await nativeFetch(`${base}/api/checklist/${dominickBody.deal.repToken}/setup`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Dominick", password: "dominick-password", confirm: "dominick-password" }),
});
const taskSetup = await nativeFetch(`${base}/api/task/${dominickBody.deal.repToken}/setup`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Dominick", password: "dominick-password", confirm: "dominick-password" }),
});
const checklistSetupCookies = typeof checklistSetup.headers.getSetCookie === "function" ? checklistSetup.headers.getSetCookie() : [];
assert(checklistSetup.status === 404 && taskSetup.status === 404, "checklist-link setup is rejected");
assert(!checklistSetupCookies.some((item) => item.startsWith("ltd_session=")), "checklist-link setup does not create a session");
const { takeCapturedAuthMail } = await import("./handoff-email.js");
takeCapturedAuthMail();
const dominickSetupLink = await nativeFetch(`${base}/api/auth/request-link`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "dominick@selltoltd.com", purpose: "setup" }),
});
const dominickSetupMail = takeCapturedAuthMail();
assert(dominickSetupLink.ok && dominickSetupMail.length === 1 && dominickSetupMail[0].to === "dominick@selltoltd.com", "emailed setup still works for a first-time rep");
const createdLogin = await nativeFetch(`${base}/api/auth/setup-link`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ token: dominickSetupMail[0].token, password: "dominick-password", confirm: "dominick-password" }),
});
const createdLoginCookies = typeof createdLogin.headers.getSetCookie === "function" ? createdLogin.headers.getSetCookie() : [];
const dominickCookie = createdLoginCookies.map((item) => item.split(";")[0]).join("; ");
const createdLoginBody = await createdLogin.json();
assert(createdLogin.ok && createdLoginBody.account?.role === "team" && dominickCookie.includes("ltd_session="), "emailed setup creates a team session");
const afterSetup = await asUser(dominickCookie, `/api/checklist/${dominickBody.deal.repToken}`);
const afterSetupBody = await afterSetup.json();
assert(afterSetup.ok && afterSetupBody.address === "21 Setup Ave", "a newly created rep login opens that deal checklist");
const reusedSetup = await nativeFetch(`${base}/api/checklist/${dominickBody.deal.repToken}/setup`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Dominick", password: "another-password", confirm: "another-password" }),
});
assert(reusedSetup.status === 404, "checklist-link setup stays closed after a password exists");
const closedStatus = await nativeFetch(`${base}/api/checklist/${dominickBody.deal.repToken}/login`).then((res) => res.json());
assert(closedStatus.needsSetup === false && closedStatus.email === "dominick@selltoltd.com", "a claimed rep link no longer offers account creation");
const signedOutAfterPassword = await nativeFetch(`${base}/api/checklist/${dominickBody.deal.repToken}`);
assert(signedOutAfterPassword.status === 401, "after a password exists, the deal link still requires normal sign-in");
const dominickBoard = await asUser(dominickCookie, "/api/deals").then((res) => res.json());
assert(dominickBoard.deals.length === 1 && dominickBoard.deals[0].id === dominickBody.deal.id, "a newly created rep sees only their own deal");
assert(!dominickBoard.deals.some((deal) => deal.id === kaneDealBody.id || deal.id === createdBody.id), "a newly created rep cannot see other reps' deals");
const dominickOther = await asUser(dominickCookie, `/api/deals/${kaneDealBody.id}`);
assert(dominickOther.status === 403, "a newly created rep cannot open another rep's deal");

takeCapturedAuthMail();
const unknownLink = await nativeFetch(`${base}/api/auth/request-link`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "stranger@example.com", purpose: "setup" }),
});
const unknownLinkBody = await unknownLink.json();
assert(unknownLink.status === 400 && unknownLinkBody.error === "Only active @selltoltd.com team accounts can sign in.", "a non-@selltoltd.com setup request is rejected");
assert(takeCapturedAuthMail().length === 0, "an unknown email does not send a setup message");
const setupLink = await nativeFetch(`${base}/api/auth/request-link`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "rocelie@selltoltd.com", purpose: "setup" }),
});
const setupLinkBody = await setupLink.json();
const setupMail = takeCapturedAuthMail();
assert(setupLink.ok && /If that email is on the team list/.test(setupLinkBody.message || ""), "a known first-time email gets the generic setup message");
assert(setupMail.length === 1 && setupMail[0].to === "rocelie@selltoltd.com" && setupMail[0].setupUrl.includes("/setup/"), "a known first-time rep is emailed a setup link");
const peeked = await nativeFetch(`${base}/api/auth/setup-link/${setupMail[0].token}`).then((res) => res.json());
assert(peeked.ok && peeked.email === "rocelie@selltoltd.com" && peeked.purpose === "setup", "a setup link opens the password form");
const claimed = await nativeFetch(`${base}/api/auth/setup-link`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ token: setupMail[0].token, password: "rocelie-password", confirm: "rocelie-password" }),
});
const claimedCookies = typeof claimed.headers.getSetCookie === "function" ? claimed.headers.getSetCookie() : [];
assert(claimed.ok && claimedCookies.some((item) => item.startsWith("ltd_session=")), "claiming a setup link signs the rep in");
const claimedBody = await claimed.json();
const rocelieCookie = claimedCookies.map((item) => item.split(";")[0]).join("; ");
assert(claimedBody.account?.role === "manager" && claimedBody.account?.email === "rocelie@selltoltd.com", "Rocelie setup creates a manager account");
const rocelieMe = await asUser(rocelieCookie, "/api/me").then((res) => res.json());
assert(rocelieMe.role === "manager", "Rocelie signs in with manager-level access");
const rocelieBoard = await asUser(rocelieCookie, "/api/deals").then((res) => res.json());
assert(rocelieBoard.deals.some((deal) => deal.id === createdBody.id) && rocelieBoard.deals.some((deal) => deal.id === kaneDealBody.id) && rocelieBoard.deals.some((deal) => deal.id === dominickBody.deal.id), "Rocelie can see every deal");
assert(rocelieBoard.deals.some((deal) => deal.id === createdBody.id && deal.sent), "Rocelie can see Sent to TC Docs deals");
const rocelieOther = await asUser(rocelieCookie, `/api/deals/${kaneDealBody.id}`);
assert(rocelieOther.ok, "Rocelie can open another rep's deal");
const reusedClaim = await nativeFetch(`${base}/api/auth/setup-link`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ token: setupMail[0].token, password: "rocelie-password", confirm: "rocelie-password" }),
});
assert(reusedClaim.status === 404, "a setup token can be used only once");
const resetLink = await nativeFetch(`${base}/api/auth/request-link`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "andrew@selltoltd.com", purpose: "reset" }),
});
const resetMail = takeCapturedAuthMail();
assert(resetLink.ok && resetMail.length === 1 && resetMail[0].purpose === "reset", "forgot password emails a one-time reset link");
const resetClaim = await nativeFetch(`${base}/api/auth/setup-link`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ token: resetMail[0].token, password: "andrew-password-2", confirm: "andrew-password-2" }),
});
assert(resetClaim.ok, "a reset link saves the new password");
const oldAndrew = await nativeFetch(`${base}/api/auth/session`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "andrew@selltoltd.com", password: "andrew-password" }),
});
const newAndrew = await nativeFetch(`${base}/api/auth/session`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "andrew@selltoltd.com", password: "andrew-password-2" }),
});
assert(oldAndrew.status === 401 && newAndrew.ok, "the old password stops working after a reset");
const { createHash } = await import("node:crypto");
const { run } = await import("./db.js");
const expiredRaw = "expiredtokenvalueexpiredtoken12";
await run(
  "INSERT INTO auth_tokens (email, token_hash, purpose, expires_at) VALUES (?, ?, 'setup', ?)",
  ["daphne@selltoltd.com", createHash("sha256").update(expiredRaw).digest("hex"), new Date(Date.now() - 1000).toISOString()],
);
const expiredClaim = await nativeFetch(`${base}/api/auth/setup-link`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ token: expiredRaw, password: "daphne-password", confirm: "daphne-password" }),
});
assert(expiredClaim.status === 404, "an expired setup token is rejected");
const setupPage = await nativeFetch(`${base}/setup/${setupMail[0].token}`);
assert(setupPage.ok && (await setupPage.text()).includes("LTD Process"), "the emailed setup page is the app shell");

const notesDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "44 Notes Ave", hbsName: "Andrew", purchasePrice: "39000", dateUc: "2026-12-17" }),
});
const notesDealBody = await notesDeal.json();
const blankNotes = await fetch(`${base}/api/deals/${notesDealBody.id}/notes`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ additionalNotes: "   " }),
});
assert(blankNotes.ok && !(await blankNotes.json()).additionalNotes, "blank additional notes can be saved");
const trimmedNotes = await fetch(`${base}/api/deals/${notesDealBody.id}/notes`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ additionalNotes: "  Side gate code is 1942.  " }),
});
assert(trimmedNotes.ok && (await trimmedNotes.json()).additionalNotes === "Side gate code is 1942.", "additional notes are stored trimmed");
await fetch(`${base}/api/deals/${notesDealBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/notes-arv" }),
});
await answerArvUnderwritten(notesDealBody, "yes");
await fetch(`${base}/api/deals/${notesDealBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photosUrl: "https://photos.example.com/notes" }),
});
await fetch(`${base}/api/deals/${notesDealBody.id}/tasks/${notesDealBody.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "yes", datetime: "2026-12-20T15:30" }),
});
const blankPush = await fetch(`${base}/api/deals/${notesDealBody.id}/sent`, { method: "POST" });
assert(blankPush.ok && (await blankPush.json()).sent, "blank additional notes do not block Push to TC");
const filledNotes = await fetch(`${base}/api/deals/${notesDealBody.id}/notes`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ additionalNotes: "Seller will leave the garage remote." }),
});
const filledNotesBody = await filledNotes.json();
assert(filledNotes.ok && filledNotesBody.additionalNotes === "Seller will leave the garage remote.", "additional notes persist on the deal");
const sentNotesBoard = await fetch(`${base}/api/deals`).then((res) => res.json());
assert(sentNotesBoard.deals.find((deal) => deal.id === notesDealBody.id)?.additionalNotes === "Seller will leave the garage remote.", "saved notes stay available for Sent to TC Docs");
const notesMail = formatHandoffEmail(filledNotesBody);
assert(notesMail.text.includes("Additional Notes: Seller will leave the garage remote."), "the TC handoff email includes saved additional notes");
const pushNotesDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "45 Notes Push Ave", hbsName: "Andrew", purchasePrice: "41000", dateUc: "2026-12-17" }),
});
const pushNotesBody = await pushNotesDeal.json();
await fetch(`${base}/api/deals/${pushNotesBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/notes-push-arv" }),
});
await answerArvUnderwritten(pushNotesBody, "yes");
await fetch(`${base}/api/deals/${pushNotesBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photosUrl: "https://photos.example.com/notes-push" }),
});
await fetch(`${base}/api/deals/${pushNotesBody.id}/tasks/${pushNotesBody.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "yes", datetime: "2026-12-20T15:30" }),
});
const latestNotes = await fetch(`${base}/api/deals/${pushNotesBody.id}/notes`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ additionalNotes: "Latest notes before the handoff." }),
});
assert(latestNotes.ok && (await latestNotes.json()).additionalNotes === "Latest notes before the handoff.", "notes can be saved immediately before Push to TC");
const notesPush = await fetch(`${base}/api/deals/${pushNotesBody.id}/sent`, { method: "POST" });
const notesPushBody = await notesPush.json();
assert(notesPush.ok && notesPushBody.sent && notesPushBody.additionalNotes === "Latest notes before the handoff.", "Push to TC keeps the latest saved additional notes");
assert(formatHandoffEmail(notesPushBody).text.includes("Additional Notes: Latest notes before the handoff."), "the TC handoff email uses the notes saved just before Push to TC");

const page = await fetch(`${base}/task/${createdBody.repToken}`);
assert(page.ok && (await page.text()).includes("LTD Process"), "rep link page is the app shell");
const appSource = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
assert(appSource.includes("function listedReps()") && appSource.includes('const reps = ["all", ...listedReps()]'), "All reps uses the full roster instead of only reps who already have deals");
assert(appSource.includes("function dealWriteUrl") && appSource.includes("function checklistToken"), "checklist writes resolve a real rep token instead of an empty route token");
assert(appSource.includes("if (error.status === 401)") && appSource.includes("await renderLock()"), "a signed-out rep link shows the sign-in screen");
assert(!appSource.includes('error.status === 401 && state.route?.name !== "share"'), "sign-in after a rep link returns to that deal page");
assert(!appSource.includes("Resend TC Email") && !appSource.includes("data-resend"), "the desk has no Resend TC Email button");
assert(appSource.includes("handoff email sent to ${status.to}") && !appSource.includes("dakota@selltoltd.com") && !appSource.includes("sent to Dakota"), "Push to TC confirmation uses the actual handoff recipient");
assert(!appSource.includes("Create manager account") && !appSource.includes("setupCode"), "the desk shows only the normal sign-in page");
assert(appSource.includes("const formEl = event.currentTarget") && appSource.includes("if (formEl.isConnected) formEl.reset()") && !appSource.includes("event.currentTarget.reset()"), "Team Accounts resets the captured form after the save finishes");
assert(!appSource.includes("Create your LTD Process login") && !appSource.includes("/setup`,") && appSource.includes("First time here?") && appSource.includes("Create your login") && appSource.includes("Send setup link") && appSource.includes("Forgot password?"), "the desk offers emailed first-time setup and password reset");
assert(appSource.includes("This deal link cannot create a password") && appSource.includes("Set up password to open this checklist"), "a first-time deal link asks for an emailed setup link");
assert(appSource.includes("Continue with Gmail link") && appSource.includes("/api/auth/magic-link") && !appSource.includes("Email me a 1-click sign-in link"), "the sign-in screen offers a 1-click Gmail sign-in link");
assert(appSource.includes("Sign in to LTD Process") && appSource.includes("For LTD team members. Use your @selltoltd.com email.") && appSource.includes("you@selltoltd.com") && appSource.includes("/brand/white-ltd-logo.png") && !appSource.includes("LTD-box.png"), "the sign-in screen says it is for @selltoltd.com team members");
assert(!appSource.includes("home-setup-form") && !appSource.includes("setup-card"), "the old separate first-time setup card is gone");
assert(!/sign up|create an account|register/i.test(appSource), "the desk has no open sign-up option");
assert(!appSource.includes("Sign in with Google") && !appSource.includes("/api/auth/google"), "Google OAuth UI is removed from the sign-in screen");
assert(!/publish review|security review|checklist-link password/i.test(appSource), "UI copy does not mention a review");
assert(appSource.includes("Sent to TC Docs") && appSource.includes("sent-deal") && appSource.includes("collapsed"), "pushed deals move into a collapsed Sent to TC Docs tab");
assert(["New Contracts", "Needs photos", "Photos Scheduled", "In Dispo Process", "Waiting on seller (all docs good)", "Seller Issues (Active lawsuits)", "Seller Ghosting", "Needs renegotiated", "Needs Scheduled", "In Project Management", "On Market", "Scheduled to close", "PLOTS", "SOLD", "Affidavit record only", "RELEASES", "FROR"].every((name) => appSource.includes(`"${name}"`)), "Sent to TC Docs lists the 17 Master Deal Sheet categories");
assert(appSource.includes("Active Pipeline") && appSource.includes("Closed / Historical") && appSource.includes("data-tc-category") && appSource.includes("data-tc-filter"), "Sent to TC Docs shows pipeline summary chips and a category dropdown");
assert(appSource.includes("Additional Notes") && appSource.includes("arv-warning"), "the checklist shows additional notes and an ARV share warning");
assert(appSource.includes("NOTES_AUTOSAVE_MS") && appSource.includes("queueNotesAutosave") && appSource.includes("flushDealNotes") && appSource.includes("Saving...") && appSource.includes("data-notes-status"), "additional notes autosave with an inline Saving status");
assert(appSource.includes("check.gen !== gen") || appSource.includes("notesCheckState(dealId).gen !== gen"), "notes autosave ignores out-of-order save responses");
assert(appSource.includes('if (deal.sent) return "";'), "Sent to TC Docs keeps additional notes read-only");
assert(appSource.includes("Pick scheduled date") && appSource.includes("Change date") && appSource.includes("Invite sent") && appSource.includes("Clear"), "the photos step uses a scheduled-date calendar");
assert(appSource.includes("photo-calendar") && appSource.includes("Sun") && appSource.includes("/api/nathan-availability?days=14&dealId="), "the photos calendar loads Nathan's live availability");
assert(!appSource.includes("Photos Scheduled?") && appSource.includes('if (step.key === "acq.photos")'), "photos no longer shows Yes/No or Did you ask");
assert(appSource.includes("deals.map((deal) => dealCard(deal))"), "the acquisitions board renders each deal card with its address header");
assert(appSource.includes("Schedule open house") && appSource.includes("/api/open-house-availability?days=30&dealId=") && !appSource.includes("calendly.com"), "open house opens Kane's in-app calendar");
assert(appSource.includes("day.slots.map((slot) =>") && appSource.includes("data-house-slot"), "the open house slot picker shows every hour the availability API returns");
assert(appSource.includes("Cancel Open House") && appSource.includes("data-house-cancel") && appSource.includes("/open-house/cancel"), "Sent to TC Docs offers Cancel Open House after a booking");
assert(appSource.includes("Open in REsimpli") && appSource.includes("Syncing to REsimpli...") && appSource.includes("Sync to REsimpli"), "Sent to TC Docs shows REsimpli sync states and a manual sync button");
assert(!appSource.includes("house-frame") && !appSource.includes("calendly.event_scheduled"), "the Calendly embed is removed");
assert(appSource.includes("Asked seller, not scheduled yet") && appSource.includes("Invite sent to Kane"), "open house keeps the asked-seller fallback and Kane invite status");
assert(appSource.includes("Holiday:") && appSource.includes("legend-holiday") && appSource.includes("house-cal-day"), "the open house calendar highlights holidays");
assert(appSource.includes("Pick scheduled date") && appSource.includes("photo-calendar"), "photos still uses the scheduled-date calendar");
assert(appSource.includes("Checking link...") && appSource.includes("ARV_AUTOSAVE_MS") && appSource.includes('input.addEventListener("paste"'), "ARV links autosave on paste with a checking status");
assert(appSource.includes("Has it been underwritten within the last 2 weeks?") && appSource.includes("data-underwritten") && appSource.includes("Sent to Kane (kane@selltoltd.com) to underwrite") && appSource.includes("Add the ARV sheet link to send to Kane for underwriting"), "the ARV section asks whether the property was underwritten in the last 2 weeks");
assert(appSource.includes("PHOTOS_AUTOSAVE_MS") && appSource.includes("queuePhotosAutosave") && appSource.includes('input.dataset.link === "photos"'), "Photos links autosave on paste, blur, and debounce");
assert(appSource.includes("Photos provided via Photos link"), "Sent to TC Docs shows Photos provided via the Photos link");
assert(appSource.includes("arv-address-warn") && appSource.includes("arvAddressWarning") && !appSource.includes("Save anyway"), "a mismatched ARV sheet shows an address warning and still saves");
assert(appSource.includes('selected ? " selected"') && appSource.includes('aria-pressed="true"') && !appSource.includes('disabled aria-pressed="true"') && appSource.includes("function photoActions") && appSource.includes("function houseActions"), "seller-unavailable buttons stay in place and remain clickable after they are selected");
assert(/function photoActions[\s\S]*Pick scheduled date[\s\S]*photoUnavailableButton/.test(appSource) && /function houseActions[\s\S]*Schedule open house[\s\S]*houseUnavailableButton/.test(appSource), "unavailable buttons stay beside Pick scheduled date and Schedule open house in the same order");
assert(appSource.includes('sellerUnavailable: selected ? "" : "yes"') && appSource.includes("function sellerUnavailableSelected"), "clicking a selected seller-unavailable button unselects it");
assert(appSource.includes("data-photo-close") && appSource.includes("× Close") && appSource.includes("function closePhotoCalendar"), "the photos calendar has an obvious Close control");
assert(appSource.includes('event.key !== "Escape"') && appSource.includes("closePhotoCalendar()") && appSource.includes("closeOpenHouseModal()"), "Escape closes the photos calendar and open house modal");
assert(appSource.includes('event.target.classList.contains("photo-modal")') && appSource.includes('event.target.classList.contains("house-modal")'), "clicking outside closes the photos calendar and open house modal");
assert(appSource.includes("data-house-close") && appSource.includes("function closeOpenHouseModal"), "the open house calendar has an obvious Close control");
assert(!/function closePhotoCalendar\([\s\S]*?\n\}/.exec(appSource)?.[0].includes("saveStep"), "closing the photos calendar does not save a slot");
assert(!/function closeOpenHouseModal\([\s\S]*?\n\}/.exec(appSource)?.[0].includes("saveStep"), "closing the open house modal does not save a time");
assert(appSource.includes("Seller not available for photos") && appSource.includes("No time works? Seller not available for photos"), "photos offers a seller-unavailable fallback on the card and calendar");
assert(appSource.includes("Seller not available for open house") && appSource.includes("No time works? Seller not available for open house"), "open house offers a seller-unavailable fallback on the card and modal");
assert(appSource.includes("function activeDeals()") && appSource.includes("!deal.sent"), "the active acquisitions list hides deals already sent to TC");
assert(appSource.includes("location.assign(\"/\")") || appSource.includes('location.assign("/#/")'), "pushing from a task link returns the rep to the main screen");
assert(appSource.includes("await render()") && appSource.includes("location.pathname"), "sign-in returns to the checklist path the rep opened");

const {
  openDaysFromBusy,
  candidateSlots,
  zonedWallTimeToUtc,
} = await import("./nathan-calendar.js");
const {
  candidateOpenHouseSlots,
  holidaysForYear,
  openHouseDaysFromBusy,
  isOpenHouseWeekday,
  etDateFromIso,
} = await import("./kane-calendar.js");
const houseNow = new Date("2026-12-28T15:00:00.000Z"); // 10:00 AM ET Monday
const houseSlots = candidateOpenHouseSlots(houseNow, 30);
assert(houseSlots.every((slot) => isOpenHouseWeekday(slot.date)), "open house slots are Tuesday and Thursday only");
assert(houseSlots.every((slot) => ["12:00 PM", "1:00 PM", "2:00 PM", "3:00 PM", "4:00 PM"].includes(slot.label)), "open house slots stay inside 12:00 PM–5:00 PM ET");
assert(houseSlots.every((slot) => Date.parse(slot.endIso) - Date.parse(slot.startIso) === 60 * 60 * 1000), "each open house slot lasts 60 minutes");
assert(houseSlots.every((slot) => slot.date >= "2026-12-28" && slot.date <= "2027-01-26"), "open house availability looks ahead 30 days");
const houseSlotLabels = ["12:00 PM", "1:00 PM", "2:00 PM", "3:00 PM", "4:00 PM"];
assert(["2026-12-29", "2026-12-31", "2027-01-07"].every((date) => {
  const labels = houseSlots.filter((slot) => slot.date === date).map((slot) => slot.label);
  return labels.length === 5 && houseSlotLabels.every((label, index) => labels[index] === label);
}), "availability returns 5 slots, 12 PM through 4 PM starts, on Tue/Thu");
const holidays2026 = holidaysForYear(2026);
const holidays2027 = holidaysForYear(2027);
assert(holidays2026["2026-01-01"] === "New Year's Day" && holidays2026["2026-11-26"] === "Thanksgiving" && holidays2026["2026-11-27"] === "Day After Thanksgiving", "US holidays are computed for 2026");
assert(holidays2026["2026-12-24"] === "Christmas Eve" && holidays2026["2026-12-25"] === "Christmas Day" && holidays2026["2026-12-31"] === "New Year's Eve", "Christmas Eve, Christmas Day, and New Year's Eve are flagged");
assert(holidays2027["2027-01-01"] === "New Year's Day" && holidays2027["2027-01-18"] === "MLK Day", "US holidays are computed for 2027");
assert(holidays2021Observed(), "observed federal dates are included when the holiday falls on a weekend");
function holidays2021Observed() {
  const holidays = holidaysForYear(2021);
  return holidays["2021-06-18"] === "Juneteenth (observed)" && holidays["2021-07-05"] === "Independence Day (observed)" && holidaysForYear(2023)["2023-01-02"] === "New Year's Day (observed)";
}
const houseBusy = [
  {
    start: houseSlots.find((slot) => slot.date === "2026-12-29")?.startIso,
    end: houseSlots.find((slot) => slot.date === "2026-12-29")?.endIso,
  },
  {
    start: houseSlots.find((slot) => slot.date === "2026-12-31" && slot.label === "12:00 PM")?.startIso,
    end: houseSlots.find((slot) => slot.date === "2026-12-31" && slot.label === "4:00 PM")?.endIso,
  },
  {
    start: houseSlots.find((slot) => slot.date === "2027-01-07" && slot.label === "12:00 PM")?.startIso,
    end: houseSlots.find((slot) => slot.date === "2027-01-07" && slot.label === "4:00 PM")?.endIso,
  },
].filter((block) => block.start && block.end);
const bookedTueSlot = houseSlots.find((slot) => slot.date === "2026-12-29" && slot.label === "1:00 PM");
const houseDaysBuilt = openHouseDaysFromBusy({
  busy: houseBusy,
  bookedPerDay: { "2026-12-31": 1 },
  dbBookedPerDay: { "2027-01-05": 3, "2026-12-29": 1 },
  now: houseNow,
  days: 30,
});
const tueHouse = houseDaysBuilt.days.find((day) => day.date === "2026-12-29");
const thuHouse = houseDaysBuilt.days.find((day) => day.date === "2026-12-31");
const janSevenHouse = houseDaysBuilt.days.find((day) => day.date === "2027-01-07");
const fullHouse = houseDaysBuilt.days.find((day) => day.date === "2027-01-05");
const wedHouse = houseDaysBuilt.days.find((day) => day.date === "2026-12-30");
assert(wedHouse && wedHouse.slots.length === 0, "non Tuesday/Thursday days have no open house slots");
assert(tueHouse && houseBusy[0]?.start && tueHouse.slots.some((slot) => slot.startIso === houseBusy[0].start), "Kane busy blocks do not remove Open House slots");
assert(tueHouse && bookedTueSlot && tueHouse.slots.some((slot) => slot.startIso === bookedTueSlot.startIso) && tueHouse.slots.length === 5 && tueHouse.bookedCount === 1, "an active LTD Process booking keeps that same hour available");
assert(thuHouse?.slots.length === 5 && thuHouse.slots.map((slot) => slot.label).join(",") === houseSlotLabels.join(","), "Dec 31 shows all 5 slots when no Open Houses are booked, even if the mocked bridge returns busy blocks");
assert(janSevenHouse?.slots.length === 5 && janSevenHouse.slots.map((slot) => slot.label).join(",") === houseSlotLabels.join(","), "Jan 7 shows all 5 slots when no Open Houses are booked, even if the mocked bridge returns busy blocks");
assert(fullHouse?.isFull && fullHouse.bookedCount === 3 && fullHouse.slots.length === 0, "a day with 3 active open houses is full");
assert(thuHouse && !thuHouse.isFull && thuHouse.bookedCount === 1, "max 3 open houses per day uses the higher of bridge and database counts");
assert(thuHouse?.isHoliday && thuHouse.holidayName === "New Year's Eve", "holidays are flagged on open house days");
assert(houseDaysBuilt.holidays["2026-12-31"] === "New Year's Eve" && houseDaysBuilt.holidays["2027-01-01"] === "New Year's Day", "the availability payload includes holiday names");
const canceledHouseDays = openHouseDaysFromBusy({
  busy: houseBusy,
  bookedPerDay: {},
  dbBookedPerDay: {},
  now: houseNow,
  days: 30,
});
assert((canceledHouseDays.days.find((day) => day.date === "2026-12-29")?.slots || []).length === 5, "canceled open houses do not count");
const fixedNow = new Date("2026-12-28T15:00:00.000Z"); // 10:00 AM ET
const busyMorning = [{
  start: zonedWallTimeToUtc(2026, 12, 28, 11, 0).toISOString(),
  end: zonedWallTimeToUtc(2026, 12, 28, 12, 0).toISOString(),
}];
const openDays = openDaysFromBusy(busyMorning, fixedNow, 14);
const todayOpen = openDays.find((day) => day.date === "2026-12-28");
const todayLabels = (todayOpen?.slots || []).map((slot) => slot.label);
assert(openDays.every((day) => day.slots.length > 0), "availability returns only days with at least one open slot");
assert(!todayLabels.includes("8:00 AM") && !todayLabels.includes("10:00 AM"), "availability skips times earlier than 30 minutes from now");
assert(!todayLabels.includes("10:30 AM") && !todayLabels.includes("11:00 AM") && !todayLabels.includes("11:30 AM"), "a busy block removes every overlapping 60-minute start");
assert(todayLabels.includes("12:00 PM") && todayLabels.includes("5:00 PM") && !todayLabels.includes("5:30 PM") && !todayLabels.includes("7:30 AM"), "open starts stay inside 8:00 AM–6:00 PM ET and finish by 6:00 PM");
assert(candidateSlots(fixedNow, 14).every((slot) => Date.parse(slot.endIso) - Date.parse(slot.startIso) === 60 * 60 * 1000), "each candidate shoot lasts 60 minutes");
assert(!todayLabels.includes("11:00 AM") && todayLabels.includes("12:00 PM"), "Nathan photo availability still respects busy blocks");

const missingCalDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "18 Calendar Ave", hbsName: "Andrew", purchasePrice: "40000", dateUc: "2026-12-17" }),
});
const missingCalBody = await missingCalDeal.json();
const missingAvail = await fetch(`${base}/api/nathan-availability?days=14&dealId=${missingCalBody.id}`);
const missingAvailBody = await missingAvail.json();
assert(missingAvail.status >= 400 && missingAvailBody.ok === false && missingAvailBody.error === "calendar_unavailable", "missing bridge config returns calendar_unavailable");
const missingHouseAvail = await fetch(`${base}/api/open-house-availability?days=30&dealId=${missingCalBody.id}`);
const missingHouseAvailBody = await missingHouseAvail.json();
assert(missingHouseAvail.status >= 400 && missingHouseAvailBody.ok === false && missingHouseAvailBody.error === "calendar_unavailable", "missing open house bridge config returns calendar_unavailable");

process.env.NATHAN_CALENDAR_BRIDGE_URL = "https://nathan-calendar-bridge.test/exec";
process.env.NATHAN_CALENDAR_BRIDGE_SECRET = "test-bridge-secret";
const calendarFetch = globalThis.fetch;
let lastBusyUrl = "";
let lastHouseBusyUrl = "";
let bookCalls = [];
let cancelCalls = [];
let houseBookCalls = [];
let houseCancelCalls = [];
let houseBusyRemote = [];
let houseBookedPerDay = {};
let nextBook = { ok: true, eventId: "evt-photo-1", start: "", end: "", invited: ["nathan@example.com"] };
let nextHouseBook = { ok: true, eventId: "evt-house-1", start: "", end: "", invited: ["kane@selltoltd.com"] };
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("https://nathan-calendar-bridge.test/exec")) {
    if ((options.method || "GET") === "GET") {
      lastBusyUrl = target;
      assert(options.redirect === "follow", "busy lookup follows Apps Script redirects");
      const parsed = new URL(target);
      const exclude = parsed.searchParams.get("excludeEventId") || "";
      if (parsed.searchParams.get("action") === "open_house_busy") {
        lastHouseBusyUrl = target;
        return new Response(JSON.stringify({
          ok: true,
          timezone: "America/Indiana/Indianapolis",
          usedFreeBusy: true,
          maxPerDay: 3,
          busy: houseBusyRemote,
          bookedPerDay: houseBookedPerDay,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      const busy = exclude === "evt-photo-1" ? [] : busyMorning;
      return new Response(JSON.stringify({
        ok: true,
        timezone: "America/Indiana/Indianapolis",
        usedFreeBusy: true,
        busy,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const payload = JSON.parse(options.body || "{}");
    assert(options.redirect === "follow", "calendar writes follow Apps Script redirects");
    assert(String(options.headers?.["Content-Type"] || options.headers?.get?.("Content-Type") || "").includes("text/plain"), "calendar writes use text/plain JSON");
    if (payload.action === "open_house_book") {
      houseBookCalls.push(payload);
      if (nextHouseBook.ok === false) {
        return new Response(JSON.stringify(nextHouseBook), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({
        ...nextHouseBook,
        start: payload.startIso,
        end: payload.endIso,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (payload.action === "open_house_cancel") {
      houseCancelCalls.push(payload);
      return new Response(JSON.stringify({ ok: true, canceled: true }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (payload.action === "book") {
      bookCalls.push(payload);
      if (nextBook.ok === false) {
        return new Response(JSON.stringify(nextBook), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({
        ...nextBook,
        start: payload.startIso,
        end: payload.endIso,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (payload.action === "cancel") {
      cancelCalls.push(payload);
      return new Response(JSON.stringify({ ok: true, canceled: true }), { status: 200, headers: { "content-type": "application/json" } });
    }
  }
  return calendarFetch(url, options);
};

const liveAvail = await fetch(`${base}/api/nathan-availability?days=14&dealId=${missingCalBody.id}`);
const liveAvailBody = await liveAvail.json();
assert(liveAvail.ok && liveAvailBody.ok === true && liveAvailBody.timezone === "America/Indiana/Indianapolis", "availability loads Nathan's live schedule");
assert((liveAvailBody.days || []).every((day) => day.slots.length > 0), "the live availability payload hides days with no open times");
assert(lastBusyUrl.includes("action=busy") && lastBusyUrl.includes("secret="), "busy lookup calls the configured bridge URL");
const andrewOtherAvail = await asUser(andrewCookie, `/api/nathan-availability?days=14&dealId=${kaneDealBody.id}`);
assert(andrewOtherAvail.status === 403, "a rep cannot load Nathan's schedule for another rep's deal");

const firstSlot = liveAvailBody.days[0].slots[0];
const photoStep = missingCalBody.steps.find((step) => step.key === "acq.photos");
const bookedPhoto = await fetch(`${base}/api/deals/${missingCalBody.id}/tasks/${photoStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photoSlotStartIso: firstSlot.startIso, datetime: firstSlot.startIso }),
});
const bookedPhotoBody = await bookedPhoto.json();
assert(bookedPhoto.ok && bookedPhotoBody.deal.photoCalendarEventId === "evt-photo-1" && bookedPhotoBody.deal.photoSlotStartIso === firstSlot.startIso, "booking success persists the event id and slot");
assert(bookedPhotoBody.deal.steps.find((step) => step.key === "acq.photos").done, "a booked photo slot completes the Photos step");
assert(bookedPhotoBody.deal.steps.find((step) => step.key === "acq.photos").values.datetime, "booking stores the checklist photos date and time");
assert(bookCalls.length === 1 && bookCalls[0].address === "18 Calendar Ave" && bookCalls[0].repName === "Andrew", "picking a scheduled time books a 60-minute shoot");

const excludeAvail = await fetch(`${base}/api/nathan-availability?days=14&dealId=${missingCalBody.id}`);
assert(excludeAvail.ok && lastBusyUrl.includes("excludeEventId=evt-photo-1"), "excludeEventId is passed when the deal already has an event");

const booksBeforeNotes = bookCalls.length;
await fetch(`${base}/api/deals/${missingCalBody.id}/notes`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ additionalNotes: "Use the side door." }),
});
await fetch(`${base}/api/deals/${missingCalBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/calendar-arv" }),
});
assert(bookCalls.length === booksBeforeNotes, "editing notes or ARV without changing the photo time does not re-book");

const sameTime = await fetch(`${base}/api/deals/${missingCalBody.id}/tasks/${photoStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photoSlotStartIso: firstSlot.startIso, datetime: firstSlot.startIso }),
});
assert(sameTime.ok && bookCalls.length === booksBeforeNotes, "saving the same booked photo time does not send another invite");

nextBook = { ok: false, error: "slot_unavailable", message: "That time is no longer open on Nathan's schedule. Please pick another open time." };
const secondSlot = liveAvailBody.days[0].slots[1] || liveAvailBody.days[1].slots[0];
const conflict = await fetch(`${base}/api/deals/${missingCalBody.id}/tasks/${photoStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photoSlotStartIso: secondSlot.startIso, datetime: secondSlot.startIso }),
});
const conflictBody = await conflict.json();
const afterConflict = await fetch(`${base}/api/deals/${missingCalBody.id}`).then((res) => res.json());
assert(conflict.status === 409 && conflictBody.error === "slot_unavailable", "a taken slot returns 409 slot_unavailable");
assert(afterConflict.photoSlotStartIso === firstSlot.startIso && afterConflict.photoCalendarEventId === "evt-photo-1", "slot_unavailable does not save the conflicting time");

nextBook = { ok: true, eventId: "evt-photo-2", invited: ["nathan@example.com"] };
const checklistBook = await fetch(`${base}/api/checklist/${missingCalBody.repToken}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ step: "acq.photos", photoSlotStartIso: secondSlot.startIso, datetime: secondSlot.startIso }),
});
const checklistBookBody = await checklistBook.json();
assert(checklistBook.ok && checklistBookBody.deal.photoCalendarEventId === "evt-photo-2" && checklistBookBody.deal.photoSlotStartIso === secondSlot.startIso, "checklist submit books the same way as the deal photo step");

const cancelPhoto = await fetch(`${base}/api/deals/${missingCalBody.id}/tasks/${photoStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ clear: true }),
});
const cancelPhotoBody = await cancelPhoto.json();
assert(cancelCalls.some((call) => call.eventId === "evt-photo-2"), "Clear cancels the calendar event");
assert(!cancelPhotoBody.deal.photoCalendarEventId && !cancelPhotoBody.deal.photoSlotStartIso, "Clear clears the stored event id and slot");
assert(!cancelPhotoBody.deal.steps.find((step) => step.key === "acq.photos").done, "Clear reopens Photos when no photos link is saved");

const unavailableDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "19 Unavailable Ave", hbsName: "Andrew", purchasePrice: "40000", dateUc: "2026-12-17" }),
});
const unavailableBody = await unavailableDeal.json();
const unavailablePhotoStep = unavailableBody.steps.find((step) => step.key === "acq.photos");
const unavailableHouseStep = unavailableBody.steps.find((step) => step.key === "acq.openhouse");
nextBook = { ok: true, eventId: "evt-photo-unavail", invited: ["nathan@example.com"] };
const unavailableBook = await fetch(`${base}/api/deals/${unavailableBody.id}/tasks/${unavailablePhotoStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photoSlotStartIso: firstSlot.startIso, datetime: firstSlot.startIso }),
});
const unavailableBookBody = await unavailableBook.json();
assert(unavailableBook.ok && unavailableBookBody.deal.photoCalendarEventId === "evt-photo-unavail", "a photo slot can be booked before marking the seller unavailable");
const cancelBeforeUnavailable = cancelCalls.length;
const photosUnavailable = await fetch(`${base}/api/deals/${unavailableBody.id}/tasks/${unavailablePhotoStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "yes" }),
});
const photosUnavailableBody = await photosUnavailable.json();
const photosUnavailableStep = photosUnavailableBody.deal.steps.find((step) => step.key === "acq.photos");
assert(photosUnavailable.ok && photosUnavailableStep.done && photosUnavailableStep.values.sellerUnavailable === "yes", "seller not available for photos completes the Photos step");
assert(!photosUnavailableBody.deal.photoCalendarEventId && !photosUnavailableBody.deal.photoSlotStartIso, "seller not available for photos clears the booked slot");
assert(cancelCalls.length === cancelBeforeUnavailable + 1 && cancelCalls.at(-1).eventId === "evt-photo-unavail", "seller not available for photos cancels an existing Nathan booking");
const photosUnavailableMail = formatHandoffEmail(photosUnavailableBody.deal);
assert(photosUnavailableMail.text.includes("Photos: Seller not available for photos"), "the TC handoff email includes seller not available for photos");
nextBook = { ok: true, eventId: "evt-photo-rebook", invited: ["nathan@example.com"] };
const photosRebook = await fetch(`${base}/api/deals/${unavailableBody.id}/tasks/${unavailablePhotoStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photoSlotStartIso: firstSlot.startIso, datetime: firstSlot.startIso }),
});
const photosRebookBody = await photosRebook.json();
const photosRebookStep = photosRebookBody.deal.steps.find((step) => step.key === "acq.photos");
assert(photosRebook.ok && photosRebookStep.done && photosRebookBody.deal.photoSlotStartIso === firstSlot.startIso, "booking a photo time later still completes Photos");
assert(!photosRebookStep.values.sellerUnavailable, "booking a photo time later clears the seller-unavailable status");

const houseUnavailable = await fetch(`${base}/api/deals/${unavailableBody.id}/tasks/${unavailableHouseStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "yes" }),
});
const houseUnavailableBody = await houseUnavailable.json();
const houseUnavailableStep = houseUnavailableBody.deal.steps.find((step) => step.key === "acq.openhouse");
assert(houseUnavailable.ok && houseUnavailableStep.done && houseUnavailableStep.values.sellerUnavailable === "yes", "seller not available for open house completes the Open House step");
const houseUnavailableMail = formatHandoffEmail(houseUnavailableBody.deal);
assert(houseUnavailableMail.text.includes("Open house: Seller not available for open house"), "the TC handoff email includes seller not available for open house");
houseBusyRemote = [
  {
    start: "2026-12-31T17:00:00.000Z",
    end: "2026-12-31T22:00:00.000Z",
  },
  {
    start: "2027-01-07T17:00:00.000Z",
    end: "2027-01-07T22:00:00.000Z",
  },
];
const liveHouseAvail = await fetch(`${base}/api/open-house-availability?days=30&dealId=${unavailableBody.id}`);
const liveHouseAvailBody = await liveHouseAvail.json();
assert(liveHouseAvail.ok && liveHouseAvailBody.ok === true && liveHouseAvailBody.maxPerDay === 3, "open house availability loads Kane's live schedule");
assert((liveHouseAvailBody.days || []).every((day) => day.date && Array.isArray(day.slots)), "open house availability returns the 30-day calendar");
assert((liveHouseAvailBody.days || []).filter((day) => (day.slots || []).length).every((day) => {
  const weekday = new Date(`${day.date}T12:00:00Z`).getUTCDay();
  return weekday === 2 || weekday === 4;
}), "live open house availability only opens Tuesday and Thursday");
const houseToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Indiana/Indianapolis" }).format(new Date());
assert((liveHouseAvailBody.days || []).filter((day) => day.date !== houseToday && (day.slots || []).length).every((day) => (day.slots || []).length === 5 && (day.slots || []).every((slot, index) => slot.label === houseSlotLabels[index])), "live availability returns 5 slots, 12 PM through 4 PM starts, on Tue/Thu");
const liveDec31 = (liveHouseAvailBody.days || []).find((day) => day.date === "2026-12-31");
const liveJan7 = (liveHouseAvailBody.days || []).find((day) => day.date === "2027-01-07");
assert(liveDec31?.slots?.length === 5 && liveDec31.slots.map((slot) => slot.label).join(",") === houseSlotLabels.join(","), "Dec 31 shows all 5 slots when no Open Houses are booked, even if the mocked bridge returns busy blocks for those days");
assert(liveJan7?.slots?.length === 5 && liveJan7.slots.map((slot) => slot.label).join(",") === houseSlotLabels.join(","), "Jan 7 shows all 5 slots when no Open Houses are booked, even if the mocked bridge returns busy blocks for those days");
assert(lastHouseBusyUrl.includes("action=open_house_busy") && lastHouseBusyUrl.includes("secret="), "open house busy lookup calls the configured bridge URL");
houseBusyRemote = [];
const andrewHouseAvail = await asUser(andrewCookie, `/api/open-house-availability?days=30&dealId=${kaneDealBody.id}`);
assert(andrewHouseAvail.status === 403, "a rep cannot load Kane's schedule for another rep's deal");
const houseSlotsLive = (liveHouseAvailBody.days || []).flatMap((day) => day.slots || []);
const houseSlot = houseSlotsLive[0];
const houseSlot2 = houseSlotsLive[1] || houseSlotsLive[0];
assert(houseSlot?.startIso, "Kane's calendar has at least one open slot");
nextHouseBook = { ok: true, eventId: "evt-house-rebook", invited: ["kane@selltoltd.com", "andrew@example.com"] };
const houseRebook = await fetch(`${base}/api/deals/${unavailableBody.id}/tasks/${unavailableHouseStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ openHouseSlotStartIso: houseSlot.startIso, datetime: houseSlot.startIso }),
});
const houseRebookBody = await houseRebook.json();
const houseRebookStep = houseRebookBody.deal.steps.find((step) => step.key === "acq.openhouse");
assert(houseRebook.ok && houseRebookStep.done && houseRebookBody.deal.openHouseCalendarEventId === "evt-house-rebook", "booking an open house later still completes Open House");
assert(!houseRebookStep.values.sellerUnavailable, "booking an open house later clears the seller-unavailable status");
assert(houseBookCalls.at(-1)?.action === "open_house_book" && houseBookCalls.at(-1)?.address === "19 Unavailable Ave", "picking an open house time books Kane's calendar");

nextHouseBook = { ok: false, error: "slot_unavailable", message: "That time is no longer open on Kane's schedule. Please pick another open time." };
const houseConflict = await fetch(`${base}/api/deals/${unavailableBody.id}/tasks/${unavailableHouseStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ openHouseSlotStartIso: houseSlot2.startIso, datetime: houseSlot2.startIso }),
});
const houseConflictBody = await houseConflict.json();
const afterHouseConflict = await fetch(`${base}/api/deals/${unavailableBody.id}`).then((res) => res.json());
assert(houseConflict.status === 409 && houseConflictBody.error === "slot_unavailable", "a taken open house slot returns 409 slot_unavailable");
assert(afterHouseConflict.openHouseCalendarEventId === "evt-house-rebook", "slot_unavailable does not save the conflicting open house time");

nextHouseBook = { ok: false, error: "day_full", message: "That day already has 3 open houses. Please pick another day." };
const houseFull = await fetch(`${base}/api/deals/${unavailableBody.id}/tasks/${unavailableHouseStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ openHouseSlotStartIso: houseSlot2.startIso, datetime: houseSlot2.startIso }),
});
const houseFullBody = await houseFull.json();
const afterHouseFull = await fetch(`${base}/api/deals/${unavailableBody.id}`).then((res) => res.json());
assert(houseFull.status === 409 && houseFullBody.error === "day_full", "a full open house day returns 409 day_full");
assert(afterHouseFull.openHouseCalendarEventId === "evt-house-rebook", "day_full does not save the open house time");

const houseCancelBeforeClear = houseCancelCalls.length;
const clearHouse = await fetch(`${base}/api/deals/${unavailableBody.id}/tasks/${unavailableHouseStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ clear: true }),
});
const clearHouseBody = await clearHouse.json();
assert(houseCancelCalls.length === houseCancelBeforeClear + 1 && houseCancelCalls.at(-1).eventId === "evt-house-rebook", "clearing Open House cancels Kane's calendar event");
assert(!clearHouseBody.deal.openHouseCalendarEventId && !clearHouseBody.deal.openHouseSlotStartIso, "clearing Open House removes the stored event id and slot");

nextHouseBook = { ok: true, eventId: "evt-house-unavail", invited: ["kane@selltoltd.com"] };
await fetch(`${base}/api/deals/${unavailableBody.id}/tasks/${unavailableHouseStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ openHouseSlotStartIso: houseSlot.startIso, datetime: houseSlot.startIso }),
});
const houseCancelBeforeUnavailable = houseCancelCalls.length;
await fetch(`${base}/api/deals/${unavailableBody.id}/tasks/${unavailableHouseStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "yes" }),
});
assert(houseCancelCalls.length === houseCancelBeforeUnavailable + 1 && houseCancelCalls.at(-1).eventId === "evt-house-unavail", "seller not available for open house cancels an existing Kane booking");

const otherHouseDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "21 Other House Ave", hbsName: "Andrew", purchasePrice: "39000", dateUc: "2026-12-17" }),
});
const otherHouseBody = await otherHouseDeal.json();
nextHouseBook = { ok: true, eventId: "evt-house-other", invited: ["kane@selltoltd.com"] };
await fetch(`${base}/api/deals/${otherHouseBody.id}/tasks/${otherHouseBody.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ openHouseSlotStartIso: houseSlot.startIso, datetime: houseSlot.startIso }),
});
houseBookedPerDay = { [houseSlot.startIso.slice(0, 10)]: 0 };
const excludeHouseAvail = await fetch(`${base}/api/open-house-availability?days=30&dealId=${unavailableBody.id}`).then((res) => res.json());
const excludeHouseDay = (excludeHouseAvail.days || []).find((day) => (day.slots || []).some((slot) => slot.startIso === houseSlot.startIso) || day.bookedCount > 0);
assert((excludeHouseDay?.bookedCount || 0) >= 1, "database open house bookings count toward the daily max");
assert(excludeHouseDay && (excludeHouseDay.slots || []).some((slot) => slot.startIso === houseSlot.startIso) && (excludeHouseDay.slots || []).length === 5, "an active LTD Process booking keeps that same hour available");
const selfHouseAvail = await fetch(`${base}/api/open-house-availability?days=30&dealId=${otherHouseBody.id}`).then((res) => res.json());
const selfHouseDay = (selfHouseAvail.days || []).find((day) => day.date === excludeHouseDay?.date);
assert((selfHouseDay?.bookedCount || 0) < (excludeHouseDay?.bookedCount || 0) || (selfHouseDay?.bookedCount || 0) === 0, "rescheduling excludes the current deal from the daily open house count");
assert(lastHouseBusyUrl.includes("excludeEventId=evt-house-other"), "open house availability excludes the current deal event");

await fetch(`${base}/api/deals/${otherHouseBody.id}/tasks/${otherHouseBody.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ clear: true }),
});

async function createOverlapDeal(street) {
  const created = await fetch(`${base}/api/deals`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ street, hbsName: "Andrew", purchasePrice: "40000", dateUc: "2026-12-17" }),
  });
  return created.json();
}

const overlapA = await createOverlapDeal("31 Overlap House A");
const overlapB = await createOverlapDeal("32 Overlap House B");
const overlapC = await createOverlapDeal("33 Overlap House C");
const overlapD = await createOverlapDeal("34 Overlap House D");
const overlapSlot = houseSlot;
const overlapOtherHour = houseSlotsLive.find((slot) => slot.startIso !== overlapSlot.startIso && etDateFromIso(slot.startIso) === etDateFromIso(overlapSlot.startIso)) || houseSlot2;
nextHouseBook = { ok: true, eventId: "evt-overlap-a", invited: ["kane@selltoltd.com"] };
const overlapBookA = await fetch(`${base}/api/deals/${overlapA.id}/tasks/${overlapA.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ openHouseSlotStartIso: overlapSlot.startIso, datetime: overlapSlot.startIso }),
});
const overlapBookABody = await overlapBookA.json();
nextHouseBook = { ok: true, eventId: "evt-overlap-b", invited: ["kane@selltoltd.com"] };
const overlapBookB = await fetch(`${base}/api/deals/${overlapB.id}/tasks/${overlapB.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ openHouseSlotStartIso: overlapSlot.startIso, datetime: overlapSlot.startIso }),
});
const overlapBookBBody = await overlapBookB.json();
assert(overlapBookA.ok && overlapBookABody.deal.openHouseSlotStartIso === overlapSlot.startIso, "the first deal can book an open house hour");
assert(overlapBookB.ok && overlapBookBBody.deal.openHouseSlotStartIso === overlapSlot.startIso, "a second deal can book the exact same open house hour");
const overlapAvailTwo = await fetch(`${base}/api/open-house-availability?days=30&dealId=${overlapC.id}`).then((res) => res.json());
const overlapDayTwo = (overlapAvailTwo.days || []).find((day) => day.date === etDateFromIso(overlapSlot.startIso));
assert(overlapDayTwo && overlapDayTwo.bookedCount === 2 && !overlapDayTwo.isFull, "two same-hour open houses count as 2 toward the daily max");
assert((overlapDayTwo?.slots || []).some((slot) => slot.startIso === overlapSlot.startIso) && (overlapDayTwo?.slots || []).length === 5, "the same hour stays selectable until the day hits 3 open houses");
nextHouseBook = { ok: true, eventId: "evt-overlap-c", invited: ["kane@selltoltd.com"] };
const overlapBookC = await fetch(`${base}/api/deals/${overlapC.id}/tasks/${overlapC.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ openHouseSlotStartIso: overlapOtherHour.startIso, datetime: overlapOtherHour.startIso }),
});
assert(overlapBookC.ok, "a third open house on the same day can still book");
const overlapAvailFull = await fetch(`${base}/api/open-house-availability?days=30&dealId=${overlapD.id}`).then((res) => res.json());
const overlapDayFull = (overlapAvailFull.days || []).find((day) => day.date === etDateFromIso(overlapSlot.startIso));
assert(overlapDayFull?.isFull && overlapDayFull.bookedCount === 3 && (overlapDayFull.slots || []).length === 0, "a day with 3 open houses is full even when bookings share an hour");
const overlapBooksBeforeFourth = houseBookCalls.length;
const overlapBookD = await fetch(`${base}/api/deals/${overlapD.id}/tasks/${overlapD.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ openHouseSlotStartIso: overlapSlot.startIso, datetime: overlapSlot.startIso }),
});
const overlapBookDBody = await overlapBookD.json();
assert(overlapBookD.status === 409 && overlapBookDBody.error === "day_full", "the 4th open house booking that day is blocked");
assert(houseBookCalls.length === overlapBooksBeforeFourth, "a full open house day does not call the calendar bridge");
const overlapReschedule = await fetch(`${base}/api/deals/${overlapA.id}/tasks/${overlapA.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ openHouseSlotStartIso: overlapSlot.startIso, datetime: overlapSlot.startIso }),
});
assert(overlapReschedule.ok, "a deal can keep or resubmit its own current open house slot");
nextHouseBook = { ok: true, eventId: "evt-overlap-a-moved", invited: ["kane@selltoltd.com"] };
const overlapMove = await fetch(`${base}/api/deals/${overlapA.id}/tasks/${overlapA.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ openHouseSlotStartIso: overlapOtherHour.startIso, datetime: overlapOtherHour.startIso }),
});
const overlapMoveBody = await overlapMove.json();
assert(overlapMove.ok && overlapMoveBody.deal.openHouseSlotStartIso === overlapOtherHour.startIso, "a deal can reschedule onto an hour another deal already booked");
await fetch(`${base}/api/deals/${overlapC.id}/tasks/${overlapC.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ clear: true }),
});
const overlapAvailAfterCancel = await fetch(`${base}/api/open-house-availability?days=30&dealId=${overlapD.id}`).then((res) => res.json());
const overlapDayAfterCancel = (overlapAvailAfterCancel.days || []).find((day) => day.date === etDateFromIso(overlapSlot.startIso));
assert(overlapDayAfterCancel && overlapDayAfterCancel.bookedCount === 2 && !overlapDayAfterCancel.isFull, "clearing an open house frees the day's count");
assert((overlapDayAfterCancel?.slots || []).some((slot) => slot.startIso === overlapSlot.startIso), "after a cancel the same hour is selectable again");
nextHouseBook = { ok: true, eventId: "evt-overlap-d", invited: ["kane@selltoltd.com"] };
const overlapBookDAfterCancel = await fetch(`${base}/api/deals/${overlapD.id}/tasks/${overlapD.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ openHouseSlotStartIso: overlapSlot.startIso, datetime: overlapSlot.startIso }),
});
assert(overlapBookDAfterCancel.ok, "the previously blocked 4th booking succeeds after a cancel frees the day");
await fetch(`${base}/api/deals/${overlapA.id}/tasks/${overlapA.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ clear: true }),
});
await fetch(`${base}/api/deals/${overlapB.id}/tasks/${overlapB.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ clear: true }),
});
await fetch(`${base}/api/deals/${overlapD.id}/tasks/${overlapD.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ clear: true }),
});

await fetch(`${base}/api/deals/${unavailableBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/unavailable-arv" }),
});
await answerArvUnderwritten(unavailableBody, "yes");
await fetch(`${base}/api/deals/${unavailableBody.id}/tasks/${unavailablePhotoStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "yes" }),
});
await fetch(`${base}/api/deals/${unavailableBody.id}/tasks/${unavailableHouseStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "yes" }),
});
const unavailableReady = await fetch(`${base}/api/deals/${unavailableBody.id}`).then((res) => res.json());
assert(unavailableReady.ready, "seller-unavailable photos and open house satisfy Push to TC");

const toggleDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "23 Toggle Ave", hbsName: "Andrew", purchasePrice: "41000", dateUc: "2026-12-17" }),
});
const toggleBody = await toggleDeal.json();
const togglePhotoStep = toggleBody.steps.find((step) => step.key === "acq.photos");
const toggleHouseStep = toggleBody.steps.find((step) => step.key === "acq.openhouse");
await fetch(`${base}/api/deals/${toggleBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/toggle-arv" }),
});
await answerArvUnderwritten(toggleBody, "yes");
nextBook = { ok: true, eventId: "evt-photo-toggle", invited: ["nathan@example.com"] };
await fetch(`${base}/api/deals/${toggleBody.id}/tasks/${togglePhotoStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photoSlotStartIso: firstSlot.startIso, datetime: firstSlot.startIso }),
});
await fetch(`${base}/api/deals/${toggleBody.id}/tasks/${togglePhotoStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "yes" }),
});
const booksBeforePhotoUnselect = bookCalls.length;
const photosUnselect = await fetch(`${base}/api/deals/${toggleBody.id}/tasks/${togglePhotoStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "" }),
});
const photosUnselectBody = await photosUnselect.json();
const photosUnselectStep = photosUnselectBody.deal.steps.find((step) => step.key === "acq.photos");
assert(photosUnselect.status === 422 && !photosUnselectStep.done && !photosUnselectStep.values.sellerUnavailable, "unselecting seller not available for photos returns Photos to incomplete");
assert(!photosUnselectBody.deal.photoCalendarEventId && !photosUnselectBody.deal.photoSlotStartIso, "unselecting seller not available for photos leaves the photo slot unscheduled");
assert(bookCalls.length === booksBeforePhotoUnselect, "unselecting seller not available for photos does not recreate a Nathan invite");

nextHouseBook = { ok: true, eventId: "evt-house-toggle", invited: ["kane@selltoltd.com"] };
await fetch(`${base}/api/deals/${toggleBody.id}/tasks/${toggleHouseStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ openHouseSlotStartIso: houseSlot.startIso, datetime: houseSlot.startIso }),
});
const houseCancelBeforeToggle = houseCancelCalls.length;
await fetch(`${base}/api/deals/${toggleBody.id}/tasks/${toggleHouseStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "yes" }),
});
assert(houseCancelCalls.length === houseCancelBeforeToggle + 1 && houseCancelCalls.at(-1).eventId === "evt-house-toggle", "selecting seller not available for open house still cancels an existing Kane invite");
const houseBooksBeforeUnselect = houseBookCalls.length;
const houseUnselect = await fetch(`${base}/api/deals/${toggleBody.id}/tasks/${toggleHouseStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "" }),
});
const houseUnselectBody = await houseUnselect.json();
const houseUnselectStep = houseUnselectBody.deal.steps.find((step) => step.key === "acq.openhouse");
assert(houseUnselect.status === 422 && !houseUnselectStep.done && !houseUnselectStep.values.sellerUnavailable, "unselecting seller not available for open house returns Open House to incomplete");
assert(!houseUnselectBody.deal.openHouseCalendarEventId && !houseUnselectBody.deal.openHouseSlotStartIso, "unselecting seller not available for open house leaves the open house unscheduled");
assert(houseBookCalls.length === houseBooksBeforeUnselect, "unselecting seller not available for open house does not recreate a Kane invite");

await fetch(`${base}/api/deals/${toggleBody.id}/tasks/${togglePhotoStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "yes" }),
});
await fetch(`${base}/api/deals/${toggleBody.id}/tasks/${toggleHouseStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "yes" }),
});
const toggleReady = await fetch(`${base}/api/deals/${toggleBody.id}`).then((res) => res.json());
assert(toggleReady.ready, "both seller-unavailable steps still satisfy Push to TC");
await fetch(`${base}/api/deals/${toggleBody.id}/tasks/${togglePhotoStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sellerUnavailable: "" }),
});
const toggleUnready = await fetch(`${base}/api/deals/${toggleBody.id}`).then((res) => res.json());
assert(!toggleUnready.ready && toggleUnready.complete === 2, "Push to TC ready state drops when a seller-unavailable step is uncompleted");
await fetch(`${base}/api/deals/${toggleBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photosUrl: "https://photos.example.com/toggle" }),
});
const togglePhotosLinkReady = await fetch(`${base}/api/deals/${toggleBody.id}`).then((res) => res.json());
assert(togglePhotosLinkReady.ready, "Push to TC stays ready when another Photos completion rule still applies");

const legacyDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "22 Legacy Photo St", hbsName: "Andrew", purchasePrice: "38000", dateUc: "2026-12-17" }),
});
const legacyBody = await legacyDeal.json();
await run(
  "UPDATE tasks SET gate_json = ?, status = 'complete' WHERE deal_id = ? AND template_key = 'acq.photos'",
  [JSON.stringify({ answer: "no", asked: "yes" }), legacyBody.id],
);
const legacyView = await fetch(`${base}/api/deals/${legacyBody.id}`).then((res) => res.json());
assert(legacyView.steps.find((step) => step.key === "acq.photos").done, "existing saved Yes/No photo answers still count as complete");
await run(
  "UPDATE tasks SET gate_json = ?, status = 'complete' WHERE deal_id = ? AND template_key = 'acq.photos'",
  [JSON.stringify({ answer: "yes", datetime: "2026-12-30T14:00" }), legacyBody.id],
);
const legacyYes = await fetch(`${base}/api/deals/${legacyBody.id}`).then((res) => res.json());
assert(legacyYes.steps.find((step) => step.key === "acq.photos").done && /Dec 30/.test(legacyYes.photoSlotLabel || ""), "existing saved photo date and time still count as complete");

const { one } = await import("./db.js");
async function readyOpenHouseDeal(street, eventId) {
  const created = await fetch(`${base}/api/deals`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ street, hbsName: "Andrew", purchasePrice: "42000", dateUc: "2026-12-17" }),
  });
  const body = await created.json();
  await fetch(`${base}/api/deals/${body.id}/links`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ arvSheetUrl: `https://docs.google.com/spreadsheets/d/${encodeURIComponent(street)}-arv` }),
  });
  await answerArvUnderwritten(body, "yes");
  nextBook = { ok: true, eventId: `${eventId}-photo`, invited: ["nathan@example.com"] };
  await fetch(`${base}/api/deals/${body.id}/tasks/${body.steps.find((step) => step.key === "acq.photos").id}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ photoSlotStartIso: firstSlot.startIso, datetime: firstSlot.startIso }),
  });
  nextHouseBook = { ok: true, eventId, invited: ["kane@selltoltd.com", "andrew@example.com"] };
  await fetch(`${base}/api/deals/${body.id}/tasks/${body.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ openHouseSlotStartIso: houseSlot.startIso, datetime: houseSlot.startIso }),
  });
  const sentDeal = await fetch(`${base}/api/deals/${body.id}/sent`, { method: "POST" });
  return sentDeal.json();
}

const publicCancelDeal = await readyOpenHouseDeal("24 Cancel House Ave", "evt-house-public-cancel");
assert(publicCancelDeal.sent && publicCancelDeal.openHouseCalendarEventId === "evt-house-public-cancel", "a pushed deal can keep an active Kane open house");
const publicCancelRow = await one("SELECT open_house_cancel_token, seller_name, purchase_price FROM deals WHERE id = ?", [publicCancelDeal.id]);
assert(publicCancelRow?.open_house_cancel_token && publicCancelRow.open_house_cancel_token.length >= 32, "booking stores an unguessable open house cancel token");
const publicCancelToken = publicCancelRow.open_house_cancel_token;
const cancelPage = await nativeFetch(`${base}/open-house/cancel/${publicCancelToken}`);
const cancelPageHtml = await cancelPage.text();
assert(cancelPage.ok && cancelPageHtml.includes("Cancel Open House") && cancelPageHtml.includes("24 Cancel House Ave") && cancelPageHtml.includes("method=\"post\""), "GET cancel confirmation shows the address, time, and cancel button");
assert(!cancelPageHtml.includes("Sample Seller") && !cancelPageHtml.includes(String(publicCancelRow.purchase_price || "42000")) && !cancelPageHtml.includes("andrew@"), "the public cancel page hides unrelated deal data");
const afterGetCancel = await fetch(`${base}/api/deals/${publicCancelDeal.id}`).then((res) => res.json());
assert(afterGetCancel.openHouseCalendarEventId === "evt-house-public-cancel" && !afterGetCancel.openHouseCanceledAt, "GET confirmation does not cancel the open house");
const publicView = await nativeFetch(`${base}/api/open-house/cancel/${publicCancelToken}`).then((res) => res.json());
assert(publicView.address === "24 Cancel House Ave" && publicView.active === true && publicView.canceled === false && !publicView.seller && !publicView.price, "the public cancel lookup returns only address and open house time");

const invalidCancel = await nativeFetch(`${base}/api/open-house/cancel/not-a-valid-token`);
assert(invalidCancel.status === 404, "an invalid cancel token is rejected");
const invalidCancelPost = await nativeFetch(`${base}/api/open-house/cancel/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, { method: "POST" });
assert(invalidCancelPost.status === 404, "POST with an unknown cancel token is rejected");

const beforeCancelAvail = await fetch(`${base}/api/open-house-availability?days=30&dealId=${missingCalBody.id}`).then((res) => res.json());
const canceledHouseDate = etDateFromIso(houseSlot.startIso);
const beforeCancelDay = (beforeCancelAvail.days || []).find((day) => day.date === canceledHouseDate);
const cancelBeforePublic = houseCancelCalls.length;
const publicCancelPost = await nativeFetch(`${base}/api/open-house/cancel/${publicCancelToken}`, { method: "POST" });
const publicCancelPostBody = await publicCancelPost.json();
assert(publicCancelPost.ok && publicCancelPostBody.message === "Open House canceled and removed from Kane's calendar", "POST with a valid token cancels the open house");
assert(houseCancelCalls.length === cancelBeforePublic + 1 && houseCancelCalls.at(-1).eventId === "evt-house-public-cancel" && houseCancelCalls.at(-1).action === "open_house_cancel", "public cancel calls the Kane open_house_cancel bridge with the event id");
const afterPublicCancel = await fetch(`${base}/api/deals/${publicCancelDeal.id}`).then((res) => res.json());
assert(!afterPublicCancel.openHouseCalendarEventId && !afterPublicCancel.openHouseSlotStartIso && afterPublicCancel.openHouseCanceledAt, "public cancel marks the deal open house as canceled and frees the slot");
const afterCancelAvail = await fetch(`${base}/api/open-house-availability?days=30&dealId=${missingCalBody.id}`).then((res) => res.json());
const afterCancelDay = (afterCancelAvail.days || []).find((day) => day.date === canceledHouseDate);
assert((beforeCancelDay?.bookedCount || 0) >= 1 && (afterCancelDay?.bookedCount || 0) === (beforeCancelDay?.bookedCount || 0) - 1, "canceled open houses do not count");
const secondPublicCancel = await nativeFetch(`${base}/api/open-house/cancel/${publicCancelToken}`, { method: "POST" });
const secondPublicCancelBody = await secondPublicCancel.json();
assert(secondPublicCancel.ok && secondPublicCancelBody.alreadyCanceled === true && /Already canceled/.test(secondPublicCancelBody.message || ""), "a second public cancel shows already canceled");
const alreadyPage = await nativeFetch(`${base}/open-house/cancel/${publicCancelToken}`);
const alreadyHtml = await alreadyPage.text();
assert(alreadyPage.ok && alreadyHtml.includes("Already canceled"), "the cancel page shows already canceled after the open house is removed");

const inAppCancelDeal = await readyOpenHouseDeal("25 In App Cancel Ave", "evt-house-in-app-cancel");
const foreignCancelDeal = await readyOpenHouseDeal("25b Foreign Cancel Ave", "evt-house-foreign-cancel");
await listedRun(
  "UPDATE deals SET hbs_name = 'Kane', acquisitions_rep_email = 'kane@selltoltd.com', acq_user_id = ? WHERE id = ?",
  [kaneMe.id, foreignCancelDeal.id],
);
const signedOutCancel = await nativeFetch(`${base}/api/deals/${inAppCancelDeal.id}/open-house/cancel`, { method: "POST" });
assert(signedOutCancel.status === 401, "in-app open house cancel requires auth");
const andrewCancelOther = await asUser(andrewCookie, `/api/deals/${foreignCancelDeal.id}/open-house/cancel`, { method: "POST" });
assert(andrewCancelOther.status === 403, "a rep cannot cancel another rep's open house");
const kaneCancelOther = await asUser(kaneCookie, `/api/deals/${foreignCancelDeal.id}/open-house/cancel`, { method: "POST" });
assert(kaneCancelOther.ok, "Kane can cancel a pushed open house as a manager");
const cancelBeforeInApp = houseCancelCalls.length;
const andrewCancelOwn = await asUser(andrewCookie, `/api/deals/${inAppCancelDeal.id}/open-house/cancel`, { method: "POST" });
const andrewCancelOwnBody = await andrewCancelOwn.json();
assert(andrewCancelOwn.ok && andrewCancelOwnBody.openHouseCanceledAt && !andrewCancelOwnBody.openHouseCalendarEventId, "the assigned rep can cancel their own pushed open house");
assert(houseCancelCalls.length === cancelBeforeInApp + 1 && houseCancelCalls.at(-1).eventId === "evt-house-in-app-cancel", "in-app cancel calls the Kane cancel bridge");

const managerCancelDeal = await readyOpenHouseDeal("26 Manager Cancel Ave", "evt-house-manager-cancel");
const managerCancel = await fetch(`${base}/api/deals/${managerCancelDeal.id}/open-house/cancel`, { method: "POST" });
const managerCancelBody = await managerCancel.json();
assert(managerCancel.ok && managerCancelBody.openHouseCanceledAt && managerCancelBody.cancelMessage === "Open House canceled and removed from Kane's calendar", "a manager can cancel a pushed open house from Sent to TC Docs");
const rocelieCancelDeal = await readyOpenHouseDeal("27 Rocelie Cancel Ave", "evt-house-rocelie-cancel");
const rocelieCancel = await asUser(rocelieCookie, `/api/deals/${rocelieCancelDeal.id}/open-house/cancel`, { method: "POST" });
const rocelieCancelBody = await rocelieCancel.json();
assert(rocelieCancel.ok && rocelieCancelBody.openHouseCanceledAt, "Rocelie can cancel a pushed open house from Sent to TC Docs");
const managerSecond = await fetch(`${base}/api/deals/${managerCancelDeal.id}/open-house/cancel`, { method: "POST" });
const managerSecondBody = await managerSecond.json();
assert(managerSecond.ok && managerSecondBody.alreadyCanceled === true, "a second in-app cancel reports already canceled");

globalThis.fetch = calendarFetch;
delete process.env.NATHAN_CALENDAR_BRIDGE_URL;
delete process.env.NATHAN_CALENDAR_BRIDGE_SECRET;

process.env.RESIMPLI_SYNC_WEBHOOK_SECRET = "resimpli-test-secret";
const missingContract = await nativeFetch(`${base}/api/integrations/deals/${importedBody.deal.id}/contract`);
assert(missingContract.status === 401, "the contract integration endpoint requires the REsimpli sync secret");
const badContractKey = await nativeFetch(`${base}/api/integrations/deals/${importedBody.deal.id}/contract`, {
  headers: { "x-resimpli-sync-secret": "wrong-key" },
});
assert(badContractKey.status === 401, "a wrong REsimpli sync secret cannot download the stored contract");
const intakeContractKey = await nativeFetch(`${base}/api/integrations/deals/${importedBody.deal.id}/contract`, {
  headers: { Authorization: `Bearer ${process.env.INTAKE_API_KEY}` },
});
assert(intakeContractKey.status === 401, "the intake key cannot download a stored contract");
const contractGet = await nativeFetch(`${base}/api/integrations/deals/${importedBody.deal.id}/contract`, {
  headers: { Authorization: `Bearer ${process.env.RESIMPLI_SYNC_WEBHOOK_SECRET}` },
});
const contractBytes = Buffer.from(await contractGet.arrayBuffer());
assert(contractGet.ok && String(contractGet.headers.get("content-type") || "").includes("application/pdf") && /filename="88 Contract Ave Signed Contract.pdf"/.test(String(contractGet.headers.get("content-disposition") || "")) && contractBytes.subarray(0, 4).toString() === "%PDF", "the contract endpoint returns the stored signed PDF with the REsimpli bearer secret");
const contractHeaderGet = await nativeFetch(`${base}/api/integrations/deals/${importedBody.deal.id}/contract`, {
  headers: { "X-Resimpli-Sync-Secret": `  ${process.env.RESIMPLI_SYNC_WEBHOOK_SECRET}  ` },
});
assert(contractHeaderGet.ok, "the contract endpoint accepts a trimmed X-Resimpli-Sync-Secret header");
const noContract = await nativeFetch(`${base}/api/integrations/deals/${dakotaBody.deal.id}/contract`, {
  headers: { "x-resimpli-sync-secret": process.env.RESIMPLI_SYNC_WEBHOOK_SECRET },
});
assert(noContract.status === 404, "the contract endpoint returns 404 when no signed contract is stored");

const webhookCalls = [];
let webhookMode = "ok";
process.env.RESIMPLI_SYNC_WEBHOOK_URL = "https://resimpli-sync.test/webhook";
process.env.RESIMPLI_SYNC_WEBHOOK_SECRET = "  resimpli-test-secret  ";
process.env.RESIMPLI_SYNC_RETRY_MS = "20";
const resimpliFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("https://resimpli-sync.test/webhook")) {
    const headers = new Headers(options.headers || {});
    const rawBody = String(options.body || "");
    webhookCalls.push({
      url: target,
      method: options.method || "GET",
      authorization: headers.get("authorization") || "",
      signature: headers.get("x-ltd-signature") || "",
      contentType: headers.get("content-type") || "",
      rawBody,
      body: JSON.parse(rawBody || "{}"),
    });
    if (webhookMode === "fail-once" && webhookCalls.filter((call) => call.body.dealId === webhookCalls.at(-1).body.dealId).length === 1) {
      return new Response("unavailable", { status: 503, headers: { "content-type": "text/plain" } });
    }
    if (webhookMode === "fail") {
      return new Response("unavailable", { status: 503, headers: { "content-type": "text/plain" } });
    }
    if (webhookMode === "unauthorized") {
      return new Response(JSON.stringify({ message: "Missing Authorization header" }), { status: 401, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return resimpliFetch(url, options);
};

async function waitFor(predicate, timeoutMs = 1500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

async function readyResimpliDeal(street, extras = {}) {
  const created = await fetch(`${base}/api/intake/signed-contract`, {
    method: "POST",
    headers: intakeHeaders,
    body: JSON.stringify({
      property_address: street,
      acquisitions_rep: "Andrew",
      seller_name: extras.sellerName || "REsimpli Seller",
      seller_email: extras.sellerEmail || "seller@example.com",
      docusign_envelope_id: extras.envelope || `ENV-${street}`,
      signed_contract_pdf_base64: extras.pdf === false ? undefined : Buffer.from(contract).toString("base64"),
      signed_contract_filename: extras.filename || "resimpli-contract.pdf",
    }),
  });
  const body = await created.json();
  await fetch(`${base}/api/deals/${body.deal.id}/links`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      arvSheetUrl: `https://docs.google.com/spreadsheets/d/${encodeURIComponent(street)}-arv`,
      photosUrl: "https://photos.example.com/resimpli",
    }),
  });
  await answerArvUnderwritten(body.deal, "yes");
  await fetch(`${base}/api/deals/${body.deal.id}/tasks/${body.deal.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ asked: "yes" }),
  });
  return body.deal;
}

const pendingDeal = await readyResimpliDeal("31 REsimpli Sync Ave", { envelope: "ENV-RESIMPLI-PENDING" });
webhookMode = "ok";
const pendingPush = await fetch(`${base}/api/deals/${pendingDeal.id}/sent`, { method: "POST" });
const pendingPushBody = await pendingPush.json();
assert(pendingPush.ok && pendingPushBody.sent && pendingPushBody.resimpliSyncStatus === "pending", "Push to TC marks REsimpli sync pending");
assert(await waitFor(() => webhookCalls.some((call) => call.body.dealId === String(pendingDeal.id))), "Push to TC posts the REsimpli webhook");
assert(await waitFor(async () => (await fetch(`${base}/api/deals/${pendingDeal.id}`).then((res) => res.json())).resimpliSyncStatus === "delivered"), "a webhook 2xx marks REsimpli sync delivered");
const pendingCall = webhookCalls.find((call) => call.body.dealId === String(pendingDeal.id));
assert(pendingCall.method === "POST" && pendingCall.contentType.includes("application/json") && pendingCall.authorization === "Bearer resimpli-test-secret", "the REsimpli webhook uses JSON and sends Authorization Bearer with the trimmed secret");
assert(pendingCall.rawBody === JSON.stringify(pendingCall.body) && pendingCall.rawBody.includes(`"dealId":"${pendingDeal.id}"`), "the REsimpli webhook sends the exact serialized JSON body");
{
  const { createHmac } = await import("node:crypto");
  const match = /^t=(\d+),v1=([0-9a-f]+)$/.exec(pendingCall.signature);
  const expected = match ? createHmac("sha256", "resimpli-test-secret").update(`${match[1]}.${pendingCall.rawBody}`).digest("hex") : "";
  assert(!!match && match[2] === expected, "the REsimpli webhook signs the timestamp and exact body");
}
assert(pendingCall.body.event === "deal_pushed_to_tc" && pendingCall.body.address === "31 REsimpli Sync Ave" && pendingCall.body.sellerName === "REsimpli Seller" && pendingCall.body.sellerEmail === "seller@example.com", "the REsimpli webhook payload includes deal and seller fields");
assert(pendingCall.body.underwrittenWithinLast2Weeks === "Yes", "the REsimpli webhook payload includes the underwriting answer");
assert(pendingCall.body.contractDownloadUrl === `https://ltd-process.apps.grok.bot/api/integrations/deals/${pendingDeal.id}/contract` && pendingCall.body.callbackUrl === `https://ltd-process.apps.grok.bot/api/integrations/deals/${pendingDeal.id}/resimpli-sync`, "the REsimpli webhook uses the public app origin for contract and callback URLs");
assert(pendingCall.body.contractFilename === "31 REsimpli Sync Ave Signed Contract.pdf" && pendingCall.body.photosLink === "https://photos.example.com/resimpli", "the REsimpli webhook includes the stored contract filename and photos link");
assert(!pendingCall.rawBody.includes("resimpli-test-secret") && !pendingCall.signature.includes("resimpli-test-secret") && pendingCall.authorization.includes("resimpli-test-secret"), "the webhook secret is sent only in Authorization and is not in the body or signature header");

const retryDeal = await readyResimpliDeal("32 REsimpli Retry Ave", { envelope: "ENV-RESIMPLI-RETRY" });
webhookMode = "fail-once";
const retryBefore = webhookCalls.length;
const retryPush = await fetch(`${base}/api/deals/${retryDeal.id}/sent`, { method: "POST" });
const retryPushBody = await retryPush.json();
assert(retryPush.ok && retryPushBody.sent, "a REsimpli webhook 5xx does not fail Push to TC");
assert(await waitFor(() => webhookCalls.filter((call) => call.body.dealId === String(retryDeal.id)).length >= 2, 2000), "a REsimpli webhook 5xx retries after backoff");
assert(webhookCalls.filter((call) => call.body.dealId === String(retryDeal.id)).length === 2, "the REsimpli webhook retries after a 5xx without sending extras");
const retryView = await fetch(`${base}/api/deals/${retryDeal.id}`).then((res) => res.json());
assert(retryView.resimpliSyncStatus === "delivered", "a successful retry marks REsimpli sync delivered");

const syncedCallback = await nativeFetch(`${base}/api/integrations/deals/${pendingDeal.id}/resimpli-sync`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-resimpli-sync-secret": process.env.RESIMPLI_SYNC_WEBHOOK_SECRET },
  body: JSON.stringify({ resimpliLeadId: "lead-31", resimpliUrl: "https://app.resimpli.com/leads/lead-31", status: "synced" }),
});
const syncedCallbackBody = await syncedCallback.json();
assert(syncedCallback.ok && syncedCallbackBody.resimpliSyncStatus === "synced" && syncedCallbackBody.resimpliUrl === "https://app.resimpli.com/leads/lead-31" && syncedCallbackBody.resimpliLeadId === "lead-31", "the REsimpli callback marks a deal synced");
const badStatus = await nativeFetch(`${base}/api/integrations/deals/${pendingDeal.id}/resimpli-sync`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.RESIMPLI_SYNC_WEBHOOK_SECRET}` },
  body: JSON.stringify({ status: "pending" }),
});
assert(badStatus.status === 400, "the REsimpli callback rejects an invalid status");
const badUrl = await nativeFetch(`${base}/api/integrations/deals/${pendingDeal.id}/resimpli-sync`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-resimpli-sync-secret": process.env.RESIMPLI_SYNC_WEBHOOK_SECRET },
  body: JSON.stringify({ status: "synced", resimpliUrl: "javascript:alert(1)" }),
});
assert(badUrl.status === 400, "the REsimpli callback only allows http or https links");
const failedCallback = await nativeFetch(`${base}/api/integrations/deals/${retryDeal.id}/resimpli-sync`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.RESIMPLI_SYNC_WEBHOOK_SECRET}` },
  body: JSON.stringify({ status: "failed", error: "Lead could not be created" }),
});
const failedCallbackBody = await failedCallback.json();
assert(failedCallback.ok && failedCallbackBody.resimpliSyncStatus === "failed" && failedCallbackBody.resimpliSyncError === "Lead could not be created", "the REsimpli callback marks a deal failed");
const signedOutCallback = await nativeFetch(`${base}/api/integrations/deals/${retryDeal.id}/resimpli-sync`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ status: "synced" }),
});
assert(signedOutCallback.status === 401, "the REsimpli callback requires the REsimpli sync secret");
const intakeCallback = await nativeFetch(`${base}/api/integrations/deals/${retryDeal.id}/resimpli-sync`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.INTAKE_API_KEY}` },
  body: JSON.stringify({ status: "synced" }),
});
assert(intakeCallback.status === 401, "the intake key cannot update REsimpli sync status");
const headerCallback = await nativeFetch(`${base}/api/integrations/deals/${retryDeal.id}/resimpli-sync`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Resimpli-Sync-Secret": process.env.RESIMPLI_SYNC_WEBHOOK_SECRET },
  body: JSON.stringify({ status: "failed", error: "Lead could not be created" }),
});
assert(headerCallback.ok, "the REsimpli callback accepts X-Resimpli-Sync-Secret");

webhookMode = "ok";
const manualSync = await fetch(`${base}/api/deals/${retryDeal.id}/resimpli-sync`, { method: "POST" });
const manualSyncBody = await manualSync.json();
assert(manualSync.ok && manualSyncBody.resimpliSyncStatus === "pending", "Sync to REsimpli fires the same webhook for a pushed deal");
assert(await waitFor(() => webhookCalls.filter((call) => call.body.dealId === String(retryDeal.id)).length >= 3), "manual Sync to REsimpli posts the webhook again");
assert(await waitFor(async () => (await fetch(`${base}/api/deals/${retryDeal.id}`).then((res) => res.json())).resimpliSyncStatus === "delivered"), "manual Sync marks the deal delivered after a webhook 2xx");

const unauthorizedDeal = await readyResimpliDeal("33 REsimpli Unauthorized Ave", { envelope: "ENV-RESIMPLI-401" });
webhookMode = "unauthorized";
const unauthorizedPush = await fetch(`${base}/api/deals/${unauthorizedDeal.id}/sent`, { method: "POST" });
const unauthorizedPushBody = await unauthorizedPush.json();
assert(unauthorizedPush.ok && unauthorizedPushBody.sent && unauthorizedPushBody.resimpliSyncStatus === "pending", "Push to TC stays pending when the webhook returns 401");
assert(await waitFor(() => webhookCalls.some((call) => call.body.dealId === String(unauthorizedDeal.id))), "a 401 webhook is still attempted");
await new Promise((resolve) => setTimeout(resolve, 80));
const unauthorizedView = await fetch(`${base}/api/deals/${unauthorizedDeal.id}`).then((res) => res.json());
assert(unauthorizedView.resimpliSyncStatus === "pending" && !unauthorizedView.resimpliSyncError, "a webhook 401 leaves REsimpli sync pending");

const pendingQueueUnauth = await nativeFetch(`${base}/api/integrations/deals/pending-resimpli-sync`);
assert(pendingQueueUnauth.status === 401, "the pending REsimpli queue requires the REsimpli sync secret");
const pendingQueueBadKey = await nativeFetch(`${base}/api/integrations/deals/pending-resimpli-sync`, {
  headers: { "x-resimpli-sync-secret": "wrong-key" },
});
assert(pendingQueueBadKey.status === 401, "a wrong REsimpli sync secret cannot read the pending queue");
const pendingQueueIntakeKey = await nativeFetch(`${base}/api/integrations/deals/pending-resimpli-sync`, {
  headers: { Authorization: `Bearer ${process.env.INTAKE_API_KEY}` },
});
assert(pendingQueueIntakeKey.status === 401, "the intake key cannot read the pending REsimpli queue");

const { run: pendingRun } = await import("./db.js");
await pendingRun("UPDATE deals SET resimpli_sync_status = NULL, resimpli_sync_error = NULL WHERE id = ?", [unauthorizedDeal.id]);
const pendingQueue = await nativeFetch(`${base}/api/integrations/deals/pending-resimpli-sync`, {
  headers: { Authorization: `Bearer ${process.env.RESIMPLI_SYNC_WEBHOOK_SECRET}` },
});
const pendingQueueBody = await pendingQueue.json();
assert(pendingQueue.ok && pendingQueueBody.ok === true && Array.isArray(pendingQueueBody.deals), "the pending REsimpli queue returns deals for a valid REsimpli bearer secret");
const pendingQueueHeader = await nativeFetch(`${base}/api/integrations/deals/pending-resimpli-sync`, {
  headers: { "X-Resimpli-Sync-Secret": process.env.RESIMPLI_SYNC_WEBHOOK_SECRET },
});
assert(pendingQueueHeader.ok, "the pending REsimpli queue accepts X-Resimpli-Sync-Secret");
const queuedUnauthorized = pendingQueueBody.deals.find((deal) => deal.dealId === String(unauthorizedDeal.id));
assert(!!queuedUnauthorized, "pushed deals with a null REsimpli status appear in the pending queue");
assert(queuedUnauthorized.address === "33 REsimpli Unauthorized Ave" && queuedUnauthorized.callbackUrl === `https://ltd-process.apps.grok.bot/api/integrations/deals/${unauthorizedDeal.id}/resimpli-sync`, "pending queue deals reuse the webhook payload fields");
assert(["dealId", "address", "sellerName", "sellerPhone", "sellerEmail", "repName", "repEmail", "arvLink", "arvWarning", "underwrittenWithinLast2Weeks", "photosStatus", "photosScheduledAt", "photosLink", "openHouseStatus", "openHouseScheduledAt", "additionalNotes", "pushedAt", "callbackUrl"].every((key) => Object.prototype.hasOwnProperty.call(queuedUnauthorized, key)), "pending queue deals include every webhook payload field");
assert(queuedUnauthorized.underwrittenWithinLast2Weeks === "Yes", "the pending REsimpli queue includes the underwriting answer");
assert(!pendingQueueBody.deals.some((deal) => deal.dealId === String(retryDeal.id)), "a delivered deal stays out of the pending REsimpli queue");
assert(!pendingQueueBody.deals.some((deal) => deal.dealId === String(pendingDeal.id)), "synced deals stay out of the pending REsimpli queue");

const failedForQueue = await nativeFetch(`${base}/api/integrations/deals/${retryDeal.id}/resimpli-sync`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-resimpli-sync-secret": process.env.RESIMPLI_SYNC_WEBHOOK_SECRET },
  body: JSON.stringify({ status: "failed", error: "Lead could not be created" }),
});
assert(failedForQueue.ok, "the callback can mark a retried deal failed for queue exclusion");
const pendingQueueAfterFail = await nativeFetch(`${base}/api/integrations/deals/pending-resimpli-sync`, {
  headers: { "x-resimpli-sync-secret": process.env.RESIMPLI_SYNC_WEBHOOK_SECRET },
});
const pendingQueueAfterFailBody = await pendingQueueAfterFail.json();
assert(!pendingQueueAfterFailBody.deals.some((deal) => deal.dealId === String(retryDeal.id)), "failed deals stay out of the pending REsimpli queue");
assert(!pendingQueueAfterFailBody.deals.some((deal) => deal.dealId === String(pendingDeal.id)), "synced deals remain excluded from the pending REsimpli queue");

webhookMode = "ok";
const resyncFailed = await fetch(`${base}/api/deals/${retryDeal.id}/resimpli-sync`, { method: "POST" });
assert(resyncFailed.ok && (await resyncFailed.json()).resimpliSyncStatus === "pending", "manual Sync to REsimpli sets a failed deal back to pending");
assert(await waitFor(async () => (await fetch(`${base}/api/deals/${retryDeal.id}`).then((res) => res.json())).resimpliSyncStatus === "delivered"), "manual Sync of a failed deal delivers after a webhook 2xx");

const deliveredBeforeCallback = webhookCalls.filter((call) => call.body.dealId === String(pendingDeal.id)).length;
const deliveredThenSynced = await nativeFetch(`${base}/api/integrations/deals/${pendingDeal.id}/resimpli-sync`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-resimpli-sync-secret": process.env.RESIMPLI_SYNC_WEBHOOK_SECRET },
  body: JSON.stringify({ resimpliLeadId: "lead-31", resimpliUrl: "https://app.resimpli.com/leads/lead-31", status: "synced" }),
});
assert(deliveredThenSynced.ok, "a later callback can still mark a delivered deal synced");
await new Promise((resolve) => setTimeout(resolve, 120));
assert(webhookCalls.filter((call) => call.body.dealId === String(pendingDeal.id)).length === deliveredBeforeCallback, "a callback after webhook delivery does not send another webhook");

const { one: deliveryOne, run: deliveryRun, many: deliveryMany } = await import("./db.js");
const {
  settleHistoricalResimpliDeliveries,
  sweepPendingResimpliDeliveries,
} = await import("./resimpli-sync.js");

async function readyRetryDeal(street) {
  const created = await fetch(`${base}/api/deals`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ street, hbsName: "Andrew", purchasePrice: "36000", dateUc: "2026-12-17" }),
  });
  const deal = await created.json();
  await fetch(`${base}/api/deals/${deal.id}/links`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      arvSheetUrl: `https://docs.google.com/spreadsheets/d/${encodeURIComponent(street)}-arv`,
      photosUrl: "https://photos.example.com/resimpli",
    }),
  });
  await answerArvUnderwritten(deal, "yes");
  await fetch(`${base}/api/deals/${deal.id}/tasks/${deal.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ asked: "yes" }),
  });
  return deal;
}

const historical = await readyRetryDeal("2922 Cambridge Blvd");
await deliveryRun(
  `UPDATE deals SET extras = ?, section = 'sent_to_tc', resimpli_sync_status = 'pending',
    resimpli_delivery_status = NULL, resimpli_delivery_attempts = 0, resimpli_delivery_next_retry_at = NULL,
    resimpli_delivery_lock_until = NULL WHERE id = ?`,
  [JSON.stringify({ sentToTc: true, sentAt: "2026-12-01T00:00:00.000Z" }), historical.id],
);
await settleHistoricalResimpliDeliveries();
const historicalRow = await deliveryOne("SELECT resimpli_delivery_status, resimpli_sync_status FROM deals WHERE id = ?", [historical.id]);
assert(historicalRow.resimpli_delivery_status === "settled", "a pre-existing pushed deal is marked settled");
const historicalBefore = webhookCalls.filter((call) => call.body.dealId === String(historical.id)).length;
webhookMode = "ok";
await sweepPendingResimpliDeliveries();
await sweepPendingResimpliDeliveries();
await new Promise((resolve) => setTimeout(resolve, 120));
assert(webhookCalls.filter((call) => call.body.dealId === String(historical.id)).length === historicalBefore, "startup and periodic sweeps do not webhook a pre-existing pushed deal");

const recoverDeal = await readyRetryDeal("34 REsimpli Recover Ave");
await deliveryRun(
  `UPDATE deals SET extras = ?, section = 'sent_to_tc', resimpli_sync_status = 'pending',
    resimpli_delivery_status = 'pending', resimpli_delivery_attempts = 1,
    resimpli_delivery_next_retry_at = ?, resimpli_delivery_lock_until = NULL,
    resimpli_delivery_first_attempt_at = ? WHERE id = ?`,
  [JSON.stringify({ sentToTc: true, sentAt: new Date().toISOString() }), new Date(Date.now() - 1000).toISOString(), new Date(Date.now() - 5000).toISOString(), recoverDeal.id],
);
webhookMode = "ok";
const recoverBefore = webhookCalls.filter((call) => call.body.dealId === String(recoverDeal.id)).length;
await sweepPendingResimpliDeliveries();
assert(await waitFor(() => webhookCalls.filter((call) => call.body.dealId === String(recoverDeal.id)).length === recoverBefore + 1), "a restart sweep retries a pending deal whose nextRetryAt has passed");
assert(await waitFor(async () => (await fetch(`${base}/api/deals/${recoverDeal.id}`).then((res) => res.json())).resimpliSyncStatus === "delivered"), "restart recovery marks the recovered deal delivered");

const concurrentDeal = await readyRetryDeal("35 REsimpli Concurrent Ave");
await deliveryRun(
  `UPDATE deals SET extras = ?, section = 'sent_to_tc', resimpli_sync_status = 'pending',
    resimpli_delivery_status = 'pending', resimpli_delivery_attempts = 0,
    resimpli_delivery_next_retry_at = ?, resimpli_delivery_lock_until = NULL WHERE id = ?`,
  [JSON.stringify({ sentToTc: true, sentAt: new Date().toISOString() }), new Date(Date.now() - 1000).toISOString(), concurrentDeal.id],
);
webhookMode = "ok";
const concurrentBefore = webhookCalls.filter((call) => call.body.dealId === String(concurrentDeal.id)).length;
await Promise.all([sweepPendingResimpliDeliveries(), sweepPendingResimpliDeliveries(), sweepPendingResimpliDeliveries()]);
await new Promise((resolve) => setTimeout(resolve, 80));
assert(webhookCalls.filter((call) => call.body.dealId === String(concurrentDeal.id)).length === concurrentBefore + 1, "concurrent sweeps send only one webhook for the same deal");

const backoffDeal = await readyRetryDeal("36 REsimpli Backoff Ave");
webhookMode = "fail";
const backoffPush = await fetch(`${base}/api/deals/${backoffDeal.id}/sent`, { method: "POST" });
assert(backoffPush.ok, "Push to TC still succeeds when every webhook attempt fails");
assert(await waitFor(() => webhookCalls.filter((call) => call.body.dealId === String(backoffDeal.id)).length >= 1), "a failed webhook is attempted immediately");
const firstBackoffRow = await deliveryOne(
  "SELECT resimpli_delivery_status, resimpli_delivery_attempts, resimpli_delivery_next_retry_at, resimpli_delivery_last_error, resimpli_sync_status FROM deals WHERE id = ?",
  [backoffDeal.id],
);
assert(firstBackoffRow.resimpli_sync_status === "pending" && firstBackoffRow.resimpli_delivery_status === "pending", "a failed delivery stays pending for retry");
assert(Number(firstBackoffRow.resimpli_delivery_attempts) >= 1 && !!firstBackoffRow.resimpli_delivery_next_retry_at && !!firstBackoffRow.resimpli_delivery_last_error, "a failed delivery stores attempt count, next retry time, and last error");
const previousMax = process.env.RESIMPLI_SYNC_MAX_ATTEMPTS;
process.env.RESIMPLI_SYNC_MAX_ATTEMPTS = "2";
await deliveryRun(
  "UPDATE deals SET resimpli_delivery_attempts = 1, resimpli_delivery_next_retry_at = ?, resimpli_delivery_lock_until = NULL WHERE id = ?",
  [new Date(Date.now() - 1000).toISOString(), backoffDeal.id],
);
await sweepPendingResimpliDeliveries();
const exhausted = await deliveryOne(
  "SELECT resimpli_sync_status, resimpli_delivery_status, resimpli_delivery_attempts FROM deals WHERE id = ?",
  [backoffDeal.id],
);
assert(exhausted.resimpli_sync_status === "failed" && exhausted.resimpli_delivery_status === "failed", "retries stop and mark failed after max attempts");
process.env.RESIMPLI_SYNC_MAX_ATTEMPTS = previousMax;
webhookMode = "ok";

const deliveryCols = await deliveryMany(
  "SELECT column_name FROM information_schema.columns WHERE table_name = 'deals' AND column_name LIKE 'resimpli_delivery_%'",
);
assert(deliveryCols.length >= 6, "deals persist REsimpli delivery retry state");

globalThis.fetch = resimpliFetch;
delete process.env.RESIMPLI_SYNC_WEBHOOK_URL;
delete process.env.RESIMPLI_SYNC_WEBHOOK_SECRET;

const { one: categoryOne, run: categoryRun } = await import("./db.js");
const categoryCol = await categoryOne(
  "SELECT column_name FROM information_schema.columns WHERE table_name = 'deals' AND column_name = 'tc_category'",
);
assert(!!categoryCol, "deals has a tc_category column");

async function readyCategoryDeal(street, photos) {
  const createdDeal = await fetch(`${base}/api/deals`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ street, hbsName: photos.rep || "Andrew", purchasePrice: "41000", dateUc: "2026-12-17" }),
  });
  const body = await createdDeal.json();
  await fetch(`${base}/api/deals/${body.id}/links`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ arvSheetUrl: `https://docs.google.com/spreadsheets/d/${encodeURIComponent(street)}-arv` }),
  });
  await answerArvUnderwritten(body, "yes");
  if (photos.link) {
    await fetch(`${base}/api/deals/${body.id}/links`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photosUrl: photos.link }),
    });
  } else if (photos.unavailable) {
    await fetch(`${base}/api/deals/${body.id}/tasks/${body.steps.find((step) => step.key === "acq.photos").id}/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sellerUnavailable: "yes" }),
    });
  } else if (photos.slot) {
    await categoryRun(
      "UPDATE deals SET photo_slot_start_iso = ? WHERE id = ?",
      [photos.slot, body.id],
    );
  }
  await fetch(`${base}/api/deals/${body.id}/tasks/${body.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ asked: "yes" }),
  });
  return body;
}

const newContractDeal = await readyCategoryDeal("41 Category New St", { link: "https://photos.example.com/category-new" });
const newContractPush = await fetch(`${base}/api/deals/${newContractDeal.id}/sent`, { method: "POST" });
const newContractBody = await newContractPush.json();
assert(newContractPush.ok && newContractBody.tcCategory === "New Contracts", "Push to TC starts a photos-link deal in New Contracts");
assert((await categoryOne("SELECT tc_category FROM deals WHERE id = ?", [newContractDeal.id]))?.tc_category === "New Contracts", "Push to TC persists the starting category");

const scheduledDeal = await readyCategoryDeal("42 Category Photo St", { slot: "2026-12-30T19:00:00.000Z" });
const scheduledPush = await fetch(`${base}/api/deals/${scheduledDeal.id}/sent`, { method: "POST" });
const scheduledBody = await scheduledPush.json();
assert(scheduledPush.ok && scheduledBody.tcCategory === "Photos Scheduled", "Push to TC starts a scheduled photo deal with no photos link in Photos Scheduled");

const needsPhotosDeal = await readyCategoryDeal("43 Category Unavailable St", { unavailable: true });
const needsPhotosPush = await fetch(`${base}/api/deals/${needsPhotosDeal.id}/sent`, { method: "POST" });
const needsPhotosBody = await needsPhotosPush.json();
assert(needsPhotosPush.ok && needsPhotosBody.tcCategory === "Needs photos", "Push to TC starts a seller-unavailable photo deal with no photos link in Needs photos");

await categoryRun("UPDATE deals SET tc_category = NULL WHERE id = ?", [newContractDeal.id]);
const fallbackView = await fetch(`${base}/api/deals/${newContractDeal.id}`).then((res) => res.json());
assert(fallbackView.tcCategory === "New Contracts", "an existing pushed deal with a null category still displays the smart fallback");
const fallbackBoard = await fetch(`${base}/api/deals`).then((res) => res.json());
assert(fallbackBoard.deals.find((deal) => deal.id === scheduledDeal.id)?.tcCategory === "Photos Scheduled", "Sent to TC Docs keeps the stored Photos Scheduled category");

const managerMove = await fetch(`${base}/api/deals/${newContractDeal.id}/tc-category`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ tcCategory: "On Market" }),
});
const managerMoveBody = await managerMove.json();
assert(managerMove.ok && managerMoveBody.tcCategory === "On Market", "a manager can move any pushed deal to another category");

const invalidMove = await fetch(`${base}/api/deals/${newContractDeal.id}/tc-category`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ tcCategory: "Not A Category" }),
});
assert(invalidMove.status === 400, "an unknown tc_category is rejected");

const signedOutMove = await nativeFetch(`${base}/api/deals/${newContractDeal.id}/tc-category`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ tcCategory: "PLOTS" }),
});
assert(signedOutMove.status === 401, "an unauthenticated category update is rejected");

const andrewMove = await asUser(andrewCookie, `/api/deals/${needsPhotosDeal.id}/tc-category`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ tcCategory: "Seller Ghosting" }),
});
const andrewMoveBody = await andrewMove.json();
assert(andrewMove.ok && andrewMoveBody.tcCategory === "Seller Ghosting", "a rep can move their own pushed deal");

const kaneCategoryDeal = await readyCategoryDeal("44 Category Kane St", { link: "https://photos.example.com/category-kane", rep: "Kane" });
const kaneCategoryPush = await fetch(`${base}/api/deals/${kaneCategoryDeal.id}/sent`, { method: "POST" });
assert(kaneCategoryPush.ok, "a manager can push another rep's deal for category access checks");
const andrewOtherMove = await asUser(andrewCookie, `/api/deals/${kaneCategoryDeal.id}/tc-category`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ tcCategory: "SOLD" }),
});
assert(andrewOtherMove.status === 403, "a rep cannot move another rep's pushed deal");
const kaneOwnMove = await asUser(kaneCookie, `/api/deals/${kaneCategoryDeal.id}/tc-category`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ tcCategory: "FROR" }),
});
assert(kaneOwnMove.ok && (await kaneOwnMove.json()).tcCategory === "FROR", "Kane can move a pushed deal as a manager");

const { isLiveTestDealStreet, removeLiveTestDeals } = await import("./seed.js");
assert(isLiveTestDealStreet("2210 Inwood Dr"), "2210 Inwood Dr is a removable test deal");
assert(isLiveTestDealStreet("2210 Inwood Drive"), "2210 Inwood Drive is a removable test deal");
assert(isLiveTestDealStreet("2210 Inwood Dr, Fort Wayne, IN 46815"), "a full 2210 Inwood address is a removable test deal");
assert(isLiveTestDealStreet("123 Main St"), "123 Main St is a removable test deal");
assert(isLiveTestDealStreet("123 Main Street"), "123 Main Street is a removable test deal");
assert(isLiveTestDealStreet("123 main"), "123 main is a removable test deal");
assert(!isLiveTestDealStreet("3200 W Grace Ln, Muncie, IN 47304"), "a real deal address is not treated as a test deal");
assert(!isLiveTestDealStreet("2210 Inwood Court"), "a different Inwood street is not treated as the test deal");
assert(!isLiveTestDealStreet("123 Main Ave"), "a different Main street is not treated as the test deal");
assert(!isLiveTestDealStreet("1234 Main St"), "a nearby house number is not treated as the test deal");
const survivingMain = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "123 main", hbsName: "Dakota", purchasePrice: "25000", dateUc: "2026-12-29" }),
});
const survivingMainBody = await survivingMain.json();
const { seed } = await import("./seed.js");
await seed();
const afterSeedBoard = await fetch(`${base}/api/deals`).then((res) => res.json());
assert(survivingMain.ok && afterSeedBoard.deals.some((deal) => deal.id === survivingMainBody.id), "startup no longer deletes a newly imported 123 main deal");
assert(["Dakota", "Kane"].every((name) => afterSeedBoard.reps.includes(name)), "startup keeps Dakota and Kane on the rep list");
assert(!["Devin", "Nadine", "Ryan", "AE", "DA", "AE & DA"].some((name) => afterSeedBoard.reps.includes(name)), "startup keeps retired reps off the list");
const dakotaAfterSeed = await listedOne("SELECT role, email FROM users WHERE lower(email) = ?", ["dakota@selltoltd.com"]);
assert(dakotaAfterSeed?.role === "manager" && dakotaAfterSeed?.email === "dakota@selltoltd.com", "startup leaves Dakota as a manager");
const kaneAfterSeed = await listedOne("SELECT role, email, password_hash FROM users WHERE lower(email) = ?", ["kane@selltoltd.com"]);
assert(kaneAfterSeed?.role === "manager" && kaneAfterSeed?.password_hash, "startup leaves an existing Kane manager account in place");
const survivingLogin = await nativeFetch(`${base}/api/checklist/${survivingMainBody.repToken}/login`);
assert(survivingLogin.ok, "a newly imported 123 main checklist token still resolves after startup");

const keepDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "3200 W Grace Ln", hbsName: "Andrew", purchasePrice: "78000", dateUc: "2026-12-17" }),
});
const keepDealBody = await keepDeal.json();
const inwoodDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "2210 Inwood Drive", hbsName: "Dominick", purchasePrice: "123", dateUc: "2026-12-17" }),
});
const inwoodDealBody = await inwoodDeal.json();
const mainDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "123 Main Street", hbsName: "Andrew", purchasePrice: "5", dateUc: "2026-12-17" }),
});
const mainDealBody = await mainDeal.json();
assert(keepDeal.ok && inwoodDeal.ok && mainDeal.ok, "cleanup fixtures can be created");

process.env.NATHAN_CALENDAR_BRIDGE_URL = "https://nathan-calendar-bridge.test/exec";
process.env.NATHAN_CALENDAR_BRIDGE_SECRET = "test-bridge-secret";
const cleanupCancelCalls = [];
const cleanupHouseCancelCalls = [];
const beforeCleanupFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("https://nathan-calendar-bridge.test/exec") && (options.method || "GET") !== "GET") {
    const payload = JSON.parse(options.body || "{}");
    if (payload.action === "cancel") cleanupCancelCalls.push(payload);
    if (payload.action === "open_house_cancel") cleanupHouseCancelCalls.push(payload);
    return new Response(JSON.stringify({ ok: true, canceled: true }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return beforeCleanupFetch(url, options);
};
await run(
  "UPDATE deals SET photo_calendar_event_id = ?, photo_slot_start_iso = ? WHERE id = ?",
  ["evt-photo-test-main", "2026-12-30T18:33:00.000Z", mainDealBody.id],
);
await run(
  "UPDATE deals SET open_house_calendar_event_id = ?, open_house_slot_start_iso = ? WHERE id = ?",
  ["evt-house-test-inwood", "2026-12-31T17:00:00.000Z", inwoodDealBody.id],
);
const removed = await removeLiveTestDeals();
assert(cleanupCancelCalls.some((call) => call.eventId === "evt-photo-test-main" && call.action === "cancel"), "startup cleanup cancels a booked Nathan Photos event");
assert(cleanupHouseCancelCalls.some((call) => call.eventId === "evt-house-test-inwood" && call.action === "open_house_cancel"), "startup cleanup cancels a booked Kane Open House");
assert(removed.some((row) => row.id === inwoodDealBody.id) && removed.some((row) => row.id === mainDealBody.id), "startup cleanup reports both test deals");
const afterCleanup = await fetch(`${base}/api/deals`).then((res) => res.json());
assert(!afterCleanup.deals.some((deal) => deal.id === inwoodDealBody.id || deal.id === mainDealBody.id), "startup cleanup removes both test deals");
assert(afterCleanup.deals.some((deal) => deal.id === keepDealBody.id), "startup cleanup leaves a real deal in place");
assert(!afterCleanup.deals.some((deal) => isLiveTestDealStreet(deal.profile?.street || deal.street || deal.address)), "startup cleanup leaves no matching test deal on the board");
globalThis.fetch = beforeCleanupFetch;
delete process.env.NATHAN_CALENDAR_BRIDGE_URL;
delete process.env.NATHAN_CALENDAR_BRIDGE_SECRET;

const { takeCapturedUnderwriteMail, formatArvUnderwriteEmail, formatHandoffEmail: formatHandoffAgain } = await import("./handoff-email.js");
takeCapturedUnderwriteMail();

const underwriteDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "50 Underwrite Ave", hbsName: "Andrew", purchasePrice: "51000", dateUc: "2026-12-17" }),
});
const underwriteBody = await underwriteDeal.json();
const underwriteYes = await answerArvUnderwritten(underwriteBody, "yes");
assert(underwriteYes.body.deal.arvUnderwritten === "yes" && !underwriteYes.body.deal.steps.find((step) => step.key === "acq.arv").done, "Yes saves even before the ARV link is pasted");
const underwriteNoEarly = await answerArvUnderwritten(underwriteBody, "no");
assert(underwriteNoEarly.body.deal.arvUnderwritten === "no" && !underwriteNoEarly.body.deal.arvUnderwriteEmailSentAt, "No saves before the ARV link and does not email Kane yet");
assert(takeCapturedUnderwriteMail().length === 0, "Kane is not emailed when No is saved without an ARV sheet link");
const underwriteCleared = await answerArvUnderwritten(underwriteBody, "");
assert(!underwriteCleared.body.deal.arvUnderwritten, "clicking the selected underwriting answer clears it");
await answerArvUnderwritten(underwriteBody, "no");
const underwriteYesToggle = await answerArvUnderwritten(underwriteBody, "yes");
assert(underwriteYesToggle.body.deal.arvUnderwritten === "yes", "the underwriting answer can toggle from No to Yes");
await answerArvUnderwritten(underwriteBody, "no");
assert(takeCapturedUnderwriteMail().length === 0, "changing away from No before the ARV link is saved does not email Kane");
await fetch(`${base}/api/deals/${underwriteBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/underwrite-arv" }),
});
const afterLinkNo = await fetch(`${base}/api/deals/${underwriteBody.id}`).then((res) => res.json());
const firstKaneMail = takeCapturedUnderwriteMail();
assert(afterLinkNo.arvUnderwritten === "no" && afterLinkNo.arvSheetUrl && afterLinkNo.steps.find((step) => step.key === "acq.arv").done, "saving the ARV link after No completes ARV");
assert(afterLinkNo.arvUnderwriteEmailSentAt && firstKaneMail.length === 1 && firstKaneMail[0].to === "kane@selltoltd.com", "Kane is emailed once the ARV link is saved on a No answer");
assert(firstKaneMail[0].text.includes("ARV sheet: https://docs.google.com/spreadsheets/d/underwrite-arv") && firstKaneMail[0].html.includes("https://docs.google.com/spreadsheets/d/underwrite-arv"), "the Kane email includes the ARV sheet link prominently");
assert(firstKaneMail[0].text.includes("50 Underwrite Ave") && firstKaneMail[0].text.includes("Andrew") && firstKaneMail[0].text.includes("https://ltd-process.apps.grok.bot"), "the Kane email includes the property, rep, and LTD Process link");
await answerArvUnderwritten(underwriteBody, "no");
assert(takeCapturedUnderwriteMail().length === 0, "repeat No clicks do not email Kane again");
await answerArvUnderwritten(underwriteBody, "yes");
await answerArvUnderwritten(underwriteBody, "no");
assert(takeCapturedUnderwriteMail().length === 0, "Kane is emailed at most once per deal");

const linkFirstDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "51 Underwrite Link First", hbsName: "Andrew", purchasePrice: "52000", dateUc: "2026-12-17" }),
});
const linkFirstBody = await linkFirstDeal.json();
await fetch(`${base}/api/deals/${linkFirstBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/link-first-arv" }),
});
assert(takeCapturedUnderwriteMail().length === 0, "saving an ARV link without a No answer does not email Kane");
const linkFirstNo = await answerArvUnderwritten(linkFirstBody, "no");
const linkFirstMail = takeCapturedUnderwriteMail();
assert(linkFirstNo.body.deal.arvUnderwriteEmailSentAt && linkFirstMail.length === 1 && linkFirstMail[0].text.includes("https://docs.google.com/spreadsheets/d/link-first-arv"), "No after a saved ARV link emails Kane immediately with the sheet");
const noHandoff = formatHandoffAgain(linkFirstNo.body.deal);
assert(noHandoff.text.includes("Underwritten within last 2 weeks: No — sent to Kane"), "the TC handoff email shows No sent to Kane");
const formattedUnderwrite = formatArvUnderwriteEmail(linkFirstNo.body.deal);
assert(formattedUnderwrite.text.startsWith("Please underwrite:") && formattedUnderwrite.html.includes("ARV sheet:"), "the underwrite email format names the property and ARV sheet");

const checklistDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "52 Checklist Underwrite", hbsName: "Andrew", purchasePrice: "53000", dateUc: "2026-12-17" }),
});
const checklistBody = await checklistDeal.json();
const checklistYes = await fetch(`${base}/api/checklist/${checklistBody.repToken}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ step: "acq.arv", underwritten: "yes" }),
});
const checklistYesBody = await checklistYes.json();
assert((checklistYes.ok || checklistYes.status === 422) && checklistYesBody.deal.arvUnderwritten === "yes", "a checklist link can save Yes for the underwriting question");
const taskNo = await fetch(`${base}/api/task/${checklistBody.repToken}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ step: "acq.arv", underwritten: "no" }),
});
const taskNoBody = await taskNo.json();
assert((taskNo.ok || taskNo.status === 422) && taskNoBody.deal.arvUnderwritten === "no" && !taskNoBody.deal.arvUnderwriteEmailSentAt, "a task link can save No without emailing Kane before the ARV sheet");
assert(takeCapturedUnderwriteMail().length === 0, "checklist No without an ARV link does not email Kane");
await fetch(`${base}/api/checklist/${checklistBody.repToken}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/checklist-underwrite-arv" }),
});
const checklistAfter = await fetch(`${base}/api/checklist/${checklistBody.repToken}`).then((res) => res.json());
const checklistMail = takeCapturedUnderwriteMail();
assert(checklistAfter.steps.find((step) => step.key === "acq.arv").done && checklistAfter.arvUnderwriteEmailSentAt, "saving the ARV link on a checklist No answer completes ARV and emails Kane");
assert(checklistMail.length === 1 && checklistMail[0].to === "kane@selltoltd.com" && checklistMail[0].text.includes("checklist-underwrite-arv"), "the checklist-triggered Kane email includes the ARV sheet link");

const olderDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "53 Older Arv Deal", hbsName: "Andrew", purchasePrice: "54000", dateUc: "2026-12-17" }),
});
const olderBody = await olderDeal.json();
await fetch(`${base}/api/deals/${olderBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/older-arv" }),
});
await listedRun(
  "UPDATE tasks SET status = 'complete' WHERE deal_id = ? AND template_key = 'acq.arv'",
  [olderBody.id],
);
const olderView = await fetch(`${base}/api/deals/${olderBody.id}`).then((res) => res.json());
assert(olderView.arvSheetUrl && !olderView.arvUnderwritten && !olderView.steps.find((step) => step.key === "acq.arv").done, "an older deal with an ARV link stays incomplete until the underwriting question is answered");
const olderAnswer = await answerArvUnderwritten(olderBody, "yes");
assert(olderAnswer.body.deal.steps.find((step) => step.key === "acq.arv").done, "an older unanswered deal stays editable and can complete ARV");

const failDeal = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "54 Underwrite Mail Fail", hbsName: "Andrew", purchasePrice: "55000", dateUc: "2026-12-17" }),
});
const failBody = await failDeal.json();
await fetch(`${base}/api/deals/${failBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/fail-arv" }),
});
delete process.env.LTD_CAPTURE_MAIL;
process.env.LTD_UNDERWRITE_MAIL_FAIL = "1";
const failNo = await answerArvUnderwritten(failBody, "no");
assert(failNo.body.deal.arvUnderwritten === "no" && !failNo.body.deal.arvUnderwriteEmailSentAt && /Could not email Kane/.test(failNo.body.deal.arvUnderwriteEmailError || ""), "a failed Kane email still saves No and does not mark the email sent");
assert(takeCapturedUnderwriteMail().length === 0, "a failed Kane email does not capture or send a live message");
delete process.env.LTD_UNDERWRITE_MAIL_FAIL;
process.env.LTD_CAPTURE_MAIL = "1";
assert(!process.env.SMTP_HOST, "underwrite tests do not use a live SMTP host");

const uploadUi = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
assert(uploadUi.includes("Upload / Scan Contract") && uploadUi.includes("/api/contracts/extract") && uploadUi.includes("/api/contracts/upload"), "the Acquisitions client includes the Upload Contract flow");
assert(uploadUi.includes("Scan with Phone") && uploadUi.includes("Upload File") && uploadUi.includes("Finish Scan & Fill Details"), "the upload modal offers Scan with Phone and Upload File");
assert(uploadUi.includes('capture="environment"') && uploadUi.includes('accept="image/*"') && uploadUi.includes("getUserMedia") && uploadUi.includes('facingMode: { ideal: "environment" }'), "scan opens the rear camera and keeps a native capture fallback");
assert(uploadUi.includes("Scan Next Page") && uploadUi.includes("data-scan-remove") && uploadUi.includes("data-scan-retake") && uploadUi.includes("data-scan-up") && uploadUi.includes("data-scan-down"), "scan pages can be rescanned, removed, and reordered");
assert(uploadUi.includes("Camera permission was denied or the live camera is unavailable"), "denied camera permission falls back to the native phone capture input");

const unauthExtract = await nativeFetch(`${base}/api/contracts/extract`, { method: "POST" });
assert(unauthExtract.status === 401, "manual contract upload requires a signed-in account");
const unauthSave = await nativeFetch(`${base}/api/contracts/upload`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ draftId: "missing", propertyAddress: "1 Hidden St" }),
});
assert(unauthSave.status === 401, "saving a manual contract requires a signed-in account");

function contractPdfLines(address) {
  return buildPdf([
    "LTD Property Group Purchase Agreement",
    `Property Address: ${address}`,
    "Seller Name: Jane Seller",
    "Seller Email: jane.seller@example.com",
    "Purchase Price: $185,000",
    "Earnest Money: $1,500",
    "Closing Timeline: 21 days",
    "Due Diligence: 10 days",
    "Authorized Signer: Andrew",
    "Signed Date: 12/30/2026",
  ]);
}

async function extractFiles(cookieHeader, files) {
  const form = new FormData();
  for (const file of files) form.append("files", new Blob([file.buffer], { type: file.type }), file.name);
  const headers = cookieHeader ? { cookie: cookieHeader } : undefined;
  const response = await nativeFetch(`${base}/api/contracts/extract`, { method: "POST", headers, body: form });
  return { response, body: await response.json() };
}

const pdfExtract = await extractFiles(cookie, [{ buffer: contractPdfLines("61 Upload Pdf Ave"), name: "signed.pdf", type: "application/pdf" }]);
assert(pdfExtract.response.ok && pdfExtract.body.draftId && pdfExtract.body.method === "text", "a selectable-text PDF extracts through the upload endpoint");
assert(pdfExtract.body.fields.propertyAddress.includes("61 Upload Pdf Ave") && pdfExtract.body.fields.sellerName === "Jane Seller" && pdfExtract.body.fields.purchasePrice === "185000", "PDF extraction fills the purchase agreement fields");
assert(pdfExtract.body.fields.earnestMoney === "1500" && pdfExtract.body.fields.closingTimeline === "21" && pdfExtract.body.fields.dueDiligence === "10", "PDF extraction fills earnest money and timeline days");

const pdfSave = await fetch(`${base}/api/contracts/upload`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    draftId: pdfExtract.body.draftId,
    propertyAddress: pdfExtract.body.fields.propertyAddress,
    acquisitionsRep: "Andrew",
    sellerName: pdfExtract.body.fields.sellerName,
    sellerEmail: pdfExtract.body.fields.sellerEmail,
    purchasePrice: pdfExtract.body.fields.purchasePrice,
    earnestMoney: pdfExtract.body.fields.earnestMoney,
    closingTimeline: pdfExtract.body.fields.closingTimeline,
    dueDiligence: pdfExtract.body.fields.dueDiligence,
    signedDate: pdfExtract.body.fields.signedDate,
    photosLink: "https://photos.example.com/upload-pdf",
  }),
});
const pdfSaveBody = await pdfSave.json();
assert(pdfSave.status === 201 && pdfSaveBody.deal.address.includes("61 Upload Pdf Ave") && pdfSaveBody.deal.rep === "Andrew", "saving an uploaded PDF creates an acquisitions deal");
assert(pdfSaveBody.deal.signedContract?.name === "61 Upload Pdf Ave, Fort Wayne, IN 46802 Signed Contract.pdf" || String(pdfSaveBody.deal.signedContract?.name || "").includes("Signed Contract.pdf"), "the uploaded PDF is stored as the signed contract");
assert(String(pdfSaveBody.rep_link || "").startsWith("/task/") && String(pdfSaveBody.deal.repToken || "").length >= 32, "a manual upload creates a unique deal ID and rep checklist link");
assert(pdfSaveBody.deal.photosUrl === "https://photos.example.com/upload-pdf", "an optional photos link can be saved with the uploaded contract");
assert(pdfSaveBody.deal.steps?.length === 3 && pdfSaveBody.deal.steps.some((step) => step.key === "acq.arv"), "a manual upload uses the same 3-step acquisitions checklist");

const repeatExtract = await extractFiles(cookie, [{ buffer: contractPdfLines("61 Upload Pdf Ave"), name: "repeat.pdf", type: "application/pdf" }]);
const repeatSave = await fetch(`${base}/api/contracts/upload`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    draftId: repeatExtract.body.draftId,
    propertyAddress: "61 Upload Pdf Ave",
    acquisitionsRep: "Andrew",
    sellerName: "Test Seller",
  }),
});
assert(repeatSave.status === 201, "repeat addresses and test names are accepted for manual uploads");

const blankExtract = await extractFiles(cookie, [{ buffer: buildPdf(["Scanned page", "no labels"]), name: "blank.pdf", type: "application/pdf" }]);
assert(blankExtract.response.ok && blankExtract.body.incomplete && /blank field/i.test(blankExtract.body.warning || ""), "incomplete extraction still returns an editable preview");
const blankSaveMissing = await fetch(`${base}/api/contracts/upload`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ draftId: blankExtract.body.draftId, acquisitionsRep: "Andrew" }),
});
assert(blankSaveMissing.status === 400, "property address is required before a manual deal is created");

let photoPng;
let photoPng2;
try {
  const { createCanvas, GlobalFonts } = await import("@napi-rs/canvas");
  const { PNG } = await import("pngjs");
  const jpeg = (await import("jpeg-js")).default;
  GlobalFonts.registerFromPath("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf", "LibSans");
  const draw = (lines) => {
    const canvas = createCanvas(1200, 820);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 1200, 820);
    ctx.fillStyle = "#111";
    ctx.font = "32px LibSans";
    lines.forEach((line, index) => ctx.fillText(line, 40, 60 + index * 68));
    return canvas.toBuffer("image/png");
  };
  const canvasToJpeg = (pngBuffer) => {
    const image = PNG.sync.read(pngBuffer);
    return jpeg.encode({ data: image.data, width: image.width, height: image.height }, 86).data;
  };
  photoPng = draw([
    "LTD PROPERTY GROUP PURCHASE AGREEMENT",
    "Property Address: 62 Upload Photo Ln",
    "Seller Name: Pat Seller",
    "Seller Email: pat.seller@example.com",
    "Purchase Price: $175,000",
    "Earnest Money: $1,000",
    "Closing Timeline: 14 days",
    "Due Diligence: 7 days",
    "Authorized Signer: Andrew",
    "Signed Date: 12/30/2026",
  ]);
  photoPng2 = draw(["Page 2", "Additional terms: sold as-is"]);
  photoPng2 = canvasToJpeg(photoPng2);
} catch (error) {
  console.error("Photo fixture render failed", error);
}
assert(!!photoPng, "a contract photo fixture can be rendered for upload testing");
const photoExtract = await extractFiles(cookie, [
  { buffer: photoPng, name: "page-1.png", type: "image/png" },
  { buffer: photoPng2, name: "page-2.jpg", type: "image/jpeg" },
]);
assert(photoExtract.response.ok && photoExtract.body.sourceKind === "photos" && photoExtract.body.draftId, "multiple page photos are accepted and packaged for extraction");
assert(photoExtract.body.fields.propertyAddress.includes("62 Upload Photo") || photoExtract.body.incomplete, "photo extraction prefills detected fields or leaves them editable");
const photoSave = await fetch(`${base}/api/contracts/upload`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    draftId: photoExtract.body.draftId,
    propertyAddress: photoExtract.body.fields.propertyAddress || "62 Upload Photo Ln",
    acquisitionsRep: "Kane",
    sellerName: photoExtract.body.fields.sellerName || "Pat Seller",
    sellerEmail: photoExtract.body.fields.sellerEmail || "pat.seller@example.com",
    purchasePrice: photoExtract.body.fields.purchasePrice || "175000",
    earnestMoney: photoExtract.body.fields.earnestMoney || "1000",
    closingTimeline: photoExtract.body.fields.closingTimeline || "14",
    dueDiligence: photoExtract.body.fields.dueDiligence || "7",
    signedDate: photoExtract.body.fields.signedDate || "2026-12-30",
  }),
});
const photoSaveBody = await photoSave.json();
assert(photoSave.status === 201 && photoSaveBody.deal.rep === "Kane", "a manager can save a photo upload for a roster rep");
assert(String(photoSaveBody.deal.signedContract?.name || "") === "62 Upload Photo Ln Signed Contract.pdf" || String(photoSaveBody.deal.signedContract?.name || "").includes("Signed Contract.pdf"), "photo uploads are stored as a signed contract PDF");
const photoFile = await fetch(`${base}${photoSaveBody.deal.signedContract.url}`);
const photoBytes = Buffer.from(await photoFile.arrayBuffer());
assert(photoFile.ok && photoBytes.subarray(0, 4).toString() === "%PDF", "the stored photo contract downloads as a PDF");

const scanPage1 = photoPng;
const scanJpeg = photoPng2;
const scanExtract = await extractFiles(cookie, [
  { buffer: scanPage1, name: "scan-page-1.jpg", type: "image/jpeg" },
  { buffer: scanJpeg, name: "scan-page-2.jpg", type: "image/jpeg" },
  { buffer: scanJpeg, name: "scan-page-3.jpg", type: "image/jpeg" },
  { buffer: scanJpeg, name: "scan-page-4.jpg", type: "image/jpeg" },
]);
assert(scanExtract.response.ok && scanExtract.body.sourceKind === "photos" && scanExtract.body.draftId, "a multi-page phone scan is packaged through the same photo PDF pipeline");
const scanSave = await fetch(`${base}/api/contracts/upload`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    draftId: scanExtract.body.draftId,
    propertyAddress: scanExtract.body.fields.propertyAddress || "66 Scan Kitchen Table",
    acquisitionsRep: "Andrew",
    sellerName: scanExtract.body.fields.sellerName || "Scan Seller",
  }),
});
const scanSaveBody = await scanSave.json();
assert(scanSave.status === 201 && String(scanSaveBody.deal.signedContract?.name || "").includes("Signed Contract.pdf"), "finishing a scan creates a deal with a signed-contract PDF");
const scanFile = await fetch(`${base}${scanSaveBody.deal.signedContract.url}`);
const scanBytes = Buffer.from(await scanFile.arrayBuffer());
assert(scanFile.ok && scanBytes.subarray(0, 4).toString() === "%PDF", "the stored scan downloads as a PDF");

const andrewPdf = await extractFiles(andrewCookie, [{ buffer: contractPdfLines("63 Andrew Upload St"), name: "andrew.pdf", type: "application/pdf" }]);
assert(andrewPdf.response.ok && andrewPdf.body.canAssignRep === false && andrewPdf.body.fields.acquisitionsRep === "Andrew", "a signed-in rep defaults the upload to their own roster name");
const andrewAssignOther = await asUser(andrewCookie, "/api/contracts/upload", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    draftId: andrewPdf.body.draftId,
    propertyAddress: "63 Andrew Upload St",
    acquisitionsRep: "Kane",
    sellerName: "Jane Seller",
  }),
});
assert(andrewAssignOther.status === 403, "a rep cannot assign a manual upload outside their access");
const andrewSave = await asUser(andrewCookie, "/api/contracts/upload", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    draftId: andrewPdf.body.draftId,
    propertyAddress: "63 Andrew Upload St",
    acquisitionsRep: "Andrew",
    sellerName: "Jane Seller",
  }),
});
const andrewSaveBody = await andrewSave.json();
assert(andrewSave.status === 201 && andrewSaveBody.deal.rep === "Andrew", "a rep can create a deal from their own uploaded contract");

const retiredExtract = await extractFiles(cookie, [{ buffer: contractPdfLines("64 Retired Upload St"), name: "retired.pdf", type: "application/pdf" }]);
const retiredSave = await fetch(`${base}/api/contracts/upload`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    draftId: retiredExtract.body.draftId,
    propertyAddress: "64 Retired Upload St",
    acquisitionsRep: "Ryan",
  }),
});
assert(retiredSave.status === 400, "retired reps stay excluded from manual contract assignment");

const intakeStill = await nativeFetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ property_address: "65 Intake Still St", acquisitions_rep: "Andrew", docusign_envelope_id: "ENV-STILL-1" }),
});
assert(intakeStill.status === 401, "AutoDoc intake still requires its own key after manual upload is added");

process.env.RESIMPLI_SYNC_WEBHOOK_URL = "https://resimpli-sync.test/webhook";
process.env.RESIMPLI_SYNC_WEBHOOK_SECRET = "resimpli-test-secret";
const uploadWebhookCalls = [];
const beforeUploadWebhookFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("https://resimpli-sync.test/webhook")) {
    uploadWebhookCalls.push(JSON.parse(String(options.body || "{}")));
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return beforeUploadWebhookFetch(url, options);
};
await fetch(`${base}/api/deals/${pdfSaveBody.deal.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    arvSheetUrl: "https://docs.google.com/spreadsheets/d/upload-pdf-arv",
    photosUrl: "https://photos.example.com/upload-pdf",
  }),
});
await answerArvUnderwritten(pdfSaveBody.deal, "yes");
await fetch(`${base}/api/deals/${pdfSaveBody.deal.id}/tasks/${pdfSaveBody.deal.steps.find((step) => step.key === "acq.openhouse").id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ asked: "yes" }),
});
const uploadPush = await fetch(`${base}/api/deals/${pdfSaveBody.deal.id}/sent`, { method: "POST" });
const uploadPushBody = await uploadPush.json();
assert(uploadPush.ok && uploadPushBody.sent, "a manually uploaded deal can be pushed to TC");
assert(await waitFor(() => uploadWebhookCalls.some((call) => call.dealId === String(pdfSaveBody.deal.id))), "Push to TC posts the mocked REsimpli webhook for a manual upload");
const uploadCall = uploadWebhookCalls.find((call) => call.dealId === String(pdfSaveBody.deal.id));
assert(uploadCall.contractDownloadUrl === `https://ltd-process.apps.grok.bot/api/integrations/deals/${pdfSaveBody.deal.id}/contract`, "the mocked REsimpli webhook includes the uploaded contract PDF URL");
assert(!process.env.SMTP_HOST, "manual upload Push to TC tests do not use a live SMTP host");
globalThis.fetch = beforeUploadWebhookFetch;
delete process.env.RESIMPLI_SYNC_WEBHOOK_URL;
delete process.env.RESIMPLI_SYNC_WEBHOOK_SECRET;

const { takeCapturedMagicMail } = await import("./handoff-email.js");
takeCapturedMagicMail();
const googleGone = await nativeFetch(`${base}/api/auth/google`, { redirect: "manual" });
assert(googleGone.status === 401 || googleGone.status === 404, "Google OAuth routes are removed");

async function requestMagic(email, returnTo = "/") {
  return nativeFetch(`${base}/api/auth/magic-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, returnTo }),
  });
}

const magicPublic = await nativeFetch(`${base}/api/deals`);
assert(magicPublic.status === 401, "the deal list still requires a session after magic-link routes are added");

const andrewMagicReq = await requestMagic("Andrew@SellToLtd.com", "/task/magic-return-token");
const andrewMagicBody = await andrewMagicReq.json();
const andrewMagicMail = takeCapturedMagicMail();
assert(andrewMagicReq.ok && andrewMagicMail.length === 1 && andrewMagicMail[0].to === "andrew@selltoltd.com", "an active @selltoltd.com rep is emailed a 1-click sign-in link");
assert(andrewMagicMail[0].signInUrl.includes("/api/auth/magic-link?token=") && andrewMagicMail[0].html.includes("Sign in to LTD Process"), "the magic-link email uses the public sign-in URL and button");
assert(!process.env.SMTP_HOST, "magic-link tests do not use a live SMTP host");
const andrewMagic = await nativeFetch(`${base}/api/auth/magic-link?token=${encodeURIComponent(andrewMagicMail[0].token)}`, { redirect: "manual" });
const andrewMagicCookie = (typeof andrewMagic.headers.getSetCookie === "function" ? andrewMagic.headers.getSetCookie() : []).map((item) => item.split(";")[0]).join("; ");
assert(andrewMagic.status === 302 && andrewMagic.headers.get("location") === "/task/magic-return-token", "a magic link returns a rep to the deal link");
assert(andrewMagicCookie.includes("ltd_session="), "a magic link sets the normal session cookie");
const andrewMagicMe = await nativeFetch(`${base}/api/me`, { headers: { cookie: andrewMagicCookie } }).then((res) => res.json());
assert(andrewMagicMe.role === "team" && String(andrewMagicMe.email).toLowerCase() === "andrew@selltoltd.com", "an active rep keeps the team role after magic-link sign-in");
const reusedMagic = await nativeFetch(`${base}/api/auth/magic-link?token=${encodeURIComponent(andrewMagicMail[0].token)}`, { redirect: "manual" });
assert(reusedMagic.status === 302 && new URL(String(reusedMagic.headers.get("location") || ""), base).searchParams.get("magic_error") === "That sign-in link has expired or was already used — request a fresh one.", "a reused magic link is rejected");

const dakotaBefore = await listedOne("SELECT role FROM users WHERE lower(email) = ?", ["dakota@selltoltd.com"]);
const dakotaMagicReq = await requestMagic("dakota@selltoltd.com");
const dakotaMagicMail = takeCapturedMagicMail();
assert(dakotaMagicReq.ok && dakotaMagicMail.length === 1, "a manager is emailed a 1-click sign-in link");
const dakotaMagic = await nativeFetch(`${base}/api/auth/magic-link?token=${encodeURIComponent(dakotaMagicMail[0].token)}`, { redirect: "manual" });
const dakotaMagicCookie = (typeof dakotaMagic.headers.getSetCookie === "function" ? dakotaMagic.headers.getSetCookie() : []).map((item) => item.split(";")[0]).join("; ");
const dakotaMagicMe = await nativeFetch(`${base}/api/me`, { headers: { cookie: dakotaMagicCookie } }).then((res) => res.json());
const dakotaAfter = await listedOne("SELECT role FROM users WHERE lower(email) = ?", ["dakota@selltoltd.com"]);
assert(dakotaMagic.status === 302 && dakotaMagicMe.role === "manager" && dakotaAfter?.role === dakotaBefore?.role, "a manager keeps manager access after magic-link sign-in");

const daphneBefore = await listedOne("SELECT id, role, password_hash FROM users WHERE lower(email) = ?", ["daphne@selltoltd.com"]);
const daphneMagicReq = await requestMagic("daphne@selltoltd.com");
const daphneMagicMail = takeCapturedMagicMail();
assert(daphneMagicReq.ok && daphneMagicMail.length === 1, "a first-time rep is emailed a 1-click sign-in link");
const daphneMagic = await nativeFetch(`${base}/api/auth/magic-link?token=${encodeURIComponent(daphneMagicMail[0].token)}`, { redirect: "manual" });
const daphneMagicCookie = (typeof daphneMagic.headers.getSetCookie === "function" ? daphneMagic.headers.getSetCookie() : []).map((item) => item.split(";")[0]).join("; ");
const daphneMagicMe = await nativeFetch(`${base}/api/me`, { headers: { cookie: daphneMagicCookie } }).then((res) => res.json());
const daphneAfter = await listedOne("SELECT role, password_hash FROM users WHERE lower(email) = ?", ["daphne@selltoltd.com"]);
assert(daphneMagic.status === 302 && daphneMagicMe.role === "team" && daphneMagicMe.email === "daphne@selltoltd.com", "a first-time rep can sign in with a magic link before a password is set");
assert(!daphneBefore?.password_hash && !daphneAfter?.password_hash, "magic-link sign-in does not create a password for a first-time rep");

const gmailMagic = await requestMagic("andrew@gmail.com");
const gmailMagicBody = await gmailMagic.json();
assert(gmailMagic.status === 400 && gmailMagicBody.error === "Only active @selltoltd.com team accounts can sign in.", "a non-@selltoltd.com address is rejected");
assert(takeCapturedMagicMail().length === 0, "a non-@selltoltd.com address does not send a magic link");

const usersBeforeUnknown = await listedOne("SELECT COUNT(*)::int AS n FROM users");
const unknownMagic = await requestMagic("stranger@selltoltd.com");
const unknownMagicBody = await unknownMagic.json();
const retiredMagic = await requestMagic("ryan@selltoltd.com");
const retiredMagicBody = await retiredMagic.json();
const usersAfterUnknown = await listedOne("SELECT COUNT(*)::int AS n FROM users");
assert(unknownMagic.status === 400 && unknownMagicBody.error === "Only active @selltoltd.com team accounts can sign in.", "an unknown @selltoltd.com email is rejected");
assert(retiredMagic.status === 400 && retiredMagicBody.error === "Only active @selltoltd.com team accounts can sign in.", "a retired team email is rejected");
assert(Number(usersAfterUnknown?.n) === Number(usersBeforeUnknown?.n), "an unknown magic-link email does not create an account");
assert(takeCapturedMagicMail().length === 0, "unknown and retired emails do not send a magic link");

const expireReq = await requestMagic("andrew@selltoltd.com");
const expireMail = takeCapturedMagicMail();
assert(expireReq.ok && expireMail.length === 1, "a fresh magic link can be requested for expiry testing");
await listedRun(
  "UPDATE auth_tokens SET expires_at = ? WHERE token_hash = ?",
  [new Date(Date.now() - 1000).toISOString(), createHash("sha256").update(expireMail[0].token).digest("hex")],
);
const expiredMagic = await nativeFetch(`${base}/api/auth/magic-link?token=${encodeURIComponent(expireMail[0].token)}`, { redirect: "manual" });
assert(expiredMagic.status === 302 && new URL(String(expiredMagic.headers.get("location") || ""), base).searchParams.get("magic_error") === "That sign-in link has expired or was already used — request a fresh one.", "an expired magic link is rejected");

const openRedirect = await requestMagic("mike@selltoltd.com", "https://evil.example/phish");
const openRedirectMail = takeCapturedMagicMail();
assert(openRedirect.ok && openRedirectMail.length === 1, "a magic link can still be requested when returnTo is unsafe");
const openRedirectConsume = await nativeFetch(`${base}/api/auth/magic-link?token=${encodeURIComponent(openRedirectMail[0].token)}`, { redirect: "manual" });
assert(openRedirectConsume.status === 302 && openRedirectConsume.headers.get("location") === "/", "an unsafe returnTo is ignored");

const passwordStill = await nativeFetch(`${base}/api/auth/session`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "andrew@selltoltd.com", password: "andrew-password-2" }),
});
assert(passwordStill.ok, "email and password login still works after magic-link sign-in is added");
assert(andrewMagicBody.ok === true, "the magic-link request returns a generic inbox message");

await listedRun("DELETE FROM rate_hits");
const { isSellToLtdEmail } = await import("./fields.js");
assert(isSellToLtdEmail("Andrew@SellToLtd.com") && isSellToLtdEmail("  jonny@selltoltd.com  "), "active team emails match @selltoltd.com after trim and case folding");
assert(["andrew@selltoltd.com.evil.com", "andrew@evil-selltoltd.com", "andrew@selltoltd.com.attacker", "selltoltd.com@example.com", "andrew+team@selltoltd.com.evil.com", "andrew@gmail.com"].every((email) => !isSellToLtdEmail(email)), "subdomain and lookalike emails are not treated as @selltoltd.com");
const trickMagic = await requestMagic("andrew@selltoltd.com.evil.com");
assert(trickMagic.status === 400, "a subdomain trick magic-link request is rejected");

const gmailLogin = await nativeFetch(`${base}/api/auth/session`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "andrew@gmail.com", password: "andrew-password-2" }),
});
assert(gmailLogin.status === 400, "a non-@selltoltd.com password login is rejected");
const retiredLogin = await nativeFetch(`${base}/api/auth/session`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "ryan@selltoltd.com", password: "andrew-password-2" }),
});
assert(retiredLogin.status === 401, "a retired team password login is rejected");
const gmailReset = await nativeFetch(`${base}/api/auth/request-link`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "andrew@gmail.com", purpose: "reset" }),
});
assert(gmailReset.status === 400, "a non-@selltoltd.com password reset is rejected");

const managerCookie = cookie;
const gmailAccount = await nativeFetch(`${base}/api/accounts`, {
  method: "POST",
  headers: { "Content-Type": "application/json", cookie: managerCookie },
  body: JSON.stringify({ name: "Outsider", email: "outsider@gmail.com", password: "outsider-password", role: "team" }),
});
assert(gmailAccount.status === 400, "Team Accounts rejects a non-@selltoltd.com email");
const trickAccount = await nativeFetch(`${base}/api/accounts`, {
  method: "POST",
  headers: { "Content-Type": "application/json", cookie: managerCookie },
  body: JSON.stringify({ name: "Trick", email: "trick@selltoltd.com.evil.com", password: "trick-password", role: "team" }),
});
assert(trickAccount.status === 400, "Team Accounts rejects a subdomain trick email");

const { setSession } = await import("./access.js");
const outsiderSecret = hashPassword("outsider-password");
await listedRun(
  "INSERT INTO users (name, email, role, title, hbs_name, tc_name, dispo_code, password_hash, password_salt) VALUES (?, ?, 'team', 'Team', '', '', '', ?, ?)",
  ["Outsider", "outsider@example.com", outsiderSecret.hash, outsiderSecret.salt],
);
const outsider = await listedOne("SELECT id FROM users WHERE lower(email) = ?", ["outsider@example.com"]);
const outsiderCookies = [];
await setSession({ setHeader(_name, value) { outsiderCookies.push(value); } }, outsider.id);
const outsiderMe = await nativeFetch(`${base}/api/me`, { headers: { cookie: String(outsiderCookies[0] || "").split(";")[0] } });
assert(outsiderMe.status === 401, "session lookup rejects a non-@selltoltd.com account");
const outsiderLogin = await nativeFetch(`${base}/api/auth/session`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "outsider@example.com", password: "outsider-password" }),
});
assert(outsiderLogin.status === 400, "a leftover non-@selltoltd.com account cannot log in");

const { stopOcrWorker } = await import("./contract-extract.js");
await stopOcrWorker();

server.close();
if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("all checks passed");
