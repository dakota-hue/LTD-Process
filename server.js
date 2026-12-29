import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./server/index.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const indexHtml = path.join(root, "public", "index.html");

// Keep this entry small. The host must get a listener and a 200 before any
// database, migration, or sample-file work runs.
const app = express();
let real;

function boot() {
  real ??= buildApp().catch((error) => {
    real = undefined;
    console.error("App setup failed", error);
    throw error;
  });
  return real;
}

app.get(["/api/health", "/health", "/healthz"], (_req, res) => {
  res.status(200).json({ ok: true });
});

function sendHome(_req, res) {
  res.status(200);
  if (fs.existsSync(indexHtml)) {
    res.type("html").send(fs.readFileSync(indexHtml));
    return;
  }
  res.type("html").send("<!DOCTYPE html><title>LTD Process</title><p>LTD Process</p>");
}

app.get("/", sendHome);
app.get(/^\/(task|checklist)\/[^/]+\/?$/, sendHome);
app.get(/^\/setup\/[^/]+\/?$/, sendHome);
app.use(express.static(path.join(root, "public"), { index: false }));

app.use((req, res, next) => {
  let settled = false;
  const timer = setTimeout(() => {
    if (settled || res.headersSent) return;
    settled = true;
    res.status(503).json({ error: "The desk is still starting." });
  }, 20000);
  boot().then((inner) => {
    if (settled || res.headersSent) return;
    settled = true;
    clearTimeout(timer);
    inner(req, res, next);
  }).catch((error) => {
    if (settled || res.headersSent) return;
    settled = true;
    clearTimeout(timer);
    res.status(error.status || 500).json({ error: error.message || "Something went wrong." });
  });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  res.status(error.status || 500).json({ error: error.message || "Something went wrong." });
});

export default app;

function listen(port) {
  const server = app.listen(port, "0.0.0.0");
  server.on("error", (error) => {
    console.error(`Could not listen on ${port}: ${error.message}`);
  });
  server.on("listening", () => {
    console.log(`LTD Process listening on ${port}`);
  });
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.on("unhandledRejection", (error) => {
    console.error("unhandledRejection", error);
  });
  process.on("uncaughtException", (error) => {
    console.error("uncaughtException", error);
  });
  if (process.env.PORT) listen(Number(process.env.PORT));
  else {
    listen(3000);
    listen(8787);
  }
}
