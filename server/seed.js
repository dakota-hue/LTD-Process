import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { many, run } from "./db.js";
import { buildPdf } from "./pdf.js";
import { createDeal, ensureTemplate, importSignedContract, submitTask } from "./logic.js";

const USERS = [
  ["Dakota Bailey", "dakota@selltoltd.com", "manager", "Principal", "Dakota", "", ""],
  ["Andrew Eytcheson", "andrew@selltoltd.com", "acquisitions", "Home Buying Specialist", "Andrew", "", ""],
  ["Nadine Nicole", "nadine@selltoltd.com", "acquisitions", "Home Buying Specialist", "Nadine", "", ""],
  ["Devin", "devin@selltoltd.com", "acquisitions", "Home Buying Specialist", "Devin", "", ""],
  ["Dominick", "dominick@selltoltd.com", "acquisitions", "Home Buying Specialist", "Dominick", "", ""],
];

const LEGACY = new Set([
  "1734 Lavina St", "3311 S Harrison St", "820 E Berry St", "110 W Wayne St",
]);

export async function seed() {
  await ensureTemplate();
  const existing = await many("SELECT street FROM deals");
  const onlyDemo = existing.length > 0 && existing.every((row) => LEGACY.has(row.street) || ["1825 Main St", "914 W Webster St", "2408 Crescent Ave", "610 E Lewis St"].includes(row.street));
  if (existing.some((row) => LEGACY.has(row.street)) && onlyDemo) {
    for (const table of ["notifications", "activity", "expenses", "utilities", "contacts", "files", "tasks", "deals"]) {
      await run(`DELETE FROM ${table}`);
    }
  }
  const dealCount = Number((await many("SELECT COUNT(*)::int AS n FROM deals"))[0].n);

  for (const user of USERS) {
    const found = await many("SELECT id FROM users WHERE email = ?", [user[1]]);
    if (!found.length) {
      await run(
        "INSERT INTO users (name, email, role, title, hbs_name, tc_name, dispo_code) VALUES (?, ?, ?, ?, ?, ?, ?)",
        user,
      );
    }
  }
  const actorFor = async (name) => {
    const row = (await many("SELECT id, name FROM users WHERE hbs_name = ?", [name]))[0];
    return { id: row.id, name: row.name };
  };

  if (dealCount > 0) {
    await importKeystone();
    return false;
  }

  const samples = [
    { street: "1825 Main St", hbsName: "Andrew", purchasePrice: 72000, dateUc: "2026-12-15" },
    { street: "914 W Webster St", hbsName: "Dakota", purchasePrice: 64000, dateUc: "2026-12-11", arv: true },
    { street: "2408 Crescent Ave", hbsName: "Nadine", purchasePrice: 89500, dateUc: "2026-12-09", arv: true, photos: { answer: "yes", datetime: "2026-12-19T10:00" }, house: { answer: "no", asked: "yes" } },
    { street: "610 E Lewis St", hbsName: "Devin", purchasePrice: 78000, dateUc: "2026-12-08", arv: true, photos: { answer: "no", asked: "yes" } },
  ];

  for (const sample of samples) {
    const actor = await actorFor(sample.hbsName);
    const deal = await createDeal(sample, null, actor);
    const step = (key) => deal.steps.find((item) => item.key === key);
    if (sample.arv) {
      const pdf = buildPdf(["ARV sheet", sample.street, "Property condition is filled out on the sheet"]);
      await submitTask(deal.id, step("acq.arv").id, actor, {}, [{ buffer: pdf, originalname: "ARV.pdf", mimetype: "application/pdf" }]);
    }
    if (sample.photos) await submitTask(deal.id, step("acq.photos").id, actor, sample.photos, []);
    if (sample.house) await submitTask(deal.id, step("acq.openhouse").id, actor, sample.house, []);
  }

  await importKeystone();
  return true;
}

async function importKeystone() {
  const keystonePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "samples", "keystone.pdf");
  if (!fs.existsSync(keystonePath)) return false;
  try {
    await importSignedContract({
      property_address: "10087 S 200 W Keystone, IN 46759",
      contract_type: "Real Property Purchase Agreement",
      acquisitions_rep: "Dakota",
      acquisitions_rep_email: "dakota@selltoltd.com",
      rep_source: "AutoDoc",
      seller_name: "Mark Thornburgh",
      buyer_entity: "LTD PG Management and/or assigns",
      purchase_price: 8000,
      earnest_money: 100,
      closing_timeline: "30 days",
      due_diligence_period: "14 calendar days",
      offer_valid_until: "2026-10-26",
      signed_date: "2026-10-26",
      docusign_envelope_id: "02AE7E60-06B3-884D-83F2-CF612F2DFACC",
      signed_contract_filename: "10087 S 200 W Keystone Signed Contract.pdf",
    }, { buffer: fs.readFileSync(keystonePath), filename: "10087 S 200 W Keystone Signed Contract.pdf" });
    return true;
  } catch (error) {
    console.error("Keystone sample was skipped", error);
    return false;
  }
}
