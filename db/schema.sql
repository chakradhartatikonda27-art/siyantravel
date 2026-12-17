PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS workspace_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  agency_name TEXT NOT NULL DEFAULT 'Blue Peak Holidays',
  support_phone TEXT NOT NULL DEFAULT '0891 555 0142',
  support_email TEXT NOT NULL DEFAULT 'hello@bluepeak.example',
  office_address TEXT NOT NULL DEFAULT 'Dwaraka Nagar, Visakhapatnam',
  gst_number TEXT NOT NULL DEFAULT '37ABCDE1234F1Z5',
  plan_name TEXT NOT NULL DEFAULT 'Growth plan',
  plan_seats INTEGER NOT NULL DEFAULT 10,
  social_json TEXT NOT NULL DEFAULT '{}',
  season_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS branches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  location TEXT NOT NULL,
  member_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  icon TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  branch TEXT NOT NULL,
  access_json TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Active'
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS packages (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  dest TEXT NOT NULL,
  region TEXT NOT NULL,
  nights INTEGER NOT NULL,
  from_loc TEXT NOT NULL,
  price INTEGER NOT NULL,
  cost INTEGER NOT NULL,
  art TEXT NOT NULL DEFAULT 'hill',
  hue INTEGER NOT NULL DEFAULT 212,
  scene TEXT NOT NULL DEFAULT 'snow',
  hotel TEXT NOT NULL,
  transport TEXT NOT NULL,
  meals TEXT NOT NULL,
  inc_json TEXT NOT NULL,
  exc_json TEXT NOT NULL,
  image_url TEXT NOT NULL DEFAULT '',
  gallery_json TEXT NOT NULL DEFAULT '[]',
  custom INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS package_days (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  package_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  title TEXT NOT NULL,
  location TEXT NOT NULL,
  acts_json TEXT NOT NULL,
  meals TEXT NOT NULL,
  FOREIGN KEY (package_id) REFERENCES packages(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  pkg_id TEXT NOT NULL,
  travel_date TEXT NOT NULL,
  pax INTEGER NOT NULL,
  budget INTEGER NOT NULL,
  source TEXT NOT NULL,
  owner TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'New',
  follow_up TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (pkg_id) REFERENCES packages(id)
);

CREATE TABLE IF NOT EXISTS lead_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id TEXT NOT NULL,
  note_date TEXT NOT NULL,
  text TEXT NOT NULL,
  FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS appointments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  mode TEXT NOT NULL,
  topic TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Requested',
  src TEXT NOT NULL DEFAULT 'Website',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  prefs TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS customer_travellers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL,
  relation TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS customer_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL,
  doc_name TEXT NOT NULL,
  received INTEGER NOT NULL DEFAULT 0,
  file_path TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT '',
  expiry_date TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS customer_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL,
  note_date TEXT NOT NULL,
  text TEXT NOT NULL,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS departures (
  id TEXT PRIMARY KEY,
  pkg_id TEXT NOT NULL,
  start_date TEXT NOT NULL,
  capacity INTEGER NOT NULL,
  coordinator TEXT NOT NULL,
  waitlist INTEGER NOT NULL DEFAULT 0,
  checks_json TEXT NOT NULL DEFAULT '{}',
  FOREIGN KEY (pkg_id) REFERENCES packages(id)
);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  cust_id TEXT NOT NULL,
  pkg_id TEXT NOT NULL,
  dep_id TEXT,
  travel_date TEXT,
  pax INTEGER NOT NULL,
  total INTEGER NOT NULL,
  booked_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Confirmed',
  refund INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (cust_id) REFERENCES customers(id),
  FOREIGN KEY (pkg_id) REFERENCES packages(id),
  FOREIGN KEY (dep_id) REFERENCES departures(id)
);

CREATE TABLE IF NOT EXISTS booking_payments (
  receipt_no TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL,
  pay_date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  mode TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS quotations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  pkg_id TEXT NOT NULL,
  pax INTEGER NOT NULL,
  travel_date TEXT NOT NULL,
  add_json TEXT NOT NULL DEFAULT '{}',
  disc INTEGER NOT NULL DEFAULT 0,
  gst INTEGER NOT NULL DEFAULT 5,
  terms TEXT NOT NULL DEFAULT '30% advance to confirm, balance 7 days before travel.',
  total INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'Draft',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  lead_id TEXT,
  sheet_json TEXT NOT NULL DEFAULT '{}',
  FOREIGN KEY (pkg_id) REFERENCES packages(id)
);

CREATE TABLE IF NOT EXISTS vendors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  city TEXT NOT NULL,
  phone TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vendor_expenses (
  id TEXT PRIMARY KEY,
  exp_date TEXT NOT NULL,
  vendor_id TEXT NOT NULL,
  dep_id TEXT NOT NULL,
  billed INTEGER NOT NULL,
  paid INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (vendor_id) REFERENCES vendors(id),
  FOREIGN KEY (dep_id) REFERENCES departures(id)
);

CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price INTEGER NOT NULL,
  icon TEXT NOT NULL,
  unit TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  inv_date TEXT NOT NULL,
  cust_name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  items_json TEXT NOT NULL,
  sub INTEGER NOT NULL,
  disc INTEGER NOT NULL DEFAULT 0,
  gst INTEGER NOT NULL DEFAULT 5,
  tax INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  paid INTEGER NOT NULL,
  mode TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  customer_name TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'WhatsApp',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conv_id TEXT NOT NULL,
  is_me INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL,
  when_label TEXT NOT NULL,
  FOREIGN KEY (conv_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS message_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  body TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS automations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger_text TEXT NOT NULL,
  action_text TEXT NOT NULL,
  channel TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS lead_channels (
  key TEXT PRIMARY KEY,
  icon TEXT NOT NULL,
  description TEXT NOT NULL,
  spend INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS lead_pool (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  pkg_id TEXT NOT NULL,
  pax INTEGER NOT NULL,
  src TEXT NOT NULL,
  msg TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS marketing_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  body TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS marketing_campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  audience TEXT NOT NULL,
  count INTEGER NOT NULL,
  sent_date TEXT NOT NULL,
  status TEXT NOT NULL,
  read_count INTEGER,
  reply_count INTEGER
);

CREATE TABLE IF NOT EXISTS opt_outs (
  phone TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS coupons (
  code TEXT PRIMARY KEY,
  val INTEGER NOT NULL,
  is_pct INTEGER NOT NULL DEFAULT 1,
  valid_till TEXT NOT NULL,
  used_count INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  when_label TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT 'activity',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS departure_waitlist (
  id TEXT PRIMARY KEY,
  dep_id TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  pax INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Waiting',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (dep_id) REFERENCES departures(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS booking_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id TEXT NOT NULL,
  traveller_name TEXT NOT NULL,
  room_no TEXT NOT NULL DEFAULT '',
  seat_no TEXT NOT NULL DEFAULT '',
  meal_pref TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS rate_cards (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  city TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  room_type TEXT NOT NULL DEFAULT '',
  meal_plan TEXT NOT NULL DEFAULT 'CP',
  tariff INTEGER NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT 'per night',
  notes TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_leads_status ON leads(status);
CREATE INDEX IF NOT EXISTS idx_leads_source ON leads(source);
CREATE INDEX IF NOT EXISTS idx_bookings_cust ON bookings(cust_id);
CREATE INDEX IF NOT EXISTS idx_bookings_dep ON bookings(dep_id);
CREATE INDEX IF NOT EXISTS idx_package_days_pkg ON package_days(package_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conv_id);
