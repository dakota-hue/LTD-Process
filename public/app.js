const app = document.querySelector("#app");
const state = { route: { name: "board" }, deals: [], reps: [], filter: "all", rep: "all", taskRep: "Dakota", deal: null, toast: "" };

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const money = (value) => (value === null || value === undefined || value === "" ? "" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Number(value)));

function currentRoute() {
  const match = location.pathname.match(/^\/task\/([^/]+)\/?$/);
  if (match) return { name: "share", token: decodeURIComponent(match[1]) };
  const parts = (location.hash.replace(/^#/, "") || "/").split("/").filter(Boolean);
  if (!parts.length || parts[0] === "acquisitions") return { name: "board" };
  if (parts[0] === "new") return { name: "new" };
  if (parts[0] === "tasks") return { name: "tasks" };
  if (parts[0] === "d" && parts[1]) return { name: "deal", id: parts[1] };
  return { name: "board" };
}

async function api(url, options = {}) {
  const res = await fetch(url, { credentials: "same-origin", ...options });
  const text = await res.text();
  if (text.includes("/__cursor/sign-in")) {
    location.assign("/__cursor/sign-in?return_to=%2F");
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
  if (!res.ok && res.status !== 422) throw new Error(data.error || `Request failed (${res.status}).`);
  return { status: res.status, data };
}

function toast(message) {
  state.toast = message;
  const node = document.createElement("div");
  node.className = "toast";
  node.textContent = message;
  document.body.appendChild(node);
  setTimeout(() => node.remove(), 2400);
}

function shell(body, share = false) {
  const nav = [
    ["/#/", "Acquisitions", "board"],
    ["/#/new", "New Contract", "new"],
    ["/#/tasks", "My Tasks", "tasks"],
  ];
  app.innerHTML = `
    <header class="top">
      <div class="top-inner">
        <a class="brand" href="/#/">
          <img src="/brand/white-ltd-logo.png" alt="LTD Property Group" />
          <span>LTD Process</span>
        </a>
        ${share ? "" : `<nav class="nav">${nav.map(([href, label, name]) => `<a class="${state.route.name === name ? "active" : ""}" href="${href}">${label}</a>`).join("")}</nav>`}
      </div>
    </header>
    <main class="wrap">${body}</main>
  `;
  document.querySelectorAll("[data-copy]").forEach((button) => button.addEventListener("click", () => copyLink(button.dataset.copy)));
  document.querySelectorAll("[data-filter]").forEach((button) => button.addEventListener("click", () => { state.filter = button.dataset.filter; render(); }));
  document.querySelectorAll("[data-rep]").forEach((select) => select.addEventListener("change", () => { state.rep = select.value; render(); }));
  document.querySelectorAll("form[data-form]").forEach((form) => form.addEventListener("submit", onSubmit));
  document.querySelectorAll("[data-choice]").forEach((button) => button.addEventListener("click", onChoice));
  document.querySelectorAll("[data-send]").forEach((button) => button.addEventListener("click", markSent));
  document.querySelectorAll("[data-task-rep]").forEach((select) => select.addEventListener("change", () => { state.taskRep = select.value; render(); }));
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

function dealCard(deal) {
  return `
    <article class="card deal">
      <div>
        <h3>${esc(deal.address)}</h3>
        <p class="meta">${esc(deal.rep || "Unassigned")}${deal.date ? ` · ${esc(deal.date)}` : ""}${deal.price ? ` · ${esc(money(deal.price))}` : ""}</p>
      </div>
      <div class="statuses">${deal.steps.map(statusPill).join("")}</div>
      <div class="card-foot">
        <a class="open" href="/#/d/${deal.id}">Open →</a>
        <button class="linkish" type="button" data-copy="${esc(deal.repToken)}">Copy Rep Link</button>
      </div>
    </article>
  `;
}

function filteredDeals() {
  return state.deals.filter((deal) => {
    if (state.rep !== "all" && deal.rep !== state.rep) return false;
    if (state.filter === "needs") return !deal.sent && deal.complete < 3;
    if (state.filter === "ready") return deal.ready;
    return true;
  });
}

function renderBoard() {
  const deals = filteredDeals();
  const reps = ["all", ...new Set(state.deals.map((deal) => deal.rep).filter(Boolean))];
  shell(`
    <div class="page-head">
      <div>
        <h1>Acquisitions</h1>
        <p class="sub">Complete the 3 required items on each signed contract before handing off to TC.</p>
      </div>
      <a class="primary" href="/#/new">+ New Contract</a>
    </div>
    <h2 class="dept">ACQ</h2>
    <span class="dept-bar"></span>
    <div class="filters">
      ${["all", "needs", "ready"].map((id) => `<button class="pill ${state.filter === id ? "active" : ""}" type="button" data-filter="${id}">${id === "all" ? "All" : id === "needs" ? "Needs Items" : "Ready for TC"}</button>`).join("")}
      <select class="pill" data-rep>${reps.map((rep) => `<option value="${esc(rep)}" ${rep === state.rep ? "selected" : ""}>${rep === "all" ? "All reps" : esc(rep)}</option>`).join("")}</select>
    </div>
    ${deals.length ? `<div class="grid">${deals.map(dealCard).join("")}</div>` : `<p class="empty">No acquisitions files in this view.</p>`}
  `);
}

function renderNew() {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Indiana/Indianapolis" }).format(new Date());
  shell(`
    <form class="form-card center" data-form="new">
      <div>
        <h1>New Contract</h1>
        <p class="sub">Contract signed in LTD AutoDoc. This opens the acquisitions checklist.</p>
      </div>
      <label>Property address<input name="street" required placeholder="1825 Main St" /></label>
      <label>Acquisitions rep<select name="hbsName" required><option value="">Choose a rep</option>${state.reps.map((rep) => `<option>${esc(rep)}</option>`).join("")}</select></label>
      <label>Purchase price<input name="purchasePrice" inputmode="decimal" placeholder="Optional" /></label>
      <label>Contract date<input name="dateUc" type="date" value="${today}" /></label>
      <label>Signed purchase agreement<input name="file" type="file" /></label>
      <button class="primary" type="submit">Create acquisitions file</button>
    </form>
  `);
}

function stepCard(deal, step, index, share) {
  const yes = step.values.answer === "yes";
  const no = step.values.answer === "no";
  if (step.key === "acq.arv") {
    return `
      <section class="step">
        <h2><span><i class="num">${index + 1}</i>ARV Sheet</span>${step.done ? `<span class="check">Complete</span>` : ""}</h2>
        <p class="sub">Upload the ARV sheet filled out with the condition of the property.</p>
        ${step.file ? `<p class="fileline"><a href="${esc(step.file.url)}">${esc(step.file.name)}</a><span class="check">On file</span></p>` : ""}
        <label class="drop" data-drop="${step.id}">
          <strong>${step.file ? "Replace the ARV sheet" : "Drop the ARV sheet here"}</strong>
          <span>or click to choose a file</span>
          <input data-file="${step.id}" data-key="${step.key}" data-deal="${deal.id}" data-share="${share ? "1" : ""}" type="file" hidden />
        </label>
      </section>
    `;
  }
  const title = step.key === "acq.photos" ? "Photos Scheduled?" : "Open House Scheduled?";
  return `
    <section class="step">
      <h2><span><i class="num">${index + 1}</i>${title}</span>${step.done ? `<span class="check">Complete</span>` : ""}</h2>
      <div class="toggles">
        <button class="toggle ${yes ? "on-yes" : ""}" type="button" data-choice="yes" data-step="${step.id}" data-key="${step.key}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">Yes</button>
        <button class="toggle ${no ? "on-no" : ""}" type="button" data-choice="no" data-step="${step.id}" data-key="${step.key}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">No</button>
      </div>
      ${yes ? `<label>Date and time<input data-when="${step.id}" type="datetime-local" value="${esc(step.values.datetime)}" /></label>` : ""}
      ${no ? `<p class="sub">Did you ask?</p><div class="toggles">
        <button class="toggle ${step.values.asked === "yes" ? "on-yes" : ""}" type="button" data-choice="asked-yes" data-step="${step.id}" data-key="${step.key}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">Yes</button>
        <button class="toggle ${step.values.asked === "no" ? "on-no" : ""}" type="button" data-choice="asked-no" data-step="${step.id}" data-key="${step.key}" data-deal="${deal.id}" data-share="${share ? "1" : ""}">No</button>
      </div>` : ""}
    </section>
  `;
}

function checklist(deal, share) {
  const pill = deal.sent ? "Sent to TC" : deal.ready ? "Ready for TC" : `${deal.complete} of 3 complete`;
  return `
    <article class="summary">
      <div class="row">
        <div>
          <h1>${esc(deal.address)}</h1>
          <p class="sub">${esc(deal.rep || "Unassigned")}${deal.date ? ` · ${esc(deal.date)}` : ""}</p>
        </div>
        <span class="status ${deal.ready || deal.sent ? "done" : "wait"}">${esc(pill)}</span>
      </div>
      <button class="ghost" type="button" data-copy="${esc(deal.repToken)}">Copy Rep Link</button>
    </article>
    <div class="steps">${deal.steps.map((step, index) => stepCard(deal, step, index, share)).join("")}</div>
    ${deal.ready ? `<div class="banner"><strong>All 3 Acquisitions items complete — Ready for TC</strong>${share ? "" : `<button class="primary" type="button" data-send="${deal.id}">Mark Sent to TC</button>`}</div>` : ""}
    ${deal.sent ? `<div class="banner"><strong>Sent to TC</strong><span class="sub">This stayed in the app. Nothing was emailed.</span></div>` : ""}
  `;
}

function renderDeal() {
  shell(`<div class="wide">${state.deal ? checklist(state.deal, false) : `<p class="empty">This file is not on the board.</p>`}</div>`);
}

function renderShare() {
  shell(`<div class="wide">${state.deal ? checklist(state.deal, true) : `<p class="empty">This rep link is not on a deal.</p>`}</div>`, true);
}

function renderTasks() {
  const reps = state.reps.length ? state.reps : [...new Set(state.deals.map((deal) => deal.rep))];
  const mine = state.deals.filter((deal) => deal.rep === state.taskRep && !deal.sent && deal.complete < 3);
  shell(`
    <div class="page-head"><div><h1>My Tasks</h1><p class="sub">Open acquisitions files that still need items.</p></div></div>
    <div class="filters"><select class="pill" data-task-rep>${reps.map((rep) => `<option ${rep === state.taskRep ? "selected" : ""}>${esc(rep)}</option>`).join("")}</select></div>
    <div class="task-list">${mine.length ? mine.map(dealCard).join("") : `<p class="empty">${esc(state.taskRep)} has no open acquisitions items.</p>`}</div>
  `);
}

function renderError(error) {
  app.innerHTML = `<main class="wrap"><div class="form-card"><h1>The deal desk did not open.</h1><p>${esc(error.message)}</p></div></main>`;
}

async function loadBoard() {
  const { data } = await api("/api/deals");
  state.deals = data.deals;
  state.reps = data.reps;
}

async function render() {
  try {
    state.route = currentRoute();
    if (state.route.name === "share") {
      const { data } = await api(`/api/task/${state.route.token}`);
      state.deal = data;
      return renderShare();
    }
    if (!state.deals.length) await loadBoard();
    if (state.route.name === "new") return renderNew();
    if (state.route.name === "tasks") return renderTasks();
    if (state.route.name === "deal") {
      const { data } = await api(`/api/deals/${state.route.id}`);
      state.deal = data;
      return renderDeal();
    }
    return renderBoard();
  } catch (error) {
    renderError(error);
  }
}

async function saveStep(dealId, stepId, key, values, file, share) {
  const body = new FormData();
  body.set("payload", JSON.stringify(values));
  body.set("step", key);
  if (file) body.append("files", file);
  const url = share ? `/api/task/${state.route.token}/submit` : `/api/deals/${dealId}/tasks/${stepId}/submit`;
  const { data, status } = await api(url, { method: "POST", body });
  if (status === 422) toast(data.missing?.[0]?.message || data.error || "Still needs an answer");
  if (data.deal) {
    state.deal = data.deal;
    state.deals = state.deals.map((deal) => deal.id === data.deal.id ? data.deal : deal);
    if (!state.deals.some((deal) => deal.id === data.deal.id)) state.deals.unshift(data.deal);
  }
  await render();
}

function stepValues(stepId) {
  const step = state.deal?.steps?.find((item) => String(item.id) === String(stepId));
  return { ...(step?.values || {}) };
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
      state.deal.steps = state.deal.steps.map((step) => step.id === Number(button.dataset.step) ? { ...step, values } : step);
      state.route.name === "share" ? renderShare() : renderDeal();
      document.querySelector(`[data-when="${button.dataset.step}"]`)?.addEventListener("change", async (change) => {
        const next = stepValues(button.dataset.step);
        next.answer = "yes";
        next.datetime = change.target.value;
        if (!next.datetime) return;
        await saveStep(button.dataset.deal, button.dataset.step, button.dataset.key, next, null, button.dataset.share === "1");
      });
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

async function onSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (form.dataset.form !== "new") return;
  const body = new FormData(form);
  const { data } = await api("/api/deals", { method: "POST", body });
  state.deals.unshift(data);
  toast("Acquisitions file opened");
  location.hash = `#/d/${data.id}`;
}

async function markSent(event) {
  const { data } = await api(`/api/deals/${event.currentTarget.dataset.send}/sent`, { method: "POST" });
  state.deal = data;
  state.deals = state.deals.map((deal) => deal.id === data.id ? data : deal);
  toast("Marked sent to TC");
  render();
}

async function boot() {
  window.addEventListener("hashchange", render);
  await render();
}

boot();
