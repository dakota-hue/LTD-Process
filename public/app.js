const app = document.querySelector("#app");
const state = { route: { name: "board" }, deals: [], reps: [], filter: "all", rep: "all", deal: null, toast: "", expandedSent: new Set(), boardLoaded: false, arvWarning: null, arvStatus: null, photoPick: {}, photoLoading: new Set(), housePick: {}, houseLoading: new Set(), openHouse: null, arvCheck: {}, photosCheck: {}, notesCheck: {}, houseCancelConfirm: null, tcFilter: "", upload: null };
const TC_ACTIVE_CATEGORIES = [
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
const TC_CLOSED_CATEGORIES = [
  { name: "SOLD", accent: "#f5cba7" },
  { name: "Affidavit record only", accent: "#ef4444" },
  { name: "RELEASES", accent: "#ef4444" },
  { name: "FROR", accent: "#eab308" },
];
const TC_CATEGORIES = [...TC_ACTIVE_CATEGORIES, ...TC_CLOSED_CATEGORIES];
const ARV_AUTOSAVE_MS = 400;
const PHOTOS_AUTOSAVE_MS = 400;
const NOTES_AUTOSAVE_MS = 1800;

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const money = (value) => (value === null || value === undefined || value === "" ? "" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Number(value)));

function checklistToken(dealId) {
  const routeToken = String(state.route?.name === "share" ? state.route.token || "" : "").trim();
  if (routeToken) return routeToken;
  const pathToken = location.pathname.match(/^\/(?:task|checklist)\/([^/]+)\/?$/);
  if (pathToken) return decodeURIComponent(pathToken[1]);
  const match = state.deals.find((deal) => String(deal.id) === String(dealId) && deal.repToken);
  return String(match?.repToken || "").trim();
}

function dealWriteUrl(share, dealPath, checklistSuffix, dealId) {
  if (share || state.route?.name === "share") {
    const token = checklistToken(dealId);
    if (token) return `/api/checklist/${encodeURIComponent(token)}${checklistSuffix}`;
  }
  return dealPath;
}

function currentRoute() {
  const match = location.pathname.match(/^\/(?:task|checklist)\/([^/]+)\/?$/);
  if (match) return { name: "share", token: decodeURIComponent(match[1]) };
  const setup = location.pathname.match(/^\/setup\/([^/]+)\/?$/);
  if (setup) return { name: "setup", token: decodeURIComponent(setup[1]) };
  const parts = (location.hash.replace(/^#/, "") || "/").split("/").filter(Boolean);
  if (!parts.length || parts[0] === "acquisitions") return { name: "board" };
  if (parts[0] === "sent") return { name: "sent" };
  if (parts[0] === "d" && parts[1]) return { name: "deal", id: parts[1] };
  return { name: "board" };
}

async function api(url, options = {}) {
  const res = await fetch(url, { credentials: "same-origin", ...options });
  const text = await res.text();
  if (text.includes("/__cursor/sign-in")) {
    location.assign(`/__cursor/sign-in?return_to=${encodeURIComponent(`${location.pathname}${location.search}` || "/")}`);
    return new Promise(() => {});
  }
  const trimmed = text.trim();
  const looksJson = trimmed.startsWith("{") || trimmed.startsWith("[");
  if (!looksJson) {
    const snippet = trimmed.replace(/\s+/g, " ").slice(0, 140);
    throw new Error(`Request failed (${res.status}). ${snippet || "Empty response."}`);
  }
  let data;
  try {
    data = JSON.parse(trimmed);
  } catch {
    const snippet = trimmed.replace(/\s+/g, " ").slice(0, 140);
    throw new Error(`Request failed (${res.status}). ${snippet}`);
  }
  if (!res.ok && res.status !== 422) {
    const error = new Error(data.message || data.error || `Request failed (${res.status}).`);
    error.status = res.status;
    error.code = data.error;
    error.data = data;
    throw error;
  }
  return { status: res.status, data };
}

function clearToasts() {
  document.querySelectorAll(".toast").forEach((node) => node.remove());
}

function toast(message, undo, holdMs) {
  clearToasts();
  const node = document.createElement("div");
  node.className = "toast";
  node.textContent = message;
  if (undo) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "linkish";
    button.textContent = "Undo";
    button.addEventListener("click", undo);
    node.append(" ", button);
  }
  document.body.appendChild(node);
  const hold = holdMs || (undo || String(message).length > 80 ? 10000 : 2400);
  setTimeout(() => node.remove(), hold);
}

function rememberToast(message, undoId, holdMs) {
  sessionStorage.setItem("ltd_toast", JSON.stringify({ message, undoId: undoId || null, holdMs: holdMs || 0 }));
}

function showRememberedToast() {
  const raw = sessionStorage.getItem("ltd_toast");
  if (!raw) return;
  sessionStorage.removeItem("ltd_toast");
  try {
    const pending = JSON.parse(raw);
    toast(pending.message, pending.undoId ? async () => {
      const undone = await api(`/api/deals/${pending.undoId}/sent`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ undo: true }),
      });
      state.deals = state.deals.map((deal) => deal.id === undone.data.id ? undone.data : deal);
      if (!state.deals.some((deal) => deal.id === undone.data.id)) state.deals.unshift(undone.data);
      state.highlight = undone.data.id;
      location.hash = "#/";
      render();
      toast("Back on the list");
    } : undefined, pending.holdMs || undefined);
  } catch {
    // Ignore a leftover toast payload.
  }
}

function shell(body, share = false, signedIn = true) {
  if (!signedIn && !share) {
    app.innerHTML = `
      <main class="auth-page">
        <img class="auth-logo" src="/brand/white-ltd-logo.png" alt="LTD Property Group" />
        ${body}
      </main>
      ${photoModal()}
      ${openHouseModal()}
      ${uploadModal()}
    `;
    return;
  }
  app.innerHTML = `
    <header class="top">
      <div class="top-inner">
        <a class="brand" href="/#/">
          <img src="/brand/white-ltd-logo.png" alt="LTD Property Group" />
          <span>LTD Process</span>
        </a>
        ${share || !signedIn ? "" : `<nav class="nav"><a class="${state.route.name === "board" || state.route.name === "deal" ? "active" : ""}" href="/#/">Acquisitions</a><a class="${state.route.name === "sent" ? "active" : ""}" href="/#/sent">Sent to TC Docs</a><button class="linkish" type="button" id="logout">Sign out</button></nav>`}
      </div>
    </header>
    <main class="wrap">${body}</main>
    ${photoModal()}
    ${openHouseModal()}
    ${uploadModal()}
  `;
  document.querySelector("#logout")?.addEventListener("click", async () => {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
    state.deals = [];
    state.boardLoaded = false;
    state.expandedSent = new Set();
    clearToasts();
    renderLock();
  });
  document.querySelectorAll("[data-copy]").forEach((button) => button.addEventListener("click", () => copyLink(button.dataset.copy)));
  document.querySelectorAll("[data-filter]").forEach((button) => button.addEventListener("click", () => { state.filter = button.dataset.filter; render(); }));
  document.querySelectorAll("[data-rep]").forEach((select) => select.addEventListener("change", () => { state.rep = select.value; render(); }));
  document.querySelectorAll("[data-choice]").forEach((button) => button.addEventListener("click", onChoice));
  document.querySelectorAll("[data-underwritten]").forEach((button) => button.addEventListener("click", () => saveArvUnderwritten(button)));
  document.querySelectorAll("[data-send]").forEach((button) => button.addEventListener("click", markSent));
  document.querySelectorAll("[data-toggle-sent]").forEach((button) => button.addEventListener("click", () => toggleSentDeal(button.dataset.toggleSent)));
  document.querySelectorAll("[data-tc-category]").forEach((select) => {
    select.addEventListener("click", (event) => event.stopPropagation());
    select.addEventListener("mousedown", (event) => event.stopPropagation());
    select.addEventListener("change", () => saveTcCategory(select));
  });
  document.querySelectorAll("[data-tc-filter]").forEach((button) => button.addEventListener("click", () => toggleTcFilter(button.dataset.tcFilter)));
  document.querySelectorAll("[data-set-rep]").forEach((select) => select.addEventListener("change", () => changeRep(select)));
  document.querySelectorAll("[data-when]").forEach((input) => input.addEventListener("change", async () => {
    const values = stepValues(input.dataset.when);
    values.answer = "yes";
    values.datetime = input.value;
    if (!values.datetime) return;
    await saveStep(input.dataset.deal, input.dataset.when, input.dataset.key, values, null, input.dataset.share === "1");
  }));
  document.querySelectorAll("[data-photo-open]").forEach((button) => button.addEventListener("click", () => openPhotoCalendar(Number(button.dataset.photoOpen || button.dataset.deal), button.dataset.share === "1", button.dataset.step)));
  document.querySelectorAll("[data-photo-close]").forEach((button) => button.addEventListener("click", closePhotoCalendar));
  document.querySelectorAll("[data-photo-unavailable]").forEach((button) => button.addEventListener("click", () => markPhotoUnavailable(button)));
  document.querySelector(".photo-modal")?.addEventListener("click", (event) => {
    if (event.target.classList.contains("photo-modal")) closePhotoCalendar();
  });
  document.querySelectorAll("[data-photo-day]").forEach((button) => button.addEventListener("click", () => {
    if (button.disabled) return;
    const dealId = Number(button.dataset.deal);
    state.photoPick[dealId] = { ...(state.photoPick[dealId] || {}), selectedDate: button.dataset.photoDay, open: true };
    renderBoard();
  }));
  document.querySelectorAll("[data-photo-slot]").forEach((button) => button.addEventListener("click", () => pickPhotoSlot(button)));
  document.querySelectorAll("[data-photo-month]").forEach((button) => button.addEventListener("click", () => {
    const dealId = Number(button.dataset.deal);
    const current = photoPickState(dealId);
    const next = shiftMonth(current.monthYear, current.monthIndex, Number(button.dataset.photoMonth));
    state.photoPick[dealId] = { ...current, monthYear: next.year, monthIndex: next.month, open: true };
    renderBoard();
  }));
  document.querySelectorAll("[data-photo-clear]").forEach((button) => button.addEventListener("click", () => clearPhotoDate(button)));
  document.querySelectorAll("[data-house-open]").forEach((button) => button.addEventListener("click", () => openOpenHouseCalendar(Number(button.dataset.houseOpen || button.dataset.deal), button.dataset.share === "1", button.dataset.step)));
  document.querySelectorAll("[data-house-close]").forEach((button) => button.addEventListener("click", closeOpenHouseModal));
  document.querySelectorAll("[data-house-when]").forEach((input) => input.addEventListener("change", () => saveOpenHouseTime(input)));
  document.querySelectorAll("[data-house-asked]").forEach((button) => button.addEventListener("click", () => markOpenHouseAsked(button)));
  document.querySelectorAll("[data-house-unavailable]").forEach((button) => button.addEventListener("click", () => markOpenHouseUnavailable(button)));
  document.querySelectorAll("[data-house-clear]").forEach((button) => button.addEventListener("click", () => clearOpenHouse(button)));
  document.querySelectorAll("[data-resimpli-sync]").forEach((button) => button.addEventListener("click", () => syncResimpli(button)));
  document.querySelectorAll("[data-house-cancel]").forEach((button) => button.addEventListener("click", () => {
    state.houseCancelConfirm = Number(button.dataset.houseCancel);
    renderBoard();
  }));
  document.querySelectorAll("[data-house-cancel-keep]").forEach((button) => button.addEventListener("click", () => {
    state.houseCancelConfirm = null;
    renderBoard();
  }));
  document.querySelectorAll("[data-house-cancel-confirm]").forEach((button) => button.addEventListener("click", () => confirmHouseCancel(button)));
  document.querySelector(".house-modal")?.addEventListener("click", (event) => {
    if (event.target.classList.contains("house-modal")) closeOpenHouseModal();
  });
  document.querySelectorAll("[data-house-day]").forEach((button) => {
    const showHoliday = () => showHouseHoliday(button);
    button.addEventListener("mouseenter", showHoliday);
    button.addEventListener("focus", showHoliday);
    button.addEventListener("click", () => {
      showHoliday();
      if (button.dataset.houseOpenDay !== "1") return;
      const dealId = Number(button.dataset.deal);
      state.housePick[dealId] = { ...(state.housePick[dealId] || {}), selectedDate: button.dataset.houseDay, holidayBanner: button.dataset.holidayName || "", open: true };
      renderBoard();
    });
  });
  document.querySelectorAll("[data-house-slot]").forEach((button) => button.addEventListener("click", () => pickOpenHouseSlot(button)));
  document.querySelectorAll("[data-house-month]").forEach((button) => button.addEventListener("click", () => {
    const dealId = Number(button.dataset.deal);
    const current = housePickState(dealId);
    const next = shiftMonth(current.monthYear, current.monthIndex, Number(button.dataset.houseMonth));
    state.housePick[dealId] = { ...current, monthYear: next.year, monthIndex: next.month, open: true };
    renderBoard();
  }));
  document.querySelectorAll("[data-link]").forEach((input) => {
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      saveLinkField(input);
    });
    input.addEventListener("blur", () => saveLinkField(input));
    if (input.dataset.link === "arv") {
      input.addEventListener("paste", () => {
        setTimeout(() => queueArvAutosave(input, true), 0);
      });
      input.addEventListener("input", () => queueArvAutosave(input, false));
    }
    if (input.dataset.link === "photos") {
      input.addEventListener("paste", () => {
        setTimeout(() => queuePhotosAutosave(input, true), 0);
      });
      input.addEventListener("input", () => queuePhotosAutosave(input, false));
    }
  });
  document.querySelectorAll("[data-save-link]").forEach((button) => button.addEventListener("click", () => {
    const input = document.querySelector(`[data-link="${button.dataset.saveLink}"][data-deal="${button.dataset.deal}"]`);
    if (input) saveLinkField(input);
  }));
  document.querySelectorAll("[data-save-notes]").forEach((button) => button.addEventListener("click", () => saveNotes(button.dataset.saveNotes, button.dataset.share === "1").catch(() => {})));
  document.querySelectorAll("textarea[data-notes]").forEach((input) => {
    input.addEventListener("input", () => queueNotesAutosave(input, false));
    input.addEventListener("blur", () => queueNotesAutosave(input, true));
  });
  document.querySelectorAll("[data-edit-link]").forEach((button) => button.addEventListener("click", () => {
    state.editing = { ...(state.editing || {}), [`${button.dataset.deal}:${button.dataset.editLink}`]: true };
    state.highlight = Number(button.dataset.deal);
    renderBoard();
  }));
  wireDrops();
}

