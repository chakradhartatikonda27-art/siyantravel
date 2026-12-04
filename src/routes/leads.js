import { withTransaction } from '../../db/database.js';
import { addDays, fd, HttpError, json, logActivity, nextTableId, readBody, TODAY } from '../helpers.js';

export function registerLeadRoutes(router) {
  router.add(
    'POST',
    '/api/leads',
    async (req, res) => {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const phone = String(b.phone || '').trim();
      if (!name || phone.replace(/\D/g, '').length < 10) {
        throw new HttpError(400, 'Valid name and 10-digit phone number are required.');
      }
      const lead = withTransaction((db) => {
        const pkgId = String(b.pkg || 'P1');
        const p = db.prepare('SELECT price FROM packages WHERE id = ?').get(pkgId);
        if (!p) throw new HttpError(404, 'Package not found');
        const pax = Math.max(1, Number(b.pax) || 2);
        const budget = Number(b.budget) || pax * p.price;
        const date = String(b.date || addDays(TODAY, 30));
        const source = String(b.source || 'WhatsApp');
        const owner = String(b.owner || 'Sravani');
        const note = String(b.note || '').trim() || 'Enquiry received from ' + source;
        const id = nextTableId(db, 'leads', 'id', 'L', 1);

        db.prepare(
          `INSERT INTO leads (id, name, phone, email, pkg_id, travel_date, pax, budget, source, owner, status, follow_up, created_at)
           VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, 'New', '', ?)`
        ).run(id, name, phone, pkgId, date, pax, budget, source, owner, TODAY);
        db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(id, 'Just now', note);
        logActivity(db, 'New lead added: ' + name, 'user-plus');

        return {
          id, name, phone, email: '', pkg: pkgId, date, pax, budget, source, owner,
          status: 'New', follow: '', created: TODAY, notes: [{ d: 'Just now', t: note }],
        };
      });
      json(res, 201, { lead });
    },
    { perm: 'leads' }
  );

  router.add(
    'POST',
    '/api/leads/bulk',
    async (req, res) => {
      const b = await readBody(req);
      const ids = Array.isArray(b.ids) ? b.ids : [];
      if (!ids.length) throw new HttpError(400, 'No leads selected');
      withTransaction((db) => {
        if (b.action === 'assign' && b.owner) {
          const stmt = db.prepare('UPDATE leads SET owner = ? WHERE id = ?');
          for (const id of ids) stmt.run(String(b.owner), String(id));
        } else if (b.action === 'lost') {
          const stmt = db.prepare("UPDATE leads SET status = 'Lost' WHERE id = ?");
          for (const id of ids) stmt.run(String(id));
        } else {
          throw new HttpError(400, 'Invalid bulk action');
        }
      });
      json(res, 200, { ok: true });
    },
    { perm: 'leads' }
  );

  router.add(
    'PATCH',
    '/api/leads/:id',
    async (req, res, { params }) => {
      const b = await readBody(req);
      withTransaction((db) => {
        const existing = db.prepare('SELECT * FROM leads WHERE id = ?').get(params.id);
        if (!existing) throw new HttpError(404, 'Lead not found');
        if (b.status !== undefined && b.status !== existing.status) {
          db.prepare('UPDATE leads SET status = ? WHERE id = ?').run(String(b.status), params.id);
          db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(
            params.id, 'Just now', 'Status changed to ' + b.status
          );
        }
        if (b.owner !== undefined && b.owner !== existing.owner) {
          db.prepare('UPDATE leads SET owner = ? WHERE id = ?').run(String(b.owner), params.id);
        }
      });
      json(res, 200, { ok: true });
    },
    { perm: 'leads' }
  );

  router.add(
    'POST',
    '/api/leads/:id/notes',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const text = String(b.text || '').trim();
      if (!text) throw new HttpError(400, 'Note text is required');
      withTransaction((db) => {
        const existing = db.prepare('SELECT id FROM leads WHERE id = ?').get(params.id);
        if (!existing) throw new HttpError(404, 'Lead not found');
        db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(params.id, 'Just now', text);
      });
      json(res, 201, { note: { d: 'Just now', t: text } });
    },
    { perm: 'leads' }
  );

  router.add(
    'POST',
    '/api/leads/:id/call',
    (_req, res, { params, user }) => {
      const noteText = 'Call logged by ' + user.n;
      const newStatus = withTransaction((db) => {
        const existing = db.prepare('SELECT status FROM leads WHERE id = ?').get(params.id);
        if (!existing) throw new HttpError(404, 'Lead not found');
        db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(params.id, 'Just now', noteText);
        const nextStatus = existing.status === 'New' ? 'Contacted' : existing.status;
        if (nextStatus !== existing.status) {
          db.prepare('UPDATE leads SET status = ? WHERE id = ?').run(nextStatus, params.id);
        }
        return nextStatus;
      });
      json(res, 200, { status: newStatus, note: { d: 'Just now', t: noteText } });
    },
    { perm: 'leads' }
  );

  router.add(
    'POST',
    '/api/leads/:id/follow-up',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const d = String(b.date || '').trim();
      const t = String(b.topic || '').trim();
      if (!d) throw new HttpError(400, 'Follow-up date is required');
      const noteText = 'Follow-up scheduled for ' + fd(d) + (t ? ': ' + t : '');
      withTransaction((db) => {
        const existing = db.prepare('SELECT id FROM leads WHERE id = ?').get(params.id);
        if (!existing) throw new HttpError(404, 'Lead not found');
        db.prepare('UPDATE leads SET follow_up = ? WHERE id = ?').run(d, params.id);
        db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(params.id, 'Just now', noteText);
      });
      json(res, 200, { follow: d, note: { d: 'Just now', t: noteText } });
    },
    { perm: 'leads' }
  );
}
