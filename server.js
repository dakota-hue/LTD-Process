import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./server/index.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, "public");
const indexHtml = path.join(publicDir, "index.html");

// Listen before any database work. Health and the page answer even if seeding fails.
const app = express();
let innerApp;
let booting;

function boot() {
  if (innerApp) return Promise.resolve(innerApp);
  booting ??= buildApp().then((ready) => {
    innerApp = ready;
    return ready;
  }).catch((error) => {
    booting = null;
    console.error("App setup failed", error);
    throw error;
  });
  return booting;
}

app.get("/api/health", (_req, res) => {
  res.status(200).json({ ok: true });
});

app.use(express.static(publicDir, { index: false }));

function sendHome(_req, res) {
  res.status(200).type("html");
  if (fs.existsSync(indexHtml)) {
    res.sendFile(indexHtml);
    return;
  }
  res.send("<!DOCTYPE html><title>LTD Process</title><p>LTD Process</p>");
}

app.get("/", sendHome);
app.get(/^\/task\/[^/]+\/?$/, sendHome);

app.use((req, res, next) => {
  boot().then((ready) => ready(req, res, next)).catch((error) => {
    if (res.headersSent) return;
    res.status(503).json({ error: error.message || "The desk is still starting." });
  });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  res.status(error.status || 500).json({ error: error.message || "Something went wrong." });
});

export default app;

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  app.listen(port, "0.0.0.0", () => {
    console.log(`LTD Process listening on ${port}`);
  });
  boot().catch(() => {});
}
