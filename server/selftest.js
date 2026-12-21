import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ltd-test-"));
process.env.LTD_PGLITE_DIR = dir;
process.env.PORT = "0";
process.env.MANAGER_PASSCODE = "desk-test-passcode";
process.env.INTAKE_API_KEY = "intake-test-key";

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
const direct = { url: "/api/me", headers: {} };
applyRequestUrl(direct);
if (direct.url !== "/api/me") {
  console.error("FAIL direct api path stays", direct.url);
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

const healthRes = await fetch(`${base}/api/health`);
const healthText = await healthRes.text();
assert(healthRes.ok && healthText.startsWith("{"), "health is json");
const health = JSON.parse(healthText);
assert(health.ok === true && health.externalWrites === undefined, "health stays free of settings");

const routed = createServer(handler);
await new Promise((resolve) => routed.listen(0, "127.0.0.1", resolve));
const routedBase = `http://127.0.0.1:${routed.address().port}`;
const viaRewrite = await fetch(`${routedBase}/api/index?__ltd_path=health`);
const viaText = await viaRewrite.text();
assert(viaRewrite.ok && viaText.startsWith("{") && !viaText.startsWith("<"), "rewritten /api/health is json");
routed.close();

const locked = await fetch(`${base}/api/deals`);
assert(locked.status === 401, "the deal list requires the manager passcode");
const spoofed = await fetch(`${base}/api/deals`, {
  headers: { "x-grok-user-email": "dakota@selltoltd.com", "x-user-email": "attacker@example.com" },
});
assert(spoofed.status === 401, "email headers do not open the desk");
const wrong = await fetch(`${base}/api/auth/session`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ passcode: "not-the-passcode" }),
});
assert(wrong.status === 401, "a wrong passcode is rejected");
const login = await fetch(`${base}/api/auth/session`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ passcode: process.env.MANAGER_PASSCODE }),
});
const cookies = typeof login.headers.getSetCookie === "function" ? login.headers.getSetCookie() : [];
const cookie = cookies.map((item) => item.split(";")[0]).join("; ");
assert(login.ok && cookie.includes("ltd_manager="), "manager passcode sets a session cookie");
assert(/HttpOnly/i.test(cookies.join(" ")) && /SameSite=Lax/i.test(cookies.join(" ")), "session cookie is HttpOnly and SameSite=Lax");
const nativeFetch = globalThis.fetch;
globalThis.fetch = (url, options = {}) => {
  if (cookie && String(url).startsWith(base)) {
    const headers = new Headers(options.headers || {});
    if (!headers.has("cookie")) headers.set("cookie", cookie);
    options = { ...options, headers };
  }
  return nativeFetch(url, options);
};
const meRes = await fetch(`${base}/api/me`);
const me = await meRes.json();
assert(meRes.ok && me.role === "manager" && me.name === "Manager", "the passcode opens a manager session");

const board = await fetch(`${base}/api/deals`).then((res) => res.json());
const { deals } = board;
assert(deals.length === 5, "five acquisitions deals");
const keystone = deals.find((deal) => deal.address.includes("Keystone"));
assert(keystone && keystone.seller === "Mark Thornburgh" && keystone.price === 8000 && keystone.earnestMoney === 100, "Keystone contract is auto-filled");
assert(keystone.buyer.includes("LTD PG Management") && keystone.closing === "30 days" && keystone.dueDiligence === "14 calendar days", "Keystone terms");
assert(keystone.envelopeId === "02AE7E60-06B3-884D-83F2-CF612F2DFACC" && keystone.repSource === "AutoDoc" && keystone.signedContract?.url, "Keystone envelope and PDF");
assert(keystone.repToken.length >= 32, "rep links use a long unguessable token");
const pdfFile = await fetch(`${base}${keystone.signedContract.url}`);
const pdfBytes = Buffer.from(await pdfFile.arrayBuffer());
assert(pdfFile.ok && pdfBytes.subarray(0, 4).toString() === "%PDF", "signed contract downloads as a PDF");
const duplicate = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-intake-key": process.env.INTAKE_API_KEY },
  body: JSON.stringify({
    property_address: "10087 S 200 W Keystone, IN 46759",
    acquisitions_rep: "Dakota",
    docusign_envelope_id: "02AE7E60-06B3-884D-83F2-CF612F2DFACC",
  }),
});
const duplicateBody = await duplicate.json();
assert(duplicate.status === 200 && duplicateBody.deal.id === keystone.id && duplicateBody.rep_link === `/task/${keystone.repToken}`, "envelope id does not create a duplicate");
assert(board.reps.includes("Andrew") && board.reps.includes("Jonny") && board.reps.includes("Dominick"), "rep list");
assert(!["Devin", "Nadine", "Ryan", "Dakota", "AE", "DA", "AE & DA"].some((name) => board.reps.includes(name)), "retired reps are not listed");
assert(!deals.some((deal) => ["Devin", "Nadine", "Ryan", "Dakota", "AE", "DA", "AE & DA"].includes(deal.rep)), "deals are not assigned to retired reps");
const main = deals.find((deal) => deal.address === "1825 Main St");
const webster = deals.find((deal) => deal.address === "914 W Webster St");
const crescent = deals.find((deal) => deal.address === "2408 Crescent Ave");
const lewis = deals.find((deal) => deal.address === "610 E Lewis St");
assert(main.complete === 0 && main.steps.length === 3, "new contract has three open steps");
assert(webster.steps.find((step) => step.key === "acq.arv").done && webster.arvSheetUrl.startsWith("https://") && webster.complete === 1, "ARV link is the only finished step");
assert(crescent.ready && crescent.complete === 3, "crescent is ready for TC");
assert(lewis.complete === 2 && !lewis.ready, "lewis still needs the open house");

