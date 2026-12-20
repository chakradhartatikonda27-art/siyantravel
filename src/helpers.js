export const TODAY = '2026-12-04';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function json(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

export async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 8 * 1024 * 1024) {
      throw new HttpError(413, 'Request body too large');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

export function addDays(isoDate, n) {
  const d = new Date(isoDate + 'T00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function fd(isoDate) {
  if (!isoDate) return '—';
  return new Date(isoDate + 'T00:00Z').toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

export function inr(n) {
  return '₹' + Math.round(n).toLocaleString('en-IN');
}

export function nextTableId(db, table, col, prefix, start = 1) {
  const rows = db.prepare(`SELECT ${col} AS id FROM ${table}`).all();
  let max = start - 1;
  for (const r of rows) {
    const num = Number(String(r.id).replace(/\D/g, ''));
    if (Number.isFinite(num) && num > max) max = num;
  }
  return prefix + (max + 1);
}

export function logActivity(db, text, icon = 'activity', whenLabel = 'Just now') {
  db.prepare('INSERT INTO activities (text, when_label, icon) VALUES (?, ?, ?)').run(text, whenLabel, icon);
}

export function logAudit(db, actor, action, target = '') {
  db.prepare('INSERT INTO audit_logs (actor, action, target) VALUES (?, ?, ?)').run(actor, action, target);
}

export function normalizePhone(p) {
  const digits = String(p || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

export function findCustomerByMatch(db, phone, name) {
  const np = normalizePhone(phone);
  if (np.length >= 10) {
    const all = db.prepare('SELECT * FROM customers').all();
    const byPhone = all.find((c) => normalizePhone(c.phone) === np);
    if (byPhone) return byPhone;
  }
  const cleanName = String(name || '').trim().toLowerCase();
  if (cleanName) {
    return db.prepare('SELECT * FROM customers WHERE lower(trim(name)) = ? LIMIT 1').get(cleanName) || null;
  }
  return null;
}

export function waAutoDb(db, name, text) {
  const cleanName = String(name || '').trim();
  let conv = db.prepare('SELECT id FROM conversations WHERE lower(trim(customer_name)) = ? LIMIT 1').get(cleanName.toLowerCase());
  if (!conv) {
    const id = nextTableId(db, 'conversations', 'id', 'M', 1);
    db.prepare('INSERT INTO conversations (id, customer_name, channel) VALUES (?, ?, ?)').run(id, cleanName, 'WhatsApp');
    conv = { id };
  } else {
    db.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").run(conv.id);
  }
  db.prepare('INSERT INTO messages (conv_id, is_me, text, when_label) VALUES (?, 1, ?, ?)').run(conv.id, text, 'Just now');
  return conv.id;
}
