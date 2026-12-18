import { withTransaction } from '../../db/database.js';
import { hashPassword } from '../auth.js';
import { addDays, HttpError, inr, json, logActivity, logAudit, readBody, TODAY, waAutoDb } from '../helpers.js';
import { hydrateSettings } from './bootstrap.js';

const ROLE_PRESETS = {
  Owner: {
    icon: 'crown',
    acc: ['dashboard', 'leads', 'appointments', 'customers', 'packages', 'quotations', 'bookings', 'trips', 'planner', 'itinerary', 'operations', 'vendors', 'finance', 'billing', 'marketing', 'communication', 'reports', 'automation', 'workspace'],
    desc: 'Everything, including settings',
  },
  'Sales manager': {
    icon: 'briefcase',
    acc: ['dashboard', 'leads', 'appointments', 'customers', 'packages', 'quotations', 'bookings', 'planner', 'billing', 'marketing', 'communication', 'reports'],
    desc: 'Leads, quotations, bookings, billing and marketing',
  },
  'Sales executive': {
    icon: 'headset',
    acc: ['dashboard', 'leads', 'appointments', 'customers', 'packages', 'quotations', 'planner', 'communication'],
    desc: 'Leads, customers and quotations',
  },
  'Tour coordinator': {
    icon: 'map-pinned',
    acc: ['dashboard', 'trips', 'planner', 'itinerary', 'operations', 'vendors', 'communication'],
    desc: 'Trips, itineraries and operations',
  },
  Accountant: {
    icon: 'calculator',
    acc: ['dashboard', 'bookings', 'finance', 'billing', 'vendors', 'reports'],
    desc: 'Billing, payments, receipts and expenses',
  },
};

