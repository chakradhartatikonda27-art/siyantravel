import { withTransaction } from '../../db/database.js';
import { HttpError, inr, json, logActivity, logAudit, nextTableId, readBody, TODAY } from '../helpers.js';

export function registerVendorRoutes(router) {
  router.add(
    'POST',
    '/api/expenses',
    async (req, res) => {
      const b = await readBody(req);
      const vendor = String(b.vendor || '').trim();
      const dep = String(b.dep || '').trim();
      const billed = Number(b.billed || 0);
      const paid = Math.min(Math.max(0, Number(b.paid || 0)), billed);
      if (!vendor || !dep || !(billed > 0)) {
        throw new HttpError(400, 'Vendor, trip, and bill amount are required.');
      }
      const expense = withTransaction((db) => {
        const v = db.prepare('SELECT id, name FROM vendors WHERE id = ?').get(vendor);
        const d = db.prepare('SELECT id FROM departures WHERE id = ?').get(dep);
        if (!v || !d) throw new HttpError(404, 'Vendor or trip not found');
        const id = nextTableId(db, 'vendor_expenses', 'id', 'E', 1);
        db.prepare(
          'INSERT INTO vendor_expenses (id, exp_date, vendor_id, dep_id, billed, paid) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(id, TODAY, vendor, dep, billed, paid);
        logActivity(db, `Expense of ${inr(billed)} added for ${v.name}`, 'receipt');
        return { id, d: TODAY, vendor, dep, billed, paid };
      });
      json(res, 201, { expense });
    },
    { perm: ['vendors', 'finance'] }
  );

  router.add(
    'POST',
    '/api/vendors/:id/pay',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const amount = Number(b.a || b.amount || 0);
      const expenses = withTransaction((db) => {
        const v = db.prepare('SELECT id, name FROM vendors WHERE id = ?').get(params.id);
        if (!v) throw new HttpError(404, 'Vendor not found');
        const rows = db
          .prepare('SELECT * FROM vendor_expenses WHERE vendor_id = ? ORDER BY rowid ASC')
          .all(params.id);
        const outstanding = rows.reduce((s, r) => s + (r.billed - r.paid), 0);
        if (!(amount > 0) || amount > outstanding) {
          throw new HttpError(400, `Enter an amount between ₹1 and ${inr(outstanding)}`);
        }
        let rem = amount;
        const upd = db.prepare('UPDATE vendor_expenses SET paid = ? WHERE id = ?');
        for (const r of rows) {
          const p = Math.min(rem, r.billed - r.paid);
          if (p > 0) {
            r.paid += p;
            upd.run(r.paid, r.id);
            rem -= p;
          }
        }
        logActivity(db, `Paid ${inr(amount)} to ${v.name}`, 'banknote');
        return rows.map((r) => ({ id: r.id, d: r.exp_date, vendor: r.vendor_id, dep: r.dep_id, billed: r.billed, paid: r.paid }));
      });
      json(res, 200, { expenses });
    },
    { perm: ['vendors', 'finance'] }
  );

  router.add(
    'POST',
    '/api/vendors',
    async (req, res, { user }) => {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const type = String(b.type || 'Hotel').trim();
      const city = String(b.city || '').trim();
      const phone = String(b.phone || '').trim();
      if (!name || !city || !phone) throw new HttpError(400, 'Vendor name, city, and phone are required.');
      const vendor = withTransaction((db) => {
        const id = nextTableId(db, 'vendors', 'id', 'V', 1);
        db.prepare('INSERT INTO vendors (id, name, type, city, phone) VALUES (?, ?, ?, ?, ?)')
          .run(id, name, type, city, phone);
        logAudit(db, user.n, `Added vendor ${id}`, name);
        logActivity(db, `Added vendor ${name}`, 'building-2');
        return { id, name, type, city, phone };
      });
      json(res, 201, { vendor });
    },
    { perm: ['vendors', 'finance'] }
  );

  router.add(
    'PATCH',
    '/api/vendors/:id',
    async (req, res, { params, user }) => {
      const b = await readBody(req);
      const vendor = withTransaction((db) => {
        const row = db.prepare('SELECT * FROM vendors WHERE id = ?').get(params.id);
        if (!row) throw new HttpError(404, 'Vendor not found');
        const name = b.name !== undefined ? String(b.name || '').trim() : row.name;
        const type = b.type !== undefined ? String(b.type || '').trim() : row.type;
        const city = b.city !== undefined ? String(b.city || '').trim() : row.city;
        const phone = b.phone !== undefined ? String(b.phone || '').trim() : row.phone;
        if (!name || !city || !phone) throw new HttpError(400, 'Vendor name, city, and phone are required.');
        db.prepare('UPDATE vendors SET name = ?, type = ?, city = ?, phone = ? WHERE id = ?')
          .run(name, type || row.type, city, phone, params.id);
        logAudit(db, user.n, `Updated vendor ${params.id}`, name);
        return { id: params.id, name, type: type || row.type, city, phone };
      });
      json(res, 200, { vendor });
    },
    { perm: ['vendors', 'finance'] }
  );

  router.add(
    'DELETE',
    '/api/vendors/:id',
    async (_req, res, { params, user }) => {
      withTransaction((db) => {
        const row = db.prepare('SELECT id, name FROM vendors WHERE id = ?').get(params.id);
        if (!row) throw new HttpError(404, 'Vendor not found');
        const expCount = db.prepare('SELECT COUNT(*) AS n FROM vendor_expenses WHERE vendor_id = ?').get(params.id).n;
        if (expCount > 0) {
          throw new HttpError(409, 'Vendor has recorded expenses. Delete or settle those expenses first.');
        }
        db.prepare('DELETE FROM vendors WHERE id = ?').run(params.id);
        logAudit(db, user.n, `Deleted vendor ${params.id}`, row.name);
        logActivity(db, `Deleted vendor ${row.name}`, 'trash');
      });
      json(res, 200, { ok: true });
    },
    { perm: ['vendors', 'finance'] }
  );

  router.add(
    'PATCH',
    '/api/expenses/:id',
    async (req, res, { params, user }) => {
      const b = await readBody(req);
      const expense = withTransaction((db) => {
        const row = db.prepare('SELECT * FROM vendor_expenses WHERE id = ?').get(params.id);
        if (!row) throw new HttpError(404, 'Expense not found');
        const billed = b.billed !== undefined ? Number(b.billed || 0) : row.billed;
        const paid = b.paid !== undefined ? Math.min(Math.max(0, Number(b.paid || 0)), billed) : Math.min(row.paid, billed);
        const date = b.d !== undefined ? String(b.d || '').trim() : row.exp_date;
        if (!(billed > 0)) throw new HttpError(400, 'Billed amount must be greater than zero.');
        db.prepare('UPDATE vendor_expenses SET exp_date = ?, billed = ?, paid = ? WHERE id = ?')
          .run(date || row.exp_date, billed, paid, params.id);
        logAudit(db, user.n, `Updated expense ${params.id}`, `${inr(billed)} billed / ${inr(paid)} paid`);
        return { id: params.id, d: date || row.exp_date, vendor: row.vendor_id, dep: row.dep_id, billed, paid };
      });
      json(res, 200, { expense });
    },
    { perm: ['vendors', 'finance'] }
  );

  router.add(
    'DELETE',
    '/api/expenses/:id',
    async (_req, res, { params, user }) => {
      withTransaction((db) => {
        const row = db.prepare('SELECT id, vendor_id FROM vendor_expenses WHERE id = ?').get(params.id);
        if (!row) throw new HttpError(404, 'Expense not found');
        db.prepare('DELETE FROM vendor_expenses WHERE id = ?').run(params.id);
        logAudit(db, user.n, `Deleted expense ${params.id}`, row.vendor_id);
        logActivity(db, `Deleted vendor expense ${params.id}`, 'trash');
      });
      json(res, 200, { ok: true });
    },
    { perm: ['vendors', 'finance'] }
  );
}
