import { withTransaction, getDb } from '../../db/database.js';
import { addDays, fd, findCustomerByMatch, HttpError, inr, json, logActivity, logAudit, nextTableId, normalizePhone, readBody, TODAY, waAutoDb } from '../helpers.js';
import { hydrateSettings, loadPackages } from './bootstrap.js';
import { stripSheetForPublic } from './excel.js';

export function registerPublicRoutes(router) {
  router.add('POST', '/api/public/enquiries', async (req, res) => {
    const body = await readBody(req);
    const name = String(body.name || '').trim();
    const phone = String(body.phone || '').trim();
    const email = String(body.email || '').trim();
    const pkg = String(body.pkg || '').trim();
    const pax = Number(body.pax || 0);
    const date = String(body.date || '').trim() || addDays(TODAY, 30);
    const msg = String(body.msg || '').trim();
    const source = String(body.source || '').trim() === 'WhatsApp' ? 'WhatsApp' : 'Website';
    const aiSummary = String(body.aiSummary || '').trim();

    if (!name) throw new HttpError(400, 'Please fill in your name.');
    if (phone.replace(/\D/g, '').length < 10) throw new HttpError(400, 'Enter a 10-digit mobile number.');
    if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'This email does not look right.');
    if (!(pax > 0)) throw new HttpError(400, 'Enter at least 1 traveller.');

    const result = withTransaction((db) => {
      const p = db.prepare('SELECT id, name, dest, nights, price, hotel FROM packages WHERE id = ?').get(pkg);
      if (!p) throw new HttpError(404, 'Package not found');
      const settings = hydrateSettings(db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get());
      const activeSeason = settings?.season?.theme && settings.season.theme !== 'none' ? settings.season.theme : '';
      const budget = Number(body.budget) || p.price * pax;
      const np = normalizePhone(phone);
      const dupLead = np.length >= 10
        ? db.prepare("SELECT * FROM leads WHERE pkg_id = ? AND created_at = ? AND status IN ('New', 'Contacted') ORDER BY rowid DESC").all(p.id, TODAY).find((l) => normalizePhone(l.phone) === np)
        : null;
      const id = dupLead ? dupLead.id : nextTableId(db, 'leads', 'id', 'L', 1);
      if (!dupLead) {
        db.prepare(
          `INSERT INTO leads (id, name, phone, email, pkg_id, travel_date, pax, budget, source, owner, status, follow_up, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Kiran', 'New', ?, ?)`
        ).run(id, name, phone, email, p.id, date, pax, budget, source, TODAY, TODAY);
      } else if (msg) {
        db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(id, 'Just now', 'Follow-up web enquiry: ' + msg);
      }

      const noteParts = [`${source === 'WhatsApp' ? 'WhatsApp package selection' : 'Enquiry from the website'} (${p.name})`];
      if (aiSummary) noteParts.push('AI Plan: ' + aiSummary);
      if (msg) noteParts.push(msg);
      const noteText = noteParts.join(' · ');
      if (!dupLead) {
        db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(id, 'Just now', noteText);
      }

      const seasonHint = activeSeason ? ` Great choice for ${activeSeason} season!` : '';
      const reply = source === 'WhatsApp'
        ? `Hi ${name.split(' ')[0]}, welcome to ${settings?.agency_name || 'our travel desk'} on WhatsApp!${seasonHint} Here is ${p.name} (${p.nights}N · ${inr(p.price)}/person · ${p.hotel}) for ${pax} traveller${pax > 1 ? 's' : ''} starting ${fd(date)}. Brochure & itinerary link: /#trip/${p.id.toLowerCase()} (Ref: ${id}).`
        : `Hi ${name.split(' ')[0]}, thank you for your enquiry about ${p.name} for ${pax} traveller${pax > 1 ? 's' : ''}.${seasonHint} Our planner will call you shortly. Reference: ${id}.`;

      waAutoDb(db, name, reply);
      logActivity(
        db,
        `${source === 'WhatsApp' ? 'WhatsApp package lead' : 'Website enquiry'} from ${name} for ${p.dest}`,
        source === 'WhatsApp' ? 'message-circle' : 'globe'
      );

      const waDigits = String(settings?.social?.whatsapp || '918915550142').replace(/\D/g, '');
      const custText = `Hi ${settings?.agency_name || 'Blue Peak Holidays'}, I selected ${p.name} (${p.nights}N, ${inr(p.price)} pp) for ${pax} travellers on ${date}. Name: ${name}, Phone: ${phone}${aiSummary ? '. ' + aiSummary : ''}. Ref: ${id}`;
      const waUrl = `https://api.whatsapp.com/send?phone=${waDigits}&text=${encodeURIComponent(custText)}`;

      return {
        waUrl,
        lead: {
          id,
          name,
          phone,
          email,
          pkg: p.id,
          date,
          pax,
          budget,
          source,
          owner: 'Kiran',
          status: 'New',
          follow: TODAY,
          created: TODAY,
          notes: [{ d: 'Just now', t: noteText }],
        },
      };
    });

    json(res, 201, result);
  });

  router.add('POST', '/api/public/appointments', async (req, res) => {
    const body = await readBody(req);
    const name = String(body.name || '').trim();
    const phone = String(body.phone || '').trim();
    const email = String(body.email || '').trim();
    const date = String(body.date || '').trim();
    const time = String(body.time || '').trim();
    const mode = String(body.mode || '').trim();
    const topic = String(body.topic || '').trim();

    if (!name) throw new HttpError(400, 'Please fill in your name.');
    if (phone.replace(/\D/g, '').length < 10) throw new HttpError(400, 'Enter a 10-digit mobile number.');
    if (!date || !time || !mode) throw new HttpError(400, 'Date, time and mode are required.');

    const appt = withTransaction((db) => {
      const id = nextTableId(db, 'appointments', 'id', 'A', 1);
      db.prepare(
        `INSERT INTO appointments (id, name, phone, email, date, time, mode, topic, status, src)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Requested', 'Website')`
      ).run(id, name, phone, email, date, time, mode, topic);

      waAutoDb(
        db,
        name,
        `Hi ${name.split(' ')[0]}, we have received your appointment request for ${fd(date)} at ${time} (${mode.toLowerCase()}). We will confirm shortly.`
      );
      logActivity(db, `Appointment request from ${name} for ${fd(date)}, ${time}`, 'calendar-clock');

      return { id, name, phone, email, date, time, mode, topic, status: 'Requested', src: 'Website' };
    });

    json(res, 201, { appointment: appt });
  });

  router.add('GET', '/api/public/quotations/:id', (_req, res, { params }) => {
    const qid = String(params.id || '').toUpperCase();
    const out = withTransaction((db) => {
      const q = db.prepare('SELECT * FROM quotations WHERE upper(id) = ?').get(qid);
      if (!q) throw new HttpError(404, 'Quotation not found');
      if (q.status === 'Sent') {
        db.prepare("UPDATE quotations SET status = 'Viewed' WHERE id = ?").run(q.id);
        logActivity(db, `Quotation ${q.id} viewed by ${q.name}`, 'eye');
        q.status = 'Viewed';
      }
      const pkg = loadPackages(db).find((p) => p.id === q.pkg_id);
      const settings = db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get();
      const snapRow = db
        .prepare('SELECT snapshot_json FROM quotation_snapshots WHERE quote_id = ? AND version = ? ORDER BY rowid DESC LIMIT 1')
        .get(q.id, q.version);
      let snap = null;
      if (snapRow?.snapshot_json) {
        try { snap = JSON.parse(snapRow.snapshot_json); } catch {}
      }
      return {
        settings,
        pkg,
        quote: {
          id: q.id,
          name: snap?.name || q.name,
          phone: snap?.phone ?? q.phone,
          pkg: snap?.pkg || q.pkg_id,
          pax: snap?.pax ?? q.pax,
          date: snap?.date || q.travel_date,
          add: snap?.add || JSON.parse(q.add_json || '{}'),
          disc: snap?.disc ?? q.disc,
          gst: snap?.gst ?? q.gst,
          terms: snap?.terms ?? q.terms,
          total: snap?.total ?? q.total,
          status: q.status,
          v: q.version,
          d: q.created_at,
          done: !!q.done,
          locked: !!q.locked,
          sheet: (() => {
            try { return stripSheetForPublic(snap?.sheet || JSON.parse(q.sheet_json || '{}')); } catch { return null; }
          })(),
        },
      };
    });
    json(res, 200, out);
  });

  router.add('POST', '/api/public/quotations/:id/accept', async (req, res, { params }) => {
    const qid = String(params.id || '').toUpperCase();
    const b = await readBody(req).catch(() => ({}));
    const out = withTransaction((db) => {
      const q = db.prepare('SELECT * FROM quotations WHERE upper(id) = ?').get(qid);
      if (!q) throw new HttpError(404, 'Quotation not found');
      if (q.done) {
        const existingBk = db
          .prepare('SELECT b.id FROM bookings b JOIN customers c ON c.id = b.cust_id WHERE c.name = ? AND b.pkg_id = ? ORDER BY b.rowid DESC LIMIT 1')
          .get(q.name, q.pkg_id);
        return { alreadyAccepted: true, bookingId: existingBk?.id || '' };
      }

      const snapRow = db
        .prepare('SELECT snapshot_json FROM quotation_snapshots WHERE quote_id = ? AND version = ? ORDER BY rowid DESC LIMIT 1')
        .get(q.id, q.version);
      let sheet = {};
      let bkPax = q.pax;
      let bkTotal = q.total;
      try {
        if (snapRow?.snapshot_json) {
          const snap = JSON.parse(snapRow.snapshot_json);
          sheet = snap.sheet || {};
          bkPax = snap.pax ?? q.pax;
          bkTotal = snap.total ?? q.total;
        } else {
          sheet = JSON.parse(q.sheet_json || '{}');
        }
      } catch {}
      let chosenLabel = '';
      if (sheet?.mode === 'sheet' && Array.isArray(sheet.options) && sheet.options.length) {
        const optIdx = Number.isInteger(Number(b.optionIndex))
          ? Math.max(0, Math.min(sheet.options.length - 1, Number(b.optionIndex)))
          : (sheet.selectedOpt || 0);
        sheet.selectedOpt = optIdx;
        const opt = sheet.options[optIdx];
        if (opt) {
          bkPax = Number(opt.pax || bkPax);
          bkTotal = Number(opt.total || bkTotal);
          chosenLabel = opt.label || '';
        }
      }

      const linkedTrip = q.trip_id ? db.prepare('SELECT cust_id FROM trips WHERE id = ?').get(q.trip_id) : null;
      let cust = (linkedTrip?.cust_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get(linkedTrip.cust_id) : null) || findCustomerByMatch(db, q.phone, q.name);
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
      }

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
      waAutoDb(
        db,
        q.name,
        `Hi ${q.name.split(' ')[0]}, thank you for accepting quotation ${q.id}${chosenLabel ? ' (' + chosenLabel + ')' : ''}! Your booking ${bid} is confirmed.`
      );
      logActivity(db, `Quotation ${q.id} accepted online → Booking ${bid}`, 'check');
      logAudit(db, q.name, `Accepted quotation ${q.id} online`, `${bid}${chosenLabel ? ' · ' + chosenLabel : ''}`);

      return { alreadyAccepted: false, bookingId: bid, status: 'Accepted' };
    });
    json(res, 200, out);
  });

  router.add('GET', '/api/public/itineraries/:id', (_req, res, { params }) => {
    const pid = String(params.id || '').toUpperCase();
    const db = getDb();
    const pkg = loadPackages(db).find((p) => p.id.toUpperCase() === pid);
    if (!pkg) throw new HttpError(404, 'Itinerary not found');
    const settings = db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get();
    json(res, 200, { settings, pkg });
  });

  router.add('POST', '/api/public/track', async (req, res) => {
    const b = await readBody(req);
    const bkId = String(b.bookingId || '').trim().toUpperCase();
    const phoneDigits = String(b.phone || '').replace(/\D/g, '');
    if (!bkId || phoneDigits.length < 4) {
      throw new HttpError(400, 'Enter your Booking ID (e.g. BK-1041) and at least the last 4 digits of your phone number.');
    }
    const db = getDb();
    const bk = db.prepare('SELECT * FROM bookings WHERE upper(id) = ?').get(bkId);
    if (!bk) throw new HttpError(404, 'Booking not found');
    const cust = db.prepare('SELECT * FROM customers WHERE id = ?').get(bk.cust_id);
    const custDigits = String(cust?.phone || '').replace(/\D/g, '');
    if (!custDigits.endsWith(phoneDigits) && custDigits !== phoneDigits) {
      throw new HttpError(403, 'Phone number does not match that booking.');
    }
    const pkg = loadPackages(db).find((p) => p.id === bk.pkg_id);
    const dep = bk.dep_id ? db.prepare('SELECT * FROM departures WHERE id = ?').get(bk.dep_id) : null;
    const pays = db
      .prepare('SELECT receipt_no AS r, pay_date AS d, amount AS a, mode AS m FROM booking_payments WHERE booking_id = ? ORDER BY pay_date ASC')
      .all(bk.id);
    const allocs = db
      .prepare('SELECT traveller_name AS traveller, room_no AS room, seat_no AS seat, meal_pref AS meal FROM booking_allocations WHERE booking_id = ?')
      .all(bk.id);
    const settings = db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get();

    json(res, 200, {
      settings,
      booking: {
        id: bk.id,
        status: bk.status,
        pax: bk.pax,
        total: bk.total,
        start: dep ? dep.start_date : bk.travel_date,
        coordinator: dep ? dep.coordinator : 'Kiran',
        pays,
        allocs,
      },
      customer: { name: cust.name, phone: cust.phone },
      pkg,
    });
  });
}