export function registerSettingsRoutes(router) {
  router.add(
    'PATCH',
    '/api/automations/:id',
    (_req, res, { params, user }) => {
      const on = withTransaction((db) => {
        const row = db.prepare('SELECT trigger_text, enabled FROM automations WHERE id = ?').get(Number(params.id));
        if (!row) throw new HttpError(404, 'Automation not found');
        const nextVal = row.enabled ? 0 : 1;
        db.prepare('UPDATE automations SET enabled = ? WHERE id = ?').run(nextVal, Number(params.id));
        logAudit(db, user.n, `${nextVal ? 'Enabled' : 'Paused'} automation "${row.trigger_text}"`, String(params.id));
        return !!nextVal;
      });
      json(res, 200, { on });
    },
    { perm: 'automation' }
  );

  router.add(
    'POST',
    '/api/automations/run',
    (_req, res, { user }) => {
      const triggered = withTransaction((db) => {
        const rules = db.prepare('SELECT * FROM automations WHERE enabled = 1 ORDER BY id ASC').all();
        const actions = [];

        for (const r of rules) {
          if (r.id === 1) {
            // New enquiries created today -> welcome message
            const news = db.prepare("SELECT name, pkg_id FROM leads WHERE status = 'New' AND created_at = ?").all(TODAY);
            for (const l of news) {
              const p = db.prepare('SELECT name FROM packages WHERE id = ?').get(l.pkg_id);
              const msg = `Hi ${l.name.split(' ')[0]}, thanks for your enquiry about ${p?.name || 'our tour'}! Here is your trip overview.`;
              waAutoDb(db, l.name, msg);
              actions.push(`Welcome WhatsApp sent to ${l.name}`);
            }
          } else if (r.id === 2) {
            // Quotations sent > 2 days ago without view
            const stale = db
              .prepare("SELECT id, name FROM quotations WHERE status = 'Sent' AND created_at <= ?")
              .all(addDays(TODAY, -2));
            for (const q of stale) {
              logActivity(db, `Automation reminder: follow up with ${q.name} on ${q.id}`, 'zap');
              actions.push(`Follow-up reminder logged for ${q.id} (${q.name})`);
            }
          } else if (r.id === 4) {
            // Balance due within 7 days of departure
            const bks = db
              .prepare(
                `SELECT b.id, b.total, c.name, d.start_date
                 FROM bookings b
                 JOIN customers c ON c.id = b.cust_id
                 JOIN departures d ON d.id = b.dep_id
                 WHERE b.status != 'Cancelled' AND d.start_date >= ? AND d.start_date <= ?`
              )
              .all(TODAY, addDays(TODAY, 10));
            for (const b of bks) {
              const paid = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM booking_payments WHERE booking_id = ?').get(b.id).s;
              const due = b.total - paid;
              if (due > 0) {
                waAutoDb(
                  db,
                  b.name,
                  `Hi ${b.name.split(' ')[0]}, gentle reminder that balance ${inr(due)} for booking ${b.id} is due before travel.`
                );
                actions.push(`Balance reminder (${inr(due)}) queued for ${b.name}`);
              }
            }
          } else if (r.id === 5) {
            // 1 day before departure -> travel instructions
            const deps = db.prepare('SELECT id, pkg_id, coordinator FROM departures WHERE start_date = ?').all(addDays(TODAY, 1));
            for (const d of deps) {
              const bks = db
                .prepare("SELECT c.name FROM bookings b JOIN customers c ON c.id = b.cust_id WHERE b.dep_id = ? AND b.status != 'Cancelled'")
                .all(d.id);
              for (const b of bks) {
                waAutoDb(db, b.name, `Hi ${b.name.split(' ')[0]}, your trip starts tomorrow! Carry photo ID and warm clothes. Coordinator: ${d.coordinator}.`);
                actions.push(`Pre-departure instructions sent to ${b.name}`);
              }
            }
          } else if (r.id === 6) {
            // Completed trips -> feedback request
            const deps = db.prepare('SELECT id, pkg_id, start_date FROM departures').all();
            for (const d of deps) {
              const p = db.prepare('SELECT nights FROM packages WHERE id = ?').get(d.pkg_id);
              const end = addDays(d.start_date, p?.nights || 3);
              if (end < TODAY && end >= addDays(TODAY, -120)) {
                const bks = db
                  .prepare("SELECT c.name FROM bookings b JOIN customers c ON c.id = b.cust_id WHERE b.dep_id = ? AND b.status != 'Cancelled'")
                  .all(d.id);
                if (bks[0]) {
                  waAutoDb(db, bks[0].name, `Hi ${bks[0].name.split(' ')[0]}, welcome back! We would love to hear how your trip went.`);
                  actions.push(`Feedback request queued for ${bks[0].name}`);
                  break;
                }
              }
            }
          }
        }

        if (actions.length) {
          logActivity(db, `Automations ran (${actions.length} action${actions.length > 1 ? 's' : ''})`, 'zap');
          logAudit(db, user.n, `Ran automations (${actions.length} triggered)`, 'Automation');
        }
        return actions;
      });
      json(res, 200, { triggered });
    },
    { perm: 'automation' }
  );

  router.add(
    'PATCH',
    '/api/workspace',
    async (req, res, { user }) => {
      const b = await readBody(req);
      const agency = String(b.agency_name || '').trim();
      const phone = String(b.support_phone || '').trim();
      const gst = String(b.gst_number || '').trim();
      const hasSocial = b.social && typeof b.social === 'object';
      if (!agency) throw new HttpError(400, 'Agency name cannot be empty');
      const settings = withTransaction((db) => {
        const cur = db.prepare('SELECT social_json FROM workspace_settings WHERE id = 1').get();
        let nextSocial = cur?.social_json || '{}';
        if (hasSocial) {
          const clean = {};
          for (const k of ['whatsapp', 'instagram', 'youtube', 'facebook', 'x', 'linkedin']) {
            if (b.social[k] !== undefined) clean[k] = String(b.social[k]).trim();
          }
          nextSocial = JSON.stringify(clean);
        }
        db.prepare(
          `UPDATE workspace_settings
           SET agency_name = ?,
               support_phone = COALESCE(NULLIF(?, ''), support_phone),
               gst_number = COALESCE(NULLIF(?, ''), gst_number),
               social_json = ?,
               updated_at = datetime('now')
           WHERE id = 1`
        ).run(agency, phone, gst, nextSocial);
        logAudit(db, user.n, 'Updated agency settings', agency);
        return hydrateSettings(db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get());
      });
      json(res, 200, { settings });
    },
    { perm: 'workspace' }
  );

  router.add(
    'PATCH',
    '/api/workspace/season',
    async (req, res, { user }) => {
      const b = await readBody(req);
      const VALID = ['none', 'winter', 'christmas', 'newyear', 'summer', 'monsoon', 'festive'];
      const theme = VALID.includes(String(b.theme || '').toLowerCase()) ? String(b.theme).toLowerCase() : 'none';
      const settings = withTransaction((db) => {
        const cur = hydrateSettings(db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get());
        const nextSeason = {
          theme,
          effects: b.effects !== undefined ? !!b.effects : (cur?.season?.effects ?? true),
          applyCrm: b.applyCrm !== undefined ? !!b.applyCrm : (cur?.season?.applyCrm ?? true),
          applySite: b.applySite !== undefined ? !!b.applySite : (cur?.season?.applySite ?? true),
        };
        db.prepare("UPDATE workspace_settings SET season_json = ?, updated_at = datetime('now') WHERE id = 1").run(
          JSON.stringify(nextSeason)
        );
        logAudit(db, user.n, `Set optional seasonal theme to ${theme}`, 'Theme');
        logActivity(db, theme === 'none' ? `${user.n} turned off seasonal theme` : `${user.n} activated ${theme} theme`, 'sparkles');
        return hydrateSettings(db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get());
      });
      json(res, 200, { settings });
    },
    { perm: ['workspace', 'marketing'] }
  );

  router.add(
    'POST',
    '/api/settings/team',
    async (req, res, { user }) => {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const email = String(b.email || '').trim().toLowerCase();
      const role = String(b.role || 'Sales executive');
      const branch = String(b.branch || 'Visakhapatnam');
      const password = String(b.password || 'demo123');
      if (!name || !/^\S+@\S+\.\S+$/.test(email)) {
        throw new HttpError(400, 'Valid name and email are required.');
      }
      const preset = ROLE_PRESETS[role] || ROLE_PRESETS['Sales executive'];
      const member = withTransaction((db) => {
        const dup = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email);
        if (dup) throw new HttpError(409, 'A team member with this email already exists.');
        const info = db
          .prepare(
            `INSERT INTO users (name, role, icon, email, password_hash, branch, access_json, description, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Active')`
          )
          .run(name, role, preset.icon, email, hashPassword(password), branch, JSON.stringify(preset.acc), preset.desc);
        logAudit(db, user.n, `Added team member ${name} (${role})`, email);
        return {
          id: Number(info.lastInsertRowid),
          n: name,
          role,
          i: preset.icon,
          e: email,
          branch,
          acc: preset.acc,
          d: preset.desc,
          status: 'Active',
        };
      });
      json(res, 201, { member });
    },
    { perm: 'workspace' }
  );

  router.add(
    'PATCH',
    '/api/settings/team/:id',
    async (req, res, { params, user }) => {
      const b = await readBody(req);
      const id = Number(params.id);
      const updated = withTransaction((db) => {
        const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
        if (!existing) throw new HttpError(404, 'Team member not found');
        const role = b.role ? String(b.role) : existing.role;
        const branch = b.branch ? String(b.branch) : existing.branch;
        const status = b.status ? String(b.status) : existing.status;
        const preset = ROLE_PRESETS[role] || { icon: existing.icon, acc: JSON.parse(existing.access_json), desc: existing.description };
        db.prepare('UPDATE users SET role = ?, icon = ?, branch = ?, access_json = ?, description = ?, status = ? WHERE id = ?').run(
          role, preset.icon, branch, JSON.stringify(preset.acc), preset.desc, status, id
        );
        logAudit(db, user.n, `Updated ${existing.name} (${role}, ${status})`, existing.email);
        return {
          id,
          n: existing.name,
          role,
          i: preset.icon,
          e: existing.email,
          branch,
          acc: preset.acc,
          d: preset.desc,
          status,
        };
      });
      json(res, 200, { member: updated });
    },
    { perm: 'workspace' }
  );

  router.add(
    'POST',
    '/api/settings/branches',
    async (req, res, { user }) => {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const location = String(b.location || '').trim();
      if (!name || !location) throw new HttpError(400, 'Branch name and location are required.');
      const branch = withTransaction((db) => {
        const info = db.prepare('INSERT INTO branches (name, location, member_count) VALUES (?, ?, 0)').run(name, location);
        logAudit(db, user.n, `Added branch ${name}`, location);
        return { id: Number(info.lastInsertRowid), name, location, member_count: 0 };
      });
      json(res, 201, { branch });
    },
    { perm: 'workspace' }
  );

  router.add(
    'DELETE',
    '/api/settings/team/:id',
    async (_req, res, { params, user }) => {
      const targetId = Number(params.id);
      if (targetId === Number(user.id)) {
        throw new HttpError(400, 'You cannot remove your own active account.');
      }
      withTransaction((db) => {
        const existing = db.prepare('SELECT id, name, branch FROM users WHERE id = ?').get(targetId);
        if (!existing) throw new HttpError(404, 'Team member not found');
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
        db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
        db.prepare('UPDATE branches SET member_count = MAX(0, member_count - 1) WHERE name = ?').run(existing.branch);
        logAudit(db, user.n, `Removed team member ${existing.name}`, existing.branch);
      });
      json(res, 200, { ok: true });
    },
    { perm: 'workspace' }
  );

  router.add(
    'PATCH',
    '/api/settings/branches/:id',
    async (req, res, { params, user }) => {
      const b = await readBody(req);
      const branch = withTransaction((db) => {
        const existing = db.prepare('SELECT * FROM branches WHERE id = ?').get(Number(params.id));
        if (!existing) throw new HttpError(404, 'Branch not found');
        const name = b.name !== undefined ? String(b.name || '').trim() : existing.name;
        const location = b.location !== undefined ? String(b.location || '').trim() : existing.location;
        if (!name || !location) throw new HttpError(400, 'Branch name and location are required.');
        db.prepare('UPDATE branches SET name = ?, location = ? WHERE id = ?').run(name, location, existing.id);
        if (name !== existing.name) {
          db.prepare('UPDATE users SET branch = ? WHERE branch = ?').run(name, existing.name);
        }
        logAudit(db, user.n, `Updated branch ${name}`, location);
        return { id: existing.id, name, location, member_count: existing.member_count };
      });
      json(res, 200, { branch });
    },
    { perm: 'workspace' }
  );

  router.add(
    'DELETE',
    '/api/settings/branches/:id',
    async (_req, res, { params, user }) => {
      withTransaction((db) => {
        const existing = db.prepare('SELECT * FROM branches WHERE id = ?').get(Number(params.id));
        if (!existing) throw new HttpError(404, 'Branch not found');
        const assigned = db.prepare('SELECT COUNT(*) AS n FROM users WHERE branch = ?').get(existing.name).n;
        if (assigned > 0) {
          throw new HttpError(409, 'Branch has team members assigned. Reassign or remove them first.');
        }
        db.prepare('DELETE FROM branches WHERE id = ?').run(existing.id);
        logAudit(db, user.n, `Deleted branch ${existing.name}`, existing.location);
      });
      json(res, 200, { ok: true });
    },
    { perm: 'workspace' }
  );
}
