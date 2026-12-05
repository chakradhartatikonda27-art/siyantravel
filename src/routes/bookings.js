import { withTransaction } from '../../db/database.js';
import { addDays, HttpError, inr, json, logActivity, logAudit, nextTableId, readBody, TODAY } from '../helpers.js';

function insertPayment(db, bookingId, amount, mode) {
  const receiptNo = nextTableId(db, 'booking_payments', 'receipt_no', 'RC-', 1001);
  db.prepare(
    'INSERT INTO booking_payments (receipt_no, booking_id, pay_date, amount, mode) VALUES (?, ?, ?, ?, ?)'
  ).run(receiptNo, bookingId, TODAY, amount, mode);
  logActivity(db, `Payment of ${inr(amount)} received for ${bookingId}`, 'indian-rupee');
  return { d: TODAY, a: amount, m: mode, r: receiptNo };
}

export function registerBookingRoutes(router) {
  router.add(
    'POST',
    '/api/bookings',
    async (req, res) => {
      const b = await readBody(req);
      const custId = String(b.cust || '').trim();
      const pkgId = String(b.pkg || '').trim();
      const depId = b.dep ? String(b.dep).trim() : null;
      const date = String(b.date || addDays(TODAY, 21));
      const pax = Number(b.pax || 0);
      const adv = Number(b.adv || 0);
      if (!custId || !pkgId || !(pax > 0)) {
        throw new HttpError(400, 'Customer, package, and travellers are required.');
      }

      const booking = withTransaction((db) => {
        const c = db.prepare('SELECT id, name FROM customers WHERE id = ?').get(custId);
        const p = db.prepare('SELECT id, price FROM packages WHERE id = ?').get(pkgId);
        if (!c || !p) throw new HttpError(404, 'Customer or package not found');
        if (depId && !db.prepare('SELECT 1 FROM departures WHERE id = ?').get(depId)) {
          throw new HttpError(404, 'Selected departure not found');
        }
        const id = nextTableId(db, 'bookings', 'id', 'BK-', 1031);
        const total = p.price * pax;
        db.prepare(
          `INSERT INTO bookings (id, cust_id, pkg_id, dep_id, travel_date, pax, total, booked_at, status, refund)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Confirmed', 0)`
        ).run(id, custId, pkgId, depId, date, pax, total, TODAY);

        const pays = [];
        if (adv > 0) {
          pays.push(insertPayment(db, id, Math.min(adv, total), 'UPI'));
        }
        logActivity(db, `Booking ${id} created for ${c.name}`, 'ticket');
        return {
          id, cust: custId, pkg: pkgId, dep: depId, date, pax, total, booked: TODAY,
          status: 'Confirmed', refund: 0, pays,
        };
      });

      json(res, 201, { booking });
    },
    { perm: 'bookings' }
  );

  router.add(
    'POST',
    '/api/bookings/:id/payments',
    async (req, res, { params }) => {
      const body = await readBody(req);
      const amount = Number(body.a || body.amount || 0);
      const mode = String(body.m || body.mode || 'UPI');
      const payment = withTransaction((db) => {
        const bk = db.prepare('SELECT * FROM bookings WHERE id = ?').get(params.id);
        if (!bk) throw new HttpError(404, 'Booking not found');
        if (bk.status === 'Cancelled') throw new HttpError(400, 'Cannot collect payment on a cancelled booking');
        const paidRow = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM booking_payments WHERE booking_id = ?').get(params.id);
        const due = bk.total - paidRow.s;
        if (!(amount > 0) || amount > due) {
          throw new HttpError(400, `Enter an amount between ₹1 and ${inr(due)}`);
        }
        return insertPayment(db, params.id, amount, mode);
      });
      json(res, 201, { payment });
    },
    { perm: ['bookings', 'finance'] }
  );

  router.add(
    'PATCH',
    '/api/bookings/:id',
    async (req, res, { params }) => {
      const body = await readBody(req);
      const pax = Number(body.pax || 0);
      const total = Number(body.total || 0);
      if (!(pax > 0) || !(total > 0)) throw new HttpError(400, 'Valid pax and total are required.');
      const updatedTotal = withTransaction((db) => {
        const bk = db.prepare('SELECT id FROM bookings WHERE id = ?').get(params.id);
        if (!bk) throw new HttpError(404, 'Booking not found');
        const paidRow = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM booking_payments WHERE booking_id = ?').get(params.id);
        const safeTotal = Math.max(total, paidRow.s);
        db.prepare('UPDATE bookings SET pax = ?, total = ? WHERE id = ?').run(pax, safeTotal, params.id);
        logActivity(db, `Booking ${params.id} modified`, 'pencil');
        return safeTotal;
      });
      json(res, 200, { pax, total: updatedTotal });
    },
    { perm: 'bookings' }
  );

  router.add(
    'POST',
    '/api/bookings/:id/cancel',
    (_req, res, { params }) => {
      const refund = withTransaction((db) => {
        const bk = db.prepare('SELECT id FROM bookings WHERE id = ?').get(params.id);
        if (!bk) throw new HttpError(404, 'Booking not found');
        const paidRow = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM booking_payments WHERE booking_id = ?').get(params.id);
        db.prepare("UPDATE bookings SET status = 'Cancelled', refund = ? WHERE id = ?").run(paidRow.s, params.id);
        logActivity(db, `Booking ${params.id} cancelled`, 'ban');
        return paidRow.s;
      });
      json(res, 200, { status: 'Cancelled', refund });
    },
    { perm: 'bookings' }
  );

  router.add(
    'PUT',
    '/api/bookings/:id/allocations',
    async (req, res, { params, user }) => {
      const b = await readBody(req);
      const list = Array.isArray(b.allocs) ? b.allocs : [];
      const saved = withTransaction((db) => {
        const bk = db.prepare('SELECT id FROM bookings WHERE id = ?').get(params.id);
        if (!bk) throw new HttpError(404, 'Booking not found');
        db.prepare('DELETE FROM booking_allocations WHERE booking_id = ?').run(params.id);
        const ins = db.prepare(
          'INSERT INTO booking_allocations (booking_id, traveller_name, room_no, seat_no, meal_pref) VALUES (?, ?, ?, ?, ?)'
        );
        const out = [];
        for (const row of list) {
          const traveller = String(row.traveller || '').trim();
          if (!traveller) continue;
          const room = String(row.room || '').trim();
          const seat = String(row.seat || '').trim();
          const meal = String(row.meal || '').trim();
          ins.run(params.id, traveller, room, seat, meal);
          out.push({ traveller, room, seat, meal });
        }
        logAudit(db, user.n, 'Updated room & seat allocations', params.id);
        return out;
      });
      json(res, 200, { allocs: saved });
    },
    { perm: ['operations', 'bookings'] }
  );

  router.add(
    'DELETE',
    '/api/bookings/:id',
    async (_req, res, { params, user }) => {
      withTransaction((db) => {
        const existing = db.prepare('SELECT id, cust_id FROM bookings WHERE id = ?').get(params.id);
        if (!existing) throw new HttpError(404, 'Booking not found');
        db.prepare('DELETE FROM booking_payments WHERE booking_id = ?').run(params.id);
        db.prepare('DELETE FROM booking_allocations WHERE booking_id = ?').run(params.id);
        db.prepare('DELETE FROM bookings WHERE id = ?').run(params.id);
        logAudit(db, user.n, `Deleted booking ${params.id}`, existing.cust_id);
        logActivity(db, `Deleted booking ${params.id}`, 'trash');
      });
      json(res, 200, { ok: true });
    },
    { perm: 'bookings' }
  );
}
