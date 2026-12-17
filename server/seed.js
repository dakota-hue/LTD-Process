import { many, one, run } from "./db.js";
import { buildPdf } from "./pdf.js";
import {
  ensureTemplate,
  logActivity,
  materializeStage,
  recompute,
  saveBufferFile,
  setExternalWrites,
} from "./logic.js";

const USERS = [
  ["Dakota Bailey", "dakota@selltoltd.com", "manager", "Principal", "Dakota", "", ""],
  ["Andrew Eytcheson", "andrew@selltoltd.com", "acquisitions", "Home Buying Specialist", "Andrew", "", ""],
  ["Kane Dawson", "kane@selltoltd.com", "dispo", "Investment Property Strategist", "Kane", "", "KD"],
  ["Rocelie Cris Eclavea", "rocelie@selltoltd.com", "tc", "Client Success Manager", "", "Rocelie", ""],
  ["Jonny", "jonny@selltoltd.com", "team", "Acquisitions and TC", "Jonny", "Jonny", "JC"],
  ["Derek", "derek@selltoltd.com", "tc", "Client Success Manager", "", "Derek", ""],
  ["Zach", "zach@selltoltd.com", "team", "TC and Dispo", "", "Zach", "ZS"],
  ["Ryan", "ryan@selltoltd.com", "team", "TC and Dispo", "Ryan", "Ryan", "RW"],
  ["Devin", "devin@selltoltd.com", "acquisitions", "Home Buying Specialist", "Devin", "", ""],
  ["Nadine Nicole", "nadine@selltoltd.com", "acquisitions", "Home Buying Specialist", "Nadine", "", ""],
  ["Mike", "mike@selltoltd.com", "dispo", "Investment Property Strategist", "Mike", "", "MS"],
  ["Dominick", "dominick@selltoltd.com", "acquisitions", "Home Buying Specialist", "Dominick", "", ""],
  ["LTD", "ltd@selltoltd.com", "team", "House account", "LTD", "", "LTD"],
];

function pdf(title, lines) {
  return buildPdf(["LTD Step-by-Step Process", title, "", ...lines]);
}

