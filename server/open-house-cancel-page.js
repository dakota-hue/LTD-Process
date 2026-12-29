function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function pageShell(title, body) {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${esc(title)} · LTD Process</title>
    <link rel="icon" href="/brand/ltd.png" type="image/png" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body>
    <header class="top">
      <div class="top-inner">
        <a class="brand" href="/">
          <img src="/brand/white-ltd-logo.png" alt="LTD Property Group" />
          <span>LTD Process</span>
        </a>
      </div>
    </header>
    <main class="wrap">
      <div class="center">
        ${body}
      </div>
    </main>
  </body>
</html>`;
}

export function renderOpenHouseCancelPage({
  token = "",
  address = "",
  when = "",
  state = "confirm",
  message = "",
} = {}) {
  if (state === "invalid") {
    return pageShell("Cancel link not valid", `
      <section class="form-card cancel-card">
        <p class="eyebrow">LTD PROPERTY GROUP</p>
        <h1>Cancel link not valid</h1>
        <p class="sub">This Open House cancel link is missing or no longer works.</p>
      </section>
    `);
  }
  if (state === "already") {
    return pageShell("Already canceled", `
      <section class="form-card cancel-card">
        <p class="eyebrow">LTD PROPERTY GROUP</p>
        <h1>Already canceled</h1>
        <p class="sub">This Open House is already canceled and is no longer on Kane's calendar.</p>
        ${address ? `<p class="cancel-address">${esc(address)}</p>` : ""}
        ${when ? `<p class="sub">${esc(when)}</p>` : ""}
      </section>
    `);
  }
  if (state === "done") {
    return pageShell("Open House canceled", `
      <section class="form-card cancel-card">
        <p class="eyebrow">LTD PROPERTY GROUP</p>
        <h1>Open House canceled</h1>
        <p class="cancel-success">${esc(message || "Open House canceled and removed from Kane's calendar")}</p>
        ${address ? `<p class="cancel-address">${esc(address)}</p>` : ""}
        ${when ? `<p class="sub">${esc(when)}</p>` : ""}
      </section>
    `);
  }
  if (state === "missing") {
    return pageShell("No Open House scheduled", `
      <section class="form-card cancel-card">
        <p class="eyebrow">LTD PROPERTY GROUP</p>
        <h1>No Open House scheduled</h1>
        <p class="sub">There is no active Open House on Kane's calendar for this property.</p>
        ${address ? `<p class="cancel-address">${esc(address)}</p>` : ""}
      </section>
    `);
  }
  if (state === "error") {
    return pageShell("Could not cancel Open House", `
      <section class="form-card cancel-card">
        <p class="eyebrow">LTD PROPERTY GROUP</p>
        <h1>Could not cancel Open House</h1>
        <p class="sub">${esc(message || "Please try again in a few minutes.")}</p>
      </section>
    `);
  }
  const action = `/open-house/cancel/${encodeURIComponent(token)}`;
  return pageShell("Cancel Open House", `
    <section class="form-card cancel-card">
      <p class="eyebrow">LTD PROPERTY GROUP</p>
      <h1>Cancel Open House</h1>
      <p class="sub">Confirm that this Open House should be removed from Kane's calendar.</p>
      <dl class="details cancel-details">
        <div>
          <dt>Property address</dt>
          <dd>${esc(address)}</dd>
        </div>
        <div>
          <dt>Open House</dt>
          <dd>${esc(when)}</dd>
        </div>
      </dl>
      <form method="post" action="${esc(action)}">
        <button class="primary cancel-house" type="submit">Cancel Open House</button>
      </form>
    </section>
  `);
}
