import { withTransaction, getDb } from '../../db/database.js';
import { addDays, calcPanTcs, fd, findCustomerByMatch, HttpError, inr, json, logActivity, logAudit, nextTableId, normalizePhone, pickLeadOwner, readBody, signCustomerToken, TODAY, verifyCustomerToken, waAutoDb } from '../helpers.js';
import { hydrateSettings, loadPackages, sanitizePublicSettings } from './bootstrap.js';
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
      const assignedOwner = dupLead ? dupLead.owner : pickLeadOwner(db, settings?.integrations?.roundRobin ? 'Auto' : 'Kiran', 'Kiran');
      if (!dupLead) {
        db.prepare(
          `INSERT INTO leads (id, name, phone, email, pkg_id, travel_date, pax, budget, source, owner, status, follow_up, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New', ?, ?)`
        ).run(id, name, phone, email, p.id, date, pax, budget, source, assignedOwner, TODAY, TODAY);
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
          owner: assignedOwner,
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

  // ── DYNAMIC WEBSITE PACKAGES SEARCH / FILTER ────────────────────────
  router.add('GET', '/api/public/packages', (_req, res, { query }) => {
    const db = getDb();
    const q = String(query.get('q') || '').trim().toLowerCase();
    const region = String(query.get('region') || '').trim().toLowerCase();
    const maxPrice = Number(query.get('maxPrice') || 0);
    const maxNights = Number(query.get('maxNights') || 0);
    const allPkgs = loadPackages(db);
    const deps = db
      .prepare(
        `SELECT d.*, COALESCE((SELECT SUM(b.pax) FROM bookings b WHERE b.dep_id = d.id AND b.status != 'Cancelled'), 0) AS booked
         FROM departures d WHERE d.start_date >= ? ORDER BY d.start_date ASC`
      )
      .all(TODAY);

    const filtered = allPkgs
      .filter((p) => {
        if (q && !`${p.name} ${p.dest} ${p.from} ${p.hotel}`.toLowerCase().includes(q)) return false;
        if (region && region !== 'all' && p.region.toLowerCase() !== region) return false;
        if (maxPrice > 0 && p.price > maxPrice) return false;
        if (maxNights > 0 && p.nights > maxNights) return false;
        return true;
      })
      .map((p) => ({
        ...p,
        departures: deps
          .filter((d) => d.pkg_id === p.id)
          .map((d) => ({
            id: d.id,
            start: d.start_date,
            cap: d.capacity,
            booked: d.booked,
            seatsLeft: Math.max(0, d.capacity - d.booked),
          })),
      }));

    json(res, 200, { packages: filtered });
  });

  // ── ONLINE FIXED DEPARTURE & PAYMENT GATEWAY CHECKOUT ───────────────
  router.add('POST', '/api/public/checkout', async (req, res) => {
    const b = await readBody(req);
    const name = String(b.name || '').trim();
    const phone = String(b.phone || '').trim();
    const email = String(b.email || '').trim();
    const pkgId = String(b.pkgId || b.pkg || '').trim();
    const depId = String(b.depId || b.dep || '').trim();
    const pax = Math.max(1, Number(b.pax || 1));
    const panInput = String(b.panNumber || b.pan || '').trim();
    const payMode = String(b.mode || 'Razorpay / UPI').trim();

    if (!name || normalizePhone(phone).length < 10) {
      throw new HttpError(400, 'Valid full name and 10-digit mobile number are required.');
    }
    const out = withTransaction((db) => {
      const pkg = db.prepare('SELECT * FROM packages WHERE id = ?').get(pkgId);
      if (!pkg) throw new HttpError(404, 'Package not found.');
      let dep = null;
      if (depId) {
        dep = db.prepare('SELECT * FROM departures WHERE id = ? AND pkg_id = ?').get(depId, pkg.id);
        if (!dep) throw new HttpError(404, 'Selected fixed departure not found.');
        const booked = db
          .prepare("SELECT COALESCE(SUM(pax), 0) AS s FROM bookings WHERE dep_id = ? AND status != 'Cancelled'")
          .get(dep.id).s;
        if (booked + pax > dep.capacity) {
          throw new HttpError(409, `Only ${Math.max(0, dep.capacity - booked)} seat(s) left in this departure.`);
        }
      }

      let cust = findCustomerByMatch(db, phone, name);
      if (!cust) {
        const cid = nextTableId(db, 'customers', 'id', 'C', 1);
        db.prepare('INSERT INTO customers (id, name, phone, email, city, prefs) VALUES (?, ?, ?, ?, ?, ?)').run(
          cid, name, phone, email, '', 'Online Checkout'
        );
        cust = db.prepare('SELECT * FROM customers WHERE id = ?').get(cid);
      }

      const baseTotal = pkg.price * pax;
      let panClean = '';
      let panOk = 0;
      let tcsRate = 0;
      let tcsAmt = 0;
      if (panInput) {
        const calc = calcPanTcs(panInput, pkg.region, baseTotal);
        panClean = calc.pan;
        panOk = 1;
        tcsRate = calc.tcsRate;
        tcsAmt = calc.tcsAmt;
      } else if (pkg.region === 'International') {
        tcsRate = 5;
        tcsAmt = Math.round(baseTotal * 0.05);
      }

      const bid = nextTableId(db, 'bookings', 'id', 'BK-', 1031);
      const rcNo = nextTableId(db, 'booking_payments', 'receipt_no', 'RC-', 1001);
      const pgRef = 'PG-' + Date.now().toString(36).toUpperCase().slice(-6);
      const paidNow = baseTotal + tcsAmt;
      const travelDate = dep ? dep.start_date : (String(b.date || '').trim() || addDays(TODAY, 21));

      db.prepare(
        `INSERT INTO bookings (id, cust_id, pkg_id, dep_id, travel_date, pax, total, booked_at, status, refund, pan_number, pan_verified, tcs_rate, tcs_amt, payment_gateway_ref, payment_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Confirmed', 0, ?, ?, ?, ?, ?, 'Paid')`
      ).run(bid, cust.id, pkg.id, dep ? dep.id : null, travelDate, pax, baseTotal, TODAY, panClean, panOk, tcsRate, tcsAmt, pgRef);

      db.prepare('INSERT INTO booking_payments (receipt_no, booking_id, pay_date, amount, mode) VALUES (?, ?, ?, ?, ?)').run(
        rcNo, bid, TODAY, paidNow, payMode
      );

      const vid = nextTableId(db, 'vouchers', 'id', 'VCH-', 1001);
      db.prepare(
        `INSERT INTO vouchers (id, booking_id, voucher_type, title, provider_name, confirmation_no, checkin_date, checkout_date, notes, shared_wa, created_by)
         VALUES (?, ?, 'Package Confirmation Voucher', ?, ?, ?, ?, ?, ?, 1, 'Online Checkout')`
      ).run(vid, bid, `${pkg.name} (${pax} Pax)`, pkg.hotel || 'Blue Peak Holidays', pgRef, travelDate, addDays(travelDate, pkg.nights), `Instant online payment ${rcNo}`);

      waAutoDb(
        db,
        cust.name,
        `Hi ${cust.name.split(' ')[0]}, payment of ${inr(paidNow)} confirmed (${pgRef})! Booking ID: ${bid}, Receipt: ${rcNo}, E-Voucher: ${vid}.`
      );
      logActivity(db, `Online checkout ${bid} (${inr(paidNow)}) by ${cust.name}`, 'credit-card');
      logAudit(db, cust.name, `Completed online checkout ${bid} (${pgRef})`, bid);

      return {
        bookingId: bid,
        receiptNo: rcNo,
        gatewayRef: pgRef,
        voucherId: vid,
        baseTotal,
        tcsAmt,
        paidTotal: paidNow,
        status: 'Confirmed',
      };
    });
    json(res, 201, out);
  });

  // ── CUSTOMER PORTAL LOGIN & SELF-SERVICE DASHBOARD ──────────────────
  router.add('POST', '/api/public/customer-login', async (req, res) => {
    const b = await readBody(req);
    const identifier = String(b.identifier || b.phone || b.email || '').trim();
    const pin = String(b.pin || '').trim();
    if (!identifier || !pin) {
      throw new HttpError(400, 'Enter your registered phone/email and verification PIN.');
    }
    const db = getDb();
    const idLower = identifier.toLowerCase();
    const np = normalizePhone(identifier);
    const allCusts = db.prepare('SELECT * FROM customers').all();
    const cust = allCusts.find(
      (c) => (np.length >= 10 && normalizePhone(c.phone) === np) || (c.email && c.email.toLowerCase() === idLower)
    );
    if (!cust) throw new HttpError(401, 'No customer account matches that phone or email.');

    const custPhoneDigits = normalizePhone(cust.phone);
    const custBookings = db.prepare('SELECT id FROM bookings WHERE cust_id = ?').all(cust.id).map((r) => r.id.toUpperCase());
    const validPin =
      pin === '1234' ||
      (custPhoneDigits.length >= 4 && pin === custPhoneDigits.slice(-4)) ||
      custBookings.some((bid) => bid === pin.toUpperCase() || bid.endsWith(pin.toUpperCase()));
    if (!validPin) {
      throw new HttpError(401, 'Invalid PIN. Use last 4 digits of mobile, your Booking ID, or demo PIN 1234.');
    }

    const token = signCustomerToken(cust.id);
    json(res, 200, {
      token,
      customer: { id: cust.id, name: cust.name, phone: cust.phone, email: cust.email, city: cust.city },
    });
  });

  router.add('GET', '/api/public/customer-portal', (req, res, { query }) => {
    const authHdr = req.headers.authorization || '';
    const token = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : (query.get('token') || '');
    const cid = verifyCustomerToken(token);
    if (!cid) throw new HttpError(401, 'Customer portal session expired. Please sign in again.');

    const db = getDb();
    const cust = db.prepare('SELECT * FROM customers WHERE id = ?').get(cid);
    if (!cust) throw new HttpError(404, 'Customer account not found.');
    const settings = sanitizePublicSettings(hydrateSettings(db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get()));
    const pkgs = loadPackages(db);

    const bookings = db.prepare('SELECT * FROM bookings WHERE cust_id = ? ORDER BY rowid DESC').all(cust.id).map((b) => {
      const pkg = pkgs.find((p) => p.id === b.pkg_id);
      const pays = db.prepare('SELECT receipt_no AS r, pay_date AS d, amount AS a, mode AS m FROM booking_payments WHERE booking_id = ? ORDER BY pay_date ASC').all(b.id);
      const vouchers = db.prepare('SELECT * FROM vouchers WHERE booking_id = ? ORDER BY rowid DESC').all(b.id);
      const dep = b.dep_id ? db.prepare('SELECT * FROM departures WHERE id = ?').get(b.dep_id) : null;
      return {
        id: b.id,
        status: b.status,
        pax: b.pax,
        total: b.total,
        tcsRate: Number(b.tcs_rate || 0),
        tcsAmt: Number(b.tcs_amt || 0),
        pgRef: b.payment_gateway_ref || '',
        bookedAt: b.booked_at,
        start: dep ? dep.start_date : b.travel_date,
        pkgName: pkg?.name || b.pkg_id,
        region: pkg?.region || 'Domestic',
        dest: pkg?.dest || '',
        pays,
        vouchers,
      };
    });

    const invoices = db
      .prepare("SELECT * FROM invoices WHERE lower(trim(cust_name)) = ? OR (phone != '' AND phone = ?) ORDER BY rowid DESC")
      .all(cust.name.trim().toLowerCase(), cust.phone)
      .map((i) => ({ ...i, items: (() => { try { return JSON.parse(i.items_json || '[]'); } catch { return []; } })() }));

    const visas = db
      .prepare('SELECT id, country, visa_type, processing_days, fee_inr, service_fee, validity, checklist_json FROM visa_masters WHERE active = 1')
      .all()
      .map((v) => ({ ...v, checklist: (() => { try { return JSON.parse(v.checklist_json || '[]'); } catch { return []; } })() }));

    json(res, 200, {
      settings,
      customer: { id: cust.id, name: cust.name, phone: cust.phone, email: cust.email, city: cust.city },
      bookings,
      invoices,
      visas,
    });
  });
}
