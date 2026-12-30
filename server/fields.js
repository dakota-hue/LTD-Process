export const SECTIONS = [
  ["new_contracts", "New Contracts"],
  ["needs_photos", "Needs photos"],
  ["photos_scheduled", "Photos Scheduled"],
  ["in_dispo", "In Dispo Process"],
  ["waiting_seller", "Waiting on seller (all docs good)"],
  ["seller_issues", "Seller Issues (Active lawsuits)"],
  ["seller_ghosting", "Seller Ghosting"],
  ["needs_renegotiated", "Needs renegotiated"],
  ["needs_scheduled", "Needs Scheduled"],
  ["project_mgmt", "In Project Management"],
  ["on_market", "On Market"],
  ["scheduled_close", "Scheduled to close"],
  ["plots", "PLOTS"],
  ["sold", "Sold"],
  ["releases", "Releases"],
  ["fror", "FROR"],
];

// Sent to TC Docs categories, in New LTD Master Deal Sheet order.
export const TC_ACTIVE_CATEGORIES = [
  { name: "New Contracts", accent: "#cfe2f3" },
  { name: "Needs photos", accent: "#a4c2f4" },
  { name: "Photos Scheduled", accent: "#22c55e" },
  { name: "In Dispo Process", accent: "#6fa8dc" },
  { name: "Waiting on seller (all docs good)", accent: "#ff9900" },
  { name: "Seller Issues (Active lawsuits)", accent: "#e06666" },
  { name: "Seller Ghosting", accent: "#ff9900" },
  { name: "Needs renegotiated", accent: "#6fa8dc" },
  { name: "Needs Scheduled", accent: "#006fcf" },
  { name: "In Project Management", accent: "#06b6d4" },
  { name: "On Market", accent: "#06b6d4" },
  { name: "Scheduled to close", accent: "#19a86a" },
  { name: "PLOTS", accent: "#3c78d8" },
];

export const TC_CLOSED_CATEGORIES = [
  { name: "SOLD", accent: "#f5cba7" },
  { name: "Affidavit record only", accent: "#ef4444" },
  { name: "RELEASES", accent: "#ef4444" },
  { name: "FROR", accent: "#eab308" },
];

export const TC_CATEGORIES = [...TC_ACTIVE_CATEGORIES, ...TC_CLOSED_CATEGORIES];
export const TC_CATEGORY_NAMES = TC_CATEGORIES.map((item) => item.name);

export function isTcCategory(value) {
  return TC_CATEGORY_NAMES.includes(String(value || "").trim());
}

export const LEAD_SOURCES = [
  "AM", "BS", "CL", "DIS", "DM", "FB", "GV", "JV", "PL", "PPC", "RC", "RF", "RIR",
  "TV", "TX", "WI", "WS", "FSBO", "LTD", "CG", "BB", "RAD", "MISC", "CC",
];

export const HBS = [
  "Andrew", "LTD", "Kane", "Jonny", "Mike", "Dominick", "Dakota", "Rocelie", "Daphne",
];

// Labels taken off the acquisitions dropdown.
export const UNLISTED_REPS = ["AE & DA", "AE", "DA"];

export const RETIRED_REPS = [
  { name: "Nadine", email: "nadine@selltoltd.com" },
  { name: "Devin", email: "devin@selltoltd.com" },
  { name: "Ryan", email: "ryan@selltoltd.com" },
];

export const TC_NAMES = ["Derek", "Zach", "Jonny", "Ryan", "Rocelie"];

export const DISPO_CODES = ["KD", "JC", "LTD", "ZS", "RW", "MS"];

export const EXIT_STRATEGIES = [
  "Rental", "Flip", "Wholesale", "Wholetail", "Novation", "TBD", "Mutual Release", "FROR", "JV",
];

export const BUYER_FEEDBACK = [
  "HOT", "LTD To Reassess", "TBD", "Price", "Location", "LTD bought", "New", "Condition",
  "Assigned / Sold", "Release", "Seller issues", "Novation", "On Market",
];

export const MR_STATUSES = [
  "MR Sent to Seller", "MR Signed", "Released (Sent to title)", "Needs Sent", "Deal Dropped",
  "MR Sent to JV", "Sent to TC", "Attorney Dismissed", "Release (Invalid PA)", "Move back to leads",
  "Informed Title",
];

export const MR_REASONS = [
  "Seller – Title",
  "Seller – Owed Too Much",
  "Seller – Condition Inaccurate",
  "Seller – Changed their mind",
  "LTD – Locked up High",
  "LTD – Could not sell",
  "LTD – Wrong Expectations Set",
  "No right to sell",
];

export const FROR_STATUSES = [
  "FROR Agreed To", "Signing Scheduled", "Signed – NEEDS RECORDED", "FROR Sent for recording",
  "RECORDED FROR", "Working as Lead", "RELEASED",
];

export const SHEET_STAGE_CODES = ["nc", "cc", "ps", "dnc", "le", "s", "ur", "om", "h", "ss"];

