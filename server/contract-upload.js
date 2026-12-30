import crypto from "node:crypto";
import { asBuffer, one, run } from "./db.js";
import { httpError, importManualContract, listReps, actorRepName, todayISO } from "./logic.js";
import { extractContractFields, prepareContractUpload } from "./contract-extract.js";

const DRAFT_TTL_MS = 2 * 60 * 60 * 1000;

function defaultRep(actor, parsedSigner, roster) {
  const actorRep = actorRepName(actor);
  const onRoster = roster.find((name) => name.toLowerCase() === String(actorRep || "").toLowerCase());
  if (actor?.role !== "manager") return onRoster || actorRep || "";
  if (onRoster) return onRoster;
  const parsed = roster.find((name) => name.toLowerCase() === String(parsedSigner || "").toLowerCase());
  return parsed || "";
}

async function purgeDrafts() {
  const cutoff = new Date(Date.now() - DRAFT_TTL_MS).toISOString();
  await run("DELETE FROM contract_drafts WHERE created_at < ?", [cutoff]);
}

export async function extractUploadedContract(files, actor) {
  await purgeDrafts();
  const prepared = await prepareContractUpload(files);
  const roster = await listReps();
  const extracted = await extractContractFields(prepared.pdf, roster);
  const draftId = crypto.randomUUID();
  await run(
    "INSERT INTO contract_drafts (id, actor_id, pdf, filename, source_kind, extracted_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [
      draftId,
      actor.id,
      prepared.pdf,
      prepared.originalName || "Signed Contract.pdf",
      prepared.sourceKind,
      JSON.stringify(extracted.fields),
      new Date().toISOString(),
    ],
  );
  const acquisitionsRep = defaultRep(actor, extracted.parsedSigner, roster);
  return {
    draftId,
    sourceKind: prepared.sourceKind,
    method: extracted.method,
    incomplete: extracted.incomplete,
    warning: extracted.warning,
    missing: extracted.missing,
    fields: {
      ...extracted.fields,
      acquisitionsRep,
      signedDate: extracted.fields.signedDate || todayISO(),
    },
    reps: actor?.role === "manager" ? roster : roster.filter((name) => name.toLowerCase() === String(acquisitionsRep || "").toLowerCase()),
    canAssignRep: actor?.role === "manager",
  };
}

export async function saveUploadedContract(actor, body) {
  const draftId = String(body?.draftId || "").trim();
  if (!draftId) throw httpError(400, "Upload the Purchase Agreement again.");
  const draft = await one("SELECT id, actor_id, pdf, filename, source_kind, created_at FROM contract_drafts WHERE id = ?", [draftId]);
  if (!draft?.pdf) throw httpError(404, "That contract upload expired. Upload the file again.");
  if (Number(draft.actor_id) !== Number(actor.id)) throw httpError(403, "That contract upload belongs to another account.");
  const createdAt = Date.parse(draft.created_at);
  if (Number.isFinite(createdAt) && Date.now() - createdAt > DRAFT_TTL_MS) {
    await run("DELETE FROM contract_drafts WHERE id = ?", [draftId]);
    throw httpError(404, "That contract upload expired. Upload the file again.");
  }
  const pdf = asBuffer(draft.pdf);
  if (!pdf.length || pdf.subarray(0, 4).toString() !== "%PDF") {
    throw httpError(400, "The uploaded contract could not be stored as a PDF.");
  }
  const address = String(body.propertyAddress || body.property_address || "").trim();
  const result = await importManualContract({
    propertyAddress: address,
    acquisitionsRep: body.acquisitionsRep || body.acquisitions_rep,
    sellerName: body.sellerName || body.seller_name,
    sellerEmail: body.sellerEmail || body.seller_email,
    purchasePrice: body.purchasePrice || body.purchase_price,
    earnestMoney: body.earnestMoney || body.earnest_money,
    closingTimeline: body.closingTimeline || body.closing_timeline,
    dueDiligencePeriod: body.dueDiligence || body.due_diligence_period,
    signedDate: body.signedDate || body.signed_date,
    contractType: body.contractType || body.contract_type,
    photosLink: body.photosLink || body.photos_link,
  }, {
    buffer: pdf,
    filename: `${address} Signed Contract.pdf`,
  }, actor);
  await run("DELETE FROM contract_drafts WHERE id = ?", [draftId]);
  return result;
}
