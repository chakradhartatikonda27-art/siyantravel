import { getDb } from '../../db/database.js';
import { createSession, extractToken, getSessionUser, verifyPassword } from '../auth.js';
import { HttpError, json, readBody } from '../helpers.js';

export function registerAuthRoutes(router) {
  router.add('GET', '/api/auth/demo-accounts', (_req, res) => {
    const db = getDb();
    const rows = db
      .prepare("SELECT id, name, role, icon, email, access_json, description FROM users WHERE status = 'Active' ORDER BY id ASC LIMIT 5")
      .all();
    json(res, 200, {
      accounts: rows.map((r) => ({
        id: r.id,
        n: r.name,
        role: r.role,
        i: r.icon,
        e: r.email,
        acc: JSON.parse(r.access_json),
        d: r.description,
      })),
    });
  });

  router.add('POST', '/api/auth/login', async (req, res) => {
    const { email, password } = await readBody(req);
    const normalized = String(email || '').trim().toLowerCase();
    const db = getDb();
    const userRow = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(normalized);
    if (!userRow || !verifyPassword(String(password || ''), userRow.password_hash)) {
      throw new HttpError(401, 'Email or password is not right. Pick a login above to fill them in.');
    }
    if (userRow.status !== 'Active') {
      throw new HttpError(403, 'This account is paused. Ask the agency owner to reactivate it.');
    }
    const { token } = createSession(userRow.id);
    const user = {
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
    json(
      res,
      200,
      { token, user },
      { 'Set-Cookie': `yl_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800` }
    );
  });

  router.add('POST', '/api/auth/logout', (req, res) => {
    const token = extractToken(req);
    if (token) {
      getDb().prepare('DELETE FROM sessions WHERE token = ?').run(token);
    }
    json(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': 'yl_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' }
    );
  });

  router.add('GET', '/api/auth/me', (req, res) => {
    const user = getSessionUser(req);
    if (!user) throw new HttpError(401, 'Not signed in');
    const { token: _t, ...safeUser } = user;
    json(res, 200, { user: safeUser });
  });
}
