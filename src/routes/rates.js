import { withTransaction, getDb } from '../../db/database.js';
import { HttpError, json, logAudit, nextTableId, readBody } from '../helpers.js';

export function registerRateCardRoutes(router) {
  router.add(
    'GET',
    '/api/rate-cards',
    (_req, res) => {
      const db = getDb();
      const rates = db.prepare('SELECT * FROM rate_cards ORDER BY kind ASC, city ASC, name ASC').all();
      json(res, 200, { rates });
    },
    { auth: true }
  );

  router.add(
    'POST',
    '/api/rate-cards',
    async (req, res, { user }) => {
      const b = await readBody(req);
      const kind = String(b.kind || 'hotel') === 'vehicle' ? 'vehicle' : 'hotel';
      const vendor_id = b.vendor_id ? String(b.vendor_id).trim() : null;
      const name = String(b.name || '').trim();
      const city = String(b.city || '').trim();
      const category = String(b.category || (kind === 'vehicle' ? 'SUV' : '3 Star')).trim();
      const room_type = String(b.room_type || '').trim();
      const meal_plan = String(b.meal_plan || 'CP').trim();
      const tariff = Math.max(0, Number(b.tariff || 0));
      const unit = String(b.unit || (kind === 'vehicle' ? 'per trip' : 'per night')).trim();
      const notes = String(b.notes || '').trim();
      if (!name) throw new HttpError(400, 'Hotel or vehicle name is required.');

      const rate = withTransaction((db) => {
        if (vendor_id && !db.prepare('SELECT 1 FROM vendors WHERE id = ?').get(vendor_id)) {
          throw new HttpError(404, 'Linked vendor not found.');
        }
        const id = nextTableId(db, 'rate_cards', 'id', 'RC', 1);
        db.prepare(
          `INSERT INTO rate_cards (id, vendor_id, kind, name, city, category, room_type, meal_plan, tariff, unit, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, vendor_id, kind, name, city, category, room_type, meal_plan, tariff, unit, notes);
        logAudit(db, user.n, `Added ${kind} rate card ${name}`, city || unit);
        return { id, vendor_id, kind, name, city, category, room_type, meal_plan, tariff, unit, notes };
      });
      json(res, 201, { rate });
    },
    { perm: ['vendors', 'quotations', 'packages'] }
  );

  router.add(
    'PATCH',
    '/api/rate-cards/:id',
    async (req, res, { params, user }) => {
      const b = await readBody(req);
      const rate = withTransaction((db) => {
        const cur = db.prepare('SELECT * FROM rate_cards WHERE id = ?').get(params.id);
        if (!cur) throw new HttpError(404, 'Rate card not found');
        const vendor_id = b.vendor_id !== undefined ? (b.vendor_id ? String(b.vendor_id).trim() : null) : cur.vendor_id;
        const kind = b.kind !== undefined ? (String(b.kind) === 'vehicle' ? 'vehicle' : 'hotel') : cur.kind;
        const name = b.name !== undefined ? String(b.name || '').trim() : cur.name;
        const city = b.city !== undefined ? String(b.city || '').trim() : cur.city;
        const category = b.category !== undefined ? String(b.category || '').trim() : cur.category;
        const room_type = b.room_type !== undefined ? String(b.room_type || '').trim() : cur.room_type;
        const meal_plan = b.meal_plan !== undefined ? String(b.meal_plan || '').trim() : cur.meal_plan;
        const tariff = b.tariff !== undefined ? Math.max(0, Number(b.tariff || 0)) : cur.tariff;
        const unit = b.unit !== undefined ? String(b.unit || '').trim() : cur.unit;
        const notes = b.notes !== undefined ? String(b.notes || '').trim() : cur.notes;
        if (!name) throw new HttpError(400, 'Name cannot be empty.');
        if (vendor_id && !db.prepare('SELECT 1 FROM vendors WHERE id = ?').get(vendor_id)) {
          throw new HttpError(404, 'Linked vendor not found.');
        }
        db.prepare(
          `UPDATE rate_cards SET vendor_id=?, kind=?, name=?, city=?, category=?, room_type=?, meal_plan=?, tariff=?, unit=?, notes=? WHERE id=?`
        ).run(vendor_id, kind, name, city, category, room_type, meal_plan, tariff, unit, notes, params.id);
        logAudit(db, user.n, `Updated rate card ${name}`, params.id);
        return { id: params.id, vendor_id, kind, name, city, category, room_type, meal_plan, tariff, unit, notes };
      });
      json(res, 200, { rate });
    },
    { perm: ['vendors', 'quotations', 'packages'] }
  );

  router.add(
    'DELETE',
    '/api/rate-cards/:id',
    (_req, res, { params, user }) => {
      withTransaction((db) => {
        const cur = db.prepare('SELECT id, name FROM rate_cards WHERE id = ?').get(params.id);
        if (!cur) throw new HttpError(404, 'Rate card not found');
        db.prepare('DELETE FROM rate_cards WHERE id = ?').run(params.id);
        logAudit(db, user.n, `Deleted rate card ${cur.name}`, params.id);
      });
      json(res, 200, { ok: true });
    },
    { perm: ['vendors', 'quotations', 'packages'] }
  );
}