export async function seed() {
  if (Number((await one("SELECT COUNT(*)::int AS n FROM deals", [])).n) > 0) return false;
  await ensureTemplate();
  await setExternalWrites(false);
  await run(`
    INSERT INTO settings (key, value) VALUES ('drive_parent_id', '1hlPEd0k5ZYbSzb0XFAwOufqLJ5JTKPkU')
    ON CONFLICT(key) DO NOTHING
  `, []);
  const insertUser = `
    INSERT INTO users (name, email, role, title, hbs_name, tc_name, dispo_code) VALUES (?, ?, ?, ?, ?, ?, ?)
  `;
  for (const user of USERS) await run(insertUser, [...user]);
  const idOf = async (email) => (await one("SELECT id FROM users WHERE email = ?", [email])).id;
  const dakota = await idOf("dakota@selltoltd.com");
  const andrew = await idOf("andrew@selltoltd.com");
  const kane = await idOf("kane@selltoltd.com");
  const rocelie = await idOf("rocelie@selltoltd.com");

  const deals = [
    {
      street: "1825 Main St", zip: "46802", sheet: "nc", section: "new_contracts", type: "Cash", exit: "Wholesale",
      lead: "2026-12-12", uc: "2026-12-15", exp: "2026-12-30", source: "FB", qualifier: "Seller wants a two-week close",
      hbs: "Andrew", acq: andrew, price: 72000, tc: "Rocelie", tcId: rocelie, dispo: "KD", dispoId: kane,
      opened: "acq", seller: "Ellen Pruitt", phone: "260-555-0148",
    },
    {
      street: "914 W Webster St", zip: "46802", sheet: "ps", section: "needs_photos", type: "Cash", exit: "Wholesale",
      lead: "2026-12-08", uc: "2026-12-11", exp: "2026-12-28", source: "PPC", qualifier: "Vacant, lockbox not set yet",
      hbs: "Dakota", acq: dakota, price: 64000, tc: "Rocelie", tcId: rocelie, dispo: "KD", dispoId: kane,
      opened: "acq", seller: "Carl Dempsey", phone: "260-555-0172",
    },
    {
      street: "2408 Crescent Ave", zip: "46805", sheet: "ps", section: "photos_scheduled", type: "Cash", exit: "Wholetail",
      lead: "2026-12-04", uc: "2026-12-09", exp: "2026-12-29", source: "TV", qualifier: "Occupied, open house needs a yes",
      hbs: "Andrew", acq: andrew, price: 89500, tc: "Zach", tcId: await idOf("zach@selltoltd.com"), dispo: "ZS", dispoId: await idOf("zach@selltoltd.com"),
      opened: "acq", seller: "Naomi Briggs", phone: "260-555-0194",
    },
    {
      street: "1734 Lavina St", zip: "46803", sheet: "cc", section: "waiting_seller", type: "Cash", exit: "Flip",
      lead: "2026-11-18", uc: "2026-11-22", exp: "2026-12-10", source: "RF", qualifier: "Title is quiet. EMD not verified.",
      hbs: "Andrew", acq: andrew, price: 110000, tc: "Rocelie", tcId: rocelie, dispo: "KD", dispoId: kane,
      opened: "acq,tc", seller: "Peter Lang", phone: "260-555-0119",
    },
    {
      street: "610 E Lewis St", zip: "46802", sheet: "ur", section: "in_dispo", type: "Cash", exit: "Wholesale",
      lead: "2026-11-20", uc: "2026-11-26", exp: "2027-01-06", source: "FSBO", qualifier: "No access and no photos",
      hbs: "Nadine", acq: await idOf("nadine@selltoltd.com"), price: 78000, tc: "Derek", tcId: await idOf("derek@selltoltd.com"), dispo: "KD", dispoId: kane,
      opened: "acq,tc,dispo", seller: "Sandra Cho", phone: "260-555-0160",
    },
    {
      street: "3311 S Harrison St", zip: "46807", sheet: "om", section: "on_market", type: "Cash", exit: "Wholetail",
      lead: "2026-11-02", uc: "2026-11-08", exp: "2027-01-15", source: "CL", qualifier: "Lockbox on the side door",
      hbs: "Kane", acq: kane, price: 101000, tc: "Rocelie", tcId: rocelie, dispo: "KD", dispoId: kane,
      opened: "acq,tc,dispo", seller: "Luis Ortega", phone: "260-555-0133",
      listPrice: 159900, dateListed: "2026-12-08", dateAccess: "2026-12-07", offers: 4, high: 152000, walks: 6,
      feedback: "HOT", saleExp: "2027-01-15",
    },
    {
      street: "820 E Berry St", zip: "46802", sheet: "ss", section: "scheduled_close", type: "Financing", exit: "Wholesale",
      lead: "2026-10-20", uc: "2026-10-28", exp: "2026-12-22", source: "JV", qualifier: "Buyer closing is on the calendar",
      hbs: "Devin", acq: await idOf("devin@selltoltd.com"), price: 98000, tc: "Ryan", tcId: await idOf("ryan@selltoltd.com"), dispo: "RW", dispoId: await idOf("ryan@selltoltd.com"),
      opened: "acq,tc,dispo", seller: "Helen Mack", phone: "260-555-0188",
      closingSet: "2026-12-22", dateListed: "2026-12-02",
    },
    {
      street: "110 W Wayne St", zip: "46802", sheet: "h", section: "sold", type: "Cash", exit: "Flip",
      lead: "2026-09-28", uc: "2026-10-06", exp: "2026-11-20", source: "BB", qualifier: "Bought and resold",
      hbs: "Dakota", acq: dakota, price: 76000, tc: "Rocelie", tcId: rocelie, dispo: "KD", dispoId: kane,
      opened: "acq,tc,dispo", seller: "Robert Pike", phone: "260-555-0104",
      sold: 141000, allIn: 118000, bought: "2026-11-02", listed: "2026-11-08", dateSold: "2026-11-24",
      listPrice: 139000, payoff: 42000, cash: 18500,
    },
  ];

  const insert = `
    INSERT INTO deals (
      street, city, state, county, zip, norm_key, sheet_stage, section, section_mode, deal_type, exit_strategy,
      lead_created, date_uc, contract_exp, lead_source, lead_qualifier, hbs_name, acq_user_id, purchase_price,
      tc_name, tc_user_id, dispo_code, dispo_user_id, list_price, date_listed, date_of_access, offers_count,
      highest_offer, walkthroughs, buyer_feedback, sale_contract_exp, date_buy_closing_set, date_bought, date_sold,
      sold_price, all_in_cost, payoff, cash_at_closing, opened_stages, marketing_notified, referral_name,
      created_at, updated_at
    ) VALUES (
      @street, 'Fort Wayne', 'IN', 'Allen', @zip, @norm, @sheet, @section, 'manual', @type, @exit,
      @lead, @uc, @exp, @source, @qualifier, @hbs, @acq, @price,
      @tc, @tcId, @dispo, @dispoId, @listPrice, @dateListed, @dateAccess, @offers,
      @high, @walks, @feedback, @saleExp, @closingSet, @bought, @dateSold,
      @sold, @allIn, @payoff, @cash, @opened, @notified, @referral,
      @at, @at
    )
  `;

  for (const deal of deals) {
    await run(insert, {
      street: deal.street,
      zip: deal.zip,
      norm: `${deal.street.toLowerCase().replace(/[^a-z0-9]/g, "")}|${deal.zip}`,
      sheet: deal.sheet,
      section: deal.section,
      type: deal.type,
      exit: deal.exit,
      lead: deal.lead,
      uc: deal.uc,
      exp: deal.exp,
      source: deal.source,
      qualifier: deal.qualifier,
      hbs: deal.hbs,
      acq: deal.acq,
      price: deal.price,
      tc: deal.tc,
      tcId: deal.tcId,
      dispo: deal.dispo,
      dispoId: deal.dispoId,
      listPrice: deal.listPrice || null,
      dateListed: deal.dateListed || deal.listed || null,
      dateAccess: deal.dateAccess || null,
      offers: deal.offers || null,
      high: deal.high || null,
      walks: deal.walks || null,
      feedback: deal.feedback || "",
      saleExp: deal.saleExp || null,
      closingSet: deal.closingSet || null,
      bought: deal.bought || null,
      dateSold: deal.dateSold || null,
      sold: deal.sold || null,
      allIn: deal.allIn || null,
      payoff: deal.payoff || null,
      cash: deal.cash || null,
      opened: deal.opened,
      notified: deal.section === "on_market" || deal.section === "scheduled_close" || deal.section === "sold" ? 1 : 0,
      referral: "",
      at: `${deal.uc}T15:00:00.000Z`,
    });
  }

  const dealId = async (street) => await one("SELECT * FROM deals WHERE street = ?", [street]);

  for (const spec of deals) {
    const deal = await dealId(spec.street);
    for (const stage of spec.opened.split(",")) await materializeStage(deal, stage);
    const actor = { id: spec.acq, name: spec.hbs };
    const pa = pdf(`${spec.street} PA`, [spec.street, "Signed purchase agreement", `Date UC ${spec.uc}`, "Fictional demo file"]);
    await saveBufferFile({ deal, actor, buffer: pa, originalName: "PA.pdf", docType: "PA", category: "contract" });
    for (const [docType, category] of [
      ["Property Profile", "acquisitions"],
      ["Closing Checklist", "closing"],
      ["Utility Sheet", "utilities"],
      ["Expense Sheet", "expenses"],
      ["ARV", "acquisitions"],
    ]) {
      await saveBufferFile({
        deal,
        actor,
        buffer: pdf(`${spec.street} ${docType}`, [spec.street, docType, "Deal file sheet"]),
        originalName: `${docType}.pdf`,
        docType,
        category,
        placeholder: docType === "ARV",
      });
    }
    await run("INSERT INTO utilities (deal_id, kind, company, call_date, meters, account_no, turn_on, turn_off) VALUES (?, ?, '', '', '', '', '', '')", [deal.id, "water"]);
    await run("INSERT INTO utilities (deal_id, kind, company, call_date, meters, account_no, turn_on, turn_off) VALUES (?, ?, '', '', '', '', '', '')", [deal.id, "electric"]);
    await run("INSERT INTO utilities (deal_id, kind, company, call_date, meters, account_no, turn_on, turn_off) VALUES (?, ?, '', '', '', '', '', '')", [deal.id, "gas"]);
    await run("INSERT INTO contacts (deal_id, role, name, phone, email, note) VALUES (?, 'Seller', ?, ?, '', 'Fictional demo contact')", [deal.id, spec.seller, spec.phone]);
    await logActivity(deal.id, spec.acq, "intake", `${spec.hbs} opened ${spec.street} from the contract-signed intake.`, `${spec.uc}T15:10:00.000Z`);
  }

  const yes = {
    answer: "yes",
    date: "2026-12-01",
    datetime: "2026-12-19T10:00",
    amount: 1500,
    details: "Confirmed on the file",
    notes: "No extension needed",
    method: "Lockbox",
  };

  async function completeWhere(street, predicate, gate = yes) {
    const deal = await dealId(street);
    const tasks = await many("SELECT * FROM tasks WHERE deal_id = ?", [deal.id]);
    for (const task of tasks) {
      if (!predicate(task)) continue;
      await run("UPDATE tasks SET status = 'complete', gate_json = ?, completed_by = ?, completed_at = ? WHERE id = ?", [JSON.stringify(gate), deal.acq_user_id, "2026-12-16T18:00:00.000Z", task.id]);
    }
  }

  async function addReal(street, docType, category, lines) {
    const deal = await dealId(street);
    await saveBufferFile({
      deal,
      actor: { id: deal.acq_user_id },
      buffer: pdf(`${street} ${docType}`, lines),
      originalName: `${docType}.pdf`,
      docType,
      category,
    });
  }

  for (const street of ["914 W Webster St", "2408 Crescent Ave", "1734 Lavina St", "610 E Lewis St", "3311 S Harrison St", "820 E Berry St", "110 W Wayne St"]) {
    await addReal(street, "ARV", "acquisitions", [street, "ARV workbook", "Property condition is filled out on the sheet"]);
    await completeWhere(street, (task) => task.template_key === "acq.arv");
  }

  await completeWhere("2408 Crescent Ave", (task) => task.template_key === "acq.photos", { ...yes, answer: "yes", datetime: "2026-12-19T10:00" });
  for (const street of ["1734 Lavina St", "610 E Lewis St", "3311 S Harrison St", "820 E Berry St", "110 W Wayne St"]) {
    await completeWhere(street, (task) => task.template_key === "acq.photos", { answer: "yes", datetime: "2026-12-12T13:00" });
    await completeWhere(street, (task) => task.template_key === "acq.openhouse", { answer: "no", asked: "yes" });
  }
  for (const street of ["3311 S Harrison St", "820 E Berry St", "110 W Wayne St"]) {
    await addReal(street, "Photos", "acquisitions", [street, "Photo set received"]);
  }

  await completeWhere("1734 Lavina St", (task) => task.required && !task.optional && task.sort < 310);
  await addReal("1734 Lavina St", "TC Handoff", "acquisitions", ["Handoff packet", "ARV, photos, and open house are on the file"]);
  await logActivity((await dealId("1734 Lavina St")).id, andrew, "handoff", "1734 Lavina St moved from ACQ to TC. The handoff packet is in the deal file.", "2026-11-23T16:00:00.000Z");

  for (const street of ["610 E Lewis St", "3311 S Harrison St", "820 E Berry St", "110 W Wayne St"]) {
    await completeWhere(street, (task) => task.stage === "tc" && task.required && !task.optional && task.sort <= 420 && task.branch !== "financing");
    await logActivity((await dealId(street)).id, rocelie, "handoff", `${street} is in Dispo. Access and photos are the next gates.`, "2026-12-05T16:00:00.000Z");
  }

  await completeWhere("3311 S Harrison St", (task) => task.template_key === "dispo.access", { method: "Lockbox", details: "Code 4451, side door" });
  await completeWhere("3311 S Harrison St", (task) => task.template_key === "dispo.photos", { answer: "yes", auto: true });
  await completeWhere("3311 S Harrison St", (task) => task.template_key === "dispo.marketing", { answer: "yes", date: "2026-12-08" });
  await run("UPDATE deals SET access_details = ? WHERE street = ?", ["Lockbox — Code 4451, side door", "3311 S Harrison St"]);

  await completeWhere("820 E Berry St", (task) => task.template_key === "dispo.access", { method: "Key", details: "Key with Ryan" });
  await completeWhere("820 E Berry St", (task) => task.template_key === "dispo.photos", { answer: "yes", auto: true });
  await completeWhere("820 E Berry St", (task) => task.template_key === "dispo.marketing", { answer: "yes", date: "2026-12-02" });
  await completeWhere("820 E Berry St", (task) => task.required && !task.optional && task.sort < 800);
  await completeWhere("820 E Berry St", (task) => task.template_key === "tc.appraisal", { answer: "yes", date: "2026-12-04" });
  await addReal("820 E Berry St", "EMD Receipt", "title", ["Earnest money receipt", "$1,500"]);
  await addReal("820 E Berry St", "Settlement Statement", "closing", ["Approved settlement statement"]);

  await completeWhere("110 W Wayne St", (task) => task.required && !task.optional);
  await completeWhere("110 W Wayne St", (task) => task.template_key === "dispo.access", { method: "Unlocked", details: "Vacant, rear door" });
  await completeWhere("110 W Wayne St", (task) => task.template_key === "dispo.photos", { answer: "yes", auto: true });
  await completeWhere("110 W Wayne St", (task) => task.template_key === "dispo.marketing", { answer: "yes", date: "2026-11-08" });
  await run("UPDATE utilities SET company = ?, call_date = ?, meters = ?, account_no = ?, turn_on = ?, turn_off = ? WHERE deal_id = ? AND kind = ?", ["City Utilities", "2026-11-02", "1", "44821", "2026-11-02", "2026-11-26", (await dealId("110 W Wayne St")).id, "water"]);
  await run("UPDATE utilities SET company = ?, turn_on = ?, turn_off = ?, meters = ?, account_no = ? WHERE deal_id = ? AND kind = ?", ["AEP", "2026-11-02", "2026-11-26", "1", "190334", (await dealId("110 W Wayne St")).id, "electric"]);
  await run("UPDATE utilities SET company = ?, turn_on = ?, turn_off = ?, meters = ?, account_no = ? WHERE deal_id = ? AND kind = ?", ["NIPSCO", "2026-11-02", "2026-11-26", "1", "77210", (await dealId("110 W Wayne St")).id, "gas"]);

  await run("INSERT INTO expenses (deal_id, label, amount_cents, incurred_on, note) VALUES (?, 'Rehab labor', 2200000, '2026-11-12', '')", [(await dealId("110 W Wayne St")).id]);
  await run("INSERT INTO expenses (deal_id, label, amount_cents, incurred_on, note) VALUES (?, 'Insurance', 140000, '2026-11-02', '')", [(await dealId("110 W Wayne St")).id]);
  await run("INSERT INTO expenses (deal_id, label, amount_cents, incurred_on, note) VALUES (?, 'Vendor refund', -35000, '2026-11-18', 'Refund entered as a negative')", [(await dealId("110 W Wayne St")).id]);
  await run("INSERT INTO expenses (deal_id, label, amount_cents, incurred_on, note) VALUES (?, 'Marketing photos', 45000, '2026-12-08', '')", [(await dealId("3311 S Harrison St")).id]);

  await run("INSERT INTO contacts (deal_id, role, name, phone, email, note) VALUES (?, 'Buyer', 'Greenline Homes LLC', '260-555-0199', '', 'Fictional buyer')", [(await dealId("3311 S Harrison St")).id]);
  await run("INSERT INTO contacts (deal_id, role, name, phone, email, note) VALUES (?, 'Buyer', 'Alicia Voss', '260-555-0127', '', 'Fictional buyer')", [(await dealId("820 E Berry St")).id]);
  await run("INSERT INTO contacts (deal_id, role, name, phone, email, note) VALUES (?, 'Title', 'Summit Title', '260-555-0155', '', 'Fictional title company')", [(await dealId("1734 Lavina St")).id]);

  await run("INSERT INTO notifications (user_id, deal_id, title, body, created_at) VALUES (?, ?, ?, ?, ?)", [dakota, (await dealId("914 W Webster St")).id, "914 W Webster St needs a photo answer", "You are the Home Buying Specialist. Photos scheduled? is ready. This stays in the app.", "2026-12-17T14:00:00.000Z"]);
  await run("INSERT INTO notifications (user_id, deal_id, title, body, created_at) VALUES (?, ?, ?, ?, ?)", [kane, (await dealId("610 E Lewis St")).id, "610 E Lewis St is stuck", "Access or photos are missing, so it cannot go to marketing. In-app only.", "2026-12-17T14:05:00.000Z"]);
  await run("INSERT INTO notifications (user_id, deal_id, title, body, created_at) VALUES (?, ?, ?, ?, ?)", [rocelie, (await dealId("1734 Lavina St")).id, "1734 Lavina St is waiting on earnest money", "Title has the contract. Earnest money still needs to be sent and verified.", "2026-12-16T19:00:00.000Z"]);
  await run("INSERT INTO notifications (user_id, deal_id, title, body, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?)", [kane, (await dealId("3311 S Harrison St")).id, "3311 S Harrison St was marked ready to market", "Access and photos were both confirmed. Recorded in the app.", "2026-12-08T15:00:00.000Z", "2026-12-08T16:00:00.000Z"]);

  for (const spec of deals) await recompute((await dealId(spec.street)).id, { id: dakota, name: "Dakota Bailey" });
  return true;
}
