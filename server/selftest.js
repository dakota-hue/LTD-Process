import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ltd-test-"));
process.env.LTD_PGLITE_DIR = dir;
process.env.PORT = "0";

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
assert(health.ok && health.externalWrites === false, "health and writes off");

const routed = createServer(handler);
await new Promise((resolve) => routed.listen(0, "127.0.0.1", resolve));
const routedBase = `http://127.0.0.1:${routed.address().port}`;
const viaRewrite = await fetch(`${routedBase}/api/index?__ltd_path=health`);
const viaText = await viaRewrite.text();
assert(viaRewrite.ok && viaText.startsWith("{") && !viaText.startsWith("<"), "rewritten /api/health is json");
routed.close();

const meRes = await fetch(`${base}/api/me`);
const meText = await meRes.text();
assert(meRes.headers.get("content-type")?.includes("application/json") && meText.startsWith("{"), "me is json");
const me = JSON.parse(meText);
assert(me.name === "Dev Viewer" && me.email === "dev@example.com" && me.role === "team", "signed-in viewer is the local desk user");
const spoofed = await fetch(`${base}/api/me`, {
  headers: { "x-grok-user-email": "dakota@selltoltd.com", "x-user-email": "attacker@example.com" },
}).then((res) => res.json());
assert(spoofed.email === "dev@example.com" && spoofed.role === "team", "email headers do not choose the caller");

const { deals } = await fetch(`${base}/api/deals`).then((res) => res.json());
assert(deals.length === 8, "eight demo deals");
const main = deals.find((deal) => deal.street === "1825 Main St");
const lewis = deals.find((deal) => deal.street === "610 E Lewis St");
const lavina = deals.find((deal) => deal.street === "1734 Lavina St");
const wayne = deals.find((deal) => deal.street === "110 W Wayne St");
assert(main.missingCount === 1 && main.missingSeverity === "red", "ACQ deal flags the ARV upload");
assert(lewis.stuck && lewis.appStage === "dispo", "dispo deal is stuck");
assert(lavina.overdueCount === 1, "contract expiration is overdue");
assert(wayne.percent === 100 && wayne.appStage === "closed", "sold deal is closed");

const mainFull = await fetch(`${base}/api/deals/${main.id}`).then((res) => res.json());
assert(mainFull.missing.length === 1 && /Upload the ARV sheet/.test(mainFull.missing[0].message), "ARV gate is only the file");
const arvTask = mainFull.tasks.find((task) => task.key === "acq.arv");
assert(arvTask && !arvTask.fields.some((field) => field.type === "checks" || field.key === "confirmed"), "ARV checklist is gone");
assert(/condition of the property/i.test(arvTask.instructions), "ARV helper mentions property condition");
const patched = await fetch(`${base}/api/deals/${main.id}`, {
  method: "PATCH",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ referralName: "Demo Referral" }),
});
const patchedBody = await patched.json();
assert(patched.ok && patchedBody.profile.referralName === "Demo Referral", "profile save");

const lewisFull = await fetch(`${base}/api/deals/${lewis.id}`).then((res) => res.json());
assert(lewisFull.tasks.find((task) => task.key === "dispo.marketing")?.ui === "locked", "marketing stays locked");
assert(lewisFull.files.some((file) => file.name.includes("PA.pdf")), "contract filed");
assert(lewisFull.drive.path.includes("Property Folder"), "drive path stored");
assert(lewisFull.profit === null, "open deal has no projected net");

const wayneFull = await fetch(`${base}/api/deals/${wayne.id}`).then((res) => res.json());
assert(wayneFull.profit === 20000, "projected net is sold − all-in − 3000");
assert(wayneFull.durations.leadToUc === 8 && wayneFull.durations.listedToSold === 16, "day counts");

const webster = deals.find((deal) => deal.street === "914 W Webster St");
const websterFull = await fetch(`${base}/api/deals/${webster.id}`).then((res) => res.json());
const websterPhotos = websterFull.tasks.find((task) => task.key === "acq.photos");
assert(websterPhotos?.assigneeName === "Dakota Bailey", "Dakota has the Webster photos task");
const mine = await fetch(`${base}/api/tasks/mine`).then((res) => res.json());
assert(Array.isArray(mine.mine) && mine.team.some((task) => task.street === "914 W Webster St"), "task list loads for the signed-in viewer");