export const ACCESS_METHODS = ["Lockbox", "Key", "Unlocked", "Tenant occupied"];

export const CATEGORIES = [
  ["acquisitions", "Acquisitions"],
  ["contract", "Contract"],
  ["title", "Title"],
  ["utilities", "Utilities"],
  ["expenses", "Expenses"],
  ["closing", "Closing"],
  ["dispo", "Dispo/Marketing"],
];

export const HBS_EMAIL = {
  Andrew: "andrew@selltoltd.com",
  LTD: "ltd@selltoltd.com",
  Kane: "kane@selltoltd.com",
  Jonny: "jonny@selltoltd.com",
  Mike: "mike@selltoltd.com",
  Dominick: "dominick@selltoltd.com",
  Dakota: "dakota@selltoltd.com",
  Rocelie: "rocelie@selltoltd.com",
  Daphne: "daphne@selltoltd.com",
};

export const DESK_MANAGER_EMAILS = ["kane@selltoltd.com", "rocelie@selltoltd.com"];

export function isDeskManagerEmail(email) {
  return DESK_MANAGER_EMAILS.includes(String(email || "").trim().toLowerCase());
}

export function isSellToLtdEmail(email) {
  const clean = String(email || "").trim().toLowerCase();
  const at = clean.lastIndexOf("@");
  if (at <= 0 || at !== clean.indexOf("@") || at === clean.length - 1) return false;
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  if (!local || /\s/.test(local) || local.includes("@")) return false;
  return domain === "selltoltd.com";
}

export const TC_EMAIL = {
  Derek: "derek@selltoltd.com",
  Zach: "zach@selltoltd.com",
  Jonny: "jonny@selltoltd.com",
  Ryan: "ryan@selltoltd.com",
  Rocelie: "rocelie@selltoltd.com",
};

export const DISPO_EMAIL = {
  KD: "kane@selltoltd.com",
  JC: "jonny@selltoltd.com",
  LTD: "ltd@selltoltd.com",
  ZS: "zach@selltoltd.com",
  RW: "ryan@selltoltd.com",
  MS: "mike@selltoltd.com",
};

export const DISPO_LABEL = {
  KD: "Kane Dawson",
  JC: "Jonny",
  LTD: "LTD",
  ZS: "Zach",
  RW: "Ryan",
  MS: "Mike",
};

export const PURCHASE_EXITS = new Set(["Flip", "Rental", "Wholetail", "JV"]);
export const SALE_EXITS = new Set(["Wholesale", "Wholetail", "Flip", "Novation"]);

