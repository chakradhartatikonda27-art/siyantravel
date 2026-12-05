import { withTransaction } from '../../db/database.js';
import { addDays, HttpError, json, logActivity, logAudit, nextTableId, readBody, TODAY } from '../helpers.js';

const ADD = [
  { k: 'ins', n: 'Travel insurance', p: 450, pp: 1 },
  { k: 'up', n: 'Deluxe room upgrade', p: 1800, pp: 1 },
  { k: 'cab', n: 'Airport or station pickup', p: 2500 },
  { k: 'din', n: 'Candlelight dinner', p: 3000 },
];

function computeQuoteTotal(pkgPrice, pax, addObj, disc, gst) {
  const base = pkgPrice * pax;
  const adTotal = ADD.filter((a) => addObj?.[a.k]).reduce((s, a) => s + a.p * (a.pp ? pax : 1), 0);
  const sub = base + adTotal;
  const d = Math.min(Number(disc) || 0, sub);
  const tax = ((sub - d) * (Number(gst) || 0)) / 100;
  return Math.round(sub - d + tax);
}

export function registerQuotationRoutes(router) {
  const upsertHandler = async (req, res, { params }) => {
    const b = await readBody(req);
    const name = String(b.name || '').trim();
    const pax = Number(b.pax || 0);
    if (!name) throw new HttpError(400, 'Add the customer name first');
    if (pax < 1) throw new HttpError(400, 'Travellers must be at least 1');

    const quote = withTransaction((db) => {
      const pkgId = String(b.pkg || 'P1');
      const p = db.prepare('SELECT id, price FROM packages WHERE id = ?').get(pkgId);
      if (!p) throw new HttpError(404, 'Package not found');
      const addObj = b.add && typeof b.add === 'object' ? b.add : {};
      const disc = Math.max(0, Number(b.disc) || 0);
      const gst = Number.isFinite(Number(b.gst)) ? Math.max(0, Number(b.gst)) : 5;
      const terms = String(b.terms || '30% advance to confirm, balance 7 days before travel.');
      const date = String(b.date || addDays(TODAY, 21));
      const phone = String(b.phone || '').trim();
      const status = String(b.status || 'Draft');
      const version = Math.max(1, Number(b.v) || 1);
      const total = computeQuoteTotal(p.price, pax, addObj, disc, gst);
      const leadId = b.lead || null;

      let id = params?.id;
      if (id) {
        const existing = db.prepare('SELECT id FROM quotations WHERE id = ?').get(id);
        if (!existing) throw new HttpError(404, 'Quotation not found');
        db.prepare(
          `UPDATE quotations SET name=?, phone=?, pkg_id=?, pax=?, travel_date=?, add_json=?, disc=?, gst=?, terms=?, total=?, status=?, version=?, created_at=?, lead_id=? WHERE id=?`
        ).run(name, phone, pkgId, pax, date, JSON.stringify(addObj), disc, gst, terms, total, status, version, TODAY, leadId, id);
      } else {
        id = nextTableId(db, 'quotations', 'id', 'Q-', 2050);
        db.prepare(
          `INSERT INTO quotations (id, name, phone, pkg_id, pax, travel_date, add_json, disc, gst, terms, total, status, version, created_at, done, lead_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
        ).run(id, name, phone, pkgId, pax, date, JSON.stringify(addObj), disc, gst, terms, total, status, version, TODAY, leadId);
      }

      if (status === 'Sent') {
        if (leadId) {
          const lead = db.prepare('SELECT id FROM leads WHERE id = ?').get(leadId);
          if (lead) {
            db.prepare("UPDATE leads SET status = 'Quotation Sent' WHERE id = ?").run(leadId);
            db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(
              leadId, 'Just now', 'Quotation ' + id + ' shared'
            );
          }
        }
        logActivity(db, `Quotation ${id} shared with ${name}`, 'send');
      }

      return {
        id, name, phone, pkg: pkgId, pax, date, add: addObj, disc, gst, terms, total,
        status, v: version, d: TODAY, done: false, lead: leadId,
      };
    });

    json(res, params?.id ? 200 : 201, { quote });
  };

  router.add('POST', '/api/quotations', upsertHandler, { perm: 'quotations' });
  router.add('PUT', '/api/quotations/:id', upsertHandler, { perm: 'quotations' });

  router.add(
    'POST',
    '/api/quotations/:id/version',
    (_req, res, { params }) => {
      const version = withTransaction((db) => {
        const q = db.prepare('SELECT version FROM quotations WHERE id = ?').get(params.id);
        if (!q) throw new HttpError(404, 'Quotation not found');
        const nextV = q.version + 1;
        db.prepare("UPDATE quotations SET version = ?, status = 'Draft' WHERE id = ?").run(nextV, params.id);
        return nextV;
      });
      json(res, 200, { v: version, status: 'Draft' });
    },
    { perm: 'quotations' }
  );

  router.add(
    'POST',
    '/api/quotations/:id/convert',
    (_req, res, { params }) => {
      const out = withTransaction((db) => {
        const q = db.prepare('SELECT * FROM quotations WHERE id = ?').get(params.id);
        if (!q) throw new HttpError(404, 'Quotation not found');

        let cust = db.prepare('SELECT * FROM customers WHERE name = ? LIMIT 1').get(q.name);
        let newCustomer = null;
        if (!cust) {
          const cid = nextTableId(db, 'customers', 'id', 'C', 1);
          db.prepare('INSERT INTO customers (id, name, phone, email, city, prefs) VALUES (?, ?, ?, ?, ?, ?)').run(
            cid, q.name, q.phone || '', '', '', ''
          );
          db.prepare('INSERT INTO customer_travellers (customer_id, name, relation, verified) VALUES (?, ?, ?, 0)').run(
            cid, q.name, 'Self'
          );
          db.prepare('INSERT INTO customer_docs (customer_id, doc_name, received) VALUES (?, ?, 0)').run(cid, 'Aadhaar card');
          cust = { id: cid };
          newCustomer = {
            id: cid, name: q.name, phone: q.phone || '', email: '', city: '', prefs: '',
            travellers: [{ n: q.name, rel: 'Self', ok: false }],
            docs: [{ n: 'Aadhaar card', ok: false }],
            notes: [],
          };
        }

        // Find matching upcoming departure with enough seats
        const deps = db
          .prepare('SELECT * FROM departures WHERE pkg_id = ? AND start_date > ? ORDER BY start_date ASC')
          .all(q.pkg_id, TODAY);
        let matchedDepId = null;
        for (const d of deps) {
          const bookedSeats = db
            .prepare("SELECT COALESCE(SUM(pax), 0) AS s FROM bookings WHERE dep_id = ? AND status != 'Cancelled'")
            .get(d.id).s;
          if (bookedSeats + q.pax <= d.capacity) {
            matchedDepId = d.id;
            break;
          }
        }

        const bid = nextTableId(db, 'bookings', 'id', 'BK-', 1031);
        db.prepare(
          `INSERT INTO bookings (id, cust_id, pkg_id, dep_id, travel_date, pax, total, booked_at, status, refund)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Confirmed', 0)`
        ).run(bid, cust.id, q.pkg_id, matchedDepId, q.travel_date, q.pax, q.total, TODAY);

        db.prepare("UPDATE quotations SET status = 'Accepted', done = 1 WHERE id = ?").run(q.id);
        db.prepare("UPDATE leads SET status = 'Converted' WHERE name = ?").run(q.name);
        logActivity(db, `Booking ${bid} created for ${q.name}`, 'ticket');

        return {
          booking: {
            id: bid, cust: cust.id, pkg: q.pkg_id, dep: matchedDepId,
            date: q.travel_date, pax: q.pax, total: q.total, booked: TODAY, status: 'Confirmed', refund: 0, pays: [],
          },
          newCustomer,
        };
      });

      json(res, 201, out);
    },
    { perm: 'quotations' }
  );

  router.add(
    'DELETE',
    '/api/quotations/:id',
    async (_req, res, { params, user }) => {
      withTransaction((db) => {
        const existing = db.prepare('SELECT id, name FROM quotations WHERE id = ?').get(params.id);
        if (!existing) throw new HttpError(404, 'Quotation not found');
        db.prepare('DELETE FROM quotations WHERE id = ?').run(params.id);
        logAudit(db, user.n, `Deleted quotation ${params.id}`, existing.name);
        logActivity(db, `Deleted quotation ${params.id} (${existing.name})`, 'trash');
      });
      json(res, 200, { ok: true });
    },
    { perm: 'quotations' }
  );
}