async function copyLink(token) {
  const url = `${location.origin}/task/${token}`;
  try {
    await navigator.clipboard.writeText(url);
    toast("Rep link copied");
  } catch {
    toast(url);
  }
}

function statusPill(step) {
  const label = step.key === "acq.arv" ? "ARV Sheet" : step.key === "acq.photos" ? "Photos" : "Open House";
  return `<span class="status ${step.done ? "done" : "wait"}"><i class="dot"></i>${step.done ? "✓" : ""} ${label}</span>`;
}

function prettyDate(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return value || "";
  return `${Number(match[2])}/${Number(match[3])}/${match[1]}`;
}

function hiddenReps() {
  return new Set(["AE", "DA", "AE & DA", "Devin", "Nadine", "Ryan"]);
}

function listedReps() {
  const hidden = hiddenReps();
  const names = [];
  const seen = new Set();
  const add = (name) => {
    const clean = String(name || "").trim();
    if (!clean || hidden.has(clean) || seen.has(clean.toLowerCase())) return;
    seen.add(clean.toLowerCase());
    names.push(clean);
  };
  const roster = state.reps.length ? state.reps : ["Andrew", "LTD", "Kane", "Jonny", "Mike", "Dominick", "Dakota", "Rocelie", "Daphne"];
  for (const name of roster) add(name);
  for (const deal of state.deals) add(deal.rep);
  return names;
}

function dealCard(deal, share = false, nested = false) {
  const reps = listedReps();
  const progress = deal.sent ? "Sent to TC" : deal.ready ? "3/3 Ready for TC" : `${deal.complete}/3`;
  const secondary = [
    detail("Buyer", deal.buyer),
    detail("Offer valid until", prettyDate(deal.offerValidUntil)),
    detail("Occupancy", deal.occupancy),
    detail("Additional terms", deal.additionalTerms),
    detail("Envelope ID", deal.envelopeId),
    detail("Seller email", deal.sellerEmail),
  ].join("");
  return `
    <article class="card deal ${state.highlight === deal.id ? "highlight" : ""}" ${nested ? "" : `id="deal-${deal.id}"`}>
      ${nested ? "" : `<div class="row">
        <div>
          <h3>${esc(deal.address)}</h3>
          <p class="sub">${esc(deal.contractType || "Signed contract")}</p>
        </div>
        <span class="status ${deal.ready || deal.sent ? "done" : "wait"}">${esc(progress)}</span>
      </div>`}
      <dl class="details">
        ${detail("Seller", deal.seller)}
        ${detail("Purchase price", deal.price ? money(deal.price) : "")}
        ${detail("Earnest money", deal.earnestMoney ? money(deal.earnestMoney) : "")}
        ${detail("Closing", deal.closing)}
        ${detail("Due diligence", deal.dueDiligence)}
        ${detail("Signed", prettyDate(deal.date))}
      </dl>
      ${secondary.trim() ? `<details class="more"><summary>All contract details</summary><dl class="details">${secondary}</dl></details>` : ""}
      ${deal.sent && deal.additionalNotes ? `<div class="notes-read"><strong>Additional Notes</strong><p>${esc(deal.additionalNotes)}</p></div>` : ""}
      ${share || state.me?.role !== "manager" ? "" : `<label class="rep-pick">Acquisitions rep
        <select data-set-rep="${deal.id}">
          ${reps.map((rep) => `<option ${rep === deal.rep ? "selected" : ""}>${esc(rep)}</option>`).join("")}
        </select>
        ${deal.repSource ? `<span class="source">${esc(deal.repSource)}</span>` : ""}
      </label>`}
      <div class="card-foot">
        ${deal.signedContract ? `<a class="ghost" href="${esc(deal.signedContract.url)}">Download Signed Contract PDF</a>` : ""}
        <button class="linkish" type="button" data-copy="${esc(deal.repToken)}">Copy Rep Link</button>
      </div>
      <div class="steps">${deal.steps.map((step, index) => stepCard(deal, step, index, share)).join("")}</div>
      ${sentOpenHouseCancel(deal, share)}
      ${resimpliSyncBlock(deal, share)}
      ${notesField(deal, share)}
      ${deal.sent ? "" : `<button class="primary push ${deal.ready ? "ready" : ""}" type="button" data-send="${deal.id}" data-share="${share ? "1" : ""}" ${deal.ready ? "" : "disabled"}>${deal.ready ? "Push to TC" : `${deal.complete} of 3 complete`}</button>`}
    </article>
  `;
}

function activeDeals() {
  return state.deals.filter((deal) => !deal.sent && (state.rep === "all" || deal.rep === state.rep));
}

function sentDeals() {
  return state.deals
    .filter((deal) => deal.sent && (state.rep === "all" || deal.rep === state.rep))
    .sort((left, right) => String(right.sentAt || right.date || "").localeCompare(String(left.sentAt || left.date || "")));
}

function tcCategoryOf(deal) {
  const stored = String(deal?.tcCategory || "").trim();
  if (TC_CATEGORIES.some((item) => item.name === stored)) return stored;
  const photos = deal?.steps?.find((step) => step.key === "acq.photos");
  const photosLink = String(deal?.photosUrl || "").trim();
  const scheduled = !!(deal?.photoSlotStartIso || photos?.values?.photoSlotStartIso || String(photos?.values?.datetime || "").trim());
  const unavailable = photos?.values?.sellerUnavailable === "yes";
  if (scheduled && !photosLink) return "Photos Scheduled";
  if (unavailable && !photosLink) return "Needs photos";
  return "New Contracts";
}

function tcAccent(name) {
  return TC_CATEGORIES.find((item) => item.name === name)?.accent || "#cfe2f3";
}

function tcSlug(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function dealsInTcCategory(deals, name) {
  return deals.filter((deal) => tcCategoryOf(deal) === name);
}

function tcCategorySelect(deal) {
  const current = tcCategoryOf(deal);
  return `
    <label class="tc-cat-pick">
      <span class="sr-only">Category</span>
      <select data-tc-category="${deal.id}" aria-label="Move ${esc(deal.address)} to a category">
        ${TC_CATEGORIES.map((item) => `<option value="${esc(item.name)}" ${item.name === current ? "selected" : ""}>${esc(item.name)}</option>`).join("")}
      </select>
    </label>
  `;
}

function toggleSentDeal(id) {
  const dealId = Number(id);
  if (state.expandedSent.has(dealId)) state.expandedSent.delete(dealId);
  else state.expandedSent.add(dealId);
  renderBoard();
}

function toggleTcFilter(name) {
  const next = String(name || "");
  state.tcFilter = state.tcFilter === next ? "" : next;
  renderBoard();
  if (state.tcFilter) {
    document.getElementById(`tc-cat-${tcSlug(state.tcFilter)}`)?.scrollIntoView({ block: "start" });
  }
}

async function saveTcCategory(select) {
  const dealId = Number(select.dataset.tcCategory);
  const tcCategory = select.value;
  const previous = state.deals.find((deal) => deal.id === dealId);
  try {
    const { data } = await api(`/api/deals/${dealId}/tc-category`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tcCategory }),
    });
    state.deals = state.deals.map((deal) => deal.id === data.id ? data : deal);
    toast(`Moved to ${data.tcCategory || tcCategory}`);
    renderBoard();
  } catch (error) {
    if (previous) select.value = tcCategoryOf(previous);
    toast(error.message || "Could not update the category.");
  }
}

function sentDealRow(deal, index) {
  const open = state.expandedSent.has(deal.id);
  const pushed = prettyDate(deal.sentAt) || "Sent";
  const category = tcCategoryOf(deal);
  return `
    <article class="card sent-deal ${open ? "sent-open" : "collapsed"}" id="deal-${deal.id}" style="--tc-accent:${esc(tcAccent(category))}">
      <div class="sent-head">
        <button class="sent-toggle" type="button" data-toggle-sent="${deal.id}" aria-expanded="${open ? "true" : "false"}">
          <span class="sent-num">${index}</span>
          <span class="sent-copy">
            <strong>${esc(deal.address)}</strong>
            <span class="meta">${esc(deal.rep || "Unassigned")} · Sent to TC Docs · ${esc(pushed)}</span>
          </span>
          <span class="chevron" aria-hidden="true">${open ? "▾" : "▸"}</span>
        </button>
        ${tcCategorySelect(deal)}
      </div>
      ${open ? `<div class="sent-body">${dealCard(deal, false, true)}</div>` : ""}
    </article>
  `;
}

function tcSection(category, deals, { emptyOk = true } = {}) {
  if (!emptyOk && !deals.length) return "";
  return `
    <section class="tc-section" id="tc-cat-${tcSlug(category.name)}" style="--tc-accent:${esc(category.accent)}">
      <header class="tc-section-head">
        <h3>${esc(category.name)}</h3>
        <span class="tc-count">(${deals.length})</span>
      </header>
      ${deals.length ? `<div class="stack">${deals.map((deal, index) => sentDealRow(deal, index + 1)).join("")}</div>` : ""}
    </section>
  `;
}

function pipelineSummary(deals) {
  const activeCount = deals.filter((deal) => TC_ACTIVE_CATEGORIES.some((item) => item.name === tcCategoryOf(deal))).length;
  const chips = TC_CATEGORIES.map((item) => {
    const count = dealsInTcCategory(deals, item.name).length;
    const active = state.tcFilter === item.name;
    return `<button class="tc-chip${active ? " active" : ""}" type="button" data-tc-filter="${esc(item.name)}" style="--tc-accent:${esc(item.accent)}">${esc(item.name)} <strong>${count}</strong></button>`;
  }).join("");
  return `
    <div class="tc-summary">
      <button class="tc-total${state.tcFilter ? "" : " active"}" type="button" data-tc-filter="">Active Pipeline <strong>${activeCount}</strong></button>
      <div class="tc-chips">${chips}</div>
    </div>
  `;
}

function sentPipeline(deals) {
  const filter = state.tcFilter;
  const active = TC_ACTIVE_CATEGORIES.filter((item) => !filter || item.name === filter);
  const closed = TC_CLOSED_CATEGORIES.filter((item) => !filter || item.name === filter);
  const closedDeals = deals.filter((deal) => TC_CLOSED_CATEGORIES.some((item) => item.name === tcCategoryOf(deal)));
  const filteringClosed = !!filter && TC_CLOSED_CATEGORIES.some((item) => item.name === filter);
  const showClosed = filteringClosed || (!filter && closedDeals.length > 0);
  const closedEmpty = closedDeals.length === 0;
  return `
    ${pipelineSummary(deals)}
    <div class="tc-pipeline">
      ${filteringClosed ? "" : `<h2 class="tc-group">Active Pipeline</h2>`}
      ${active.map((item) => tcSection(item, dealsInTcCategory(deals, item.name))).join("")}
      ${showClosed ? `
        <div class="tc-closed">
          <h2 class="tc-group">Closed / Historical</h2>
          ${closed.map((item) => tcSection(item, dealsInTcCategory(deals, item.name), { emptyOk: true })).join("")}
        </div>
      ` : closedEmpty && !filter ? `
        <details class="tc-closed collapsed-closed">
          <summary>Closed / Historical (0)</summary>
          ${TC_CLOSED_CATEGORIES.map((item) => tcSection(item, [], { emptyOk: true })).join("")}
        </details>
      ` : ""}
    </div>
  `;
}

function captureNotesDrafts() {
  const drafts = {};
  document.querySelectorAll("textarea[data-notes]").forEach((input) => {
    drafts[input.dataset.notes] = {
      value: input.value,
      start: input.selectionStart,
      end: input.selectionEnd,
      focused: document.activeElement === input,
    };
  });
  return drafts;
}

function restoreNotesDrafts(drafts) {
  Object.entries(drafts || {}).forEach(([dealId, draft]) => {
    const input = document.querySelector(`textarea[data-notes="${dealId}"]`);
    if (!input) return;
    input.value = draft.value;
    if (!draft.focused) return;
    input.focus();
    try {
      input.setSelectionRange(draft.start, draft.end);
    } catch {
      // Some browsers reject selection restore on a rebuilt textarea.
    }
  });
}

function renderBoard() {
  const notesDrafts = captureNotesDrafts();
  if (state.route.name === "share") {
    const deal = state.deals.find((item) => item.repToken === state.route.token) || state.deals[0];
    shell(deal ? `<div class="stack">${dealCard(deal, true)}</div>` : `<p class="empty">This checklist link is not on a deal.</p>`, true);
    restoreNotesDrafts(notesDrafts);
    return;
  }
  const sentView = state.route.name === "sent";
  const deals = sentView ? sentDeals() : activeDeals();
  const reps = ["all", ...listedReps()];
  shell(`
    <div class="page-head">
      <div>
        <h1>${sentView ? "Sent to TC Docs" : "Acquisitions"}</h1>
        <p class="sub">${sentView ? "Deals already pushed to TC. Open a row to review the file." : "Complete the 3 required items on each signed contract before handing off to TC."}</p>
      </div>
      ${!sentView && state.me ? `<button class="primary" type="button" id="upload-contract">Upload / Scan Contract</button>` : ""}
    </div>
    <h2 class="dept">ACQ</h2>
    <span class="dept-bar"></span>
    <div class="filters">
      <select class="pill" data-rep>${reps.map((rep) => `<option value="${esc(rep)}" ${rep === state.rep ? "selected" : ""}>${rep === "all" ? "All reps" : esc(rep)}</option>`).join("")}</select>
    </div>
    ${sentView ? `${deals.length ? "" : `<p class="empty">No deals have been sent to TC Docs yet.</p>`}${sentPipeline(deals)}` : (deals.length ? `<div class="stack">${deals.map((deal) => dealCard(deal)).join("")}</div>` : `<p class="empty">No acquisitions files still need action.</p>`)}
    ${!sentView && state.me?.role === "manager" ? `<details class="more"><summary>Team accounts</summary>
      <form class="form-card" id="account-add">
        <label>Name<input name="name" required /></label>
        <label>Email<input name="email" type="email" required /></label>
        <label>Password<input name="password" type="password" minlength="10" required /></label>
        <button class="primary" type="submit">Add account</button>
      </form>
    </details>` : ""}
  `);
  document.getElementById("account-add")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    try {
      await api("/api/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: form.get("name"), email: form.get("email"), password: form.get("password"), role: "team" }),
      });
      toast("Account added");
      if (formEl.isConnected) formEl.reset();
    } catch (error) {
      toast(error.message);
    }
  });
  bindUploadContract();
  restoreNotesDrafts(notesDrafts);
  const notesFocused = document.activeElement?.matches?.("textarea[data-notes]");
  const focus = document.getElementById(`deal-${state.highlight}`);
  if (focus && !notesFocused) focus.scrollIntoView({ block: "center" });
  showRememberedToast();
  queuePhotoAvailability();
  queueOpenHouseAvailability();
}

