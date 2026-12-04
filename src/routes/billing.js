import { withTransaction } from '../../db/database.js';
import { HttpError, inr, json, logActivity, nextTableId, readBody, TODAY } from '../helpers.js';

export function registerBillingRoutes(router) {
  router.add(
    'POST',
    '/api/billing/charge',
    async (req, res) => {
      const b = await readBody(req);
      const cart = Array.isArray(b.cart) ? b.cart : [];
      if (!cart.length) throw new HttpError(400, 'Add at least one item to the bill');

      const ph = String(b.phone || '').trim();
      const em = String(b.email || '').trim();
      const nm = String(b.name || '').trim();
      if (ph && ph.replace(/\D/g, '').length < 10) throw new HttpError(400, 'Enter a 10-digit contact number');
      if (em && !/^\S+@\S+\.\S+$/.test(em)) throw new HttpError(400, 'That email does not look right');
      if ((ph || em) && !nm) throw new HttpError(400, 'Add the customer name too');

      const out = withTransaction((db) => {
        const items = cart.map((c) => ({
          n: String(c.n || ''),
          p: Math.max(0, Number(c.p || 0)),
          qty: Math.max(1, Number(c.qty || 1)),
        }));
        const sub = items.reduce((s, c) => s + c.p * c.qty, 0);
        let disc = Math.max(0, Number(b.disc || 0));
        let usedCoupon = null;
        if (b.coupon) {
          const cp = db.prepare('SELECT * FROM coupons WHERE code = ? AND active = 1').get(String(b.coupon));
          if (cp) {
            disc = cp.is_pct ? Math.round((sub * cp.val) / 100) : cp.val;
            db.prepare('UPDATE coupons SET used_count = used_count + 1 WHERE code = ?').run(cp.code);
            usedCoupon = cp.code;
          }
        }
        disc = Math.min(disc, sub);
        const gst = Math.max(0, Number(b.gst ?? 5));
        const tax = Math.round(((sub - disc) * gst) / 100);
        const total = sub - disc + tax;
        const paid = b.recv == null ? total : Math.min(Math.max(0, Number(b.recv)), total);
        const mode = String(b.mode || 'UPI');
        const custName = nm || 'Walk-in customer';

        let newCustomer = null;
        if (nm && ph) {
          const digits = ph.replace(/\D/g, '');
          const existing = db.prepare('SELECT id, phone FROM customers').all().find((c) => c.phone.replace(/\D/g, '') === digits);
          if (!existing) {
            const cid = nextTableId(db, 'customers', 'id', 'C', 1);
            db.prepare('INSERT INTO customers (id, name, phone, email, city, prefs) VALUES (?, ?, ?, ?, ?, ?)').run(
              cid, nm, ph, em, '', ''
            );
            db.prepare('INSERT INTO customer_travellers (customer_id, name, relation, verified) VALUES (?, ?, ?, 0)').run(
              cid, nm, 'Self'
            );
            db.prepare('INSERT INTO customer_docs (customer_id, doc_name, received) VALUES (?, ?, 0)').run(cid, 'Aadhaar card');
            newCustomer = {
              id: cid, name: nm, phone: ph, email: em, city: '', prefs: '',
              travellers: [{ n: nm, rel: 'Self', ok: false }],
              docs: [{ n: 'Aadhaar card', ok: false }],
              notes: [],
            };
          }
        }

        const invId = nextTableId(db, 'invoices', 'id', 'INV-', 1001);
        db.prepare(
          `INSERT INTO invoices (id, inv_date, cust_name, phone, email, items_json, sub, disc, gst, tax, total, paid, mode)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(invId, TODAY, custName, ph, em, JSON.stringify(items), sub, disc, gst, tax, total, paid, mode);

        logActivity(db, `Bill ${invId} charged: ${inr(paid)} by ${mode}`, 'scan-barcode');

        return {
          invoice: { id: invId, d: TODAY, cust: custName, phone: ph, email: em, items, sub, disc, gst, tax, total, paid, mode },
          newCustomer,
          usedCoupon,
        };
      });

      json(res, 201, out);
    },
    { perm: 'billing' }
  );

  router.add(
    'POST',
    '/api/services',
    async (req, res) => {
      const b = await readBody(req);
      const n = String(b.n || '').trim();
      const p = Number(b.p || 0);
      const u = String(b.u || 'per person');
      const i = String(b.i || 'package');
      if (!n || !(p > 0)) throw new HttpError(400, 'Service name and positive price are required');
      const svc = withTransaction((db) => {
        const id = nextTableId(db, 'services', 'id', 'S', 1);
        db.prepare('INSERT INTO services (id, name, price, icon, unit) VALUES (?, ?, ?, ?, ?)').run(id, n, p, i, u);
        return { id, n, p, i, u };
      });
      json(res, 201, { service: svc });
    },
    { perm: 'billing' }
  );

  router.add(
    'PATCH',
    '/api/services/:id',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const n = String(b.n || '').trim();
      const p = Number(b.p || 0);
      const u = String(b.u || 'per person');
      const i = String(b.i || 'package');
      if (!n || !(p > 0)) throw new HttpError(400, 'Service name and positive price are required');
      withTransaction((db) => {
        const info = db
          .prepare('UPDATE services SET name = ?, price = ?, icon = ?, unit = ? WHERE id = ?')
          .run(n, p, i, u, params.id);
        if (info.changes === 0) throw new HttpError(404, 'Service not found');
      });
      json(res, 200, { service: { id: params.id, n, p, i, u } });
    },
    { perm: 'billing' }
  );

  router.add(
    'DELETE',
    '/api/services/:id',
    (_req, res, { params }) => {
      withTransaction((db) => {
        const info = db.prepare('DELETE FROM services WHERE id = ?').run(params.id);
        if (info.changes === 0) throw new HttpError(404, 'Service not found');
      });
      json(res, 200, { ok: true });
    },
    { perm: 'billing' }
  );
}