const mainFull = await fetch(`${base}/api/deals/${main.id}`).then((res) => res.json());
assert(mainFull.steps.every((step) => !step.done), "checklist starts empty");

const created = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "419 W Pontiac St", hbsName: "Andrew", purchasePrice: "55000", dateUc: "2026-12-17" }),
});
const createdBody = await created.json();
assert(created.status === 201 && createdBody.steps.length === 3, "intake creates an acquisitions file");
const arv = createdBody.steps.find((step) => step.key === "acq.arv");
const photos = createdBody.steps.find((step) => step.key === "acq.photos");
const house = createdBody.steps.find((step) => step.key === "acq.openhouse");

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
const pontiacBody = await pontiacLink.json();
assert(pontiacLink.ok && pontiacBody.steps.find((step) => step.key === "acq.arv").done, "ARV link completes the step");

const photosEarly = await fetch(`${base}/api/deals/${createdBody.id}/tasks/${photos.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "no" }),
});
assert(photosEarly.status === 422, "photos No still needs Did you ask?");
const photosDone = await fetch(`${base}/api/deals/${createdBody.id}/tasks/${photos.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "no", asked: "yes" }),
});
const photosBody = await photosDone.json();
assert(photosDone.ok && photosBody.deal.steps.find((step) => step.key === "acq.photos").done, "photos clears after Did you ask");

const houseDone = await fetch(`${base}/api/deals/${createdBody.id}/tasks/${house.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "yes", datetime: "2026-12-20T15:30" }),
});
const houseBody = await houseDone.json();
assert(houseDone.ok && houseBody.deal.ready, "all three steps are ready for TC");
assert(!houseBody.deal.steps.some((step) => step.key?.startsWith("tc.")), "TC steps are not created");

const sent = await fetch(`${base}/api/deals/${createdBody.id}/sent`, { method: "POST" });
const sentBody = await sent.json();
assert(sent.ok && sentBody.sent && !sentBody.ready, "mark sent to TC stays in the app");

const share = await fetch(`${base}/api/task/${createdBody.repToken}`);
const shareBody = await share.json();
assert(share.ok && shareBody.address === "419 W Pontiac St" && shareBody.sent, "shareable rep link opens the checklist");

const drive = await fetch(`${base}/api/integrations/drive-sync`, { method: "POST" });
const driveBody = await drive.json();
assert(drive.ok && driveBody.blocked && /Nothing was sent/.test(driveBody.error), "drive sync stays off");
const sheet = await fetch(`${base}/api/integrations/sheet-write`, { method: "POST" });
const sheetBody = await sheet.json();
assert(sheet.ok && sheetBody.blocked && /Nothing was sent/.test(sheetBody.error), "sheet write stays off");

const linked = await fetch(`${base}/api/deals`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ street: "88 Link Ave", hbsName: "Andrew", purchasePrice: "61000", dateUc: "2026-12-18" }),
});
const linkedBody = await linked.json();
const badArv = await fetch(`${base}/api/deals/${linkedBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "javascript:alert(1)" }),
});
assert(badArv.status === 400, "javascript ARV links are rejected");
const arvLink = await fetch(`${base}/api/deals/${linkedBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ arvSheetUrl: "https://docs.google.com/spreadsheets/d/arv-sheet" }),
});
const arvLinkBody = await arvLink.json();
assert(arvLink.ok && arvLinkBody.arvSheetUrl.startsWith("https://docs.google.com/") && arvLinkBody.steps.find((step) => step.key === "acq.arv").done, "ARV link completes step 1");
const photosOnly = await fetch(`${base}/api/deals/${linkedBody.id}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ photosUrl: "https://drive.google.com/drive/folders/photos" }),
});
const photosOnlyBody = await photosOnly.json();
assert(photosOnly.ok && photosOnlyBody.photosUrl.startsWith("https://drive.google.com/") && !photosOnlyBody.steps.find((step) => step.key === "acq.photos").done, "photos link saves without completing the photos gate");
const photosStep = linkedBody.steps.find((step) => step.key === "acq.photos");
const houseStep = linkedBody.steps.find((step) => step.key === "acq.openhouse");
await fetch(`${base}/api/deals/${linkedBody.id}/tasks/${photosStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "no", asked: "yes" }),
});
const linkedReady = await fetch(`${base}/api/deals/${linkedBody.id}/tasks/${houseStep.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "yes", datetime: "2026-12-21T11:00" }),
});
const linkedReadyBody = await linkedReady.json();
assert(linkedReady.ok && linkedReadyBody.deal.ready && linkedReadyBody.deal.photosUrl, "ARV link and a blank-safe photos link unlock Push to TC");

