import { getDb, withTransaction } from '../../db/database.js';
import { addDays, findCustomerByMatch, HttpError, json, logActivity, logAudit, nextTableId, readBody, TODAY } from '../helpers.js';
import { buildSpreadsheetMlExport, sanitizeSheetForClient } from './excel.js';

const ADD = [
  { k: 'ins', n: 'Travel insurance', p: 450, pp: 1 },
  { k: 'up', n: 'Deluxe room upgrade', p: 1800, pp: 1 },
  { k: 'cab', n: 'Airport or station pickup', p: 2500 },
  { k: 'din', n: 'Candlelight dinner', p: 3000 },
];

function sanitizeAddObj(raw, bodyPkgPrice) {
  const obj = raw && typeof raw === 'object' ? { ...raw } : {};
  const out = {};
  for (const a of ADD) {
    if (obj[a.k]) out[a.k] = true;
  }
  const rawOverride = bodyPkgPrice !== undefined ? bodyPkgPrice : obj.pkgPrice;
  if (rawOverride !== undefined && rawOverride !== null && rawOverride !== '' && Number.isFinite(Number(rawOverride))) {
    out.pkgPrice = Math.max(0, Math.round(Number(rawOverride)));
  }
  if (Array.isArray(obj.custom)) {
    const clean = [];
    for (const item of obj.custom) {
      const n = String(item?.n ?? item?.name ?? '').trim();
      if (!n) continue;
      clean.push({
        id: String(item?.id || 'cs-' + (clean.length + 1)),
        n,
        p: Math.max(0, Number(item?.p ?? item?.price ?? 0) || 0),
        pp: item?.pp ? 1 : 0,
        qty: Math.max(1, Number(item?.qty ?? 1) || 1),
      });
    }
    if (clean.length) out.custom = clean;
  }
  return out;
}

function computeQuoteTotal(pkgPrice, pax, addObj, disc, gst) {
  const unitPkgPrice = addObj?.pkgPrice !== undefined && addObj?.pkgPrice !== null ? Math.max(0, Number(addObj.pkgPrice)) : pkgPrice;
  const base = unitPkgPrice * pax;
  const presetTotal = ADD.filter((a) => addObj?.[a.k]).reduce((s, a) => s + a.p * (a.pp ? pax : 1), 0);
  const customTotal = (Array.isArray(addObj?.custom) ? addObj.custom : []).reduce(
    (s, c) => s + Math.max(0, Number(c.p) || 0) * (c.pp ? pax : Math.max(1, Number(c.qty) || 1)),
    0
  );
  const sub = base + presetTotal + customTotal;
  const d = Math.min(Number(disc) || 0, sub);
  const tax = ((sub - d) * (Number(gst) || 0)) / 100;
  return Math.round(sub - d + tax);
}

