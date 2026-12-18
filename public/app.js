const app = document.querySelector("#app");
const state = { me: null, meta: null, route: { name: "board" }, section: "all", toast: "", taskTab: "mine", docFilter: "all", portalFiles: [] };

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const money = (value) => (value === null || value === undefined || value === "" ? "—" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Number(value)));
const when = (value) => value ? new Date(value).toLocaleString("en-US", { timeZone: "America/Indiana/Indianapolis", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

function routeFromHash() {
  const parts = (location.hash.replace(/^#/, "") || "/").split("/").filter(Boolean);
  if (!parts.length) return { name: "board" };
  if (parts[0] === "tasks") return { name: "tasks" };
  if (parts[0] === "new") return { name: "new" };
  if (parts[0] === "builder") return { name: "builder" };
  if (parts[0] === "inbox") return { name: "inbox" };
  if (parts[0] === "t") return { name: "portal", token: parts[1] };
  if (parts[0] === "d") return { name: "deal", id: parts[1], tab: parts[2] || "overview" };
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
  let node = document.querySelector(".toast");
  if (!message) {
    node?.remove();
    return;
  }
  if (!node) {
    node = document.createElement("div");
    node.className = "toast";
    document.body.appendChild(node);
  }
  node.textContent = message;
  setTimeout(() => {
    if (state.toast === message) {
      state.toast = "";
      document.querySelector(".toast")?.remove();
    }
  }, 4200);
}

function badge(text, kind = "") {
  if (!text) return "";
  return `<span class="badge ${kind}">${esc(text)}</span>`;
}

function shell(body, portal = false) {
  const me = state.me;
  const unread = state.unread || 0;
  const nav = [
    ["#/", "Pipeline", "board"],
    ["#/tasks", "My Tasks", "tasks"],
    ["#/builder", "Workflow", "builder"],
  ];
  app.innerHTML = `
    <header class="topbar">
      <a class="brand" href="#/">
        <img class="brand-logo" src="/brand/ltd.png" width="2097" height="1579" alt="LTD Property Group" />
        <div>
          <h1>LTD Step-by-Step Process</h1>
          <p>Fort Wayne</p>
        </div>
      </a>
      ${portal ? "" : `<nav class="nav">${nav.map(([href, label, name]) => `<a class="${state.route.name === name ? "active" : ""}" href="${href}">${label}</a>`).join("")}</nav>`}
      <div class="who">
        <a class="bell" href="#/inbox">${unread ? `<em>${unread}</em>` : ""}Inbox</a>
        <div><strong>${esc(me?.name || "")}</strong><span>${esc(me?.title || "Team")}</span></div>
      </div>
    </header>
    ${body}
  `;
  bind();
}

function bind() {
  document.querySelectorAll("[data-go]").forEach((row) => {
    row.addEventListener("click", (event) => {
      if (event.target.closest("a, button, input, select, textarea")) return;
      location.hash = row.dataset.go;
    });
  });
  document.querySelectorAll("[data-section]").forEach((button) => {
    button.addEventListener("click", () => { state.section = button.dataset.section; renderBoard(); });
  });
  document.querySelectorAll("[data-action]").forEach((node) => node.addEventListener("click", onAction));
  document.querySelectorAll("select[data-action='section']").forEach((node) => node.addEventListener("change", onAction));
  document.querySelectorAll("form[data-form]").forEach((form) => form.addEventListener("submit", onSubmit));
  document.querySelectorAll("[data-choice]").forEach((button) => button.addEventListener("click", onChoice));
  document.querySelectorAll("[data-check]").forEach((input) => input.addEventListener("change", onCheck));
  wireDrop();
}

async function loadSession() {
  const [me, meta, notes] = await Promise.all([api("/api/me"), api("/api/meta"), api("/api/notifications")]);
  state.me = me.data;
  state.meta = meta.data;
  state.unread = notes.data.notifications.filter((note) => !note.read).length;
}

function showSignedOut(error) {
  app.innerHTML = `<main class="page"><div class="panel workspace"><h2>The deal desk did not open.</h2><p>${esc(error.message)}</p></div></main>`;
}

async function boot() {
  state.route = routeFromHash();
  window.addEventListener("hashchange", async () => {
    state.route = routeFromHash();
    state.portalFiles = [];
    if (state.route.name !== "portal" && !state.me) {
      try {
        await loadSession();
      } catch (error) {
        showSignedOut(error);
        return;
      }
    }
    await render();
  });
  if (state.route.name !== "portal") {
    try {
      await loadSession();
    } catch (error) {
      showSignedOut(error);
      return;
    }
    const stream = new EventSource("/api/events");
    stream.addEventListener("update", () => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      render();
    });
  }
  await render();
}

async function render() {
  try {
    if (state.route.name === "board") return renderBoard();
    if (state.route.name === "tasks") return renderTasks();
    if (state.route.name === "new") return renderIntake();
    if (state.route.name === "deal") return renderDeal();
    if (state.route.name === "portal") return renderPortal();
    if (state.route.name === "builder") return renderBuilder();
    if (state.route.name === "inbox") return renderInbox();
  } catch (error) {
    shell(`<main class="page"><div class="panel workspace">${esc(error.message)}</div></main>`);
  }
}

async function renderBoard() {
  const { data } = await api("/api/deals");
  const deals = data.deals;
  const counts = Object.fromEntries([["all", deals.length], ...state.meta.sections.map((section) => [section.id, 0])]);
  const hot = {};
  for (const deal of deals) {
    counts[deal.section] = (counts[deal.section] || 0) + 1;
    if (deal.stuck || deal.overdueCount || deal.missingSeverity === "red") hot[deal.section] = true;
  }
  const visible = state.section === "all" ? deals : deals.filter((deal) => deal.section === state.section);
  shell(`
    <main class="page">
      <div class="page-head">
        <div>
          <h2>Pipeline</h2>
          <p>Every open file, with the owner, the next action, and anything blocking it.</p>
        </div>
        <a class="primary" href="#/new">New deal / contract signed</a>
      </div>
      <div class="board">
        <aside class="panel sections">
          <button class="section-link ${state.section === "all" ? "active" : ""}" data-section="all"><b>All files</b><span>${counts.all}</span></button>
          ${state.meta.sections.map((section) => `
            <button class="section-link ${state.section === section.id ? "active" : ""} ${hot[section.id] ? "has" : ""}" data-section="${section.id}">
              <b>${esc(section.label)}</b><span>${counts[section.id] || 0}</span>
            </button>`).join("")}
        </aside>
        <section class="panel table-wrap">
          <table>
            <thead><tr><th>Property</th><th>Stage</th><th>Owner</th><th>Progress</th><th>Flags</th><th>Next</th></tr></thead>
            <tbody>
              ${visible.map((deal) => `
                <tr class="click" data-go="#/d/${deal.id}">
                  <td><div class="addr">${esc(deal.street)}</div><div class="sub">${esc(deal.city)} ${esc(deal.zip)} · ${esc(deal.exitStrategy)} · ${esc(deal.dealType)}</div></td>
                  <td>${esc(stageLabel(deal.appStage))}</td>
                  <td>${esc(deal.owner || "—")}</td>
                  <td><span class="bar"><i style="width:${deal.percent}%"></i></span>${deal.percent}%</td>
                  <td><div class="flags">
                    ${deal.stuck ? badge("Stuck", "red") : ""}
                    ${deal.overdueCount ? badge("Overdue", "red") : ""}
                    ${deal.missingCount ? badge(`${deal.missingCount} missing`, deal.missingSeverity || "amber") : ""}
                    ${!deal.stuck && !deal.overdueCount && !deal.missingCount ? badge("Clear", "green") : ""}
                  </div></td>
                  <td>${esc(deal.nextAction || "Closed")}</td>
                </tr>`).join("") || `<tr><td colspan="6">Nothing in this section.</td></tr>`}
            </tbody>
          </table>
        </section>
      </div>
    </main>
  `);
}

function stageLabel(key) {
  return { acq: "ACQ", tc: "TC", dispo: "Dispo", closed: "Closed" }[key] || key;
}

async function renderTasks() {
  const { data } = await api("/api/tasks/mine");
  const rows = state.taskTab === "team" ? data.team : data.mine;
  shell(`
    <main class="page">
      <div class="page-head">
        <div>
          <h2>My Tasks</h2>
          <p>Open the task, answer it, drop the file, and submit. The deal file updates itself.</p>
        </div>
        <div class="chips">
          <button class="chip ${state.taskTab === "mine" ? "active" : ""}" data-action="task-tab" data-tab="mine">Mine · ${data.mine.length}</button>
          <button class="chip ${state.taskTab === "team" ? "active" : ""}" data-action="task-tab" data-tab="team">Team queue · ${data.team.length}</button>
        </div>
      </div>
      <div class="tasks">
        ${rows.map((row) => `
          <a class="panel task-card" href="${row.href}">
            <div>
              <div class="sub">${esc(row.street)} · ${esc(row.section)}</div>
              <h3>${esc(row.task)}</h3>
              <div class="sub">${esc(row.assignee || "Unassigned")}${row.stuck ? " · Stuck" : ""}</div>
            </div>
            ${badge(row.severity === "red" ? "Missing" : "Action", row.severity === "red" ? "red" : "amber")}
          </a>`).join("") || `<div class="panel workspace">Nothing is waiting on you.</div>`}
      </div>
    </main>
  `);
}

function renderIntake() {
  const field = state.meta.fields;
  const options = (key) => field.find((item) => item.key === key)?.options || [];
  const select = (name, label, opts, required = false) => `
    <label class="field">${label}
      <select name="${name}" ${required ? "required" : ""}>
        <option value="">Select</option>
        ${opts.map((opt) => `<option>${esc(typeof opt === "string" ? opt : opt.label)}</option>`).join("")}
      </select>
    </label>`;
  shell(`
    <main class="page">
      <div class="page-head"><div><h2>New deal / contract signed</h2><p>LTD AutoDoc does not push a webhook. This form is the trigger. It files the signed contract and routes the file back to the acquisitions rep.</p></div></div>
      <form class="panel workspace" data-form="intake">
        <div class="grid">
          <label class="field">Property address<input name="street" required placeholder="1825 Main St" /></label>
          <label class="field">Zip<input name="zip" required value="46802" /></label>
          <label class="field">City<input name="city" value="Fort Wayne" /></label>
          <label class="field">State<input name="state" value="IN" /></label>
          <label class="field">County<input name="county" value="Allen" /></label>
          ${select("hbsName", "Home Buying Specialist", options("hbsName"), true)}
          ${select("dealType", "Deal type", ["Cash", "Financing"], true)}
          ${select("exitStrategy", "Exit strategy / how sold", options("exitStrategy"))}
          <label class="field">Contract date (Date UC)<input type="date" name="dateUc" required /></label>
          <label class="field">Contract exp. date<input type="date" name="contractExp" /></label>
          <label class="field">Purchase price<input name="purchasePrice" inputmode="decimal" required /></label>
          ${select("leadSource", "Lead source", options("leadSource"))}
          <label class="field">Lead qualifier<input name="leadQualifier" /></label>
          ${select("tcName", "Client Success Manager – TC", options("tcName"))}
          ${select("dispoCode", "Investment Property Strategist", options("dispoCode"))}
          <label class="field">Seller name<input name="sellerName" /></label>
          <label class="field">Seller phone<input name="sellerPhone" /></label>
          <label class="field wide">Signed purchase agreement PDF<input type="file" name="file" accept="application/pdf,.pdf" required /></label>
        </div>
        <p class="sub">The app creates the property folder, files the contract as “&lt;Address&gt; PA.pdf”, and opens the ARV step for the specialist. Google Drive is not written.</p>
        <button class="primary" type="submit">Create the deal</button>
      </form>
    </main>
  `);
}

async function renderDeal() {
  const { data: deal } = await api(`/api/deals/${state.route.id}`);
  state.deal = deal;
  const tab = state.route.tab || "overview";
  const tabs = [
    ["overview", "Overview"],
    ["check", "Stages"],
    ["docs", "Documents"],
    ["people", "Contacts"],
    ["activity", "Activity"],
  ];
  const flags = `
    ${deal.stuck ? `<div class="callout"><strong>Stuck</strong>Access or photos are missing, so marketing stays locked.</div>` : ""}
    ${deal.overdue.map((item) => `<div class="callout"><strong>Overdue · ${esc(item.label)}</strong>${esc(item.date)}</div>`).join("")}
    ${deal.missingCount ? `<div class="callout ${deal.missingSeverity === "amber" ? "amber" : ""}"><strong>${deal.missingCount} missing</strong>${(deal.missing || []).map((item) => esc(item.message)).join(" · ")}</div>` : ""}
  `;
  shell(`
    <main class="page">
      <div class="deal-top">
        <div class="kicker"><a href="#/">Pipeline</a> · ${esc(deal.sectionLabel)}</div>
        <h2>${esc(deal.profile.street)}</h2>
        <div class="meta-line">${esc(deal.profile.city)}, ${esc(deal.profile.state)} ${esc(deal.profile.zip)} · ${esc(deal.profile.exitStrategy)} · ${esc(deal.profile.dealType)} · ${money(deal.profile.purchasePrice)}</div>
      </div>
      <section class="panel stepper">
        <div class="steps">
          ${deal.stages.map((stage, index) => `
            <div class="step ${stage.state}">
              <div class="dot">${stage.state === "done" ? "✓" : index + 1}</div>
              <div>${esc(stage.label)}</div>
              ${index < deal.stages.length - 1 ? `<div class="line"></div>` : ""}
            </div>`).join("")}
        </div>
          <div class="next-box">
          <span>${deal.percent}% complete</span>
          <strong>${esc(deal.nextAction || "File is complete")}</strong>
          ${(() => {
            const current = deal.tasks.find((task) => task.ui === "missing" || task.ui === "ready");
            return current?.instructions ? `<p class="sub">${esc(current.instructions)}</p>` : "";
          })()}
        </div>
      </section>
      ${flags}
      <div class="layout">
        <aside class="panel side">
          ${tabs.map(([id, label]) => `<a class="${tab === id ? "active" : ""}" href="#/d/${deal.id}/${id}">${label}</a>`).join("")}
        </aside>
        <section class="panel workspace">${dealBody(deal, tab)}</section>
      </div>
    </main>
  `);
}

function dealBody(deal, tab) {
  if (tab === "check") return checklist(deal);
  if (tab === "docs") return documents(deal);
  if (tab === "people") return contacts(deal);
  if (tab === "activity") return activity(deal);
  return overview(deal);
}

function overview(deal) {
  const p = deal.profile;
  const groups = [...new Set(state.meta.fields.map((field) => field.group))];
  return `
    <div class="stats">
      <div class="stat"><span>Lead → UC</span><strong>${deal.durations.leadToUc ?? "—"} days</strong></div>
      <div class="stat"><span>UC → bought</span><strong>${deal.durations.ucToBought ?? "—"} days</strong></div>
      <div class="stat"><span>Listed → sold</span><strong>${deal.durations.listedToSold ?? "—"} days</strong></div>
      <div class="stat"><span>Projected net</span><strong>${deal.profit === null ? "—" : money(deal.profit)}</strong></div>
    </div>
    <p class="sub">Projected net is sold price − all-in cost − $3,000. Sheet stage code <b>${esc(p.sheetStage || "—")}</b> is stored. The board follows the pipeline section and the ACQ / TC / Dispo progress.</p>
    <label class="field" style="max-width:360px;margin:12px 0">Pipeline section
      <select data-action="section" data-id="${deal.id}">
        ${state.meta.sections.map((section) => `<option value="${section.id}" ${section.id === p.section ? "selected" : ""}>${esc(section.label)}</option>`).join("")}
      </select>
    </label>
    <form data-form="profile" data-id="${deal.id}">
      ${groups.map((group) => `
        <details class="group" ${group === "Acquisition" ? "open" : ""}>
          <summary>${esc(group)}</summary>
          <div class="grid">
            ${state.meta.fields.filter((field) => field.group === group && field.key !== "section").map((field) => profileField(field, p)).join("")}
          </div>
        </details>`).join("")}
      <button class="primary" type="submit">Save profile</button>
    </form>
    <h3>Utilities</h3>
    <p class="sub">Turn-on follows the purchase closing. Turn-off is two business days after the sale closing. Suggestions are filled in when those dates exist.</p>
    <form data-form="utilities" data-id="${deal.id}">
      ${deal.utilities.map((row) => `
        <div class="util">
          <strong style="width:80px">${esc(row.kind)}</strong>
          <input name="company" data-kind="${row.kind}" placeholder="Company" value="${esc(row.company)}" />
          <input name="accountNo" data-kind="${row.kind}" placeholder="Account #" value="${esc(row.accountNo)}" />
          <input type="date" name="turnOn" data-kind="${row.kind}" value="${esc(row.turnOn || row.suggestedTurnOn)}" title="Turn on" />
          <input type="date" name="turnOff" data-kind="${row.kind}" value="${esc(row.turnOff || row.suggestedTurnOff)}" title="Turn off" />
        </div>`).join("")}
      <button class="ghost" type="submit">Save utilities</button>
    </form>
    <h3>Expenses</h3>
    <p class="sub">Total ${money(deal.expenseTotal)}. Earnest money, commissions, and lender loans stay off this sheet. Enter refunds as a negative amount.</p>
    ${deal.expenses.map((row) => `<div class="file-row"><div>${esc(row.label)}<div class="sub">${esc(row.date || "")}</div></div><strong>${money(row.amount)}</strong></div>`).join("")}
    <form data-form="expense" data-id="${deal.id}" class="grid" style="margin-top:10px">
      <label class="field">Label<input name="label" required /></label>
      <label class="field">Amount<input name="amount" required placeholder="-350 for a refund" /></label>
      <button class="ghost" type="submit">Add expense</button>
    </form>
    <h3>Drive mirror</h3>
    <p>Folder name <b>${esc(deal.drive.folderName)}</b></p>
    <p class="drive-path">${esc(deal.drive.path)}</p>
    <p class="sub">Paths are saved on every file. Live Drive and Sheet writes are off until Dakota turns them on.</p>
    <button class="ghost" type="button" data-action="drive" data-id="${deal.id}">Sync to Google Drive</button>
    <a class="ghost" href="/api/deals/${deal.id}/zip">Download folder zip</a>
  `;
}

function profileField(field, profile) {
  const value = profile[field.key] ?? "";
  if (field.type === "select") {
    const options = field.options || [];
    return `<label class="field">${esc(field.label)}<select name="${field.key}">
      ${options.map((opt) => {
        const id = typeof opt === "string" ? opt : opt.id;
        const label = typeof opt === "string" ? opt : opt.label;
        return `<option value="${esc(id)}" ${String(value) === String(id) ? "selected" : ""}>${esc(label || "—")}</option>`;
      }).join("")}
    </select></label>`;
  }
  if (field.type === "textarea") return `<label class="field wide">${esc(field.label)}<textarea name="${field.key}">${esc(value)}</textarea></label>`;
  const type = field.type === "date" ? "date" : field.type === "money" || field.type === "number" ? "number" : "text";
  return `<label class="field">${esc(field.label)}<input type="${type}" name="${field.key}" value="${esc(value)}" /></label>`;
}

function checklist(deal) {
  const stages = ["acq", "tc", "dispo"];
  return stages.map((stage) => {
    const tasks = deal.tasks.filter((task) => task.stage === stage && task.ui !== "hidden");
    const ghosts = deal.upcoming.filter((task) => task.stage === stage);
    if (!tasks.length && !ghosts.length) return "";
    const phases = [...new Set(tasks.map((task) => task.phase))];
    return `
      <h3>${esc(stageLabel(stage))}</h3>
      ${phases.map((phase) => `
        <div class="phase">${esc(phase)}</div>
        ${tasks.filter((task) => task.phase === phase).map((task) => `
          <div class="task-row">
            <div class="dot-status ${task.ui}"></div>
            <div>
              <a class="name" href="${task.href}">${esc(task.title)}</a>
              ${task.stage === "acq" && task.instructions ? `<div class="hint">${esc(task.instructions)}</div>` : ""}
              <div class="hint">${esc(task.assigneeName || "Unassigned")} · ${esc(task.ui === "locked" ? task.lockReason : task.ui)}</div>
              ${task.missing?.length ? `<div class="hint missing-lines">${task.missing.map((item) => esc(item.message)).join(" · ")}</div>` : ""}
            </div>
            <div>${task.ui === "missing" ? badge("Missing", "red") : task.ui === "auto" ? badge("Auto", "green") : task.ui === "complete" || task.ui === "overridden" ? badge("Done", "green") : task.ui === "waived" ? badge("Waived") : task.ui === "optional" ? badge("Optional", "amber") : badge("Locked")}</div>
          </div>`).join("")}
      `).join("")}
      ${ghosts.length ? `<p class="sub">${ghosts.length} later steps appear when this stage opens.</p>` : ""}
    `;
  }).join("");
}

function documents(deal) {
  const cats = [{ id: "all", label: "All" }, ...state.meta.categories];
  const files = deal.files.filter((file) => state.docFilter === "all" || file.category === state.docFilter);
  return `
    <div class="chips">
      ${cats.map((cat) => `<button class="chip ${state.docFilter === cat.id ? "active" : ""}" data-action="docs" data-cat="${cat.id}">${esc(cat.label)}</button>`).join("")}
    </div>
    <p class="sub">The Drive mirror stays flat: “${esc(deal.drive.folderName)}”. Categories here are only for finding a file. Live Drive and Sheet writes are off until Dakota turns them on.</p>
    <p><button class="ghost" type="button" data-action="drive" data-id="${deal.id}">Try a Drive sync</button></p>
    ${files.map((file) => `
      <div class="file-row">
        <div>
          <a href="${file.url}" target="_blank">${esc(file.name)}</a>
          <div class="drive-path">${esc(file.drivePath)}${file.placeholder ? " · starter sheet" : ""}</div>
        </div>
        ${badge(labelFor(file.category), "blue")}
      </div>`).join("")}
    <form data-form="upload" data-id="${deal.id}" class="grid" style="margin-top:14px">
      <label class="field">Document type<input name="docType" placeholder="Photos" required /></label>
      <label class="field">Category<select name="category">${state.meta.categories.map((cat) => `<option value="${cat.id}">${esc(cat.label)}</option>`).join("")}</select></label>
      <label class="field wide">File<input type="file" name="file" required /></label>
      <button class="primary" type="submit">File it</button>
    </form>
    <button class="ghost" type="button" data-action="amendment" data-id="${deal.id}">Add the next amendment</button>
  `;
}

function labelFor(id) {
  return state.meta.categories.find((cat) => cat.id === id)?.label || id;
}

function contacts(deal) {
  const owners = [
    ["Home Buying Specialist", deal.owners.acq],
    ["Client Success Manager – TC", deal.owners.tc],
    ["Investment Property Strategist", deal.owners.dispo],
  ];
  return `
    ${owners.map(([role, name]) => `<div class="contact"><div><b>${esc(role)}</b><div class="sub">Routed owner. The whole team can still open the file.</div></div><div>${esc(name)}</div></div>`).join("")}
    <h3>People</h3>
    ${deal.contacts.map((person) => `<div class="contact"><div><b>${esc(person.name)}</b><div class="sub">${esc(person.role)} · ${esc(person.phone || person.note || "")}</div></div></div>`).join("")}
    <form data-form="contact" data-id="${deal.id}" class="grid">
      <label class="field">Role<input name="role" value="Seller" /></label>
      <label class="field">Name<input name="name" required /></label>
      <label class="field">Phone<input name="phone" /></label>
      <button class="ghost" type="submit">Add contact</button>
    </form>
  `;
}

function portalBrand() {
  return `<header class="portal-brand"><img src="/brand/white-ltd-logo.png" width="274" height="206" alt="LTD Property Group" /></header>`;
}

function activity(deal) {
  return `<ol class="timeline">${deal.activity.map((item) => `<li><time>${esc(when(item.at))}</time><div><b>${esc(item.actor)}</b> · ${esc(item.message)}</div></li>`).join("")}</ol>`;
}

async function renderPortal() {
  const { data } = await api(`/api/portal/${state.route.token}`);
  const task = data.task;
  const deal = data.deal;
  if (state.portalDone?.token === task.token) {
    shell(portalSuccess(state.portalDone, deal), true);
    return;
  }
  const locked = task.ui === "locked" || task.ui === "waived";
  shell(`
    <main class="portal-wrap">
      <form class="panel portal" data-form="portal" data-id="${deal.id}" data-task="${task.id}">
        ${portalBrand()}
        <div class="kicker"><a href="#/d/${deal.id}/check">${esc(deal.street)}</a> · ${esc(deal.city)}, ${esc(deal.state)} ${esc(deal.zip)}</div>
        <h2>${esc(task.title)}</h2>
        <p>${esc(task.instructions || "")}</p>
        ${task.ui === "complete" || task.ui === "auto" || task.ui === "overridden" ? `<div class="success">This step is already on the file.${task.auto ? " Photos received was filled in from the ACQ upload." : ""}</div>` : ""}
        ${locked ? `<div class="callout"><strong>Locked</strong>${esc(task.lockReason || "This opens after the earlier step is in.")}</div>` : taskForm(task)}
        <p class="sub"><a href="${location.origin}/#/t/${task.token}">Copy this task link</a> · ${esc(task.assigneeName || "Unassigned")}</p>
      </form>
    </main>
  `, true);
  state.portalTask = task;
}

function taskForm(task) {
  const values = Object.fromEntries((task.fields || []).map((field) => [field.key, field.value]));
  return `
    ${task.fields.map((field) => fieldHtml(field, values)).join("")}
    ${task.gate === "photos_received" ? `<div class="callout ${task.satisfied ? "" : ""}"><strong>${task.satisfied ? "Photos are on the file" : "Photos are missing"}</strong>${task.satisfied ? "Submitting records Yes." : "Drop the photo set here, or upload it on the ACQ photos step."}</div>` : ""}
    ${task.file || task.gate === "photos_received" ? `
      <div class="drop" id="drop"><strong>Drop the file here</strong><span class="sub">or choose it below</span></div>
      <input type="file" id="file" multiple />
      <div id="file-names" class="sub"></div>
    ` : ""}
    ${task.missing?.length ? `<ul class="missing-list">${task.missing.map((item) => `<li>${esc(item.message)}</li>`).join("")}</ul>` : ""}
    <button class="primary" type="submit">Submit</button>
    ${state.me?.canOverride && task.ui === "missing" ? `
      <details style="margin-top:14px"><summary>Manager override</summary>
        <label class="field">Audit note<textarea name="overrideNote"></textarea></label>
        <button class="ghost" type="button" data-action="override" data-id="${task.id}">Override this gate</button>
      </details>` : ""}
  `;
}

function fieldHtml(field, values) {
  const showAttr = field.show ? ` data-show="${esc(JSON.stringify(field.show))}"` : "";
  const hidden = field.show && !visible(field, values) ? " hidden" : "";
  if (field.type === "yesno") {
    return `<div class="field"${hidden}${showAttr}><span>${esc(field.label)}</span><div class="choices">
      <button type="button" class="choice ${field.value === "yes" ? "on" : ""}" data-choice="${field.key}" data-value="yes">Yes</button>
      <button type="button" class="choice ${field.value === "no" ? "on" : ""}" data-choice="${field.key}" data-value="no">No</button>
    </div><input type="hidden" name="${field.key}" value="${esc(field.value || "")}" /></div>`;
  }
  if (field.type === "checks") {
    const checks = field.value || {};
    return `<div class="field"${hidden}${showAttr}><span>${esc(field.label)}</span>${(field.items || []).map((item) => `
      <label class="check"><input type="checkbox" data-check="${item.key}" ${checks[item.key] ? "checked" : ""} /> ${esc(item.label)}</label>`).join("")}</div>`;
  }
  if (field.type === "select") {
    return `<label class="field"${hidden}${showAttr}>${esc(field.label)}<select name="${field.key}">
      <option value="">Select</option>
      ${(field.options || []).map((opt) => `<option ${field.value === opt ? "selected" : ""}>${esc(opt)}</option>`).join("")}
    </select></label>`;
  }
  if (field.type === "textarea") return `<label class="field"${hidden}${showAttr}>${esc(field.label)}<textarea name="${field.key}">${esc(field.value || "")}</textarea></label>`;
  const type = field.type === "date" ? "date" : field.type === "datetime" ? "datetime-local" : field.type === "money" || field.type === "number" ? "number" : "text";
  return `<label class="field"${hidden}${showAttr}>${esc(field.label)}<input type="${type}" name="${field.key}" value="${esc(field.value || "")}" /></label>`;
}

function visible(field, values) {
  if (!field.show) return true;
  return Object.entries(field.show).every(([key, expected]) => String(values[key] ?? "") === String(expected));
}

function portalSuccess(result, deal) {
  return `
    <main class="portal-wrap"><section class="panel portal">
      ${portalBrand()}
      <div class="kicker">${esc(deal.street)}</div>
      <h2>Submitted</h2>
      <div class="success">
        ${result.filed?.length ? `Filed ${esc(result.filed.join(", "))}.` : "Saved on the deal."}
        ${result.next ? "" : " Nothing is missing on this step."}
      </div>
      ${result.next ? `<p><a class="primary" href="${result.next.href}">Next: ${esc(result.next.title)}</a></p>` : `<p><a href="#/d/${deal.id}">Back to the deal</a></p>`}
    </section></main>`;
}

function wireDrop() {
  const drop = document.querySelector("#drop");
  const input = document.querySelector("#file");
  if (!drop || !input) return;
  const show = () => {
    const names = document.querySelector("#file-names");
    if (names) names.textContent = state.portalFiles.map((file) => file.name).join(", ");
  };
  drop.addEventListener("click", () => input.click());
  drop.addEventListener("dragover", (event) => { event.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (event) => {
    event.preventDefault();
    drop.classList.remove("over");
    state.portalFiles = [...event.dataTransfer.files];
    show();
  });
  input.addEventListener("change", () => { state.portalFiles = [...input.files]; show(); });
}

async function renderBuilder() {
  const { data } = await api("/api/template");
  const stages = ["acq", "tc", "dispo"];
  shell(`
    <main class="page">
      <div class="page-head"><div><h2>Workflow</h2><p>Edits apply to new steps. Open deals keep the checklist they started with. Dispo can take more steps whenever you want them.</p></div></div>
      ${stages.map((stage) => `
        <section class="panel workspace" style="margin-bottom:12px">
          <h3>${esc(stageLabel(stage))}</h3>
          ${data.tasks.filter((task) => task.stage === stage).map((task) => `
            <div class="builder-row">
              <div><b>${esc(task.title)}</b><div class="sub">${esc(task.phase)} · ${esc(task.branch || "all")} · ${task.required ? "required" : "optional"}</div></div>
              <button class="ghost" data-action="move" data-id="${task.id}" data-dir="up">Up</button>
              <button class="ghost" data-action="move" data-id="${task.id}" data-dir="down">Down</button>
            </div>`).join("")}
        </section>`).join("")}
      <form class="panel workspace" data-form="template">
        <h3>Add a step</h3>
        <div class="grid">
          <label class="field">Title<input name="title" required /></label>
          <label class="field">Stage<select name="stage"><option value="dispo">Dispo</option><option value="tc">TC</option><option value="acq">ACQ</option></select></label>
          <label class="field">Gate<select name="gate"><option value="yesno">Yes / No</option><option value="upload">File upload</option></select></label>
          <label class="field">Document type<input name="docType" placeholder="Marketing flyer" /></label>
        </div>
        <button class="primary" type="submit">Add step</button>
      </form>
      <section class="panel workspace" style="margin-top:12px">
        <h3>Sheet and Drive</h3>
        <p>Read-only export uses the New Contracts Inbox headers. Live writes to the Master Deal Sheet and to Property Folders stay off.</p>
        <p class="drive-path">Parent folder id ${esc(state.meta.settings.driveParentId)} · ${esc(state.meta.settings.inboxTab)}</p>
        <p><a href="/api/export/inbox.csv">Download inbox CSV</a></p>
        <button class="ghost" data-action="sheet">Write to the Master Deal Sheet</button>
        <p class="sub">Turning the switch on still does not send data. The connector is not configured.</p>
        <form data-form="settings">
          <label class="check"><input type="checkbox" name="externalWrites" ${state.meta.settings.externalWrites ? "checked" : ""} /> Allow live Sheet and Drive writes</label>
          <button class="ghost" type="submit">Save switch</button>
        </form>
      </section>
    </main>
  `);
}

async function renderInbox() {
  const { data } = await api("/api/notifications");
  state.unread = data.notifications.filter((note) => !note.read).length;
  shell(`
    <main class="page">
      <div class="page-head"><div><h2>Inbox</h2><p>In-app only. Nothing here sends email. Live Sheet and Drive writes are off until Dakota turns them on.</p></div>
        <button class="ghost" type="button" data-action="drive">Try a Drive sync</button>
      </div>
      <section class="panel">
        ${data.notifications.map((note) => `
          <div class="file-row">
            <div>
              <b>${esc(note.title)}</b>
              <div class="sub">${esc(note.body)}</div>
              <div class="sub">${esc(note.recipient || "")} · ${esc(when(note.at))}</div>
            </div>
            ${note.read ? badge("Read", "green") : `<button class="ghost" data-action="read" data-id="${note.id}">Mark read</button>`}
          </div>`).join("")}
      </section>
    </main>
  `);
}

function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

async function onSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const kind = form.dataset.form;
  try {
    if (kind === "intake") {
      const body = new FormData(form);
      const { data } = await api("/api/deals", { method: "POST", body });
      location.hash = `#/d/${data.id}`;
      return;
    }
    if (kind === "profile") {
      await api(`/api/deals/${form.dataset.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(formData(form)) });
      toast("Profile saved");
      return renderDeal();
    }
    if (kind === "utilities") {
      const utilities = ["water", "electric", "gas"].map((kindName) => ({
        kind: kindName,
        company: form.querySelector(`[name="company"][data-kind="${kindName}"]`).value,
        accountNo: form.querySelector(`[name="accountNo"][data-kind="${kindName}"]`).value,
        turnOn: form.querySelector(`[name="turnOn"][data-kind="${kindName}"]`).value,
        turnOff: form.querySelector(`[name="turnOff"][data-kind="${kindName}"]`).value,
      }));
      await api(`/api/deals/${form.dataset.id}/utilities`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ utilities }) });
      toast("Utilities saved");
      return renderDeal();
    }
    if (kind === "expense") {
      await api(`/api/deals/${form.dataset.id}/expenses`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(formData(form)) });
      toast("Expense added");
      return renderDeal();
    }
    if (kind === "contact") {
      await api(`/api/deals/${form.dataset.id}/contacts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(formData(form)) });
      return renderDeal();
    }
    if (kind === "upload") {
      const body = new FormData(form);
      await api(`/api/deals/${form.dataset.id}/files`, { method: "POST", body });
      toast("Filed on the deal");
      return renderDeal();
    }
    if (kind === "template") {
      await api("/api/template", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(formData(form)) });
      toast("Step added for new deals");
      return renderBuilder();
    }
    if (kind === "settings") {
      const externalWrites = form.querySelector("[name=externalWrites]").checked;
      const { data } = await api("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ externalWrites }) });
      state.meta.settings = data;
      toast(externalWrites ? "Switch is on. The connector still sends nothing." : "Live writes are off.");
      return renderBuilder();
    }
    if (kind === "portal") {
      const payload = collectPortal(form);
      const body = new FormData();
      body.set("payload", JSON.stringify(payload));
      for (const file of state.portalFiles) body.append("files", file);
      const { data } = await api(`/api/deals/${form.dataset.id}/tasks/${form.dataset.task}/submit`, { method: "POST", body, credentials: "same-origin" });
      if (!data.ok) {
        toast(data.missing?.[0]?.message || data.error || "Still missing something");
        state.portalFiles = [];
        return renderPortal();
      }
      state.portalDone = { token: state.route.token, filed: data.filed, missingCount: data.missingCount, next: data.next };
      state.portalFiles = [];
      return renderPortal();
    }
  } catch (error) {
    toast(error.message);
  }
}

function collectPortal(form) {
  const payload = formData(form);
  delete payload.overrideNote;
  const checks = {};
  form.querySelectorAll("[data-check]").forEach((input) => { checks[input.dataset.check] = input.checked; });
  if (form.querySelector("[data-check]")) payload.checks = checks;
  return payload;
}

async function onAction(event) {
  const button = event.currentTarget;
  const action = button.dataset.action;
  try {
    if (action === "task-tab") { state.taskTab = button.dataset.tab; return renderTasks(); }
    if (action === "docs") { state.docFilter = button.dataset.cat; return renderDeal(); }
    if (action === "section" && event.type === "change") {
      await api(`/api/deals/${button.dataset.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ section: button.value }) });
      return renderDeal();
    }
    if (action === "drive") {
      const { data, status } = await api("/api/integrations/drive-sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      toast(data.error || "Nothing was sent");
      return;
    }
    if (action === "sheet") {
      const { data } = await api("/api/integrations/sheet-write", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      toast(data.error || "Nothing was sent");
      return;
    }
    if (action === "amendment") {
      await api(`/api/deals/${button.dataset.id}/amendment`, { method: "POST" });
      toast("Amendment added");
      return renderDeal();
    }
    if (action === "move") {
      await api(`/api/template/${button.dataset.id}/move`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ direction: button.dataset.dir }) });
      return renderBuilder();
    }
    if (action === "read") {
      await api(`/api/notifications/${button.dataset.id}/read`, { method: "POST" });
      return renderInbox();
    }
    if (action === "override") {
      const note = document.querySelector("[name=overrideNote]")?.value;
      const form = button.closest("form");
      await api(`/api/deals/${form.dataset.id}/tasks/${button.dataset.id}/override`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note }) });
      toast("Override recorded");
      location.hash = `#/d/${form.dataset.id}/check`;
    }
  } catch (error) {
    toast(error.message);
  }
}

function onChoice(event) {
  const button = event.currentTarget;
  const form = button.closest("form");
  const input = form.querySelector(`[name="${button.dataset.choice}"]`);
  if (input) input.value = button.dataset.value;
  form.querySelectorAll(`[data-choice="${button.dataset.choice}"]`).forEach((node) => {
    node.classList.toggle("on", node.dataset.value === button.dataset.value);
  });
  const values = collectPortal(form);
  form.querySelectorAll("[data-show]").forEach((node) => {
    const rule = JSON.parse(node.dataset.show);
    node.hidden = !Object.entries(rule).every(([key, expected]) => String(values[key] ?? "") === String(expected));
  });
}

function onCheck() {}

document.querySelector("#app");
boot().catch((error) => { app.textContent = error.message; });