const { run } = await import("./db.js");
const { retireRemovedReps } = await import("./logic.js");
await run("UPDATE deals SET hbs_name = 'Nadine', acquisitions_rep_email = 'nadine@selltoltd.com' WHERE id = ?", [main.id]);
await retireRemovedReps();
const reassigned = await fetch(`${base}/api/deals/${main.id}`).then((res) => res.json());
assert(reassigned.rep === "Andrew", "a retired rep is reassigned to Andrew");
await run("UPDATE deals SET hbs_name = 'AE & DA' WHERE id = ?", [main.id]);
await retireRemovedReps();
const unlisted = await fetch(`${base}/api/deals/${main.id}`).then((res) => res.json());
assert(unlisted.rep === "Andrew", "AE & DA is reassigned to Andrew");
const { many } = await import("./db.js");
const dakota = await many("SELECT role FROM users WHERE lower(email) = ?", ["dakota@selltoltd.com"]);
assert(dakota[0]?.role === "manager", "Dakota Bailey remains a manager");
const openDesk = await nativeFetch(`${base}/api/deals`);
assert(openDesk.status === 401, "a rep token is not a manager session");
const other = deals.find((deal) => deal.id !== keystone.id);
const scoped = await nativeFetch(`${base}/api/task/${keystone.repToken}`);
const scopedBody = await scoped.json();
assert(scoped.ok && scopedBody.id === keystone.id && scopedBody.address.includes("Keystone"), "a rep link opens only its deal");
assert(String(scopedBody.signedContract?.url || "").startsWith(`/api/task/${encodeURIComponent(keystone.repToken)}/files/`), "the rep contract link stays on that deal");
const keystoneFileId = String(keystone.signedContract.url).split("/").pop();
const crossed = await nativeFetch(`${base}/api/task/${other.repToken}/files/${keystoneFileId}`);
assert(crossed.status === 404, "a rep link cannot download another deal's contract");
const ownFile = await nativeFetch(`${base}${scopedBody.signedContract.url}`);
const ownBytes = Buffer.from(await ownFile.arrayBuffer());
assert(ownFile.ok && ownBytes.subarray(0, 4).toString() === "%PDF", "a rep can download that deal's contract");
const exportCsv = await nativeFetch(`${base}/api/export/inbox.csv`);
const zip = await nativeFetch(`${base}/api/deals/${other.id}/zip`);
const otherDeal = await nativeFetch(`${base}/api/deals/${other.id}`);
assert(exportCsv.status === 401 && zip.status === 401 && otherDeal.status === 401, "a rep link cannot export or open another deal");
const intakeClosed = await nativeFetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ property_address: "1 Secret St", acquisitions_rep: "Andrew", docusign_envelope_id: "INTAKE-CLOSED" }),
});
assert(intakeClosed.status === 401, "contract intake requires its own key");
const intakeHeaders = { "Content-Type": "application/json", "x-intake-key": process.env.INTAKE_API_KEY };
const firstMain = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({
    property_address: "123 main st",
    acquisitions_rep: "Andrew",
    seller_name: "test tester",
    docusign_envelope_id: "ENV-123-MAIN-A",
  }),
});
const firstMainBody = await firstMain.json();
const secondMain = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({
    property_address: "123 main st",
    acquisitions_rep: "Andrew",
    seller_name: "test tester",
    docusign_envelope_id: "ENV-123-MAIN-B",
  }),
});
const secondMainBody = await secondMain.json();
assert(firstMain.status === 201 && secondMain.status === 201 && firstMainBody.deal.id !== secondMainBody.deal.id, "a new envelope for the same address is created");
const repeatMain = await fetch(`${base}/api/intake/signed-contract`, {
  method: "POST",
  headers: intakeHeaders,
  body: JSON.stringify({
    property_address: "123 main st",
    acquisitions_rep: "Andrew",
    seller_name: "test tester",
    docusign_envelope_id: "ENV-123-MAIN-A",
  }),
});
const repeatMainBody = await repeatMain.json();
assert(repeatMain.status === 200 && repeatMainBody.deal.id === firstMainBody.deal.id && repeatMainBody.rep_link === firstMainBody.rep_link, "the same envelope stays one deal");

const page = await fetch(`${base}/task/${createdBody.repToken}`);
const pageText = await page.text();
assert(page.ok && pageText.includes("LTD Process") && !pageText.trim().startsWith("{"), "rep link page is the app shell");

server.close();
if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("all checks passed");
