import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
const published = (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";
const cache = globalThis;
const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");

export const FILE_COLUMNS = `id, deal_id, task_id, category, doc_type, display_name, stored_name, rel_path, drive_path, mime, size, placeholder, uploaded_by, uploaded_at`;

function bind(text, params) {
  if (params && typeof params === "object" && !Array.isArray(params) && !Buffer.isBuffer(params) && !(params instanceof Uint8Array)) {
    const values = [];
    const sqlText = text.replace(/@([a-zA-Z_][a-zA-Z0-9_]*)/g, (_match, name) => {
      if (!Object.prototype.hasOwnProperty.call(params, name)) {
        throw new Error(`Missing SQL parameter @${name}`);
      }
      values.push(params[name]);
      return `$${values.length}`;
    });
    return { text: sqlText, values };
  }
  const values = params === undefined ? [] : Array.isArray(params) ? params : [params];
  let index = 0;
  return { text: text.replace(/\?/g, () => `$${++index}`), values };
}

export async function sql(text, params = []) {
  const bound = bind(text, params);
  if (databaseUrl !== "") {
    cache.dbPool ??= new pg.Pool({ connectionString: databaseUrl, max: 5 });
    return (await cache.dbPool.query(bound.text, bound.values)).rows;
  }
  const building = process.env.npm_lifecycle_event === "build" || process.env.NEXT_PHASE === "phase-production-build";
  if (published && !building) {
    throw new Error("DATABASE_URL is not set: declare the database in cursor-app.json and publish again");
  }
  cache.dbLocal ??= startLocal().catch((error) => {
    cache.dbLocal = undefined;
    throw error;
  });
  return (await (await cache.dbLocal).query(bound.text, bound.values)).rows;
}

async function startLocal() {
  const { PGlite } = await import("@electric-sql/pglite");
  const dataPath = process.env.NODE_ENV === "production" ? undefined : (process.env.LTD_PGLITE_DIR || ".pglite");
  const db = new PGlite(dataPath);
  try {
    await db.exec("create table if not exists schema_migrations (name text primary key)");
    const done = new Set((await db.query("select name from schema_migrations")).rows.map((row) => row.name));
    const files = (await readdir(migrationsDir).catch(() => [])).filter((file) => file.endsWith(".sql")).sort();
    for (const file of files.filter((name) => !done.has(name))) {
      const migration = await readFile(path.join(migrationsDir, file), "utf8");
      await db.transaction(async (tx) => {
        await tx.exec(migration);
        await tx.query("insert into schema_migrations (name) values ($1)", [file]);
      });
    }
    return db;
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
}

export async function one(text, params) {
  const rows = await sql(text, params);
  return rows[0];
}

export async function many(text, params) {
  return sql(text, params);
}

export async function run(text, params) {
  let statement = text;
  if (/^\s*insert\b/i.test(statement) && !/\breturning\b/i.test(statement) && !/\binto\s+settings\b/i.test(statement)) {
    statement += " returning id";
  }
  const rows = await sql(statement, params);
  return { lastInsertRowid: rows[0]?.id ?? null, rows };
}

export function asBuffer(value) {
  if (!value) return Buffer.alloc(0);
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  return Buffer.from(value);
}