function stepCard(deal, step, index, share) {
  const yes = step.values.answer === "yes";
  const no = step.values.answer === "no";
  if (step.key === "acq.arv") {
    return `
      <section class="step">
        <h2><span><i class="num">${index + 1}</i>ARV Sheet</span>${step.done ? `<span class="check">Complete</span>` : ""}</h2>
        <p class="sub">Paste the link to the filled-out ARV sheet.</p>
        ${linkField(deal, "arv", deal.arvSheetUrl || step.url, "Paste ARV sheet link (https://...)", "Open ARV Sheet", share)}
        ${arvStatusLine(deal)}
        ${arvUnderwrittenQuestion(deal, step, share)}
      </section>
    `;
  }
  if (step.key === "acq.photos") {
    return `
      <section class="step">
        <h2><span><i class="num">${index + 1}</i>Photos</span>${step.done ? `<span class="check">Complete</span>` : ""}</h2>
        ${photoScheduleBlock(deal, step, share)}
        ${linkField(deal, "photos", deal.photosUrl || step.url, "Photos link (optional)", "Open Photos", share)}
      </section>
    `;
  }
  return `
    <section class="step">
      <h2><span><i class="num">${index + 1}</i>Open House</span>${step.done ? `<span class="check">Complete</span>` : ""}</h2>
      ${openHouseBlock(deal, step, share)}
    </section>
  `;
}

function openHouseScheduled(step) {
  return !!String(step?.values?.datetime || "").trim();
}

function openHouseAsked(step) {
  return step?.values?.asked === "yes" || step?.values?.asked === "no" || step?.values?.answer === "no";
}

function openHouseUnavailable(step) {
  return step?.values?.sellerUnavailable === "yes";
}

function unavailableButtonAttrs(selected) {
  return selected ? ` aria-pressed="true"` : ` aria-pressed="false"`;
}

function sellerUnavailableSelected(button) {
  return button.getAttribute("aria-pressed") === "true" || button.classList.contains("selected");
}

function houseUnavailableButton(deal, step, share) {
  const selected = openHouseUnavailable(step);
  return `<button class="ghost seller-unavailable${selected ? " selected" : ""}" type="button" data-house-unavailable="${deal.id}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}"${unavailableButtonAttrs(selected)}>Seller not available for open house</button>`;
}

function houseActions(deal, step, share) {
  return `
    <div class="photo-actions">
      <button class="photo-pick" type="button" data-house-open="${deal.id}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">Schedule open house</button>
      ${houseUnavailableButton(deal, step, share)}
    </div>
  `;
}

function resimpliHttpUrl(value) {
  const text = String(value || "").trim();
  return /^https?:\/\//i.test(text) ? text : "";
}

function resimpliSyncBlock(deal, share) {
  if (share || !deal.sent) return "";
  const status = String(deal.resimpliSyncStatus || "");
  const url = resimpliHttpUrl(deal.resimpliUrl);
  if ((status === "synced" || status === "delivered") && url) {
    return `
      <div class="resimpli-sync synced">
        <a class="ghost" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open in REsimpli</a>
      </div>
    `;
  }
  if (status === "synced" || status === "delivered") {
    return `<div class="resimpli-sync synced"><span class="sub">Synced to REsimpli</span></div>`;
  }
  if (status === "pending") {
    return `<div class="resimpli-sync pending"><span>Syncing to REsimpli...</span></div>`;
  }
  const note = status === "failed"
    ? (deal.resimpliSyncError || "REsimpli sync failed.")
    : "Not yet synced to REsimpli.";
  const canSync = !!state.me;
  return `
    <div class="resimpli-sync ${status === "failed" ? "failed" : "idle"}">
      <p class="sub">${esc(note)}</p>
      ${canSync ? `<button class="ghost" type="button" data-resimpli-sync="${deal.id}">Sync to REsimpli</button>` : ""}
    </div>
  `;
}

function sentOpenHouseCancel(deal, share) {
  if (share || !deal.sent) return "";
  if (deal.openHouseCanceledAt && !deal.openHouseCalendarEventId) {
    const when = deal.openHouseCanceledSlotLabel || deal.openHouseSlotLabel || "";
    return `
      <div class="house-cancel canceled">
        <strong>Canceled</strong>
        <span class="sub">${when ? `${esc(when)} · ` : ""}Open House canceled and removed from Kane's calendar</span>
      </div>
    `;
  }
  if (!deal.openHouseCalendarEventId) return "";
  const confirming = Number(state.houseCancelConfirm) === Number(deal.id);
  if (confirming) {
    return `
      <div class="house-cancel">
        <p>Cancel this Open House on Kane's calendar?</p>
        <div class="photo-actions">
          <button class="primary cancel-house" type="button" data-house-cancel-confirm="${deal.id}">Cancel Open House</button>
          <button class="ghost" type="button" data-house-cancel-keep="${deal.id}">Keep Open House</button>
        </div>
      </div>
    `;
  }
  return `
    <div class="house-cancel">
      <button class="ghost cancel-house" type="button" data-house-cancel="${deal.id}">Cancel Open House</button>
    </div>
  `;
}

function openHouseBlock(deal, step, share) {
  const pick = housePickState(deal.id);
  const warning = pick.warning ? `<p class="warn" id="house-slot-warning">${esc(pick.warning)}</p>` : "";
  if (deal.openHouseCanceledAt && !deal.openHouseCalendarEventId && !deal.openHouseSlotStartIso) {
    const label = deal.openHouseCanceledSlotLabel || "Canceled";
    return `
      <div class="photo-booked">
        <span class="photo-when">Canceled</span>
        <span class="photo-invite">${esc(label === "Canceled" ? "Open House canceled" : label)}</span>
      </div>
      ${warning}
    `;
  }
  if (openHouseScheduled(step) || deal.openHouseSlotStartIso) {
    const label = deal.openHouseSlotLabel || formatBookedLabel(step.values.datetime) || step.values.datetime;
    return `
      <div class="photo-booked">
        <span class="photo-when">${esc(label)}</span>
        ${deal.openHouseCalendarEventId ? `<span class="photo-invite">Invite sent to Kane</span>` : `<span class="photo-invite">Open house scheduled</span>`}
        <button class="ghost" type="button" data-house-open="${deal.id}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}" data-edit="1">Change</button>
        <button class="linkish photo-clear" type="button" data-house-clear="${deal.id}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">Clear</button>
      </div>
      ${houseActions(deal, step, share)}
      ${warning}
    `;
  }
  if (openHouseUnavailable(step)) {
    return `
      <div class="photo-booked">
        <span class="photo-when">Seller not available for open house</span>
      </div>
      ${houseActions(deal, step, share)}
      ${warning}
    `;
  }
  if (openHouseAsked(step)) {
    return `
      <div class="photo-booked">
        <span class="photo-when">Asked seller, not scheduled yet</span>
        <button class="linkish photo-clear" type="button" data-house-clear="${deal.id}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">Clear</button>
      </div>
      ${houseActions(deal, step, share)}
      <div class="house-manual">
        <button class="linkish" type="button" data-house-asked="${deal.id}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">Asked seller, not scheduled yet</button>
      </div>
      ${warning}
    `;
  }
  return `
    ${houseActions(deal, step, share)}
    <div class="house-manual">
      <button class="linkish" type="button" data-house-asked="${deal.id}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">Asked seller, not scheduled yet</button>
    </div>
    ${warning}
  `;
}

function housePickState(dealId) {
  return state.housePick[dealId] || {};
}

function houseWindow() {
  const today = etToday();
  return { start: today, end: addEtDays(today, 29), today };
}

function showHouseHoliday(button) {
  const dealId = Number(button.dataset.deal);
  const name = button.dataset.holidayName || "";
  const current = housePickState(dealId);
  const banner = name ? `Holiday: ${name}` : "";
  if ((current.holidayBanner || "") === banner) return;
  state.housePick[dealId] = { ...current, holidayBanner: banner, open: true };
  const node = document.querySelector(`[data-house-holiday-banner="${dealId}"]`);
  if (node) node.textContent = banner;
}

function houseCalendar(deal, step, share) {
  const pick = housePickState(deal.id);
  const days = pick.days || [];
  const holidays = pick.holidays || {};
  const byDate = new Map(days.map((item) => [item.date, item]));
  const window = houseWindow();
  const selected = pick.selectedDate || "";
  const day = selected ? byDate.get(selected) : null;
  const year = pick.monthYear || Number((selected || window.today).slice(0, 4));
  const month = pick.monthIndex || Number((selected || window.today).slice(5, 7));
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const lastDate = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const prev = shiftMonth(year, month, -1);
  const next = shiftMonth(year, month, 1);
  const prevKey = `${prev.year}-${String(prev.month).padStart(2, "0")}`;
  const nextKey = `${next.year}-${String(next.month).padStart(2, "0")}`;
  const startMonth = window.start.slice(0, 7);
  const endMonth = window.end.slice(0, 7);
  const cells = [];
  for (let i = 0; i < firstWeekday; i += 1) cells.push(`<span class="photo-cal-empty"></span>`);
  for (let dateNum = 1; dateNum <= lastDate; dateNum += 1) {
    const date = `${year}-${String(month).padStart(2, "0")}-${String(dateNum).padStart(2, "0")}`;
    const info = byDate.get(date);
    const holidayName = info?.holidayName || holidays[date] || "";
    const inWindow = date >= window.start && date <= window.end;
    const weekday = new Date(Date.UTC(year, month - 1, dateNum)).getUTCDay();
    const tueThu = weekday === 2 || weekday === 4;
    const full = !!info?.isFull;
    const open = !!(inWindow && tueThu && info && !full && (info.slots || []).length);
    const holiday = !!holidayName;
    cells.push(`<button class="photo-cal-day house-cal-day ${open ? "open" : ""} ${full ? "full" : ""} ${holiday ? "holiday" : ""} ${date === selected ? "active" : ""}" type="button" data-house-day="${esc(date)}" data-deal="${deal.id}" data-house-open-day="${open ? "1" : "0"}" data-holiday-name="${esc(holidayName)}" ${holiday || open ? "" : "disabled"}>${dateNum}${holiday ? `<span class="holiday-mark" aria-hidden="true">★</span>` : ""}${full ? `<span class="full-mark">Full</span>` : ""}</button>`);
  }
  const loading = pick.loading ? `<p class="sub">Loading Kane's schedule…</p>` : "";
  const error = pick.error ? `<p class="warn">${esc(pick.error)}</p>` : "";
  const empty = !pick.loading && !pick.error && days.length && !days.some((item) => (item.slots || []).length) ? `<p class="sub">No open house times in the next 30 days.</p>` : "";
  const banner = pick.holidayBanner || (selected && (byDate.get(selected)?.holidayName || holidays[selected]) ? `Holiday: ${byDate.get(selected)?.holidayName || holidays[selected]}` : "");
  return `
    <div class="photo-calendar house-calendar" data-house-picker="${deal.id}">
      <div class="photo-cal-head">
        <button class="ghost photo-cal-nav" type="button" data-house-month="-1" data-deal="${deal.id}" ${prevKey < startMonth ? "disabled" : ""} aria-label="Previous month">‹</button>
        <strong>${esc(monthTitle(year, month))}</strong>
        <button class="ghost photo-cal-nav" type="button" data-house-month="1" data-deal="${deal.id}" ${nextKey > endMonth ? "disabled" : ""} aria-label="Next month">›</button>
      </div>
      <div class="photo-cal-week">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((name) => `<span>${name}</span>`).join("")}</div>
      <div class="photo-cal-grid">${cells.join("")}</div>
      <div class="house-legend">
        <span><i class="legend-open"></i>Open Tue/Thu</span>
        <span><i class="legend-holiday"></i>Holiday</span>
        <span><i class="legend-full"></i>Full / closed</span>
      </div>
      <p class="house-holiday-banner" data-house-holiday-banner="${deal.id}">${esc(banner)}</p>
      ${selected && day && (day.slots || []).length ? `<div class="photo-times">${day.slots.map((slot) => `<button class="photo-chip" type="button" data-house-slot="${esc(slot.startIso)}" data-end="${esc(slot.endIso)}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">${esc(slot.label)}</button>`).join("")}</div>` : ""}
      ${selected && day?.isFull ? `<p class="sub">This day is Full.</p>` : ""}
      ${loading}${error}${empty}
    </div>
  `;
}

