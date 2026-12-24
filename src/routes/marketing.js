import { withTransaction } from '../../db/database.js';
import { addDays, HttpError, json, logActivity, nextTableId, normalizePhone, readBody, TODAY, waAutoDb } from '../helpers.js';

const STAFF = ['Sravani', 'Kiran', 'Meghana', 'Arjun'];

export function registerMarketingRoutes(router) {
  router.add(
    'PATCH',
    '/api/marketing/channels/:key',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const enabled = withTransaction((db) => {
        const row = db.prepare('SELECT enabled FROM lead_channels WHERE key = ?').get(params.key);
        if (!row) throw new HttpError(404, 'Channel not found');
        const nextVal = b.on !== undefined ? (b.on ? 1 : 0) : row.enabled ? 0 : 1;
        db.prepare('UPDATE lead_channels SET enabled = ? WHERE key = ?').run(nextVal, params.key);
        return !!nextVal;
      });
      json(res, 200, { on: enabled });
    },
    { perm: 'marketing' }
  );

  router.add(
    'POST',
    '/api/marketing/channels/sync',
    async (req, res) => {
      const b = await readBody(req);
      const key = String(b.key || 'all');
      const added = withTransaction((db) => {
        const pool = db.prepare('SELECT * FROM lead_pool ORDER BY id ASC').all();
        const enabledChannels = new Set(
          db.prepare('SELECT key FROM lead_channels WHERE enabled = 1').all().map((r) => r.key)
        );
        const got = pool.filter((p) => (key === 'all' ? enabledChannels.has(p.src) : p.src === key && enabledChannels.has(p.src)));
        const existingPhones = new Set(
          db
            .prepare("SELECT phone FROM leads WHERE status NOT IN ('Converted', 'Lost')")
            .all()
            .map((r) => normalizePhone(r.phone))
            .filter((ph) => ph.length >= 10)
        );
        const createdLeads = [];
        got.forEach((p, idx) => {
          db.prepare('DELETE FROM lead_pool WHERE id = ?').run(p.id);
          const np = normalizePhone(p.phone);
          if (np.length >= 10 && existingPhones.has(np)) return;
          if (np.length >= 10) existingPhones.add(np);
          const pkg = db.prepare('SELECT price FROM packages WHERE id = ?').get(p.pkg_id);
          const budget = p.pax * (pkg ? pkg.price : 15000);
          const id = nextTableId(db, 'leads', 'id', 'L', 1);
          const date = addDays(TODAY, 40);
          const owner = STAFF[idx % 3];
          db.prepare(
            `INSERT INTO leads (id, name, phone, email, pkg_id, travel_date, pax, budget, source, owner, status, follow_up, created_at)
             VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, 'New', ?, ?)`
          ).run(id, p.name, p.phone, p.pkg_id, date, p.pax, budget, p.src, owner, TODAY, TODAY);
          db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(id, 'Just now', p.msg);
          logActivity(db, `New ${p.src} lead: ${p.name}`, 'user-plus');
          createdLeads.push({
            id, name: p.name, phone: p.phone, email: '', pkg: p.pkg_id, date, pax: p.pax,
            budget, source: p.src, owner, status: 'New', follow: TODAY, created: TODAY,
            notes: [{ d: 'Just now', t: p.msg }],
          });
        });
        return createdLeads;
      });
      json(res, 200, { added });
    },
    { perm: 'marketing' }
  );

  router.add(
    'POST',
    '/api/marketing/campaigns',
    async (req, res) => {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const audienceLabel = String(b.audienceLabel || '').trim();
      const message = String(b.message || '').trim();
      const recipients = Array.isArray(b.recipients) ? b.recipients : [];
      if (!name || !message || !recipients.length) {
        throw new HttpError(400, 'Campaign name, message, and at least one recipient are required.');
      }

      const campaign = withTransaction((db) => {
        const settings = db.prepare('SELECT agency_name FROM workspace_settings WHERE id = 1').get();
        const agency = settings?.agency_name || 'Blue Peak Holidays';
        for (const r of recipients) {
          const filled = message
            .replace(/\{\{name\}\}/g, String(r.name || '').split(' ')[0])
            .replace(/\{\{agency\}\}/g, agency);
          waAutoDb(db, r.name, filled);
        }
        db.prepare(
          'INSERT INTO marketing_campaigns (name, audience, count, sent_date, status, read_count, reply_count) VALUES (?, ?, ?, ?, ?, NULL, NULL)'
        ).run(name, audienceLabel, recipients.length, TODAY, 'Queued (demo)');
        logActivity(db, `WhatsApp campaign "${name}" queued for ${recipients.length} contacts`, 'megaphone');
        return { n: name, aud: audienceLabel, cnt: recipients.length, d: TODAY, status: 'Queued (demo)' };
      });
      json(res, 201, { campaign });
    },
    { perm: 'marketing' }
  );

  router.add(
    'POST',
    '/api/coupons',
    async (req, res) => {
      const b = await readBody(req);
      const code = String(b.code || '').toUpperCase().replace(/\s/g, '');
      const kind = String(b.kind || 'pct');
      const val = Number(b.v || 0);
      const till = String(b.till || addDays(TODAY, 30));
      if (!code || !(val > 0)) throw new HttpError(400, 'Offer code and value are required');
      const finalVal = kind === 'pct' ? Math.min(val, 100) : val;
      const isPct = kind === 'pct' ? 1 : 0;
      const coupon = withTransaction((db) => {
        const dup = db.prepare('SELECT code FROM coupons WHERE code = ?').get(code);
        if (dup) throw new HttpError(409, 'That code already exists');
        db.prepare(
          'INSERT INTO coupons (code, val, is_pct, valid_till, used_count, active) VALUES (?, ?, ?, ?, 0, 1)'
        ).run(code, finalVal, isPct, till);
        return { code, v: finalVal, pct: isPct, till, used: 0, on: true };
      });
      json(res, 201, { coupon });
    },
    { perm: 'marketing' }
  );

  router.add(
    'PATCH',
    '/api/coupons/:code',
    (_req, res, { params }) => {
      const active = withTransaction((db) => {
        const c = db.prepare('SELECT active FROM coupons WHERE code = ?').get(params.code);
        if (!c) throw new HttpError(404, 'Offer not found');
        const nextVal = c.active ? 0 : 1;
        db.prepare('UPDATE coupons SET active = ? WHERE code = ?').run(nextVal, params.code);
        return !!nextVal;
      });
      json(res, 200, { on: active });
    },
    { perm: 'marketing' }
  );

  router.add(
    'DELETE',
    '/api/coupons/:code',
    (_req, res, { params }) => {
      withTransaction((db) => {
        const info = db.prepare('DELETE FROM coupons WHERE code = ?').run(params.code);
        if (info.changes === 0) throw new HttpError(404, 'Offer not found');
      });
      json(res, 200, { ok: true });
    },
    { perm: 'marketing' }
  );
}
