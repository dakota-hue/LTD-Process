import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

export function dataDir() {
  return process.env.LTD_DATA_DIR || path.join(root, "data");
}

let database;

export function getDb() {
  if (database) return database;
  const dir = dataDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(dir, "uploads"), { recursive: true });
  const db = new DatabaseSync(path.join(dir, "ltd.sqlite"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 4000;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE,
      role TEXT NOT NULL,
      title TEXT,
      hbs_name TEXT,
      tc_name TEXT,
      dispo_code TEXT
    );

    CREATE TABLE IF NOT EXISTS deals (
      id INTEGER PRIMARY KEY,
      street TEXT NOT NULL,
      city TEXT, state TEXT, county TEXT, zip TEXT,
      norm_key TEXT UNIQUE,
      sheet_stage TEXT,
      section TEXT,
      section_mode TEXT DEFAULT 'auto',
      deal_type TEXT,
      exit_strategy TEXT,
      lead_created TEXT,
      date_uc TEXT,
      contract_exp TEXT,
      lead_source TEXT,
      lead_qualifier TEXT,
      hbs_name TEXT,
      acq_user_id INTEGER,
      purchase_price INTEGER,
      tc_name TEXT,
      tc_user_id INTEGER,
      dispo_code TEXT,
      dispo_user_id INTEGER,
      sale_contract_date TEXT,
      sale_contract_exp TEXT,
      list_price INTEGER,
      date_listed TEXT,
      date_of_access TEXT,
      offers_count INTEGER,
      highest_offer INTEGER,
      walkthroughs INTEGER,
      buyer_feedback TEXT,
      dispo_notes TEXT,
      action_steps TEXT,
      sold_price INTEGER,
      all_in_cost INTEGER,
      payoff INTEGER,
      cash_at_closing INTEGER,
      date_buy_closing_set TEXT,
      date_bought TEXT,
      date_sold TEXT,
      date_released TEXT,
      commission_sheet_link TEXT,
      date_npc TEXT,
      date_rehab_start TEXT,
      referral_name TEXT,
      arv_link TEXT,
      photos_link TEXT,
      access_details TEXT,
      acq_intro_email TEXT,
      mr_status TEXT,
      mr_reason TEXT,
      fror_status TEXT,
      has_tenant INTEGER DEFAULT 0,
      tenant_paying INTEGER,
      closing_rescheduled INTEGER DEFAULT 0,
      opened_stages TEXT DEFAULT 'acq',
      marketing_notified INTEGER DEFAULT 0,
      app_stage TEXT DEFAULT 'acq',
      percent INTEGER DEFAULT 0,
      missing_count INTEGER DEFAULT 0,
      missing_severity TEXT DEFAULT '',
      stuck INTEGER DEFAULT 0,
      next_action TEXT DEFAULT '',
      overdue_count INTEGER DEFAULT 0,
      extras TEXT DEFAULT '{}',
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY,
      deal_id INTEGER NOT NULL,
      template_key TEXT,
      token TEXT UNIQUE,
      stage TEXT,
      phase TEXT,
      sort INTEGER,
      title TEXT,
      instructions TEXT,
      gate TEXT,
      config TEXT,
      gate_json TEXT DEFAULT '{}',
      status TEXT DEFAULT 'open',
      required INTEGER DEFAULT 1,
      optional INTEGER DEFAULT 0,
      branch TEXT,
      parallel TEXT,
      skip_dispo INTEGER DEFAULT 0,
      unlock_with TEXT,
      category TEXT,
      doc_type TEXT,
      assignee_id INTEGER,
      override_note TEXT,
      completed_by INTEGER,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS files (
      id INTEGER PRIMARY KEY,
      deal_id INTEGER NOT NULL,
      task_id INTEGER,
      category TEXT,
      doc_type TEXT,
      display_name TEXT,
      stored_name TEXT,
      rel_path TEXT,
      drive_path TEXT,
      mime TEXT,
      size INTEGER,
      placeholder INTEGER DEFAULT 0,
      uploaded_by INTEGER,
      uploaded_at TEXT
    );

    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY,
      deal_id INTEGER,
      actor_id INTEGER,
      kind TEXT,
      message TEXT,
      created_at TEXT
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY,
      user_id INTEGER,
      deal_id INTEGER,
      task_id INTEGER,
      title TEXT,
      body TEXT,
      created_at TEXT,
      read_at TEXT
    );

    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY,
      deal_id INTEGER NOT NULL,
      role TEXT,
      name TEXT,
      email TEXT,
      phone TEXT,
      note TEXT
    );

    CREATE TABLE IF NOT EXISTS utilities (
      id INTEGER PRIMARY KEY,
      deal_id INTEGER NOT NULL,
      kind TEXT,
      company TEXT,
      call_date TEXT,
      meters TEXT,
      account_no TEXT,
      turn_on TEXT,
      turn_off TEXT
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY,
      deal_id INTEGER NOT NULL,
      label TEXT,
      amount_cents INTEGER NOT NULL,
      incurred_on TEXT,
      note TEXT
    );

    CREATE TABLE IF NOT EXISTS template_tasks (
      id INTEGER PRIMARY KEY,
      template_key TEXT UNIQUE,
      stage TEXT,
      phase TEXT,
      sort INTEGER,
      title TEXT,
      instructions TEXT,
      gate TEXT,
      config TEXT,
      required INTEGER,
      optional INTEGER,
      branch TEXT,
      parallel TEXT,
      skip_dispo INTEGER,
      unlock_with TEXT,
      category TEXT,
      doc_type TEXT
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_deal ON tasks(deal_id);
    CREATE INDEX IF NOT EXISTS idx_files_deal ON files(deal_id);
    CREATE INDEX IF NOT EXISTS idx_activity_deal ON activity(deal_id);
  `);
  database = db;
  return db;
}

export function resetDbForTests() {
  if (database) {
    database.close();
    database = null;
  }
}