function openHouseModal() {
  const dealId = Object.keys(state.housePick).map(Number).find((id) => state.housePick[id]?.open);
  if (!dealId) return "";
  const deal = state.deals.find((item) => item.id === dealId);
  const step = deal?.steps?.find((item) => item.key === "acq.openhouse");
  if (!deal || !step) return "";
  const share = !!housePickState(dealId).share;
  const selected = openHouseUnavailable(step);
  return `
    <div class="house-modal" role="dialog" aria-modal="true" aria-label="Schedule open house">
      <div class="photo-dialog">
        <div class="photo-dialog-head">
          <strong>Schedule open house</strong>
          <button class="modal-close" type="button" data-house-close aria-label="Close">× Close</button>
        </div>
        ${houseCalendar(deal, step, share)}
        <div class="modal-fallback">
          <button class="ghost seller-unavailable${selected ? " selected" : ""}" type="button" data-house-unavailable="${deal.id}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}"${unavailableButtonAttrs(selected)}>No time works? Seller not available for open house</button>
        </div>
      </div>
    </div>
  `;
}

function queueOpenHouseAvailability() {
  for (const deal of state.deals) {
    if (housePickState(deal.id).open) loadOpenHouseAvailability(deal.id);
  }
}

function openOpenHouseCalendar(dealId, share = false, stepId = "") {
  const current = housePickState(dealId);
  const today = etToday();
  state.housePick[dealId] = {
    ...current,
    open: true,
    share: !!share,
    stepId: stepId || current.stepId || "",
    warning: "",
    monthYear: current.monthYear || Number(today.slice(0, 4)),
    monthIndex: current.monthIndex || Number(today.slice(5, 7)),
  };
  state.openHouse = { open: true, dealId };
  state.highlight = dealId;
  renderBoard();
  loadOpenHouseAvailability(dealId, true);
}

function closeOpenHouseModal() {
  let changed = false;
  for (const [id, pick] of Object.entries(state.housePick)) {
    if (!pick?.open) continue;
    state.housePick[id] = { ...pick, open: false };
    changed = true;
  }
  if (state.openHouse) {
    state.openHouse = null;
    changed = true;
  }
  if (changed) renderBoard();
}

async function loadOpenHouseAvailability(dealId, force = false) {
  const current = housePickState(dealId);
  if (state.houseLoading.has(dealId)) return;
  if (!force && (current.days || current.error) && !current.loading) return;
  state.houseLoading.add(dealId);
  state.housePick[dealId] = { ...current, loading: true, error: "", open: true };
  renderBoard();
  try {
    const { data } = await api(`/api/open-house-availability?days=30&dealId=${encodeURIComponent(dealId)}`);
    const days = data.days || [];
    const latest = housePickState(dealId);
    const selectedDate = days.some((day) => day.date === latest.selectedDate && (day.slots || []).length) ? latest.selectedDate : "";
    const focus = selectedDate || days.find((day) => (day.slots || []).length)?.date || etToday();
    const stillOpen = !!latest.open;
    state.housePick[dealId] = {
      ...housePickState(dealId),
      loading: false,
      days,
      holidays: data.holidays || {},
      selectedDate,
      error: "",
      open: stillOpen,
      monthYear: housePickState(dealId).monthYear || Number(focus.slice(0, 4)),
      monthIndex: housePickState(dealId).monthIndex || Number(focus.slice(5, 7)),
    };
  } catch (error) {
    state.housePick[dealId] = {
      ...housePickState(dealId),
      loading: false,
      days: [],
      error: error.message || "Could not load Kane's live schedule right now. Please try refreshing.",
      open: !!housePickState(dealId).open,
    };
  } finally {
    state.houseLoading.delete(dealId);
    renderBoard();
  }
}

async function pickOpenHouseSlot(button) {
  await saveStep(button.dataset.deal, button.dataset.step, "acq.openhouse", {
    openHouseSlotStartIso: button.dataset.houseSlot,
    datetime: button.dataset.houseSlot,
  }, null, button.dataset.share === "1");
}

async function saveOpenHouseTime(input) {
  if (!input.value) return;
  closeOpenHouseModal();
  await saveStep(input.dataset.deal, input.dataset.houseWhen, "acq.openhouse", { answer: "yes", datetime: input.value }, null, input.dataset.share === "1");
}

async function markOpenHouseAsked(button) {
  await saveStep(button.dataset.deal, button.dataset.step, "acq.openhouse", { asked: "yes" }, null, button.dataset.share === "1");
}

async function markOpenHouseUnavailable(button) {
  const dealId = Number(button.dataset.deal);
  const selected = sellerUnavailableSelected(button);
  if (!selected) {
    if (state.housePick[dealId]) state.housePick[dealId] = { ...state.housePick[dealId], open: false };
    state.openHouse = null;
  }
  await saveStep(button.dataset.deal, button.dataset.step, "acq.openhouse", { sellerUnavailable: selected ? "" : "yes" }, null, button.dataset.share === "1");
}

async function clearOpenHouse(button) {
  await saveStep(button.dataset.deal, button.dataset.step, "acq.openhouse", { clear: true }, null, button.dataset.share === "1");
}

async function syncResimpli(button) {
  const dealId = Number(button.dataset.resimpliSync);
  try {
    const { data } = await api(`/api/deals/${dealId}/resimpli-sync`, { method: "POST" });
    state.deal = data;
    state.deals = state.deals.map((deal) => deal.id === data.id ? data : deal);
    toast(data.resimpliSyncStatus === "pending" ? "Syncing to REsimpli..." : "REsimpli sync requested");
    renderBoard();
  } catch (error) {
    toast(error.message || "Could not sync to REsimpli.");
  }
}

async function confirmHouseCancel(button) {
  const dealId = Number(button.dataset.houseCancelConfirm);
  try {
    const { data } = await api(`/api/deals/${dealId}/open-house/cancel`, { method: "POST" });
    state.houseCancelConfirm = null;
    state.deal = data;
    state.deals = state.deals.map((deal) => deal.id === data.id ? data : deal);
    toast(data.alreadyCanceled ? "Already canceled" : (data.cancelMessage || "Open House canceled and removed from Kane's calendar"));
    renderBoard();
  } catch (error) {
    toast(error.message || "Could not cancel the Open House.");
  }
}

function photoPickState(dealId) {
  return state.photoPick[dealId] || {};
}

function photoBooked(deal, step) {
  return !!(deal.photoSlotStartIso || deal.photoCalendarEventId || step?.values?.datetime);
}

function photoUnavailable(step) {
  return step?.values?.sellerUnavailable === "yes";
}

function photoUnavailableButton(deal, step, share) {
  const selected = photoUnavailable(step);
  return `<button class="ghost seller-unavailable${selected ? " selected" : ""}" type="button" data-photo-unavailable="${deal.id}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}"${unavailableButtonAttrs(selected)}>Seller not available for photos</button>`;
}

function photoActions(deal, step, share) {
  return `
    <div class="photo-actions">
      <button class="photo-pick" type="button" data-photo-open="${deal.id}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">Pick scheduled date</button>
      ${photoUnavailableButton(deal, step, share)}
    </div>
  `;
}

function photoScheduleBlock(deal, step, share) {
  const pick = photoPickState(deal.id);
  const booked = photoBooked(deal, step);
  const warning = pick.warning ? `<p class="warn" id="photo-slot-warning">${esc(pick.warning)}</p>` : "";
  if (booked) {
    const label = deal.photoSlotLabel || formatBookedLabel(step.values.datetime) || "Photo date scheduled";
    return `
      <div class="photo-booked">
        <span class="photo-when">${esc(label)}</span>
        ${deal.photoCalendarEventId ? `<span class="photo-invite">Invite sent</span>` : ""}
        <button class="ghost" type="button" data-photo-open="${deal.id}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">Change date</button>
        <button class="linkish photo-clear" type="button" data-photo-clear="${deal.id}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">Clear</button>
      </div>
      ${photoActions(deal, step, share)}
      ${warning}
    `;
  }
  if (photoUnavailable(step)) {
    return `
      <div class="photo-booked">
        <span class="photo-when">Seller not available for photos</span>
      </div>
      ${photoActions(deal, step, share)}
      ${warning}
    `;
  }
  if (deal.photosUrl) {
    return `
      <div class="photo-booked">
        <span class="photo-when">Photos provided via Photos link</span>
      </div>
      ${photoActions(deal, step, share)}
      ${warning}
    `;
  }
  return `
    ${photoActions(deal, step, share)}
    ${warning}
  `;
}

const SCAN_MAX_EDGE = 1800;
const SCAN_JPEG_QUALITY = 0.78;
let scanCameraStream = null;
let scanCameraStarting = false;

function uploadState() {
  return state.upload || {
    open: false,
    busy: false,
    draftId: "",
    fields: {},
    warning: "",
    reps: [],
    canAssignRep: false,
    error: "",
    mode: "upload",
    pages: [],
    camera: "idle",
    cameraNote: "",
    retakeIndex: null,
  };
}

function emptyUploadState(extra = {}) {
  return {
    open: true,
    busy: false,
    draftId: "",
    fields: { acquisitionsRep: defaultUploadRep(), signedDate: etToday() },
    warning: "",
    reps: [],
    canAssignRep: state.me?.role === "manager",
    error: "",
    mode: "upload",
    pages: [],
    camera: "idle",
    cameraNote: "",
    retakeIndex: null,
    ...extra,
  };
}

function stopScanCamera() {
  scanCameraStarting = false;
  scanCameraStream?.getTracks?.().forEach((track) => track.stop());
  scanCameraStream = null;
}

function revokeScanPages(pages) {
  (pages || []).forEach((page) => {
    if (page?.url) URL.revokeObjectURL(page.url);
  });
}

function jpegOrientation(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return 1;
  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    const marker = view.getUint16(offset);
    offset += 2;
    if (marker === 0xffe1) {
      if (offset + 8 > view.byteLength) return 1;
      const size = view.getUint16(offset);
      if (view.getUint32(offset + 2) !== 0x45786966) return 1;
      const little = view.getUint16(offset + 8) === 0x4949;
      const ifd = offset + 8 + view.getUint32(offset + 12, little);
      if (ifd + 2 > view.byteLength) return 1;
      const entries = view.getUint16(ifd, little);
      for (let i = 0; i < entries; i += 1) {
        const entry = ifd + 2 + i * 12;
        if (entry + 10 > view.byteLength) break;
        if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little) || 1;
      }
      return 1;
    }
    if ((marker & 0xff00) !== 0xff00) break;
    if (offset + 2 > view.byteLength) break;
    offset += view.getUint16(offset);
  }
  return 1;
}

function drawOrientedImage(source, width, height, orientation) {
  const canvas = document.createElement("canvas");
  const swap = orientation >= 5 && orientation <= 8;
  canvas.width = swap ? height : width;
  canvas.height = swap ? width : height;
  const ctx = canvas.getContext("2d");
  switch (orientation) {
    case 2: ctx.transform(-1, 0, 0, 1, width, 0); break;
    case 3: ctx.transform(-1, 0, 0, -1, width, height); break;
    case 4: ctx.transform(1, 0, 0, -1, 0, height); break;
    case 5: ctx.transform(0, 1, 1, 0, 0, 0); break;
    case 6: ctx.transform(0, 1, -1, 0, height, 0); break;
    case 7: ctx.transform(0, -1, -1, 0, height, width); break;
    case 8: ctx.transform(0, -1, 1, 0, 0, width); break;
    default: break;
  }
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

function enhanceScanCanvas(canvas) {
  const ctx = canvas.getContext("2d");
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const { data, width, height } = image;
  const hist = new Uint32Array(256);
  const lum = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    const y = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    lum[p] = y;
    hist[y] += 1;
  }
  const total = width * height;
  let lo = 0;
  let hi = 255;
  let acc = 0;
  const lowCut = total * 0.015;
  const highCut = total * 0.985;
  for (let i = 0; i < 256; i += 1) {
    acc += hist[i];
    if (acc >= lowCut) { lo = i; break; }
  }
  acc = 0;
  for (let i = 255; i >= 0; i -= 1) {
    acc += hist[i];
    if (acc >= total - highCut) { hi = i; break; }
  }
  if (hi <= lo + 12) {
    lo = 0;
    hi = 255;
  }
  const scale = 255 / (hi - lo);
  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    const y = lum[p] || 1;
    let stretched = Math.max(0, Math.min(255, Math.round((lum[p] - lo) * scale)));
    stretched = stretched < 140 ? Math.round(stretched * 0.9) : Math.min(255, Math.round(140 + (stretched - 140) * 1.14));
    const gain = stretched / y;
    data[i] = Math.max(0, Math.min(255, Math.round(data[i] * gain)));
    data[i + 1] = Math.max(0, Math.min(255, Math.round(data[i + 1] * gain)));
    data[i + 2] = Math.max(0, Math.min(255, Math.round(data[i + 2] * gain)));
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function canvasToJpegBlob(canvas, quality = SCAN_JPEG_QUALITY) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not save that scanned page."))), "image/jpeg", quality);
  });
}

async function decodeScanSource(blob) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, orientation: 1, close: () => bitmap.close?.() };
    } catch {
      // Fall through to Image + EXIF for browsers that reject the option.
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("That photo could not be read."));
      img.src = url;
    });
    let orientation = 1;
    if (blob.type === "image/jpeg" || blob.type === "image/jpg" || !blob.type) {
      orientation = jpegOrientation(await blob.arrayBuffer());
    }
    return { source: image, width: image.naturalWidth || image.width, height: image.naturalHeight || image.height, orientation, close: () => {} };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function processScanPage(blob) {
  const decoded = await decodeScanSource(blob);
  try {
    const oriented = drawOrientedImage(decoded.source, decoded.width, decoded.height, decoded.orientation);
    const edge = Math.max(oriented.width, oriented.height);
    let canvas = oriented;
    if (edge > SCAN_MAX_EDGE) {
      const scale = SCAN_MAX_EDGE / edge;
      canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(oriented.width * scale));
      canvas.height = Math.max(1, Math.round(oriented.height * scale));
      canvas.getContext("2d").drawImage(oriented, 0, 0, canvas.width, canvas.height);
    }
    enhanceScanCanvas(canvas);
    let jpeg = await canvasToJpegBlob(canvas);
    if (jpeg.size > 1.4 * 1024 * 1024) jpeg = await canvasToJpegBlob(canvas, 0.68);
    return jpeg;
  } finally {
    decoded.close();
  }
}

function attachScanVideo() {
  const video = document.getElementById("scan-video");
  if (!video || !scanCameraStream) return;
  if (video.srcObject !== scanCameraStream) video.srcObject = scanCameraStream;
  video.play?.().catch(() => {});
}

