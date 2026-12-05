import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.YATRALANE_DB || (process.env.VERCEL ? '/tmp/yatralane.db' : path.join(__dirname, 'yatralane.db'));
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

let _db = null;

export function getDb() {
  if (_db) return _db;
  _db = new DatabaseSync(DB_PATH);
  _db.exec('PRAGMA journal_mode = WAL;');
  _db.exec('PRAGMA foreign_keys = ON;');
  const schema = fs.readFileSync(SCHEMA_PATH, 'utf8');
  _db.exec(schema);
  // Safe migrations for existing databases
  const pkgCols = _db.prepare("PRAGMA table_info('packages')").all();
  if (!pkgCols.some((c) => c.name === 'image_url')) {
    _db.exec("ALTER TABLE packages ADD COLUMN image_url TEXT NOT NULL DEFAULT '';");
  }
  if (!pkgCols.some((c) => c.name === 'gallery_json')) {
    _db.exec("ALTER TABLE packages ADD COLUMN gallery_json TEXT NOT NULL DEFAULT '[]';");
  }
  const docCols = _db.prepare("PRAGMA table_info('customer_docs')").all();
  if (!docCols.some((c) => c.name === 'file_path')) {
    _db.exec("ALTER TABLE customer_docs ADD COLUMN file_path TEXT NOT NULL DEFAULT '';");
    _db.exec("ALTER TABLE customer_docs ADD COLUMN file_name TEXT NOT NULL DEFAULT '';");
    _db.exec("ALTER TABLE customer_docs ADD COLUMN mime_type TEXT NOT NULL DEFAULT '';");
    _db.exec("ALTER TABLE customer_docs ADD COLUMN expiry_date TEXT NOT NULL DEFAULT '';");
  }
  const wsCols = _db.prepare("PRAGMA table_info('workspace_settings')").all();
  if (!wsCols.some((c) => c.name === 'social_json')) {
    _db.exec("ALTER TABLE workspace_settings ADD COLUMN social_json TEXT NOT NULL DEFAULT '{}';");
  }
  if (!wsCols.some((c) => c.name === 'season_json')) {
    _db.exec("ALTER TABLE workspace_settings ADD COLUMN season_json TEXT NOT NULL DEFAULT '{}';");
  }
  const chCount = _db.prepare('SELECT COUNT(*) AS cnt FROM lead_channels').get().cnt;
  if (chCount > 0) {
    _db.prepare(
      "INSERT OR IGNORE INTO lead_channels (key, icon, description, spend, enabled) VALUES ('YouTube', 'youtube', 'Shorts, travel vlogs and video enquiry links', 6000, 1)"
    ).run();
    _db.prepare(
      "INSERT OR IGNORE INTO lead_channels (key, icon, description, spend, enabled) VALUES ('WhatsApp', 'message-circle', 'Instant package selection & AI planner WhatsApp leads', 4500, 1)"
    ).run();
  }
  const autoCount = _db.prepare('SELECT COUNT(*) AS cnt FROM automations').get().cnt;
  if (autoCount > 0 && autoCount < 7) {
    _db.prepare(
      "INSERT INTO automations (trigger_text, action_text, channel, enabled) SELECT 'Customer selects package on website', 'Create WhatsApp lead in CRM and send instant brochure + seasonal tip', 'WhatsApp', 1 WHERE NOT EXISTS (SELECT 1 FROM automations WHERE trigger_text = 'Customer selects package on website')"
    ).run();
  }
  return _db;
}

export function withTransaction(fn) {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn(db);
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch (_) {}
    throw err;
  }
}

export function closeDb() {
  if (_db) {
    _db.close();
    _db = null;
  }
}
