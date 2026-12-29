import app from "../server.js";

const FUNCTION_PATHS = new Set(["/api", "/api/", "/api/index", "/api/index/"]);

function header(req, names) {
  for (const name of names) {
    const value = req.headers?.[name];
    if (typeof value === "string" && value.startsWith("/")) return value.split("?")[0];
  }
  return "";
}

export function applyRequestUrl(req) {
  const raw = req.url || "/";
  const splitAt = raw.indexOf("?");
  const pathname = splitAt === -1 ? raw : raw.slice(0, splitAt);
  const params = new URLSearchParams(splitAt === -1 ? "" : raw.slice(splitAt + 1));
  const embedded = params.get("__ltd_path");
  params.delete("__ltd_path");
  const rest = params.toString();

  let path = pathname;
  if (embedded) {
    const suffix = embedded.replace(/^\/+/, "");
    // /api/:path rewrites arrive as __ltd_path=task/... or checklist/.... Those
    // must stay under /api. Only open-house cancel pages live outside /api.
    path = suffix.startsWith("api/") || suffix.startsWith("open-house/") ? `/${suffix}` : `/api/${suffix}`;
  } else if (FUNCTION_PATHS.has(pathname)) {
    const hinted = header(req, ["x-original-uri", "x-forwarded-uri", "x-vercel-original-url", "x-invoke-path"]);
    if (hinted) path = hinted;
  }
  req.url = path + (rest ? `?${rest}` : "");
  if (typeof req.originalUrl === "string") req.originalUrl = req.url;
}

export const config = { api: { bodyParser: false } };

export default function handler(req, res) {
  try {
    applyRequestUrl(req);
    return app(req, res);
  } catch (error) {
    if (!res.headersSent) {
      res.status(error.status || 500).json({ error: error.message || "Something went wrong." });
    }
  }
}