async function startScanCamera() {
  const upload = uploadState();
  if (!upload.open || upload.mode !== "scan" || upload.busy) return;
  if (scanCameraStream) {
    attachScanVideo();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    state.upload = { ...uploadState(), camera: "fallback", cameraNote: "Live camera is not available here. Photograph each page with the phone camera." };
    renderBoard();
    return;
  }
  if (scanCameraStarting) return;
  scanCameraStarting = true;
  state.upload = { ...uploadState(), camera: "starting", cameraNote: "Opening the rear camera…" };
  renderBoard();
  const request = navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  try {
    const stream = await Promise.race([
      request,
      new Promise((_, reject) => setTimeout(() => reject(new Error("camera-timeout")), 12000)),
    ]);
    if (!uploadState().open || uploadState().mode !== "scan") {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    scanCameraStream = stream;
    state.upload = { ...uploadState(), camera: "live", cameraNote: "" };
    renderBoard();
  } catch {
    request.then((late) => late.getTracks().forEach((track) => track.stop())).catch(() => {});
    stopScanCamera();
    state.upload = {
      ...uploadState(),
      camera: "fallback",
      cameraNote: "Camera permission was denied or the live camera is unavailable. Photograph each page with the phone camera.",
    };
    renderBoard();
  } finally {
    scanCameraStarting = false;
  }
}

async function addScanBlob(blob) {
  if (!blob) return;
  const upload = uploadState();
  if ((upload.pages || []).length >= 12 && upload.retakeIndex == null) {
    state.upload = { ...upload, error: "Scan 12 pages or fewer." };
    renderBoard();
    return;
  }
  const fallbackNote = upload.camera === "fallback" ? upload.cameraNote : "";
  state.upload = { ...upload, busy: true, error: "", cameraNote: "Cleaning page…" };
  renderBoard();
  try {
    const jpeg = await processScanPage(blob);
    const next = { ...(uploadState()) };
    const pages = [...(next.pages || [])];
    const page = { id: `${Date.now()}-${pages.length}`, blob: jpeg, url: URL.createObjectURL(jpeg) };
    if (next.retakeIndex != null && pages[next.retakeIndex]) {
      if (pages[next.retakeIndex].url) URL.revokeObjectURL(pages[next.retakeIndex].url);
      pages[next.retakeIndex] = page;
    } else {
      pages.push(page);
    }
    state.upload = { ...next, busy: false, pages, retakeIndex: null, error: "", cameraNote: next.camera === "fallback" ? fallbackNote : "" };
    renderBoard();
  } catch (error) {
    state.upload = { ...uploadState(), busy: false, error: error.message || "That page could not be scanned.", cameraNote: fallbackNote };
    renderBoard();
  }
}

async function captureScanFrame() {
  const video = document.getElementById("scan-video");
  if (!video || !video.videoWidth) {
    document.getElementById("scan-capture")?.click();
    return;
  }
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d").drawImage(video, 0, 0);
  const blob = await canvasToJpegBlob(canvas, 0.92);
  await addScanBlob(blob);
}

function moveScanPage(index, delta) {
  const upload = uploadState();
  const pages = [...(upload.pages || [])];
  const next = index + delta;
  if (next < 0 || next >= pages.length) return;
  [pages[index], pages[next]] = [pages[next], pages[index]];
  state.upload = { ...upload, pages, retakeIndex: null };
  renderBoard();
}

function removeScanPage(index) {
  const upload = uploadState();
  const pages = [...(upload.pages || [])];
  const [removed] = pages.splice(index, 1);
  if (removed?.url) URL.revokeObjectURL(removed.url);
  state.upload = { ...upload, pages, retakeIndex: null };
  renderBoard();
}

async function finishScanPages() {
  const upload = uploadState();
  const pages = upload.pages || [];
  if (!pages.length) {
    state.upload = { ...upload, error: "Scan at least one contract page." };
    renderBoard();
    return;
  }
  stopScanCamera();
  const files = pages.map((page, index) => new File([page.blob], `scan-page-${index + 1}.jpg`, { type: "image/jpeg" }));
  await extractUploadFiles(files, { fromScan: true });
}

function defaultUploadRep() {
  const roster = listedReps();
  const mine = String(state.me?.hbsName || state.me?.repName || "").trim();
  if (mine && roster.some((name) => name.toLowerCase() === mine.toLowerCase())) {
    return roster.find((name) => name.toLowerCase() === mine.toLowerCase());
  }
  if (state.me?.role !== "manager") return mine;
  return "";
}

function scanPageList(upload) {
  const pages = upload.pages || [];
  if (!pages.length) return "";
  return `
    <ol class="scan-pages">
      ${pages.map((page, index) => `
        <li class="scan-page">
          <img src="${esc(page.url)}" alt="Page ${index + 1}" />
          <strong>Page ${index + 1}</strong>
          <div class="scan-page-actions">
            <button class="ghost" type="button" data-scan-up="${index}" ${index === 0 ? "disabled" : ""}>Up</button>
            <button class="ghost" type="button" data-scan-down="${index}" ${index === pages.length - 1 ? "disabled" : ""}>Down</button>
            <button class="ghost" type="button" data-scan-retake="${index}">Retake</button>
            <button class="ghost" type="button" data-scan-remove="${index}">Remove</button>
          </div>
        </li>
      `).join("")}
    </ol>
  `;
}

function scanPanel(upload) {
  const pages = upload.pages || [];
  const live = upload.camera === "live";
  const fallback = upload.camera === "fallback" || upload.camera === "idle";
  const captureLabel = upload.retakeIndex != null ? `Retake page ${upload.retakeIndex + 1}` : (pages.length ? "Scan Next Page" : "Scan Page 1");
  return `
    <p class="sub">Scan each paper page with the rear camera. Keep the page flat and fill the frame.</p>
    ${upload.cameraNote ? `<p class="upload-warning">${esc(upload.cameraNote)}</p>` : ""}
    ${live ? `
      <div class="scan-viewfinder">
        <video id="scan-video" playsinline muted autoplay></video>
      </div>
      <button class="primary" type="button" id="scan-capture-frame" ${upload.busy ? "disabled" : ""}>${upload.busy ? "Cleaning page…" : captureLabel}</button>
    ` : ""}
    ${upload.camera === "starting" ? `<p class="sub">Opening the rear camera…</p>` : ""}
    <label class="drop upload-drop scan-capture-drop" id="scan-capture-drop">
      <input id="scan-capture" type="file" accept="image/*" capture="environment" />
      <span>${upload.busy ? "Cleaning page…" : (fallback || !live ? captureLabel : "Use phone camera")}</span>
    </label>
    ${pages.length ? `
      <div class="scan-finish">
        <button class="primary" type="button" id="scan-finish" ${upload.busy ? "disabled" : ""}>${upload.busy ? "Reading contract…" : "Finish Scan & Fill Details"}</button>
      </div>
    ` : ""}
    ${scanPageList(upload)}
  `;
}

function uploadModal() {
  const upload = uploadState();
  if (!upload.open) return "";
  const fields = upload.fields || {};
  const reps = upload.reps?.length ? upload.reps : (upload.canAssignRep ? listedReps() : [fields.acquisitionsRep || defaultUploadRep()].filter(Boolean));
  const preview = !!upload.draftId;
  const mode = upload.mode === "scan" ? "scan" : "upload";
  return `
    <div class="photo-modal upload-modal" role="dialog" aria-modal="true" aria-label="Upload Contract">
      <div class="photo-dialog upload-dialog${mode === "scan" && !preview ? " scan-dialog" : ""}${mode === "scan" && !preview && (upload.pages || []).length ? " has-pages" : ""}">
        <div class="photo-dialog-head">
          <strong>Upload / Scan Contract</strong>
          <button class="modal-close" type="button" data-upload-close aria-label="Close">× Close</button>
        </div>
        ${upload.error ? `<p class="upload-error">${esc(upload.error)}</p>` : ""}
        ${preview ? `
          ${upload.warning ? `<p class="upload-warning">${esc(upload.warning)}</p>` : `<p class="sub">Review the extracted fields, then save the deal.</p>`}
          <form class="form-card upload-form" id="upload-save">
            <label>Property Address<input name="propertyAddress" required value="${esc(fields.propertyAddress || "")}" /></label>
            <label>Acquisitions Rep
              <select name="acquisitionsRep" ${upload.canAssignRep ? "" : "disabled"}>
                ${reps.map((rep) => `<option ${rep === fields.acquisitionsRep ? "selected" : ""}>${esc(rep)}</option>`).join("")}
              </select>
            </label>
            <label>Seller Name(s)<input name="sellerName" value="${esc(fields.sellerName || "")}" /></label>
            <label>Seller Email(s)<input name="sellerEmail" value="${esc(fields.sellerEmail || "")}" /></label>
            <label>Purchase Price<input name="purchasePrice" inputmode="decimal" value="${esc(fields.purchasePrice || "")}" /></label>
            <label>Earnest Money<input name="earnestMoney" inputmode="decimal" value="${esc(fields.earnestMoney || "")}" /></label>
            <label>Closing Timeline (days)<input name="closingTimeline" inputmode="numeric" value="${esc(fields.closingTimeline || "")}" /></label>
            <label>Due Diligence (days)<input name="dueDiligence" inputmode="numeric" value="${esc(fields.dueDiligence || "")}" /></label>
            <label>Signed Date<input name="signedDate" type="date" value="${esc(fields.signedDate || etToday())}" /></label>
            <label>Photos link<input name="photosLink" type="url" placeholder="Optional" value="${esc(fields.photosLink || "")}" /></label>
            <button class="primary" type="submit" ${upload.busy ? "disabled" : ""}>${upload.busy ? "Saving…" : "Save deal"}</button>
          </form>
        ` : `
          <div class="upload-tabs" role="tablist" aria-label="Contract intake">
            <button class="upload-tab${mode === "scan" ? " active" : ""}" type="button" role="tab" aria-selected="${mode === "scan" ? "true" : "false"}" data-upload-mode="scan">Scan with Phone</button>
            <button class="upload-tab${mode === "upload" ? " active" : ""}" type="button" role="tab" aria-selected="${mode === "upload" ? "true" : "false"}" data-upload-mode="upload">Upload File</button>
          </div>
          ${mode === "scan" ? scanPanel(upload) : `
            <p class="sub">Drop or choose a signed Purchase Agreement. PDF or photos of each page.</p>
            <label class="drop upload-drop" id="upload-drop">
              <input id="upload-files" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,application/pdf,image/jpeg,image/png,image/webp,image/heic" multiple />
              <span>${upload.busy ? "Reading contract…" : "Drop PDF or photos here, or click to choose"}</span>
            </label>
          `}
        `}
      </div>
    </div>
  `;
}

function bindUploadContract() {
  document.getElementById("upload-contract")?.addEventListener("click", () => {
    stopScanCamera();
    revokeScanPages(uploadState().pages);
    state.upload = emptyUploadState();
    renderBoard();
  });
  document.querySelector("[data-upload-close]")?.addEventListener("click", closeUploadContract);
  document.querySelector(".upload-modal")?.addEventListener("click", (event) => {
    if (event.target.classList.contains("upload-modal")) closeUploadContract();
  });
  document.querySelectorAll("[data-upload-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      const mode = button.dataset.uploadMode === "scan" ? "scan" : "upload";
      const upload = uploadState();
      if (mode === upload.mode) return;
      if (mode === "upload") stopScanCamera();
      state.upload = { ...upload, mode, error: "", camera: mode === "scan" ? "idle" : "idle", cameraNote: "", retakeIndex: null };
      renderBoard();
      if (mode === "scan") startScanCamera();
    });
  });
  const input = document.getElementById("upload-files");
  const drop = document.getElementById("upload-drop");
  input?.addEventListener("change", () => {
    if (input.files?.length) extractUploadFiles(input.files);
  });
  drop?.addEventListener("dragover", (event) => {
    event.preventDefault();
    drop.classList.add("drag");
  });
  drop?.addEventListener("dragleave", () => drop.classList.remove("drag"));
  drop?.addEventListener("drop", (event) => {
    event.preventDefault();
    drop.classList.remove("drag");
    if (event.dataTransfer?.files?.length) extractUploadFiles(event.dataTransfer.files);
  });
  document.getElementById("scan-capture-frame")?.addEventListener("click", () => captureScanFrame());
  const scanInput = document.getElementById("scan-capture");
  scanInput?.addEventListener("change", () => {
    const file = scanInput.files?.[0];
    scanInput.value = "";
    if (file) addScanBlob(file);
  });
  document.getElementById("scan-finish")?.addEventListener("click", () => finishScanPages());
  document.querySelectorAll("[data-scan-remove]").forEach((button) => {
    button.addEventListener("click", () => removeScanPage(Number(button.dataset.scanRemove)));
  });
  document.querySelectorAll("[data-scan-retake]").forEach((button) => {
    button.addEventListener("click", () => {
      state.upload = { ...uploadState(), retakeIndex: Number(button.dataset.scanRetake) };
      if (uploadState().camera === "live") {
        renderBoard();
      } else {
        document.getElementById("scan-capture")?.click();
      }
    });
  });
  document.querySelectorAll("[data-scan-up]").forEach((button) => {
    button.addEventListener("click", () => moveScanPage(Number(button.dataset.scanUp), -1));
  });
  document.querySelectorAll("[data-scan-down]").forEach((button) => {
    button.addEventListener("click", () => moveScanPage(Number(button.dataset.scanDown), 1));
  });
  document.getElementById("upload-save")?.addEventListener("submit", saveUploadedContract);
  if (uploadState().open && uploadState().mode === "scan" && !uploadState().draftId) {
    if (scanCameraStream) attachScanVideo();
    else if (uploadState().camera === "idle") startScanCamera();
  }
}

function closeUploadContract() {
  stopScanCamera();
  revokeScanPages(uploadState().pages);
  state.upload = null;
  renderBoard();
}