const crescent = deals.find((deal) => deal.street === "2408 Crescent Ave");
const crescentFull = await fetch(`${base}/api/deals/${crescent.id}`).then((res) => res.json());
const openHouse = crescentFull.tasks.find((task) => task.key === "acq.openhouse");
const locked = await fetch(`${base}/api/deals/${main.id}/tasks/${crescentFull.tasks[0].id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ payload: "{}" }),
});
assert(locked.status === 404 || locked.status === 409, "cannot submit a task against the wrong deal");

const denied = await fetch(`${base}/api/deals/${crescent.id}/tasks/${openHouse.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "no" }),
});
const deniedBody = await denied.json();
assert(denied.status === 422 && deniedBody.ok === false, "open house No still needs Did you ask?");

const allowed = await fetch(`${base}/api/deals/${crescent.id}/tasks/${openHouse.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "no", asked: "yes" }),
});
const allowedBody = await allowed.json();
assert(allowed.ok && allowedBody.ok, "open house clears after Did you ask");
assert(allowedBody.deal.activity.some((item) => /submitted Open house/i.test(item.message)), "activity records the submit");

const pdf = buildPdf(["Signed purchase agreement", "419 W Pontiac St"]);
const form = new FormData();
form.set("street", "419 W Pontiac St");
form.set("zip", "46808");
form.set("hbsName", "Andrew");
form.set("dealType", "Cash");
form.set("exitStrategy", "Wholesale");
form.set("dateUc", "2026-12-17");
form.set("purchasePrice", "55000");
form.set("tcName", "Rocelie");
form.set("dispoCode", "KD");
form.set("file", new Blob([pdf], { type: "application/pdf" }), "PA.pdf");
const created = await fetch(`${base}/api/deals`, { method: "POST", body: form });
const createdBody = await created.json();
assert(created.status === 201, "intake creates a deal");
assert(createdBody.files.some((file) => file.name === "419 W Pontiac St PA.pdf"), "PA auto-named");
assert(createdBody.files.some((file) => file.drivePath.startsWith("Property Folders/")), "drive path mapping");
assert(createdBody.tasks.some((task) => task.key === "acq.arv" && task.ui === "missing"), "ARV is the first gate");
assert(!createdBody.tasks.some((task) => task.stage === "tc" && task.id), "TC steps are not active yet");

const arv = createdBody.tasks.find((task) => task.key === "acq.arv");
const upload = new FormData();
upload.set("payload", "{}");
upload.set("files", new Blob([pdf], { type: "application/pdf" }), "ARV.pdf");
const submitted = await fetch(`${base}/api/deals/${createdBody.id}/tasks/${arv.id}/submit`, { method: "POST", body: upload });
const submittedBody = await submitted.json();
assert(submitted.ok && submittedBody.filed[0].includes("419 W Pontiac St ARV"), "ARV upload is auto-named and filed");

const photosTask = submittedBody.deal.tasks.find((task) => task.key === "acq.photos");
const photosSubmit = await fetch(`${base}/api/deals/${createdBody.id}/tasks/${photosTask.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "yes", datetime: "2026-12-20T15:30" }),
});
const photosBody = await photosSubmit.json();
assert(photosSubmit.ok && photosBody.ok, "photos schedule clears with a date");
const house = photosBody.deal.tasks.find((task) => task.key === "acq.openhouse");
const houseSubmit = await fetch(`${base}/api/deals/${createdBody.id}/tasks/${house.id}/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ answer: "no", asked: "yes" }),
});
const houseBody = await houseSubmit.json();
assert(houseSubmit.ok && houseBody.deal.tasks.some((task) => task.key === "tc.seller_timeline"), "ACQ handoff creates TC steps");
assert(houseBody.deal.activity.some((item) => /moved from ACQ to TC/i.test(item.message)), "handoff is in the activity feed");
assert(houseBody.deal.files.some((file) => file.docType === "TC Handoff"), "handoff packet is filed");

const badExpense = await fetch(`${base}/api/deals/${createdBody.id}/expenses`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ label: "EMD", amount: 500 }),
});
assert(badExpense.status === 400, "expense sheet rejects earnest money");

const drive = await fetch(`${base}/api/integrations/drive-sync`, { method: "POST" });
const driveBody = await drive.json();
assert(drive.ok && driveBody.blocked && /Nothing was sent/.test(driveBody.error), "drive sync stays off");
const sheet = await fetch(`${base}/api/integrations/sheet-write`, { method: "POST" });
const sheetBody = await sheet.json();
assert(sheet.ok && sheetBody.blocked && /Nothing was sent/.test(sheetBody.error), "sheet write stays off");

const zip = await fetch(`${base}/api/deals/${createdBody.id}/zip`);
const bytes = Buffer.from(await zip.arrayBuffer());
assert(zip.ok && bytes[0] === 0x50 && bytes[1] === 0x4b, "zip download");

const portal = await fetch(`${base}/api/portal/${arv.token}`);
assert(portal.ok, "shareable task link opens");

server.close();
if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("all checks passed");
