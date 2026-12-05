import { withTransaction } from '../../db/database.js';
import { addDays, HttpError, json, logActivity, logAudit, nextTableId, readBody, TODAY } from '../helpers.js';

export function registerTripRoutes(router) {
  router.add(
    'POST',
    '/api/departures',
    async (req, res) => {
      const b = await readBody(req);
      const pkg = String(b.pkg || '').trim();
      const start = String(b.start || addDays(TODAY, 30));
      const cap = Number(b.cap || 0);
      const coord = String(b.coord || 'Arjun').trim();
      if (!pkg || !(cap > 0)) throw new HttpError(400, 'Package and seat capacity are required.');

      const dep = withTransaction((db) => {
        const p = db.prepare('SELECT id FROM packages WHERE id = ?').get(pkg);
        if (!p) throw new HttpError(404, 'Package not found');
        const id = nextTableId(db, 'departures', 'id', 'D', 1);
        db.prepare(
          'INSERT INTO departures (id, pkg_id, start_date, capacity, coordinator, waitlist, checks_json) VALUES (?, ?, ?, ?, ?, 0, ?)'
        ).run(id, pkg, start, cap, coord, '{}');
        return { id, pkg, start, cap, coord, wait: 0, checks: {} };
      });
      json(res, 201, { departure: dep });
    },
    { perm: 'trips' }
  );

  router.add(
    'PATCH',
    '/api/departures/:id',
    async (req, res, { params, user }) => {
      const b = await readBody(req);
      const departure = withTransaction((db) => {
        const row = db.prepare('SELECT * FROM departures WHERE id = ?').get(params.id);
        if (!row) throw new HttpError(404, 'Departure not found');
        const pkg = b.pkg !== undefined ? String(b.pkg || '').trim() : row.pkg_id;
        const start = b.start !== undefined ? String(b.start || '').trim() : row.start_date;
        const cap = b.cap !== undefined ? Number(b.cap || 0) : row.capacity;
        const coord = b.coord !== undefined ? String(b.coord || '').trim() : row.coordinator;
        const waitlist = b.waitlist !== undefined ? Math.max(0, Number(b.waitlist || 0)) : row.waitlist;
        if (!pkg || !start || !(cap > 0)) {
          throw new HttpError(400, 'Package, start date, and positive capacity are required.');
        }
        if (!db.prepare('SELECT 1 FROM packages WHERE id = ?').get(pkg)) {
          throw new HttpError(404, 'Selected package not found');
        }
        db.prepare('UPDATE departures SET pkg_id = ?, start_date = ?, capacity = ?, coordinator = ?, waitlist = ? WHERE id = ?')
          .run(pkg, start, cap, coord || 'Arjun', waitlist, params.id);
        logAudit(db, user.n, `Updated departure ${params.id}`, `${pkg} · ${start}`);
        return {
          id: params.id,
          pkg,
          start,
          cap,
          coord: coord || 'Arjun',
          waitlist,
          checks: JSON.parse(row.checks_json || '{}'),
        };
      });
      json(res, 200, { departure });
    },
    { perm: ['trips', 'operations'] }
  );

  router.add(
    'DELETE',
    '/api/departures/:id',
    async (_req, res, { params, user }) => {
      withTransaction((db) => {
        const row = db.prepare('SELECT id, pkg_id, start_date FROM departures WHERE id = ?').get(params.id);
        if (!row) throw new HttpError(404, 'Departure not found');
        const activeBks = db
          .prepare("SELECT COUNT(*) AS n FROM bookings WHERE dep_id = ? AND status != 'Cancelled'")
          .get(params.id).n;
        if (activeBks > 0) {
          throw new HttpError(409, 'Departure has active bookings. Reassign or cancel them first.');
        }
        const expCount = db.prepare('SELECT COUNT(*) AS n FROM vendor_expenses WHERE dep_id = ?').get(params.id).n;
        if (expCount > 0) {
          throw new HttpError(409, 'Departure has vendor expenses recorded. Delete those expenses first.');
        }
        db.prepare('UPDATE bookings SET dep_id = NULL WHERE dep_id = ?').run(params.id);
        db.prepare('DELETE FROM departure_waitlist WHERE dep_id = ?').run(params.id);
        db.prepare('DELETE FROM departures WHERE id = ?').run(params.id);
        logAudit(db, user.n, `Deleted departure ${params.id}`, `${row.pkg_id} · ${row.start_date}`);
        logActivity(db, `Deleted departure ${params.id}`, 'trash');
      });
      json(res, 200, { ok: true });
    },
    { perm: 'trips' }
  );

  router.add(
    'PATCH',
    '/api/departures/:id/checks',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const index = String(b.index);
      const checks = withTransaction((db) => {
        const d = db.prepare('SELECT checks_json FROM departures WHERE id = ?').get(params.id);
        if (!d) throw new HttpError(404, 'Departure not found');
        const obj = JSON.parse(d.checks_json || '{}');
        obj[index] = b.checked !== undefined ? !!b.checked : !obj[index];
        db.prepare('UPDATE departures SET checks_json = ? WHERE id = ?').run(JSON.stringify(obj), params.id);
        return obj;
      });
      json(res, 200, { checks });
    },
    { perm: 'operations' }
  );

  router.add(
    'POST',
    '/api/departures/:id/waitlist',
    async (req, res, { params, user }) => {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const phone = String(b.phone || '').trim();
      const pax = Math.max(1, Number(b.pax) || 1);
      const notes = String(b.notes || '').trim();
      if (!name || phone.replace(/\D/g, '').length < 10) {
        throw new HttpError(400, 'Name and 10-digit mobile number are required.');
      }
      const entry = withTransaction((db) => {
        const dep = db.prepare('SELECT id FROM departures WHERE id = ?').get(params.id);
        if (!dep) throw new HttpError(404, 'Departure not found');
        const wid = nextTableId(db, 'departure_waitlist', 'id', 'WL-', 1);
        db.prepare(
          'INSERT INTO departure_waitlist (id, dep_id, name, phone, pax, notes, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).run(wid, params.id, name, phone, pax, notes, 'Waiting');
        logAudit(db, user.n, `Added ${name} (${pax} pax) to waitlist`, params.id);
        return { id: wid, name, phone, pax, notes };
      });
      json(res, 201, { entry });
    },
    { perm: ['trips', 'operations'] }
  );

  router.add(
    'POST',
    '/api/departures/:id/waitlist/:wid/promote',
    (_req, res, { params, user }) => {
      const out = withTransaction((db) => {
        const dep = db.prepare('SELECT * FROM departures WHERE id = ?').get(params.id);
        const wl = db.prepare("SELECT * FROM departure_waitlist WHERE id = ? AND dep_id = ? AND status = 'Waiting'").get(
          params.wid,
          params.id
        );
        if (!dep || !wl) throw new HttpError(404, 'Waitlist entry not found');
        const bookedRow = db
          .prepare("SELECT COALESCE(SUM(pax), 0) AS s FROM bookings WHERE dep_id = ? AND status != 'Cancelled'")
          .get(dep.id);
        if (bookedRow.s + wl.pax > dep.capacity) {
          throw new HttpError(400, `Not enough seats left (${dep.capacity - bookedRow.s} available, needs ${wl.pax}).`);
        }

        const pkg = db.prepare('SELECT id, price FROM packages WHERE id = ?').get(dep.pkg_id);
        let cust = db.prepare('SELECT * FROM customers WHERE name = ? LIMIT 1').get(wl.name);
        let newCustomer = null;
        if (!cust) {
          const cid = nextTableId(db, 'customers', 'id', 'C', 1);
          db.prepare('INSERT INTO customers (id, name, phone, email, city, prefs) VALUES (?, ?, ?, ?, ?, ?)').run(
            cid, wl.name, wl.phone, '', '', wl.notes
          );
          db.prepare('INSERT INTO customer_travellers (customer_id, name, relation, verified) VALUES (?, ?, ?, 0)').run(
            cid, wl.name, 'Self'
          );
          db.prepare('INSERT INTO customer_docs (customer_id, doc_name, received) VALUES (?, ?, 0)').run(cid, 'Aadhaar card');
          cust = { id: cid };
          newCustomer = {
            id: cid, name: wl.name, phone: wl.phone, email: '', city: '', prefs: wl.notes,
            travellers: [{ n: wl.name, rel: 'Self', ok: false }],
            docs: [{ n: 'Aadhaar card', ok: false, file: '', fileName: '', mime: '', expiry: '' }],
            notes: [],
          };
        }

        const bid = nextTableId(db, 'bookings', 'id', 'BK-', 1031);
        const total = pkg.price * wl.pax;
        db.prepare(
          `INSERT INTO bookings (id, cust_id, pkg_id, dep_id, travel_date, pax, total, booked_at, status, refund)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Confirmed', 0)`
        ).run(bid, cust.id, dep.pkg_id, dep.id, dep.start_date, wl.pax, total, TODAY);

        db.prepare("UPDATE departure_waitlist SET status = 'Promoted' WHERE id = ?").run(wl.id);
        logActivity(db, `Waitlisted ${wl.name} promoted to ${bid}`, 'user-check');
        logAudit(db, user.n, `Promoted waitlist ${wl.id} to ${bid}`, dep.id);

        return {
          booking: {
            id: bid, cust: cust.id, pkg: dep.pkg_id, dep: dep.id, date: dep.start_date,
            pax: wl.pax, total, booked: TODAY, status: 'Confirmed', refund: 0, pays: [], allocs: [],
          },
          newCustomer,
        };
      });
      json(res, 201, out);
    },
    { perm: ['trips', 'operations'] }
  );

  router.add(
    'DELETE',
    '/api/departures/:id/waitlist/:wid',
    (_req, res, { params, user }) => {
      withTransaction((db) => {
        const info = db.prepare('DELETE FROM departure_waitlist WHERE id = ? AND dep_id = ?').run(params.wid, params.id);
        if (info.changes === 0) throw new HttpError(404, 'Waitlist entry not found');
        logAudit(db, user.n, `Removed waitlist entry ${params.wid}`, params.id);
      });
      json(res, 200, { ok: true });
    },
    { perm: ['trips', 'operations'] }
  );
}