export function registerQuotationRoutes(router) {
  const upsertHandler = async (req, res, { params, user }) => {
    const b = await readBody(req);
    const name = String(b.name || '').trim();
    const rawPax = Number(b.pax || 0);
    const isSheet = b.sheet?.mode === 'sheet' && Array.isArray(b.sheet?.options) && b.sheet.options.length > 0;
    if (!name) throw new HttpError(400, 'Add the customer name first');
    if (!isSheet && rawPax < 1) throw new HttpError(400, 'Travellers must be at least 1');

    const quote = withTransaction((db) => {
      const pkgId = String(b.pkg || 'P1');
      const p = db.prepare('SELECT id, price FROM packages WHERE id = ?').get(pkgId);
      if (!p) throw new HttpError(404, 'Package not found');
      const addObj = sanitizeAddObj(b.add, b.pkgPrice);
      const disc = Math.max(0, Number(b.disc) || 0);
      let gst = Number.isFinite(Number(b.gst)) ? Math.max(0, Number(b.gst)) : 5;
      const terms = String(b.terms || '30% advance to confirm, balance 7 days before travel.');
      const date = String(b.date || addDays(TODAY, 21));
      const phone = String(b.phone || '').trim();
      const status = String(b.status || 'Draft');
      const sheet = isSheet ? sanitizeSheetForClient(b.sheet, rawPax || 2) : { mode: 'package', selectedOpt: 0, options: [] };
      const activeOpt = isSheet ? sheet.options[sheet.selectedOpt] : null;
      const pax = activeOpt ? activeOpt.pax : rawPax;
      if (activeOpt) gst = activeOpt.gstPct;
      const total = activeOpt ? activeOpt.total : computeQuoteTotal(p.price, pax, addObj, disc, gst);
      const leadId = b.lead || null;

      let id = params?.id;
      let existing = null;
      if (id) {
        existing = db.prepare('SELECT id, locked, version, status, trip_id, verified_by, approved_by FROM quotations WHERE id = ?').get(id);
        if (!existing) throw new HttpError(404, 'Quotation not found');
        if (existing.locked) {
          throw new HttpError(409, 'Sent quotations are immutable; create a new version instead.');
        }
      }
      const version = Math.max(1, Number(b.v) || existing?.version || 1);
      const tripId = b.tripId || existing?.trip_id || null;
      const locked = status === 'Sent' ? 1 : 0;

      if (id) {
        db.prepare(
          `UPDATE quotations SET name=?, phone=?, pkg_id=?, pax=?, travel_date=?, add_json=?, disc=?, gst=?, terms=?, total=?, status=?, version=?, created_at=?, lead_id=?, sheet_json=?, trip_id=?, locked=? WHERE id=?`
        ).run(name, phone, pkgId, pax, date, JSON.stringify(addObj), disc, gst, terms, total, status, version, TODAY, leadId, JSON.stringify(sheet), tripId, locked, id);
      } else {
        id = nextTableId(db, 'quotations', 'id', 'Q-', 2050);
        db.prepare(
          `INSERT INTO quotations (id, name, phone, pkg_id, pax, travel_date, add_json, disc, gst, terms, total, status, version, created_at, done, lead_id, sheet_json, trip_id, locked)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
        ).run(id, name, phone, pkgId, pax, date, JSON.stringify(addObj), disc, gst, terms, total, status, version, TODAY, leadId, JSON.stringify(sheet), tripId, locked);
      }

      if (status === 'Sent') {
        const sid = nextTableId(db, 'quotation_snapshots', 'id', 'QS-', 1);
        db.prepare(
          `INSERT INTO quotation_snapshots (id, workspace_id, quote_id, version, option_id, snapshot_json, created_by)
           VALUES (?, 1, ?, ?, ?, ?, ?)`
        ).run(
          sid,
          id,
          version,
          String(activeOpt?.optionId || ''),
          JSON.stringify({ name, phone, pkg: pkgId, pax, date, add: addObj, disc, gst, terms, total, v: version, sheet }),
          user?.n || 'System'
        );
        if (leadId) {
          const lead = db.prepare('SELECT id FROM leads WHERE id = ?').get(leadId);
          if (lead) {
            db.prepare("UPDATE leads SET status = 'Quotation Sent' WHERE id = ?").run(leadId);
            db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(
              leadId, 'Just now', 'Quotation ' + id + ' shared'
            );
          }
        }
        logActivity(db, `Quotation ${id} v${version} locked & shared with ${name}`, 'send');
      }

      return {
        id, name, phone, pkg: pkgId, pkgPrice: addObj.pkgPrice ?? p.price, pax, date, add: addObj, disc, gst, terms, total,
        status, v: version, d: TODAY, done: false, lead: leadId, sheet,
        tripId, locked: !!locked, verifiedBy: existing?.verified_by || null, approvedBy: existing?.approved_by || null,
      };
    });

    json(res, params?.id ? 200 : 201, { quote });
  };

  router.add('POST', '/api/quotations', upsertHandler, { perm: 'quotations' });
  router.add('PUT', '/api/quotations/:id', upsertHandler, { perm: 'quotations' });

  router.add(
    'POST',
    '/api/quotations/:id/version',
    (_req, res, { params, user }) => {
      const version = withTransaction((db) => {
        const q = db.prepare('SELECT version FROM quotations WHERE id = ?').get(params.id);
        if (!q) throw new HttpError(404, 'Quotation not found');
        const nextV = q.version + 1;
        db.prepare("UPDATE quotations SET version = ?, status = 'Draft', locked = 0 WHERE id = ?").run(nextV, params.id);
        logAudit(db, user?.n || 'Staff', `Created quotation ${params.id} v${nextV}`, `Unlocked draft from v${q.version}`);
        return nextV;
      });
      json(res, 200, { v: version, status: 'Draft', locked: false });
    },
    { perm: 'quotations' }
  );

  router.add(
    'POST',
    '/api/quotations/:id/convert',
    async (req, res, { params, user }) => {
      const b = await readBody(req).catch(() => ({}));
      const out = withTransaction((db) => {
        const q = db.prepare('SELECT * FROM quotations WHERE id = ?').get(params.id);
        if (!q) throw new HttpError(404, 'Quotation not found');
        if (q.done) throw new HttpError(409, 'This quotation has already been converted to a booking.');

        let sheet = {};
        try { sheet = JSON.parse(q.sheet_json || '{}'); } catch {}
        let bkPax = q.pax;
        let bkTotal = q.total;
        let optLabel = '';
        if (sheet?.mode === 'sheet' && Array.isArray(sheet.options) && sheet.options.length) {
          const optIdx = Number.isInteger(Number(b.optionIndex))
            ? Math.max(0, Math.min(sheet.options.length - 1, Number(b.optionIndex)))
            : (sheet.selectedOpt || 0);
          sheet.selectedOpt = optIdx;
          const opt = sheet.options[optIdx];
          if (opt) {
            bkPax = Number(opt.pax || q.pax);
            bkTotal = Number(opt.total || q.total);
            optLabel = opt.label || '';
          }
        }

        const linkedTrip = q.trip_id ? db.prepare('SELECT cust_id FROM trips WHERE id = ?').get(q.trip_id) : null;
        let cust = (linkedTrip?.cust_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get(linkedTrip.cust_id) : null) || findCustomerByMatch(db, q.phone, q.name);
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
          if (bookedSeats + bkPax <= d.capacity) {
            matchedDepId = d.id;
            break;
          }
        }

        const bid = nextTableId(db, 'bookings', 'id', 'BK-', 1031);
        db.prepare(
          `INSERT INTO bookings (id, cust_id, pkg_id, dep_id, travel_date, pax, total, booked_at, status, refund)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Confirmed', 0)`
        ).run(bid, cust.id, q.pkg_id, matchedDepId, q.travel_date, bkPax, bkTotal, TODAY);

        db.prepare("UPDATE quotations SET status = 'Accepted', done = 1, locked = 1, pax = ?, total = ?, sheet_json = ? WHERE id = ?").run(
          bkPax, bkTotal, JSON.stringify(sheet), q.id
        );
        if (q.trip_id) {
          db.prepare("UPDATE trips SET booking_id = ?, cust_id = COALESCE(cust_id, ?), status = 'Booked', updated_at = datetime('now') WHERE id = ?").run(
            bid, cust.id, q.trip_id
          );
        }
        if (q.lead_id) {
          db.prepare("UPDATE leads SET status = 'Converted' WHERE id = ?").run(q.lead_id);
        } else {
          db.prepare("UPDATE leads SET status = 'Converted' WHERE lower(trim(name)) = ?").run(String(q.name || '').trim().toLowerCase());
        }
        logActivity(db, `Booking ${bid} created for ${q.name}${optLabel ? ' (' + optLabel + ')' : ''}`, 'ticket');
        logAudit(db, user.n, `Converted quote ${q.id} to ${bid}`, optLabel || q.name);

        return {
          booking: {
            id: bid, cust: cust.id, pkg: q.pkg_id, dep: matchedDepId,
            date: q.travel_date, pax: bkPax, total: bkTotal, booked: TODAY, status: 'Confirmed', refund: 0, pays: [],
          },
          newCustomer,
          sheet,
          tripId: q.trip_id || null,
        };
      });

      json(res, 201, out);
    },
    { perm: 'quotations' }
  );

  router.add(
    'GET',
    '/api/quotations/:id/export-xls',
    (_req, res, { params }) => {
      const db = getDb();
      const q = db.prepare('SELECT * FROM quotations WHERE id = ?').get(params.id);
      if (!q) throw new HttpError(404, 'Quotation not found');
      let sheet = {};
      try { sheet = JSON.parse(q.sheet_json || '{}'); } catch {}
      if (!sheet?.options?.length) {
        const pkg = db.prepare('SELECT * FROM packages WHERE id = ?').get(q.pkg_id);
        const days = db.prepare('SELECT * FROM package_days WHERE package_id = ? ORDER BY sort_order ASC').all(q.pkg_id);
        sheet = sanitizeSheetForClient({
          mode: 'sheet',
          selectedOpt: 0,
          options: [{
            label: pkg?.name || 'Package Option',
            star: 'Standard',
            pax: q.pax,
            rooms: Math.ceil(q.pax / 2),
            marginPct: 0,
            gstMode: 'gross',
            gstPct: q.gst,
            rows: days.map((d, i) => ({
              day: `Day ${i + 1}`,
              date: addDays(q.travel_date, i),
              prog: d.title,
              city: d.location,
              hotel: i < days.length - 1 ? (pkg?.hotel || '') : '',
              room: 'Deluxe',
              tariff: i === 0 ? Math.round((q.total / (1 + q.gst / 100))) : 0,
              transport: 0,
              vehicle: pkg?.transport || '',
              meal: d.meals,
            })),
          }],
        }, q.pax);
      }
      const xml = buildSpreadsheetMlExport(q, sheet);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.ms-excel; charset=utf-8',
        'Content-Disposition': `attachment; filename="${q.id}-costing.xls"`,
        'Cache-Control': 'no-store',
      });
      res.end(xml);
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