async function extractUploadFiles(fileList, options = {}) {
  const files = [...fileList];
  const previous = uploadState();
  state.upload = { ...previous, open: true, busy: true, error: "" };
  renderBoard();
  const form = new FormData();
  files.forEach((file) => form.append("files", file, file.name));
  try {
    const { data } = await api("/api/contracts/extract", { method: "POST", body: form });
    stopScanCamera();
    revokeScanPages(previous.pages);
    state.upload = {
      open: true,
      busy: false,
      draftId: data.draftId,
      fields: data.fields || {},
      warning: data.warning || "",
      reps: data.reps || [],
      canAssignRep: !!data.canAssignRep,
      error: "",
      mode: options.fromScan ? "scan" : previous.mode || "upload",
      pages: [],
      camera: "idle",
      cameraNote: "",
      retakeIndex: null,
    };
    renderBoard();
  } catch (error) {
    state.upload = { ...uploadState(), open: true, busy: false, error: error.message };
    renderBoard();
    if (uploadState().mode === "scan") startScanCamera();
  }
}

async function saveUploadedContract(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const upload = uploadState();
  state.upload = { ...upload, busy: true, error: "" };
  renderBoard();
  try {
    const { data } = await api("/api/contracts/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        draftId: upload.draftId,
        propertyAddress: form.get("propertyAddress"),
        acquisitionsRep: form.get("acquisitionsRep") || upload.fields.acquisitionsRep,
        sellerName: form.get("sellerName"),
        sellerEmail: form.get("sellerEmail"),
        purchasePrice: form.get("purchasePrice"),
        earnestMoney: form.get("earnestMoney"),
        closingTimeline: form.get("closingTimeline"),
        dueDiligence: form.get("dueDiligence"),
        signedDate: form.get("signedDate"),
        photosLink: form.get("photosLink"),
        contractType: upload.fields.contractType,
      }),
    });
    state.upload = null;
    await loadBoard();
    state.highlight = data.deal.id;
    renderBoard();
    toast("Contract uploaded");
  } catch (error) {
    state.upload = { ...uploadState(), busy: false, error: error.message };
    renderBoard();
  }
}

function photoModal() {
  const dealId = Object.keys(state.photoPick).map(Number).find((id) => state.photoPick[id]?.open);
  if (!dealId) return "";
  const deal = state.deals.find((item) => item.id === dealId);
  const step = deal?.steps?.find((item) => item.key === "acq.photos");
  if (!deal || !step) return "";
  const share = !!photoPickState(dealId).share;
  return `
    <div class="photo-modal" role="dialog" aria-modal="true" aria-label="Pick scheduled date">
      <div class="photo-dialog">
        <div class="photo-dialog-head">
          <strong>Pick scheduled date</strong>
          <button class="modal-close" type="button" data-photo-close aria-label="Close">× Close</button>
        </div>
        ${photoCalendar(deal, step, share)}
        <div class="modal-fallback">
          <button class="ghost seller-unavailable${photoUnavailable(step) ? " selected" : ""}" type="button" data-photo-unavailable="${deal.id}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}"${unavailableButtonAttrs(photoUnavailable(step))}>No time works? Seller not available for photos</button>
        </div>
      </div>
    </div>
  `;
}

function etToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Indiana/Indianapolis" }).format(new Date());
}

function shiftMonth(year, month, delta) {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1 + delta, 1));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

function monthTitle(year, month) {
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));
}

function formatBookedLabel(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const local = text.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/);
  if (local) {
    const stamp = new Date(Date.UTC(Number(local[1]), Number(local[2]) - 1, Number(local[3]), 12, 0, 0));
    const day = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(stamp);
    const hour = Number(local[4]);
    const minute = local[5];
    const suffix = hour >= 12 ? "PM" : "AM";
    const hour12 = ((hour + 11) % 12) + 1;
    return `${day} · ${hour12}:${minute} ${suffix} ET`;
  }
  const instant = new Date(text);
  if (Number.isNaN(instant.getTime())) return text.replace("T", " ");
  const day = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/Indiana/Indianapolis" }).format(instant);
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/Indiana/Indianapolis" }).format(instant);
  return `${day} · ${time} ET`;
}

function addEtDays(dateStr, days) {
  const [year, month, day] = dateStr.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day + days, 12, 0, 0));
  return `${utc.getUTCFullYear()}-${String(utc.getUTCMonth() + 1).padStart(2, "0")}-${String(utc.getUTCDate()).padStart(2, "0")}`;
}

function photoWindow() {
  const today = etToday();
  return { start: today, end: addEtDays(today, 13), today };
}

function photoCalendar(deal, step, share) {
  const pick = photoPickState(deal.id);
  const days = pick.days || [];
  const byDate = new Map(days.map((item) => [item.date, item]));
  const window = photoWindow();
  const selected = pick.selectedDate || "";
  const day = selected ? byDate.get(selected) : null;
  const year = pick.monthYear || Number((selected || window.today).slice(0, 4));
  const month = pick.monthIndex || Number((selected || window.today).slice(5, 7));
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const lastDate = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const prev = shiftMonth(year, month, -1);
  const next = shiftMonth(year, month, 1);
  const prevKey = `${prev.year}-${String(prev.month).padStart(2, "0")}`;
  const nextKey = `${next.year}-${String(next.month).padStart(2, "0")}`;
  const startMonth = window.start.slice(0, 7);
  const endMonth = window.end.slice(0, 7);
  const cells = [];
  for (let i = 0; i < firstWeekday; i += 1) cells.push(`<span class="photo-cal-empty"></span>`);
  for (let dateNum = 1; dateNum <= lastDate; dateNum += 1) {
    const date = `${year}-${String(month).padStart(2, "0")}-${String(dateNum).padStart(2, "0")}`;
    const open = byDate.has(date);
    const inWindow = date >= window.start && date <= window.end;
    const disabled = !open || !inWindow || date < window.today;
    cells.push(`<button class="photo-cal-day ${open && !disabled ? "open" : ""} ${date === selected ? "active" : ""}" type="button" data-photo-day="${esc(date)}" data-deal="${deal.id}" ${disabled ? "disabled" : ""}>${dateNum}</button>`);
  }
  const loading = pick.loading ? `<p class="sub">Loading Nathan's schedule…</p>` : "";
  const error = pick.error ? `<p class="warn">${esc(pick.error)}</p>` : "";
  const empty = !pick.loading && !pick.error && !days.length ? `<p class="sub">No open photo times in the next 14 days.</p>` : "";
  return `
    <div class="photo-calendar" data-photo-picker="${deal.id}">
      <div class="photo-cal-head">
        <button class="ghost photo-cal-nav" type="button" data-photo-month="-1" data-deal="${deal.id}" ${prevKey < startMonth ? "disabled" : ""} aria-label="Previous month">‹</button>
        <strong>${esc(monthTitle(year, month))}</strong>
        <button class="ghost photo-cal-nav" type="button" data-photo-month="1" data-deal="${deal.id}" ${nextKey > endMonth ? "disabled" : ""} aria-label="Next month">›</button>
      </div>
      <div class="photo-cal-week">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((name) => `<span>${name}</span>`).join("")}</div>
      <div class="photo-cal-grid">${cells.join("")}</div>
      ${selected && day ? `<div class="photo-times">${(day.slots || []).map((slot) => `<button class="photo-chip" type="button" data-photo-slot="${esc(slot.startIso)}" data-end="${esc(slot.endIso)}" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">${esc(slot.label)}</button>`).join("")}</div>` : ""}
      ${loading}${error}${empty}
    </div>
  `;
}

function queuePhotoAvailability() {
  for (const deal of state.deals) {
    if (photoPickState(deal.id).open) loadPhotoAvailability(deal.id);
  }
}

function openPhotoCalendar(dealId, share = false, stepId = "") {
  const current = photoPickState(dealId);
  const today = etToday();
  state.photoPick[dealId] = {
    ...current,
    open: true,
    share: !!share,
    stepId: stepId || current.stepId || "",
    warning: "",
    monthYear: current.monthYear || Number(today.slice(0, 4)),
    monthIndex: current.monthIndex || Number(today.slice(5, 7)),
  };
  state.highlight = dealId;
  renderBoard();
  loadPhotoAvailability(dealId, true);
}

function closePhotoCalendar() {
  let changed = false;
  for (const [id, pick] of Object.entries(state.photoPick)) {
    if (!pick?.open) continue;
    state.photoPick[id] = { ...pick, open: false };
    changed = true;
  }
  if (changed) renderBoard();
}

async function markPhotoUnavailable(button) {
  const dealId = Number(button.dataset.deal);
  const selected = sellerUnavailableSelected(button);
  if (!selected && state.photoPick[dealId]) {
    state.photoPick[dealId] = { ...state.photoPick[dealId], open: false };
  }
  await saveStep(button.dataset.deal, button.dataset.step, "acq.photos", { sellerUnavailable: selected ? "" : "yes" }, null, button.dataset.share === "1");
}

async function loadPhotoAvailability(dealId, force = false) {
  const current = photoPickState(dealId);
  if (state.photoLoading.has(dealId)) return;
  if (!force && (current.days || current.error) && !current.loading) return;
  state.photoLoading.add(dealId);
  state.photoPick[dealId] = { ...current, loading: true, error: "", open: true };
  renderBoard();
  try {
    const { data } = await api(`/api/nathan-availability?days=14&dealId=${encodeURIComponent(dealId)}`);
    const days = data.days || [];
    const latest = photoPickState(dealId);
    const selectedDate = days.some((day) => day.date === latest.selectedDate) ? latest.selectedDate : "";
    const focus = selectedDate || days[0]?.date || etToday();
    const stillOpen = !!latest.open;
    state.photoPick[dealId] = {
      ...photoPickState(dealId),
      loading: false,
      days,
      selectedDate,
      error: "",
      open: stillOpen,
      monthYear: photoPickState(dealId).monthYear || Number(focus.slice(0, 4)),
      monthIndex: photoPickState(dealId).monthIndex || Number(focus.slice(5, 7)),
    };
  } catch (error) {
    state.photoPick[dealId] = {
      ...photoPickState(dealId),
      loading: false,
      days: [],
      error: error.message || "Could not load Nathan's live schedule right now. Please try refreshing.",
      open: !!photoPickState(dealId).open,
    };
  } finally {
    state.photoLoading.delete(dealId);
    renderBoard();
  }
}

async function pickPhotoSlot(button) {
  const dealId = button.dataset.deal;
  await saveStep(dealId, button.dataset.step, "acq.photos", {
    photoSlotStartIso: button.dataset.photoSlot,
    datetime: button.dataset.photoSlot,
  }, null, button.dataset.share === "1");
}

async function clearPhotoDate(button) {
  await saveStep(button.dataset.deal, button.dataset.step, "acq.photos", { clear: true }, null, button.dataset.share === "1");
}

