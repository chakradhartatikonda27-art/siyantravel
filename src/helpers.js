import crypto from 'node:crypto';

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

export const DEFAULT_INTEGRATIONS = {
  whatsapp: { enabled: false, phoneId: '', token: '', webhookSecret: 'yatralane-wa-verify' },
  meta: { enabled: false, verifyToken: 'yatralane-meta-verify', pageId: '' },
  payment: { gateway: 'Razorpay', enabled: true, keyId: '', mode: 'test' },
  ivr: { enabled: false, webhookSecret: 'yatralane-ivr-secret' },
  email: { enabled: false, smtpHost: '', fromEmail: '' },
  fx: { USD: 84.5, EUR: 91.2, AED: 23.0, THB: 2.48, MYR: 19.1, INR: 1 },
  roundRobin: false,
  roundRobinIdx: 0,
};

export const DEFAULT_WEBSITE_CMS = {
  heroBadge: 'Curated Holidays · 2026–27',
  bannerOffer: 'Early Bird: Save up to 10% on Group Departures · Code SANKRANTI10',
  trending: ['Kashmir', 'Thailand', 'Manali', 'Ooty'],
  featuredPkgId: 'P2',
};

export function parseIntegrations(rawJson) {
  let parsed = {};
  try {
    parsed = typeof rawJson === 'string' ? JSON.parse(rawJson || '{}') : (rawJson || {});
  } catch {}
  return {
    whatsapp: { ...DEFAULT_INTEGRATIONS.whatsapp, ...(parsed.whatsapp || {}) },
    meta: { ...DEFAULT_INTEGRATIONS.meta, ...(parsed.meta || {}) },
    payment: { ...DEFAULT_INTEGRATIONS.payment, ...(parsed.payment || {}) },
    ivr: { ...DEFAULT_INTEGRATIONS.ivr, ...(parsed.ivr || {}) },
    email: { ...DEFAULT_INTEGRATIONS.email, ...(parsed.email || {}) },
    fx: { ...DEFAULT_INTEGRATIONS.fx, ...(parsed.fx || {}) },
    roundRobin: !!parsed.roundRobin,
    roundRobinIdx: Number(parsed.roundRobinIdx || 0),
  };
}

export function parseWebsiteCms(rawJson) {
  let parsed = {};
  try {
    parsed = typeof rawJson === 'string' ? JSON.parse(rawJson || '{}') : (rawJson || {});
  } catch {}
  return {
    ...DEFAULT_WEBSITE_CMS,
    ...parsed,
    trending: Array.isArray(parsed.trending) && parsed.trending.length ? parsed.trending : DEFAULT_WEBSITE_CMS.trending,
  };
}

export function pickLeadOwner(db, requestedOwner, fallbackOwner = 'Kiran') {
  const reqTrim = String(requestedOwner || '').trim();
  const ws = db.prepare('SELECT integrations_json FROM workspace_settings WHERE id = 1').get();
  const integ = parseIntegrations(ws?.integrations_json);
  const useRoundRobin = reqTrim === 'Auto' || (!reqTrim && integ.roundRobin);
  if (reqTrim && reqTrim !== 'Auto') return reqTrim;
  if (!useRoundRobin) return fallbackOwner;

  const reps = db
    .prepare("SELECT name FROM users WHERE status = 'Active' AND role IN ('Sales manager', 'Sales executive') ORDER BY id ASC")
    .all();
  const pool = reps.length
    ? reps
    : db.prepare("SELECT name FROM users WHERE status = 'Active' ORDER BY id ASC").all();
  if (!pool.length) return fallbackOwner;
  const idx = Math.max(0, Number(integ.roundRobinIdx || 0));
  const chosen = pool[idx % pool.length].name;
  integ.roundRobinIdx = idx + 1;
  db.prepare('UPDATE workspace_settings SET integrations_json = ? WHERE id = 1').run(JSON.stringify(integ));
  return chosen;
}

export function fxToInr(currency, amount, fxMap = DEFAULT_INTEGRATIONS.fx) {
  const cur = String(currency || 'INR').toUpperCase();
  const rate = cur === 'INR' ? 1 : Number(fxMap[cur] || DEFAULT_INTEGRATIONS.fx[cur] || 1);
  return Math.round((Number(amount) || 0) * rate);
}

export function calcPanTcs(pan, region, totalInr, overrideRate = null) {
  const cleanPan = String(pan || '').trim().toUpperCase();
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cleanPan)) {
    throw new HttpError(400, 'Invalid PAN format. Expected e.g. ABCDE1234F.');
  }
  const isIntl = String(region || '').toLowerCase() === 'international';
  let tcsRate = 0;
  if (isIntl) {
    if (overrideRate !== null && overrideRate !== undefined && overrideRate !== '') {
      tcsRate = Number(overrideRate);
    } else {
      tcsRate = Number(totalInr) > 700000 ? 20 : 5;
    }
  }
  const tcsAmt = Math.round(((Number(totalInr) || 0) * tcsRate) / 100);
  return { pan: cleanPan, tcsRate, tcsAmt };
}

const PORTAL_SECRET = process.env.SESSION_SECRET || 'yatralane-crm-session-secret-v1';

export function signCustomerToken(custId) {
  const payload = Buffer.from(JSON.stringify({ cid: custId, exp: Date.now() + 24 * 60 * 60 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', PORTAL_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyCustomerToken(token) {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', PORTAL_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data?.cid || !data?.exp || data.exp <= Date.now()) return null;
    return data.cid;
  } catch {
    return null;
  }
}
