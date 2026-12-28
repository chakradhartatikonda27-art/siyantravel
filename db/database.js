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
  if (!wsCols.some((c) => c.name === 'integrations_json')) {
    _db.exec("ALTER TABLE workspace_settings ADD COLUMN integrations_json TEXT NOT NULL DEFAULT '{}';");
  }
  if (!wsCols.some((c) => c.name === 'website_cms_json')) {
    _db.exec("ALTER TABLE workspace_settings ADD COLUMN website_cms_json TEXT NOT NULL DEFAULT '{}';");
  }
  const bkCols = _db.prepare("PRAGMA table_info('bookings')").all();
  if (!bkCols.some((c) => c.name === 'pan_number')) {
    _db.exec("ALTER TABLE bookings ADD COLUMN pan_number TEXT NOT NULL DEFAULT '';");
    _db.exec('ALTER TABLE bookings ADD COLUMN pan_verified INTEGER NOT NULL DEFAULT 0;');
    _db.exec('ALTER TABLE bookings ADD COLUMN tcs_rate REAL NOT NULL DEFAULT 0;');
    _db.exec('ALTER TABLE bookings ADD COLUMN tcs_amt INTEGER NOT NULL DEFAULT 0;');
    _db.exec("ALTER TABLE bookings ADD COLUMN payment_gateway_ref TEXT NOT NULL DEFAULT '';");
    _db.exec("ALTER TABLE bookings ADD COLUMN payment_status TEXT NOT NULL DEFAULT '';");
  }
  const qCols = _db.prepare("PRAGMA table_info('quotations')").all();
  if (!qCols.some((c) => c.name === 'sheet_json')) {
    _db.exec("ALTER TABLE quotations ADD COLUMN sheet_json TEXT NOT NULL DEFAULT '{}';");
  }
  if (!qCols.some((c) => c.name === 'trip_id')) {
    _db.exec('ALTER TABLE quotations ADD COLUMN trip_id TEXT;');
    _db.exec('ALTER TABLE quotations ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;');
    _db.exec("ALTER TABLE quotations ADD COLUMN verified_by TEXT NOT NULL DEFAULT '';");
    _db.exec("ALTER TABLE quotations ADD COLUMN approved_by TEXT NOT NULL DEFAULT '';");
  }
  const rcCols = _db.prepare("PRAGMA table_info('rate_cards')").all();
  if (!rcCols.some((c) => c.name === 'vendor_id')) {
    _db.exec('ALTER TABLE rate_cards ADD COLUMN workspace_id INTEGER NOT NULL DEFAULT 1;');
    _db.exec('ALTER TABLE rate_cards ADD COLUMN vendor_id TEXT;');
  }
  // Grant 'planner' route access cleanly to existing non-Accountant roles
  const usersList = _db.prepare('SELECT id, role, access_json FROM users').all();
  for (const u of usersList) {
    if (['Owner', 'Sales manager', 'Sales executive', 'Tour coordinator'].includes(u.role)) {
      let acc = [];
      try { acc = JSON.parse(u.access_json || '[]'); } catch {}
      if (!acc.includes('planner')) {
        acc.push('planner');
        _db.prepare('UPDATE users SET access_json = ? WHERE id = ?').run(JSON.stringify(acc), u.id);
      }
    }
  }
  const rcCount = _db.prepare('SELECT COUNT(*) AS cnt FROM rate_cards').get().cnt;
  if (rcCount === 0) {
    const insRc = _db.prepare(
      'INSERT OR IGNORE INTO rate_cards (id, kind, name, city, category, room_type, meal_plan, tariff, unit, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const seedRc = [
      ['RC1', 'hotel', 'Hotel Om International', 'Gokarna', '3 Star', 'Deluxe Room', 'CP', 8500, 'per room/night', 'Coastal Karnataka'],
      ['RC2', 'hotel', 'Sri Devi Comforts', 'Murudeshwar', '3 Star', 'Deluxe', 'CP', 6300, 'per night', 'Near temple beach'],
      ['RC3', 'hotel', 'Sri Durga Paradise', 'Udupi', '3 Star', 'Deluxe', 'CP', 5800, 'per night', 'Family stay'],
      ['RC4', 'hotel', 'The Ocean Pearl', 'Udupi', '4 Star', 'Deluxe Room', 'CP', 11500, 'per night', 'Premium city hotel'],
      ['RC5', 'hotel', 'Ocean Pearl Ujjire', 'Dharmasthala', '4 Star', 'Deluxe Room', 'CP', 11200, 'per night', 'Ujire highway stay'],
      ['RC6', 'hotel', 'Ginger Mangalore', 'Mangalore', '3 Star', 'Deluxe Room', 'CP', 12000, 'per night', 'Standard corporate stay'],
      ['RC7', 'hotel', 'Hotel Royal View', 'Jaipur', '3 Star', 'Standard', 'CP', 6500, 'per night', 'Rajasthan circuit'],
      ['RC8', 'hotel', 'Star Desert Camp', 'Jaisalmer', '3 Star', 'Swiss Tent', 'MAP', 9500, 'per night', 'Sam dunes camp'],
      ['RC9', 'vehicle', 'Innova Crysta', 'Karnataka / All', 'SUV', '6+1 AC', 'EP', 52000, 'per trip', 'Full coastal loop'],
      ['RC10', 'vehicle', 'Innova Crysta & Sedan', 'Karnataka / All', 'SUV + Sedan', '10 pax split', 'EP', 62000, 'per trip', 'Twin vehicle fleet'],
      ['RC11', 'vehicle', 'Maharaja Tempo', 'Karnataka / All', 'Tempo Traveller', '12-14 Seater Pushback', 'EP', 55000, 'per trip', 'Group tour'],
      ['RC12', 'vehicle', 'Ertiga AC', 'Rajasthan / All', 'MUV', '6 Seater', 'EP', 4200, 'per day', 'City + highway'],
    ];
    for (const r of seedRc) insRc.run(...r);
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
