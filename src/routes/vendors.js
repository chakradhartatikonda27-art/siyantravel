import { withTransaction } from '../../db/database.js';
import { HttpError, inr, json, logActivity, nextTableId, readBody, TODAY } from '../helpers.js';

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
}