function safeLink(value) {
  const text = String(value || "").trim();
  if (!/^https?:\/\//i.test(text)) return "";
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function notesCheckState(dealId) {
  const id = String(dealId);
  if (!state.notesCheck[id]) {
    const deal = state.deals.find((item) => String(item.id) === id);
    state.notesCheck[id] = {
      gen: 0,
      timer: 0,
      lastSaved: String(deal?.additionalNotes || "").trim(),
      status: "",
      pending: null,
      inFlight: null,
    };
  }
  return state.notesCheck[id];
}

function notesStatusLabel(status) {
  if (status === "saving") return "Saving...";
  if (status === "saved") return "Saved";
  if (status === "error") return "Could not save";
  return "";
}

function setNotesStatus(dealId, status) {
  const check = notesCheckState(dealId);
  check.status = status;
  const node = document.querySelector(`[data-notes-status="${dealId}"]`);
  if (!node) return;
  node.className = `notes-status${status === "saved" ? " saved" : ""}${status === "error" ? " error" : ""}`;
  node.textContent = notesStatusLabel(status);
}

function notesField(deal, share) {
  if (deal.sent) return "";
  const check = notesCheckState(deal.id);
  const status = notesStatusLabel(check.status);
  return `
    <section class="step">
      <h2>
        <span>Additional Notes</span>
        <span class="notes-status${check.status === "saved" ? " saved" : ""}${check.status === "error" ? " error" : ""}" data-notes-status="${deal.id}" aria-live="polite">${esc(status)}</span>
      </h2>
      <p class="sub">Optional. Add anything TC should know about the property, seller, access, or deal.</p>
      <textarea data-notes="${deal.id}" data-share="${share ? "1" : ""}" rows="4" maxlength="4000" placeholder="Optional notes for TC">${esc(deal.additionalNotes || "")}</textarea>
      <button class="ghost save-link" type="button" data-save-notes="${deal.id}" data-share="${share ? "1" : ""}">Save notes</button>
    </section>
  `;
}

function queueNotesAutosave(input, immediate) {
  const dealId = String(input.dataset.notes || "");
  const check = notesCheckState(dealId);
  if (check.timer) clearTimeout(check.timer);
  const share = input.dataset.share === "1";
  const run = () => {
    check.timer = 0;
    saveNotes(dealId, share).catch(() => {});
  };
  if (immediate) {
    check.timer = 0;
    run();
    return;
  }
  check.timer = setTimeout(run, NOTES_AUTOSAVE_MS);
}

async function flushDealNotes(dealId, share) {
  const input = document.querySelector(`textarea[data-notes="${dealId}"]`);
  if (!input) return;
  const check = notesCheckState(dealId);
  if (check.timer) {
    clearTimeout(check.timer);
    check.timer = 0;
  }
  await saveNotes(dealId, share);
}

function arvUnderwrittenQuestion(deal, step, share) {
  const answer = deal.arvUnderwritten || step?.values?.underwritten || "";
  return `
    <p class="sub arv-underwrite-q">Has it been underwritten within the last 2 weeks?</p>
    <div class="toggles">
      <button class="toggle${answer === "yes" ? " on-yes" : ""}" type="button" data-underwritten="yes" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}" aria-pressed="${answer === "yes" ? "true" : "false"}">Yes</button>
      <button class="toggle${answer === "no" ? " on-no" : ""}" type="button" data-underwritten="no" data-step="${step.id}" data-deal="${deal.id}" data-share="${share ? "1" : ""}" aria-pressed="${answer === "no" ? "true" : "false"}">No</button>
    </div>
    ${arvUnderwriteStatus(deal)}
  `;
}

function arvUnderwriteStatus(deal) {
  if ((deal.arvUnderwritten || "") !== "no") return "";
  if (deal.arvUnderwriteEmailSentAt) {
    return `<p class="arv-saved" id="arv-underwrite-status">Sent to Kane (kane@selltoltd.com) to underwrite</p>`;
  }
  if (!deal.arvSheetUrl) {
    return `<p class="sub" id="arv-underwrite-status">Add the ARV sheet link to send to Kane for underwriting</p>`;
  }
  if (deal.arvUnderwriteEmailError) {
    return `<p class="warn" id="arv-underwrite-status">${esc(deal.arvUnderwriteEmailError)}</p>`;
  }
  return "";
}

async function saveArvUnderwritten(button) {
  const deal = state.deals.find((item) => String(item.id) === String(button.dataset.deal));
  const current = deal?.arvUnderwritten || "";
  const choice = button.dataset.underwritten;
  const next = current === choice ? "" : choice;
  await saveStep(button.dataset.deal, button.dataset.step, "acq.arv", { underwritten: next }, null, button.dataset.share === "1");
}

function arvStatusLine(deal) {
  const warning = state.arvWarning?.dealId === deal.id
    ? (state.arvWarning.kind === "address"
      ? `<p class="arv-address-warn" id="arv-warning"><span aria-hidden="true">⚠</span> ${esc(state.arvWarning.message)}</p>`
      : `<p class="warn" id="arv-warning">${esc(state.arvWarning.message)}</p>`)
    : "";
  const status = state.arvStatus?.dealId === deal.id && state.arvStatus.message
    ? `<p class="${state.arvStatus.kind === "saved" ? "arv-saved" : "sub"}" id="arv-status">${esc(state.arvStatus.message)}</p>`
    : "";
  return `${status}${warning}`;
}

function queueArvAutosave(input, immediate) {
  const dealId = String(input.dataset.deal || "");
  const current = state.arvCheck[dealId] || {};
  if (current.timer) clearTimeout(current.timer);
  const run = () => saveLinkField(input);
  if (immediate) {
    state.arvCheck[dealId] = { ...current, timer: 0 };
    run();
    return;
  }
  state.arvCheck[dealId] = {
    ...current,
    timer: setTimeout(run, ARV_AUTOSAVE_MS),
  };
}

function queuePhotosAutosave(input, immediate) {
  const dealId = String(input.dataset.deal || "");
  const current = state.photosCheck[dealId] || {};
  if (current.timer) clearTimeout(current.timer);
  const run = () => saveLinkField(input);
  if (immediate) {
    state.photosCheck[dealId] = { ...current, timer: 0 };
    run();
    return;
  }
  state.photosCheck[dealId] = {
    ...current,
    timer: setTimeout(run, PHOTOS_AUTOSAVE_MS),
  };
}

function linkField(deal, field, saved, placeholder, openLabel, share) {
  const url = safeLink(saved);
  const editing = !url || state.editing?.[`${deal.id}:${field}`];
  if (!editing) {
    return `
      <p class="saved-link">
        <a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(openLabel)}</a>
        <button class="linkish" type="button" data-edit-link="${field}" data-deal="${deal.id}">Edit</button>
      </p>
    `;
  }
  return `
    <div class="link-row">
      <input data-link="${field}" data-deal="${deal.id}" data-share="${share ? "1" : ""}" data-saved="${esc(url)}" type="url" inputmode="url" placeholder="${esc(placeholder)}" value="${esc(url)}" />
      <button class="ghost save-link" type="button" data-save-link="${field}" data-deal="${deal.id}">Save</button>
    </div>
  `;
}

function detail(label, value) {
  if (!value && value !== 0) return "";
  return `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
}

function renderError(error) {
  app.innerHTML = `<main class="wrap"><div class="form-card"><h1>The deal desk did not open.</h1><p>${esc(error.message)}</p></div></main>`;
}

async function loadBoard() {
  const { data } = await api("/api/deals");
  state.deals = data.deals;
  state.reps = data.reps;
  state.boardLoaded = true;
}

function magicReturnTo() {
  const url = new URL(location.href);
  url.searchParams.delete("magic_error");
  return `${url.pathname}${url.search}${url.hash}` || "/";
}

function magicErrorMessage() {
  return String(new URLSearchParams(location.search).get("magic_error") || "").trim();
}

function workEmailReady(email) {
  const clean = String(email || "").trim().toLowerCase();
  const at = clean.lastIndexOf("@");
  if (at <= 0 || at !== clean.indexOf("@") || at === clean.length - 1) return false;
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  if (!local || /\s/.test(local) || local.includes("@")) return false;
  return domain === "selltoltd.com";
}

function promptWorkEmail(input, note, message) {
  if (note) note.textContent = message;
  input?.focus();
}

async function requestMagicLinkFrom(email, noteId) {
  const note = document.getElementById(noteId);
  const res = await fetch("/api/auth/magic-link", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, returnTo: magicReturnTo() }),
  });
  const data = await res.json().catch(() => ({}));
  if (!note) return;
  if (!res.ok) {
    note.textContent = data.error || "Could not send that sign-in link.";
    return;
  }
  note.textContent = data.message || "Check your inbox for a 1-click sign-in link.";
}

async function sendGmailLinkFrom(input, noteId) {
  const note = document.getElementById(noteId);
  const email = String(input?.value || "").trim();
  if (!email) {
    promptWorkEmail(input, note, "Enter your @selltoltd.com email, then tap Continue with Gmail link again.");
    return;
  }
  if (!workEmailReady(email)) {
    promptWorkEmail(input, note, "Use your @selltoltd.com email.");
    return;
  }
  await requestMagicLinkFrom(email, noteId);
}

function bindSignIn(prefillEmail = "") {
  const emailInput = document.querySelector('#account-form input[name="email"]');
  if (emailInput && prefillEmail) emailInput.value = prefillEmail;
  document.getElementById("account-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const res = await fetch("/api/auth/session", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: form.get("email"),
        password: form.get("password"),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      document.getElementById("account-error").textContent = data.error || "Could not sign in.";
      return;
    }
    state.deals = [];
    state.boardLoaded = false;
    await render();
  });
  document.getElementById("forgot-password")?.addEventListener("click", () => {
    renderRequestLink("reset", emailInput?.value || "");
  });
  document.getElementById("create-login")?.addEventListener("click", () => {
    renderRequestLink("setup", emailInput?.value || "");
  });
  document.getElementById("gmail-link")?.addEventListener("click", async () => {
    await sendGmailLinkFrom(emailInput, "account-error");
  });
}

async function renderLock(prefillEmail = "") {
  clearToasts();
  const magicError = magicErrorMessage();
  shell(`
    <div class="signin-wrap">
      <form class="form-card signin-card" id="account-form">
        <h1>Sign in to LTD Process</h1>
        <p class="sub">For LTD team members. Use your @selltoltd.com email.</p>
        <button class="gmail-link" type="button" id="gmail-link">
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M4 6.5h16v11H4z"/>
            <path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="m4.4 7 7.6 6 7.6-6"/>
          </svg>
          Continue with Gmail link
        </button>
        <p class="gmail-hint">Sends a 1-click sign-in link to your Gmail.</p>
        <div class="or-divider" role="separator"><span>or</span></div>
        <label>Work email<input name="email" type="email" autocomplete="username" placeholder="you@selltoltd.com" required /></label>
        <div class="password-field">
          <div class="label-row">
            <label for="signin-password">Password</label>
            <button class="auth-link" type="button" id="forgot-password">Forgot password?</button>
          </div>
          <input id="signin-password" name="password" type="password" autocomplete="current-password" required />
        </div>
        <button class="primary signin-submit" type="submit">Sign in</button>
        <p class="sub signin-note" id="account-error">${esc(magicError)}</p>
        <p class="signin-foot">First time here? <button class="auth-link" type="button" id="create-login">Create your login</button></p>
      </form>
    </div>
  `, false, false);
  bindSignIn(prefillEmail);
}

function renderRequestLink(purpose, prefillEmail = "") {
  const reset = purpose === "reset";
  shell(`
    <div class="signin-wrap">
      <form class="form-card signin-card" id="request-form">
        <h1>${reset ? "Reset your password" : "Set up your login"}</h1>
        <p class="sub">${reset ? "For @selltoltd.com team members only. Enter your team email and we will send a one-time reset link." : "For @selltoltd.com team members only. Enter your team email and we will send a one-time setup link."}</p>
        <label>Work email<input name="email" type="email" autocomplete="username" placeholder="you@selltoltd.com" required /></label>
        <button class="primary signin-submit" type="submit">${reset ? "Send reset link" : "Send setup link"}</button>
        <p class="auth-links"><button class="linkish" type="button" id="back-signin">Back to sign in</button></p>
        <p class="sub signin-note" id="account-error"></p>
      </form>
    </div>
  `, false, false);
  const requestEmail = document.querySelector('#request-form input[name="email"]');
  if (requestEmail && prefillEmail) requestEmail.value = prefillEmail;
  document.getElementById("back-signin").addEventListener("click", () => renderLock(prefillEmail));
  document.getElementById("request-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const res = await fetch("/api/auth/request-link", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: form.get("email"), purpose }),
    });
    const data = await res.json().catch(() => ({}));
    const note = document.getElementById("account-error");
    if (!res.ok) {
      note.textContent = data.error || "Could not send that link.";
      return;
    }
    note.textContent = data.message || "If that email is on the team list, we sent a setup link. Check your inbox.";
  });
}

async function renderTaskSetup(status) {
  const magicError = magicErrorMessage();
  shell(`
    <div class="signin-wrap">
      <form class="form-card signin-card" id="task-setup-form">
        <h1>Set up password to open this checklist</h1>
        <p class="sub">For @selltoltd.com team members only. This deal link cannot create a password. Enter your team email and we will send a one-time setup link. After you have a password, sign in here.</p>
        <button class="gmail-link" type="button" id="gmail-link">
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M4 6.5h16v11H4z"/>
            <path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="m4.4 7 7.6 6 7.6-6"/>
          </svg>
          Continue with Gmail link
        </button>
        <p class="gmail-hint">Sends a 1-click sign-in link to your Gmail.</p>
        <div class="or-divider" role="separator"><span>or</span></div>
        <label>Work email<input name="email" type="email" autocomplete="username" placeholder="you@selltoltd.com" value="${esc(status.email || "")}" required /></label>
        <button class="primary signin-submit" type="submit">Send setup link</button>
        <p class="auth-links">
          <button class="auth-link" type="button" id="forgot-password">Forgot password?</button>
          <button class="linkish" type="button" id="task-signin">Already have a password? Sign in</button>
        </p>
        <p class="sub signin-note" id="account-error">${esc(magicError)}</p>
      </form>
    </div>
  `, false, false);
  document.getElementById("gmail-link")?.addEventListener("click", async () => {
    const emailInput = document.querySelector('#task-setup-form input[name="email"]');
    await sendGmailLinkFrom(emailInput, "account-error");
  });
  document.getElementById("forgot-password")?.addEventListener("click", () => {
    const email = document.querySelector('#task-setup-form input[name="email"]')?.value || "";
    renderRequestLink("reset", email);
  });
  document.getElementById("task-signin")?.addEventListener("click", () => renderLock(status.email || ""));
  document.getElementById("task-setup-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const res = await fetch("/api/auth/request-link", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: form.get("email"), purpose: "setup" }),
    });
    const data = await res.json().catch(() => ({}));
    const note = document.getElementById("account-error");
    if (!res.ok) {
      note.textContent = data.error || "Could not send that link.";
      return;
    }
    note.textContent = data.message || "If that email is on the team list, we sent a setup link. Check your inbox.";
  });
}

async function renderShareGate(token) {
  const res = await fetch(`/api/checklist/${encodeURIComponent(token)}/login`, { credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    renderError(new Error(data.error || "This checklist link is not on a deal."));
    return;
  }
  if (data.needsSetup) {
    await renderTaskSetup(data);
    return;
  }
  await renderLock(data.email || "");
}

async function renderClaimPassword(token) {
  const res = await fetch(`/api/auth/setup-link/${encodeURIComponent(token)}`, { credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    shell(`
      <div class="signin-wrap">
        <div class="form-card signin-card">
          <h1>This link is no longer valid</h1>
          <p class="sub">${esc(data.error || "This setup link is invalid or has expired.")}</p>
          <p class="auth-links"><a class="linkish" href="/">Back to sign in</a></p>
        </div>
      </div>
    `, false, false);
    return;
  }
  const reset = data.purpose === "reset";
  shell(`
    <div class="signin-wrap">
      <form class="form-card signin-card" id="claim-form">
        <h1>${reset ? "Set a new password" : "Set your password"}</h1>
        <p class="sub">Choose a password with at least 10 characters.</p>
        <label>Work email<input name="email" type="email" value="${esc(data.email || "")}" readonly /></label>
        <label>Password<input name="password" type="password" autocomplete="new-password" minlength="10" required /></label>
        <label>Confirm password<input name="confirm" type="password" autocomplete="new-password" minlength="10" required /></label>
        <button class="primary signin-submit" type="submit">${reset ? "Save password" : "Create login"}</button>
        <p class="sub signin-note" id="account-error"></p>
      </form>
    </div>
  `, false, false);
  document.getElementById("claim-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const save = await fetch("/api/auth/setup-link", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        password: form.get("password"),
        confirm: form.get("confirm"),
      }),
    });
    const saved = await save.json().catch(() => ({}));
    if (!save.ok) {
      document.getElementById("account-error").textContent = saved.error || "Could not save that password.";
      return;
    }
    location.assign("/");
  });
}

async function render() {
  try {
    state.route = currentRoute();
    if (state.route.name === "setup") {
      await renderClaimPassword(state.route.token);
      return;
    }
    if (state.route.name === "share") {
      const { data } = await api(`/api/checklist/${encodeURIComponent(state.route.token)}`);
      if (data.sent) {
        state.deals = [];
        state.boardLoaded = false;
        location.assign("/#/sent");
        return;
      }
      state.deals = [data];
      state.highlight = data.id;
      renderBoard();
      return;
    }
    const me = await api("/api/me");
    state.me = me.data;
    if (!state.boardLoaded) await loadBoard();
    if (state.route.name === "deal") {
      const match = state.deals.find((item) => String(item.id) === String(state.route.id));
      state.highlight = match?.id || Number(state.route.id);
      if (match?.sent) {
        location.hash = "#/sent";
        return;
      }
    } else {
      state.highlight = null;
    }
    renderBoard();
  } catch (error) {
    if (error.status === 401) {
      if (state.route?.name === "share") {
        await renderShareGate(state.route.token);
        return;
      }
      await renderLock();
      return;
    }
    renderError(error);
  }
}

async function saveStep(dealId, stepId, key, values, file, share) {
  const body = new FormData();
  body.set("payload", JSON.stringify(values));
  body.set("step", key);
  if (file) body.append("files", file);
  const url = dealWriteUrl(share, `/api/deals/${dealId}/tasks/${stepId}/submit`, "/submit", dealId);
  try {
    const { data, status } = await api(url, { method: "POST", body });
    const unselectingUnavailable = values.sellerUnavailable === "";
    const savingUnderwritten = key === "acq.arv" && Object.prototype.hasOwnProperty.call(values, "underwritten");
    if (status === 422 && unselectingUnavailable && data.deal) toast("Saved");
    else if (status === 422 && savingUnderwritten && data.deal) toast("Saved");
    else if (status === 422) toast(data.missing?.[0]?.message || data.error || "Still needs an answer");
    else if (data.deal) toast("Saved");
    if (data.deal) {
      state.deal = data.deal;
      state.deals = state.deals.map((deal) => deal.id === data.deal.id ? data.deal : deal);
      if (!state.deals.some((deal) => deal.id === data.deal.id)) state.deals.unshift(data.deal);
      if (key === "acq.photos" && (data.deal.photoCalendarEventId || data.deal.photoSlotStartIso || values.sellerUnavailable)) {
        state.photoPick[data.deal.id] = { open: false, warning: "" };
      }
      if (key === "acq.photos" && values.clear) {
        delete state.photoPick[data.deal.id];
      }
      if (key === "acq.openhouse") {
        state.openHouse = null;
        if (state.housePick[data.deal.id]) state.housePick[data.deal.id] = { ...state.housePick[data.deal.id], open: false, warning: "" };
      }
    }
    await render();
  } catch (error) {
    if (error.status === 409 && (error.code === "slot_unavailable" || error.code === "day_full" || /no longer open/.test(error.message) || /already has 3 open houses/.test(error.message))) {
      if (key === "acq.openhouse") {
        state.housePick[Number(dealId)] = {
          ...(state.housePick[Number(dealId)] || {}),
          open: true,
          warning: error.message || "That time is no longer open on Kane's schedule. Please pick another open time.",
        };
        state.openHouse = { open: true, dealId: Number(dealId) };
        await loadOpenHouseAvailability(Number(dealId), true);
        return;
      }
      state.photoPick[Number(dealId)] = {
        ...(state.photoPick[Number(dealId)] || {}),
        open: true,
        warning: error.message || "That time is no longer open on Nathan's schedule. Please pick another open time.",
      };
      await loadPhotoAvailability(Number(dealId), true);
      return;
    }
    toast(error.message);
  }
}

function stepValues(stepId) {
  for (const deal of state.deals) {
    const step = deal.steps?.find((item) => String(item.id) === String(stepId));
    if (step) return { ...(step.values || {}) };
  }
  return {};
}

async function onChoice(event) {
  const button = event.currentTarget;
  const values = stepValues(button.dataset.step);
  const choice = button.dataset.choice;
  if (choice === "yes" || choice === "no") values.answer = choice;
  if (choice === "asked-yes" || choice === "asked-no") {
    values.answer = "no";
    values.asked = choice === "asked-yes" ? "yes" : "no";
  }
  if (values.answer === "yes") {
    const input = document.querySelector(`[data-when="${button.dataset.step}"]`);
    values.datetime = input?.value || values.datetime || "";
    if (!values.datetime) {
      state.deals = state.deals.map((deal) => String(deal.id) !== String(button.dataset.deal) ? deal : {
        ...deal,
        steps: deal.steps.map((step) => String(step.id) === String(button.dataset.step) ? { ...step, values } : step),
      });
      state.highlight = Number(button.dataset.deal);
      renderBoard();
      return;
    }
  }
  await saveStep(button.dataset.deal, button.dataset.step, button.dataset.key, values, null, button.dataset.share === "1");
}

function wireDrops() {
  document.querySelectorAll("[data-drop]").forEach((zone) => {
    const input = zone.querySelector("input[type=file]");
    zone.addEventListener("dragover", (event) => event.preventDefault());
    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      const file = event.dataTransfer.files?.[0];
      if (file) sendFile(input, file);
    });
    input.addEventListener("change", () => {
      if (input.files?.[0]) sendFile(input, input.files[0]);
    });
  });
}

async function sendFile(input, file) {
  await saveStep(input.dataset.deal, input.dataset.file, input.dataset.key, {}, file, input.dataset.share === "1");
}

async function saveLinkField(input) {
  const field = input.dataset.link;
  const value = input.value.trim();
  const saved = input.dataset.saved || "";
  const dealId = String(input.dataset.deal || "");
  if (field === "arv") {
    const check = state.arvCheck[dealId] || {};
    if (check.inFlight && check.value === value) return;
    if (check.value === value && (check.status === "saved" || check.status === "private") && value === saved) return;
    if (check.value === value && check.status === "saved" && value === (check.savedValue || saved)) return;
  }
  if (field === "photos") {
    const check = state.photosCheck[dealId] || {};
    if (check.inFlight && check.value === value) return;
    if (check.value === value && check.status === "saved" && value === (check.savedValue || saved)) return;
  }
  if (input.dataset.saving === "1" && field !== "arv" && field !== "photos") return;
  if (value === saved || (!value && !saved)) {
    if (field === "arv" && value && value === saved) {
      state.arvStatus = { dealId: Number(dealId), kind: "saved", message: "Saved" };
      if (state.arvWarning?.kind !== "address") state.arvWarning = null;
    }
    return;
  }
  if (value && !safeLink(value)) {
    if (field === "arv") {
      state.arvWarning = { dealId: Number(dealId), message: "Paste a link that starts with http:// or https://" };
      state.arvStatus = null;
      const typed = value;
      renderBoard();
      const again = document.querySelector(`[data-link="arv"][data-deal="${dealId}"]`);
      if (again) again.value = typed;
      return;
    }
    toast("Paste a link that starts with http:// or https://");
    return;
  }
  input.dataset.saving = "1";
  if (field === "photos") {
    state.photosCheck[dealId] = { ...(state.photosCheck[dealId] || {}), inFlight: true, value, status: "saving" };
  }
  if (field === "arv") {
    state.arvCheck[dealId] = { ...(state.arvCheck[dealId] || {}), inFlight: true, value, status: "checking" };
    state.arvStatus = { dealId: Number(dealId), kind: "checking", message: "Checking link..." };
    state.arvWarning = null;
    const statusNode = document.querySelector("#arv-status") || document.querySelector("#arv-warning");
    if (statusNode) {
      statusNode.id = "arv-status";
      statusNode.className = "sub";
      statusNode.textContent = "Checking link...";
    } else {
      renderBoard();
      const again = document.querySelector(`[data-link="arv"][data-deal="${dealId}"]`);
      if (again) {
        again.value = value;
        again.focus();
      }
    }
  }
  try {
    const share = input.dataset.share === "1";
    const url = dealWriteUrl(share, `/api/deals/${input.dataset.deal}/links`, "/links", input.dataset.deal);
    const body = field === "arv" ? { arvSheetUrl: value } : { photosUrl: value };
    const { data } = await api(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    state.deals = state.deals.map((deal) => deal.id === data.id ? data : deal);
    if (state.editing) delete state.editing[`${data.id}:${field}`];
    if (field === "arv") {
      state.arvStatus = { dealId: data.id, kind: "saved", message: "Saved" };
      state.arvWarning = data.arvAddressWarning
        ? { dealId: data.id, kind: "address", message: data.arvAddressWarning }
        : null;
      state.arvCheck[dealId] = { inFlight: false, value, savedValue: value, status: "saved" };
    }
    if (field === "photos") {
      state.photosCheck[dealId] = { inFlight: false, value, savedValue: value, status: "saved" };
    }
    state.highlight = data.id;
    if (field !== "arv") toast(value ? "Link saved" : "Link cleared");
    renderBoard();
  } catch (error) {
    input.dataset.saving = "";
    if (field === "photos") {
      state.photosCheck[dealId] = { inFlight: false, value, status: "error" };
    }
    if (field === "arv") {
      const typed = value;
      state.arvCheck[dealId] = { inFlight: false, value, status: "private" };
      state.arvWarning = {
        dealId: Number(dealId),
        message: error.message,
      };
      state.arvStatus = null;
      renderBoard();
      const again = document.querySelector(`[data-link="arv"][data-deal="${dealId}"]`);
      if (again) again.value = typed;
      return;
    }
    toast(error.message);
  }
}

async function saveNotes(dealId, share) {
  const input = document.querySelector(`textarea[data-notes="${dealId}"]`);
  if (!input) return;
  const check = notesCheckState(dealId);
  if (check.timer) {
    clearTimeout(check.timer);
    check.timer = 0;
  }
  const text = input.value.trim();
  if (check.inFlight && check.pending === text) {
    await check.inFlight;
    return;
  }
  if (text === check.lastSaved && !(check.inFlight && check.pending !== text)) {
    if (check.inFlight) await check.inFlight;
    const current = document.querySelector(`textarea[data-notes="${dealId}"]`);
    if (current && current.value.trim() === check.lastSaved && check.status !== "error") {
      if (check.status === "saving") setNotesStatus(dealId, "saved");
    }
    return;
  }
  const gen = ++check.gen;
  check.pending = text;
  setNotesStatus(dealId, "saving");
  const url = dealWriteUrl(share, `/api/deals/${dealId}/notes`, "/notes", dealId);
  const work = (async () => {
    try {
      const { data } = await api(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ additionalNotes: text }),
      });
      if (notesCheckState(dealId).gen !== gen) {
        const current = document.querySelector(`textarea[data-notes="${dealId}"]`);
        const staleSaved = String(data.additionalNotes || "").trim();
        if (current && current.value.trim() !== staleSaved) {
          notesCheckState(dealId).lastSaved = staleSaved;
          saveNotes(dealId, share).catch(() => {});
        }
        return;
      }
      const saved = String(data.additionalNotes || "").trim();
      check.lastSaved = saved;
      state.deals = state.deals.map((deal) => deal.id === data.id ? { ...deal, additionalNotes: data.additionalNotes || "" } : deal);
      if (!state.deals.some((deal) => deal.id === data.id)) state.deals.unshift(data);
      const current = document.querySelector(`textarea[data-notes="${dealId}"]`);
      if (current && current.value.trim() !== saved) {
        setNotesStatus(dealId, "");
        return;
      }
      setNotesStatus(dealId, "saved");
    } catch (error) {
      if (notesCheckState(dealId).gen !== gen) return;
      setNotesStatus(dealId, "error");
      toast(error.message);
      throw error;
    } finally {
      const latest = notesCheckState(dealId);
      if (latest.gen === gen) {
        latest.inFlight = null;
        latest.pending = null;
      }
    }
  })();
  check.inFlight = work;
  await work;
}

async function changeRep(select) {
  const { data } = await api(`/api/deals/${select.dataset.setRep}/rep`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hbsName: select.value }),
  });
  state.deal = data;
  state.deals = state.deals.map((deal) => deal.id === data.id ? data : deal);
  toast("Acquisitions rep updated");
  render();
}

async function markSent(event) {
  const button = event.currentTarget;
  const id = button.dataset.send;
  const share = button.dataset.share === "1";
  button.disabled = true;
  try {
    await flushDealNotes(id, share);
  } catch (error) {
    button.disabled = !button.classList.contains("ready");
    toast(error.message);
    return;
  }
  const sentUrl = dealWriteUrl(share, `/api/deals/${id}/sent`, "/sent", id);
  let data;
  try {
    ({ data } = await api(sentUrl, { method: "POST" }));
  } catch (error) {
    button.disabled = !button.classList.contains("ready");
    toast(error.message);
    return;
  }
  state.deals = state.deals.map((deal) => deal.id === data.id ? data : deal);
  state.highlight = null;
  state.expandedSent.delete(data.id);
  const note = handoffNote(data.emailStatus);
  const undo = async () => {
    const undone = await api(sentUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ undo: true }),
    });
    state.deals = state.deals.map((deal) => deal.id === undone.data.id ? undone.data : deal);
    state.highlight = undone.data.id;
    if (location.pathname.startsWith("/task/")) location.assign("/#/");
    else render();
    toast("Back on the list");
  };
  if (share || location.pathname.startsWith("/task/")) {
    rememberToast(note, data.id, data.emailStatus?.sent ? undefined : 10000);
    state.deals = [];
    state.boardLoaded = false;
    location.assign("/#/");
    return;
  }
  renderBoard();
  toast(note, undo, data.emailStatus?.sent ? undefined : 10000);
}

function handoffNote(status) {
  if (status?.sent) return `Sent to TC Docs — handoff email sent to ${status.to}`;
  if (status?.reason) return `Sent to TC Docs — ${status.reason}`;
  return "Sent to TC Docs";
}

async function boot() {
  window.addEventListener("hashchange", render);
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (state.upload?.open) {
      event.preventDefault();
      closeUploadContract();
      return;
    }
    if (state.openHouse?.open || Object.values(state.housePick).some((pick) => pick?.open)) {
      event.preventDefault();
      closeOpenHouseModal();
      return;
    }
    if (Object.values(state.photoPick).some((pick) => pick?.open)) {
      event.preventDefault();
      closePhotoCalendar();
    }
  });
  await render();
}

boot();