export const PROFILE_FIELDS = [
  { key: "street", label: "Address", group: "Property", type: "text" },
  { key: "city", label: "City", group: "Property", type: "text" },
  { key: "state", label: "State", group: "Property", type: "text" },
  { key: "county", label: "County", group: "Property", type: "text" },
  { key: "zip", label: "Zip", group: "Property", type: "text" },
  { key: "sheetStage", label: "Sheet stage code", group: "Property", type: "select", options: SHEET_STAGE_CODES },
  { key: "section", label: "Pipeline section", group: "Property", type: "select", options: SECTIONS.map(([id, label]) => ({ id, label })) },
  { key: "dealType", label: "Deal type", group: "Property", type: "select", options: ["Cash", "Financing"] },
  { key: "exitStrategy", label: "Exit strategy / how sold", group: "Property", type: "select", options: EXIT_STRATEGIES },
  { key: "referralName", label: "Referral name", group: "Property", type: "text" },

  { key: "leadCreated", label: "Lead created date", group: "Acquisition", type: "date" },
  { key: "dateUc", label: "Date UC", group: "Acquisition", type: "date" },
  { key: "contractExp", label: "Contract exp. date", group: "Acquisition", type: "date" },
  { key: "leadSource", label: "Lead source", group: "Acquisition", type: "select", options: LEAD_SOURCES },
  { key: "leadQualifier", label: "Lead qualifier", group: "Acquisition", type: "text" },
  { key: "hbsName", label: "Home Buying Specialist", group: "Acquisition", type: "select", options: HBS },
  { key: "purchasePrice", label: "Purchase price", group: "Acquisition", type: "money" },
  { key: "arvLink", label: "ARV link", group: "Acquisition", type: "text" },
  { key: "photosLink", label: "Photos link", group: "Acquisition", type: "text" },
  { key: "acqIntroEmail", label: "Acquisitions intro email", group: "Acquisition", type: "textarea" },

  { key: "tcName", label: "Client Success Manager – TC", group: "Team", type: "select", options: [""].concat(TC_NAMES) },
  { key: "dispoCode", label: "Investment Property Strategist", group: "Team", type: "select", options: [""].concat(DISPO_CODES) },

  { key: "saleContractDate", label: "Sale contract date", group: "Disposition", type: "date" },
  { key: "saleContractExp", label: "Sale contract expiration", group: "Disposition", type: "date" },
  { key: "listPrice", label: "List price", group: "Disposition", type: "money" },
  { key: "dateListed", label: "Date listed", group: "Disposition", type: "date" },
  { key: "dateOfAccess", label: "Date of access", group: "Disposition", type: "date" },
  { key: "accessDetails", label: "Lockbox / access details", group: "Disposition", type: "text" },
  { key: "offersCount", label: "# offers", group: "Disposition", type: "number" },
  { key: "highestOffer", label: "Highest offer", group: "Disposition", type: "money" },
  { key: "walkthroughs", label: "# walk-throughs", group: "Disposition", type: "number" },
  { key: "buyerFeedback", label: "Buyer feedback", group: "Disposition", type: "select", options: [""].concat(BUYER_FEEDBACK) },
  { key: "dispoNotes", label: "Notes", group: "Disposition", type: "textarea" },
  { key: "actionSteps", label: "Action steps", group: "Disposition", type: "textarea" },

  { key: "soldPrice", label: "Sold price", group: "Finance", type: "money" },
  { key: "allInCost", label: "All in cost", group: "Finance", type: "money" },
  { key: "payoff", label: "Payoff", group: "Finance", type: "money" },
  { key: "cashAtClosing", label: "Cash at closing", group: "Finance", type: "money" },
  { key: "dateBuyClosingSet", label: "Date buy closing set", group: "Finance", type: "date" },
  { key: "dateBought", label: "Date bought", group: "Finance", type: "date" },
  { key: "dateSold", label: "Date sold", group: "Finance", type: "date" },
  { key: "dateReleased", label: "Date released / FROR", group: "Finance", type: "date" },
  { key: "commissionSheetLink", label: "Commission sheet link", group: "Finance", type: "text" },

  { key: "dateNpc", label: "Date of NPC", group: "Project", type: "date" },
  { key: "dateRehabStart", label: "Date of rehab start", group: "Project", type: "date" },

  { key: "mrStatus", label: "Mutual release status", group: "Fallout", type: "select", options: [""].concat(MR_STATUSES) },
  { key: "mrReason", label: "Release reason", group: "Fallout", type: "select", options: [""].concat(MR_REASONS) },
  { key: "frorStatus", label: "FROR status", group: "Fallout", type: "select", options: [""].concat(FROR_STATUSES) },
  { key: "hasTenant", label: "Tenant occupied", group: "Fallout", type: "select", options: [{ id: "0", label: "No" }, { id: "1", label: "Yes" }] },
  { key: "tenantPaying", label: "Tenant paying", group: "Fallout", type: "select", options: [{ id: "", label: "—" }, { id: "1", label: "Paying" }, { id: "0", label: "Not paying" }] },
  { key: "closingRescheduled", label: "Closing rescheduled", group: "Fallout", type: "select", options: [{ id: "0", label: "No" }, { id: "1", label: "Yes" }] },
];

export const COLUMN_MAP = {
  street: "street",
  city: "city",
  state: "state",
  county: "county",
  zip: "zip",
  sheetStage: "sheet_stage",
  section: "section",
  dealType: "deal_type",
  exitStrategy: "exit_strategy",
  referralName: "referral_name",
  leadCreated: "lead_created",
  dateUc: "date_uc",
  contractExp: "contract_exp",
  leadSource: "lead_source",
  leadQualifier: "lead_qualifier",
  hbsName: "hbs_name",
  purchasePrice: "purchase_price",
  arvLink: "arv_link",
  photosLink: "photos_link",
  acqIntroEmail: "acq_intro_email",
  tcName: "tc_name",
  dispoCode: "dispo_code",
  saleContractDate: "sale_contract_date",
  saleContractExp: "sale_contract_exp",
  listPrice: "list_price",
  dateListed: "date_listed",
  dateOfAccess: "date_of_access",
  accessDetails: "access_details",
  offersCount: "offers_count",
  highestOffer: "highest_offer",
  walkthroughs: "walkthroughs",
  buyerFeedback: "buyer_feedback",
  dispoNotes: "dispo_notes",
  actionSteps: "action_steps",
  soldPrice: "sold_price",
  allInCost: "all_in_cost",
  payoff: "payoff",
  cashAtClosing: "cash_at_closing",
  dateBuyClosingSet: "date_buy_closing_set",
  dateBought: "date_bought",
  dateSold: "date_sold",
  dateReleased: "date_released",
  commissionSheetLink: "commission_sheet_link",
  dateNpc: "date_npc",
  dateRehabStart: "date_rehab_start",
  mrStatus: "mr_status",
  mrReason: "mr_reason",
  frorStatus: "fror_status",
  hasTenant: "has_tenant",
  tenantPaying: "tenant_paying",
  closingRescheduled: "closing_rescheduled",
};

export const INBOX_HEADERS = [
  "#", "Address", "Stage", "County", "City", "State", "Zip", "Lead created date", "Date UC to Buy",
  "Contract Exp. Date", "Lead Source", "Lead Qualifier", "Home Buying Specialist", "TC", "Dispo rep",
  "Exit Strategy / How Sold", "Purchase Price",
];

export function sectionLabel(id) {
  return SECTIONS.find(([key]) => key === id)?.[1] || id || "—";
}
