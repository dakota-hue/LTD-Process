import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./server/index.js";

// Grok Build runs Express only from a root entry that imports express.
// server/index.js is not one of those paths, so /api was served as index.html.
const app = express();
let real;

app.use((req, res, next) => {
  const pending = real ??= buildApp().catch((error) => {
    real = undefined;
    throw error;
  });
  pending.then((inner) => inner(req, res, next)).catch(next);
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = error.status || 500;
  res.status(status).json({ error: error.message || "Something went wrong." });
});

export default app;

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 8787);
  app.listen(port, "0.0.0.0", () => {
    console.log(`LTD Step-by-Step Process listening on ${port}`);
  });
}
