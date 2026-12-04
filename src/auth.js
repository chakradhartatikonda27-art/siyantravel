import crypto from 'node:crypto';
import { getDb } from '../db/database.js';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, stored) {
  const [salt, hashHex] = String(stored || '').split(':');
  if (!salt || !hashHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(hashHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

const SESSION_SECRET = process.env.SESSION_SECRET || 'yatralane-crm-session-secret-v1';

function signPayload(payloadB64) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
}

export function createSession(userId) {
  const db = getDb();
  const exp = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const payloadB64 = Buffer.from(
    JSON.stringify({ uid: userId, exp, n: crypto.randomBytes(12).toString('hex') })
  ).toString('base64url');
  const token = `${payloadB64}.${signPayload(payloadB64)}`;
  const expiresAt = new Date(exp).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, expiresAt);
  return { token, expiresAt };
}

export function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function extractToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookies = parseCookies(req);
  return cookies.yl_session || null;
}

export function getSessionUser(req) {
  const token = extractToken(req);
  if (!token) return null;
  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.id, u.name, u.role, u.icon, u.email, u.branch, u.access_json, u.description, u.status, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`
    )
    .get(token);
  if (!row) {
    if (!process.env.VERCEL || !token.includes('.')) return null;
    const [payloadB64, sig] = token.split('.');
    const expected = signPayload(payloadB64);
    const sigBuf = Buffer.from(sig || '');
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
    let parsed;
    try {
      parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (!parsed?.uid || !parsed?.exp || parsed.exp <= Date.now()) return null;
    const userRow = db
      .prepare('SELECT id, name, role, icon, email, branch, access_json, description, status FROM users WHERE id = ?')
      .get(parsed.uid);
    if (!userRow || userRow.status !== 'Active') return null;
    return {
      id: userRow.id,
      n: userRow.name,
      name: userRow.name,
      role: userRow.role,
      i: userRow.icon,
      icon: userRow.icon,
      e: userRow.email,
      email: userRow.email,
      branch: userRow.branch,
      acc: JSON.parse(userRow.access_json),
      d: userRow.description,
      status: userRow.status,
    };
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return {
    id: row.id,
    n: row.name,
    name: row.name,
    role: row.role,
    i: row.icon,
    icon: row.icon,
    e: row.email,
    email: row.email,
    branch: row.branch,
    acc: JSON.parse(row.access_json),
    d: row.description,
    status: row.status,
    token,
  };
}

export function hasPermission(user, ...perms) {
  if (!user) return false;
  return perms.some((p) => user.acc.includes(p));
}
