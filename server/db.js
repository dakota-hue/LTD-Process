import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
const published = (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";
const cache = globalThis;
const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");

export const FILE_COLUMNS = `id, public_id, deal_id, task_id, category, doc_type, display_name, stored_name, rel_path, drive_path, mime, size, placeholder, uploaded_by, uploaded_at`;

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

function postgresPool() {
  if (!cache.dbPool) {
    cache.dbPool = new pg.Pool({
      connectionString: databaseUrl,
      max: 5,
      connectionTimeoutMillis: 8000,
      idleTimeoutMillis: 10000,
      query_timeout: 8000,
      statement_timeout: 8000,
    });
    // An idle client error is emitted on the pool. With no listener, Node exits.
    cache.dbPool.on("error", (error) => {
      console.error("postgres pool error", error);
    });
  }
  return cache.dbPool;
}

// Build-time migrate can be skipped when DATABASE_URL is not ready yet.
// Apply the same files once at runtime, and never let a lock or a bad
// statement stop the process from answering.
function ensureSchema() {
  cache.dbSchema ??= migratePostgres().catch((error) => {
    cache.dbSchemaFailed = true;
    console.error("postgres migration failed", error);
  });
  return cache.dbSchema;
}

async function migratePostgres() {
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL_UNPOOLED?.trim() || databaseUrl,
    connectionTimeoutMillis: 8000,
    query_timeout: 8000,
    statement_timeout: 8000,
  });
  await client.connect();
  try {
    await client.query("set lock_timeout = '8s'");
    await client.query("select pg_advisory_lock(7272741)");
    await client.query(
      "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())",
    );
    const done = new Set((await client.query("select name from schema_migrations")).rows.map((row) => row.name));
    const files = (await readdir(migrationsDir).catch(() => [])).filter((file) => file.endsWith(".sql")).sort();
    for (const file of files.filter((name) => !done.has(name))) {
      const migration = await readFile(path.join(migrationsDir, file), "utf8");
      try {
        await client.query("begin");
        await client.query(migration);
        await client.query("insert into schema_migrations (name) values ($1) on conflict (name) do nothing", [file]);
        await client.query("commit");
        console.log(`migrate: applied ${file}`);
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        console.error(`migrate: skipped ${file}`, error);
        break;
      }
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function sql(text, params = []) {
  const bound = bind(text, params);
  if (databaseUrl !== "") {
    await ensureSchema();
    if (cache.dbSchemaFailed) throw new Error("Database is not reachable.");
    return (await postgresPool().query(bound.text, bound.values)).rows;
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
