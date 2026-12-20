import { withTransaction, getDb } from '../../db/database.js';
import { addDays, findCustomerByMatch, HttpError, json, logActivity, logAudit, nextTableId, readBody, TODAY } from '../helpers.js';
import { computeCostItem, computePlannerOption } from '../lib/costing.js';
import { buildSpreadsheetMlExport, sanitizeSheetForClient } from './excel.js';

function diffNights(start, end) {
  const s = new Date(start + 'T00:00Z');
  const e = new Date(end + 'T00:00Z');
  const d = Math.round((e - s) / 86400000);
  return Number.isFinite(d) && d >= 1 ? d : 1;
}

export function hydrateTrip(db, tripId) {
  const t = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
  if (!t) return null;
  const days = db.prepare('SELECT * FROM trip_days WHERE trip_id = ? ORDER BY sort_order ASC, id ASC').all(tripId);
  const dayIds = days.map((d) => d.id);
  const acts = dayIds.length
    ? db.prepare(`SELECT * FROM trip_activities WHERE trip_day_id IN (${dayIds.map(() => '?').join(',')}) ORDER BY id ASC`).all(...dayIds)
    : [];
  const hydratedDays = days.map((d) => ({
    ...d,
    activities: acts.filter((a) => a.trip_day_id === d.id),
  }));

  const opts = db.prepare('SELECT * FROM quotation_options WHERE trip_id = ? ORDER BY rowid ASC').all(tripId);
  const items = db.prepare('SELECT * FROM trip_cost_items WHERE trip_id = ? ORDER BY id ASC').all(tripId);
  const hydratedOpts = opts.map((o) => ({
    ...o,
    is_selected: !!o.is_selected,
    warnings: (() => { try { return JSON.parse(o.warnings_json || '[]'); } catch { return []; } })(),
    cost_items: items.filter((i) => i.option_id === o.id),
  }));

  const comments = db.prepare('SELECT * FROM trip_comments WHERE trip_id = ? ORDER BY id DESC').all(tripId);
  return {
    ...t,
    days: hydratedDays,
    options: hydratedOpts,
    comments,
  };
}

export function loadAllTrips(db) {
  const ids = db.prepare('SELECT id FROM trips ORDER BY created_at DESC, rowid DESC').all().map((r) => r.id);
  return ids.map((id) => hydrateTrip(db, id)).filter(Boolean);
}

function recalculateOption(db, optId) {
  const opt = db.prepare('SELECT * FROM quotation_options WHERE id = ?').get(optId);
  if (!opt) return null;
  const items = db.prepare('SELECT * FROM trip_cost_items WHERE option_id = ? ORDER BY id ASC').all(optId);
  const updItem = db.prepare('UPDATE trip_cost_items SET computed_total = ? WHERE id = ?');
  for (const it of items) {
    const res = computeCostItem(it);
    it.computed_total = res.computed_total;
    updItem.run(res.computed_total, it.id);
  }
  const calc = computePlannerOption(opt, items);
  db.prepare(
    `UPDATE quotation_options
     SET base_cost = ?, markup_amt = ?, tax_amt = ?, selling_total = ?, per_adult = ?, per_child = ?, warnings_json = ?
     WHERE id = ?`
  ).run(calc.base_cost, calc.markup_amt, calc.tax_amt, calc.selling_total, calc.per_adult, calc.per_child, JSON.stringify(calc.warnings), optId);
  return { ...calc, optId };
}

function resyncTripDayDates(db, tripId, startDate) {
  const days = db.prepare('SELECT id FROM trip_days WHERE trip_id = ? ORDER BY sort_order ASC, id ASC').all(tripId);
  const upd = db.prepare('UPDATE trip_days SET sort_order = ?, day_label = ?, travel_date = ? WHERE id = ?');
  days.forEach((d, idx) => {
    upd.run(idx, `Day ${idx + 1}`, addDays(startDate, idx), d.id);
  });
  const nights = Math.max(1, days.length - 1);
  const endDate = addDays(startDate, nights);
  db.prepare('UPDATE trips SET nights = ?, end_date = ? WHERE id = ?').run(nights, endDate, tripId);
}

export function tripToQuoteSheet(db, tripId) {
  const trip = hydrateTrip(db, tripId);
  if (!trip) throw new HttpError(404, 'Trip not found');
  const dayById = new Map(trip.days.map((d) => [d.id, d]));

  const options = trip.options.map((opt) => {
    const rows = trip.days.map((d) => {
      const dayItems = opt.cost_items.filter((ci) => ci.trip_day_id === d.id);
      const hotel = dayItems.find((ci) => ci.category === 'hotel');
      const transport = dayItems.find((ci) => ci.category === 'transport');
      const otherCost = dayItems
        .filter((ci) => ci.category !== 'hotel' && ci.category !== 'transport')
        .reduce((s, ci) => s + Number(ci.computed_total || 0), 0);
      const actsTxt = (d.activities || []).map((a) => a.title).join('; ');
      return {
        day: d.day_label,
        date: d.travel_date,
        prog: d.programme + (actsTxt ? ` (${actsTxt})` : ''),
        city: d.overnight || d.end_loc || '',
        hotel: hotel?.item_name || '',
        room: hotel?.spec || '',
        tariff: Math.round((hotel?.computed_total || 0) + otherCost),
        transport: Math.round(transport?.computed_total || 0),
        vehicle: transport?.item_name || transport?.spec || '',
        meal: hotel?.meal_plan || '',
      };
    });

    // Attach unassigned cost items to Day 1 so totals reconcile 100% cleanly
    const unlinked = opt.cost_items.filter((ci) => !ci.trip_day_id || !dayById.has(ci.trip_day_id));
    if (rows.length && unlinked.length) {
      const hExtra = unlinked.filter((ci) => ci.category !== 'transport').reduce((s, ci) => s + Number(ci.computed_total || 0), 0);
      const tExtra = unlinked.filter((ci) => ci.category === 'transport').reduce((s, ci) => s + Number(ci.computed_total || 0), 0);
      rows[0].tariff = Math.round((rows[0].tariff || 0) + hExtra);
      rows[0].transport = Math.round((rows[0].transport || 0) + tExtra);
      if (!rows[0].vehicle) rows[0].vehicle = unlinked.find((ci) => ci.category === 'transport')?.item_name || '';
      if (!rows[0].hotel) rows[0].hotel = unlinked.find((ci) => ci.category === 'hotel')?.item_name || '';
    }

    return {
      id: opt.id,
      label: opt.option_name,
      star: opt.star_category,
      pax: opt.adults,
      children: opt.children,
      infants: opt.infants,
      rooms: opt.rooms,
      marginPct: opt.markup_type === 'pct' ? opt.markup_val : 0,
      gstMode: opt.pricing_mode === 'gross_gst' ? 'gross' : 'margin',
      gstPct: opt.gst_pct,
      roundRule: opt.round_rule || 'exact',
      manualPerAdult: opt.manual_per_adult || null,
      perAdultExact: opt.per_adult,
      totalOverride: opt.selling_total,
      rows,
    };
  });

  const selectedIdx = Math.max(0, trip.options.findIndex((o) => o.is_selected));
  return sanitizeSheetForClient({ mode: 'sheet', selectedOpt: selectedIdx, options }, trip.adults);
}

export function registerPlannerRoutes(router) {
  router.add('GET', '/api/planner/trips', (_req, res) => {
    const db = getDb();
    json(res, 200, { trips: loadAllTrips(db) });
  }, { perm: 'planner' });

  router.add('POST', '/api/planner/trips', async (req, res, { user }) => {
    const b = await readBody(req);
    const title = String(b.title || '').trim();
    const dest = String(b.dest || '').trim();
    const start_city = String(b.start_city || '').trim();
    const start_date = String(b.start_date || addDays(TODAY, 21)).trim();
    const nights = Math.max(1, Number(b.nights || (b.end_date ? diffNights(start_date, b.end_date) : 4)));
    const end_date = String(b.end_date || addDays(start_date, nights));
    const adults = Math.max(1, Number(b.adults || 2));
    const children = Math.max(0, Number(b.children || 0));
    const infants = Math.max(0, Number(b.infants || 0));
    const rooms = Math.max(1, Number(b.rooms || Math.ceil(adults / 2)));
    const cust_id = b.cust_id ? String(b.cust_id).trim() : null;
    const lead_id = b.lead_id ? String(b.lead_id).trim() : null;
    const template_pkg_id = b.template_pkg_id ? String(b.template_pkg_id).trim() : null;
    const trip_type = String(b.trip_type || 'Custom').trim();
    const assigned_to = String(b.assigned_to || user.n).trim();
    const internal_notes = String(b.internal_notes || '').trim();

    if (!title) throw new HttpError(400, 'Trip title is required.');

    const trip = withTransaction((db) => {
      if (cust_id && !db.prepare('SELECT 1 FROM customers WHERE id = ?').get(cust_id)) {
        throw new HttpError(404, 'Selected customer not found.');
      }
      let resolvedCustId = cust_id;
      if (!resolvedCustId && lead_id) {
        const ld = db.prepare('SELECT name, phone FROM leads WHERE id = ?').get(lead_id);
        if (ld) {
          const matched = findCustomerByMatch(db, ld.phone, ld.name);
          if (matched) resolvedCustId = matched.id;
        }
      }
      const id = nextTableId(db, 'trips', 'id', 'TR-', 101);
      db.prepare(
        `INSERT INTO trips (id, cust_id, lead_id, template_pkg_id, title, dest, start_city, start_date, end_date, nights, adults, children, infants, rooms, trip_type, status, created_by, assigned_to, updated_by, internal_notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Planning', ?, ?, ?, ?)`
      ).run(id, resolvedCustId, lead_id, template_pkg_id, title, dest, start_city, start_date, end_date, nights, adults, children, infants, rooms, trip_type, user.n, assigned_to, user.n, internal_notes);

      const tplPkg = template_pkg_id ? db.prepare('SELECT * FROM packages WHERE id = ?').get(template_pkg_id) : null;
      const tplDays = template_pkg_id
        ? db.prepare('SELECT * FROM package_days WHERE package_id = ? ORDER BY sort_order ASC').all(template_pkg_id)
        : [];
      const dayTotal = tplDays.length || nights + 1;
      const insDay = db.prepare(
        'INSERT INTO trip_days (trip_id, sort_order, day_label, travel_date, programme, start_loc, end_loc, overnight, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      const insAct = db.prepare('INSERT INTO trip_activities (trip_day_id, title, category, notes) VALUES (?, ?, ?, ?)');
      const optId = nextTableId(db, 'quotation_options', 'id', 'OPT-', 1001);
      db.prepare(
        `INSERT INTO quotation_options (id, trip_id, option_name, star_category, adults, children, infants, rooms, is_selected, pricing_mode, markup_type, markup_val, gst_pct, round_rule)
         VALUES (?, ?, '3 Star · Standard Option', '3 Star', ?, ?, ?, ?, 1, 'margin_gst', 'pct', 12, 18, 'exact')`
      ).run(optId, id, adults, children, infants, rooms);
      const insCost = db.prepare(
        `INSERT INTO trip_cost_items (trip_id, option_id, trip_day_id, category, item_name, city, spec, meal_plan, calc_mode, qty, units, unit_rate, computed_total)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (let i = 0; i < dayTotal; i++) {
        const td = tplDays[i];
        const info = insDay.run(
          id,
          i,
          `Day ${i + 1}`,
          addDays(start_date, i),
          td ? td.title : (i === 0 ? `Arrival ${dest || title}` : i === dayTotal - 1 ? 'Departure' : `${dest || title} Sightseeing`),
          i === 0 ? start_city : (tplDays[i - 1]?.location || dest),
          td?.location || dest,
          i === dayTotal - 1 ? '' : (td?.location || dest),
          ''
        );
        const dayId = Number(info.lastInsertRowid);
        if (td?.acts_json) {
          let acts = [];
          try { acts = JSON.parse(td.acts_json); } catch {}
          for (const a of acts) insAct.run(dayId, String(a), 'Activity', '');
        }
        if (tplPkg && i < dayTotal - 1) {
          const perNight = Math.round((tplPkg.cost || 6000) / Math.max(1, dayTotal - 1));
          insCost.run(id, optId, dayId, 'hotel', tplPkg.hotel || 'Standard Hotel', td?.location || dest, 'Deluxe', 'CP', 'nightly', rooms, 1, perNight, perNight * rooms);
        }
      }
      recalculateOption(db, optId);
      logAudit(db, user.n, `Created trip plan ${id}`, title);
      logActivity(db, `Created trip plan ${id} (${title})`, 'map');
      return hydrateTrip(db, id);
    });
    json(res, 201, { trip });
  }, { perm: 'planner' });

  router.add('PATCH', '/api/planner/trips/:id', async (req, res, { params, user }) => {
    const b = await readBody(req);
    const trip = withTransaction((db) => {
      const cur = db.prepare('SELECT * FROM trips WHERE id = ?').get(params.id);
      if (!cur) throw new HttpError(404, 'Trip plan not found');
      const title = b.title !== undefined ? String(b.title || '').trim() : cur.title;
      const dest = b.dest !== undefined ? String(b.dest || '').trim() : cur.dest;
      const start_city = b.start_city !== undefined ? String(b.start_city || '').trim() : cur.start_city;
      const start_date = b.start_date !== undefined ? String(b.start_date || '').trim() : cur.start_date;
      const adults = b.adults !== undefined ? Math.max(1, Number(b.adults)) : cur.adults;
      const children = b.children !== undefined ? Math.max(0, Number(b.children)) : cur.children;
      const infants = b.infants !== undefined ? Math.max(0, Number(b.infants)) : cur.infants;
      const rooms = b.rooms !== undefined ? Math.max(1, Number(b.rooms)) : cur.rooms;
      const cust_id = b.cust_id !== undefined ? (b.cust_id || null) : cur.cust_id;
      const trip_type = b.trip_type !== undefined ? String(b.trip_type) : cur.trip_type;
      const assigned_to = b.assigned_to !== undefined ? String(b.assigned_to) : cur.assigned_to;
      const internal_notes = b.internal_notes !== undefined ? String(b.internal_notes) : cur.internal_notes;
      if (!title) throw new HttpError(400, 'Trip title cannot be empty.');

      db.prepare(
        `UPDATE trips SET cust_id=?, title=?, dest=?, start_city=?, start_date=?, adults=?, children=?, infants=?, rooms=?, trip_type=?, assigned_to=?, updated_by=?, internal_notes=?, updated_at=datetime('now') WHERE id=?`
      ).run(cust_id, title, dest, start_city, start_date, adults, children, infants, rooms, trip_type, assigned_to, user.n, internal_notes, params.id);
      resyncTripDayDates(db, params.id, start_date);
      logAudit(db, user.n, `Updated trip plan ${params.id}`, title);
      return hydrateTrip(db, params.id);
    });
    json(res, 200, { trip });
  }, { perm: 'planner' });

  router.add('DELETE', '/api/planner/trips/:id', (_req, res, { params, user }) => {
    withTransaction((db) => {
      const cur = db.prepare('SELECT id, title, booking_id FROM trips WHERE id = ?').get(params.id);
      if (!cur) throw new HttpError(404, 'Trip plan not found');
      if (cur.booking_id) throw new HttpError(409, 'Trip is linked to a confirmed booking and cannot be deleted.');
      db.prepare('DELETE FROM trips WHERE id = ?').run(params.id);
      logAudit(db, user.n, `Deleted trip plan ${params.id}`, cur.title);
    });
    json(res, 200, { ok: true });
  }, { perm: 'planner' });

  // Days CRUD & Reorder / Duplicate
  router.add('POST', '/api/planner/trips/:id/days', async (req, res, { params }) => {
    const b = await readBody(req);
    const trip = withTransaction((db) => {
      const t = db.prepare('SELECT * FROM trips WHERE id = ?').get(params.id);
      if (!t) throw new HttpError(404, 'Trip not found');
      const count = db.prepare('SELECT COUNT(*) AS n FROM trip_days WHERE trip_id = ?').get(params.id).n;
      db.prepare(
        'INSERT INTO trip_days (trip_id, sort_order, day_label, travel_date, programme, start_loc, end_loc, overnight, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(params.id, count, `Day ${count + 1}`, addDays(t.start_date, count), String(b.programme || `Day ${count + 1} Plan`), String(b.start_loc || t.dest), String(b.end_loc || t.dest), String(b.overnight || ''), String(b.notes || ''));
      resyncTripDayDates(db, params.id, t.start_date);
      return hydrateTrip(db, params.id);
    });
    json(res, 201, { trip });
  }, { perm: 'planner' });

  router.add('PATCH', '/api/planner/trips/:id/days/:dayId', async (req, res, { params, user }) => {
    const b = await readBody(req);
    const trip = withTransaction((db) => {
      const cur = db.prepare('SELECT * FROM trip_days WHERE id = ? AND trip_id = ?').get(Number(params.dayId), params.id);
      if (!cur) throw new HttpError(404, 'Trip day not found');
      db.prepare(
        'UPDATE trip_days SET programme=?, start_loc=?, end_loc=?, overnight=?, notes=? WHERE id=?'
      ).run(
        b.programme !== undefined ? String(b.programme) : cur.programme,
        b.start_loc !== undefined ? String(b.start_loc) : cur.start_loc,
        b.end_loc !== undefined ? String(b.end_loc) : cur.end_loc,
        b.overnight !== undefined ? String(b.overnight) : cur.overnight,
        b.notes !== undefined ? String(b.notes) : cur.notes,
        cur.id
      );
      if (Array.isArray(b.activities)) {
        db.prepare('DELETE FROM trip_activities WHERE trip_day_id = ?').run(cur.id);
        const insAct = db.prepare('INSERT INTO trip_activities (trip_day_id, title, category, notes) VALUES (?, ?, ?, ?)');
        for (const a of b.activities) {
          const ttl = String(typeof a === 'string' ? a : a.title || '').trim();
          if (ttl) insAct.run(cur.id, ttl, String(a.category || 'Activity'), String(a.notes || ''));
        }
      }
      db.prepare("UPDATE trips SET updated_by=?, updated_at=datetime('now') WHERE id=?").run(user.n, params.id);
      return hydrateTrip(db, params.id);
    });
    json(res, 200, { trip });
  }, { perm: 'planner' });

  router.add('POST', '/api/planner/trips/:id/days/:dayId/duplicate', (_req, res, { params, user }) => {
    const trip = withTransaction((db) => {
      const t = db.prepare('SELECT * FROM trips WHERE id = ?').get(params.id);
      const src = db.prepare('SELECT * FROM trip_days WHERE id = ? AND trip_id = ?').get(Number(params.dayId), params.id);
      if (!t || !src) throw new HttpError(404, 'Trip day not found');
      const days = db.prepare('SELECT id FROM trip_days WHERE trip_id = ? ORDER BY sort_order ASC, id ASC').all(params.id);
      const insertAt = src.sort_order + 1;
      db.prepare('UPDATE trip_days SET sort_order = sort_order + 1 WHERE trip_id = ? AND sort_order >= ?').run(params.id, insertAt);
      const info = db.prepare(
        'INSERT INTO trip_days (trip_id, sort_order, day_label, travel_date, programme, start_loc, end_loc, overnight, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(params.id, insertAt, `Day ${insertAt + 1}`, t.start_date, src.programme + ' (Copy)', src.start_loc, src.end_loc, src.overnight, src.notes);
      const newDayId = Number(info.lastInsertRowid);
      const acts = db.prepare('SELECT * FROM trip_activities WHERE trip_day_id = ?').all(src.id);
      const insAct = db.prepare('INSERT INTO trip_activities (trip_day_id, title, category, notes) VALUES (?, ?, ?, ?)');
      for (const a of acts) insAct.run(newDayId, a.title, a.category, a.notes);
      resyncTripDayDates(db, params.id, t.start_date);
      db.prepare("UPDATE trips SET updated_by=?, updated_at=datetime('now') WHERE id=?").run(user.n, params.id);
      return hydrateTrip(db, params.id);
    });
    json(res, 201, { trip });
  }, { perm: 'planner' });

  router.add('DELETE', '/api/planner/trips/:id/days/:dayId', (_req, res, { params }) => {
    const trip = withTransaction((db) => {
      const t = db.prepare('SELECT * FROM trips WHERE id = ?').get(params.id);
      if (!t) throw new HttpError(404, 'Trip not found');
      const count = db.prepare('SELECT COUNT(*) AS n FROM trip_days WHERE trip_id = ?').get(params.id).n;
      if (count <= 1) throw new HttpError(400, 'At least one day must remain on the trip.');
      db.prepare('UPDATE trip_cost_items SET trip_day_id = NULL WHERE trip_day_id = ?').run(Number(params.dayId));
      db.prepare('DELETE FROM trip_days WHERE id = ? AND trip_id = ?').run(Number(params.dayId), params.id);
      resyncTripDayDates(db, params.id, t.start_date);
      return hydrateTrip(db, params.id);
    });
    json(res, 200, { trip });
  }, { perm: 'planner' });

  router.add('PUT', '/api/planner/trips/:id/days/reorder', async (req, res, { params }) => {
    const b = await readBody(req);
    const from = Number(b.from);
    const to = Number(b.to);
    const trip = withTransaction((db) => {
      const t = db.prepare('SELECT * FROM trips WHERE id = ?').get(params.id);
      if (!t) throw new HttpError(404, 'Trip not found');
      const days = db.prepare('SELECT id FROM trip_days WHERE trip_id = ? ORDER BY sort_order ASC, id ASC').all(params.id);
      if (from < 0 || to < 0 || from >= days.length || to >= days.length) {
        throw new HttpError(400, 'Invalid day position.');
      }
      const [moved] = days.splice(from, 1);
      days.splice(to, 0, moved);
      const upd = db.prepare('UPDATE trip_days SET sort_order = ?, day_label = ?, travel_date = ? WHERE id = ?');
      days.forEach((d, idx) => upd.run(idx, `Day ${idx + 1}`, addDays(t.start_date, idx), d.id));
      return hydrateTrip(db, params.id);
    });
    json(res, 200, { trip });
  }, { perm: 'planner' });

  // Independent Options + Granular Cost Items
  router.add('POST', '/api/planner/trips/:id/options', async (req, res, { params, user }) => {
    const b = await readBody(req);
    const trip = withTransaction((db) => {
      const t = db.prepare('SELECT * FROM trips WHERE id = ?').get(params.id);
      if (!t) throw new HttpError(404, 'Trip not found');
      const id = nextTableId(db, 'quotation_options', 'id', 'OPT-', 1001);
      const src = b.duplicateOptionId
        ? db.prepare('SELECT * FROM quotation_options WHERE id = ? AND trip_id = ?').get(b.duplicateOptionId, params.id)
        : null;
      if (src) {
        db.prepare(
          `INSERT INTO quotation_options (id, trip_id, option_name, star_category, adults, children, infants, rooms, is_selected, pricing_mode, markup_type, markup_val, gst_pct, discount, single_supp, child_rate_pct, infant_fee, extra_room_charge, round_rule)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, params.id, String(b.option_name || src.option_name + ' (Copy)'), String(b.star_category || src.star_category), src.adults, src.children, src.infants, src.rooms, src.pricing_mode, src.markup_type, src.markup_val, src.gst_pct, src.discount, src.single_supp, src.child_rate_pct, src.infant_fee, src.extra_room_charge, src.round_rule);
        const srcItems = db.prepare('SELECT * FROM trip_cost_items WHERE option_id = ?').all(src.id);
        const ins = db.prepare(
          `INSERT INTO trip_cost_items (trip_id, option_id, trip_day_id, category, vendor_id, rate_card_id, item_name, city, spec, meal_plan, calc_mode, qty, units, unit_rate, driver_allowance, toll, parking, extra_charge, override_total, computed_total, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const it of srcItems) {
          ins.run(params.id, id, it.trip_day_id, it.category, it.vendor_id, it.rate_card_id, it.item_name, it.city, it.spec, it.meal_plan, it.calc_mode, it.qty, it.units, it.unit_rate, it.driver_allowance, it.toll, it.parking, it.extra_charge, it.override_total, it.computed_total, it.notes);
        }
      } else {
        db.prepare(
          `INSERT INTO quotation_options (id, trip_id, option_name, star_category, adults, children, infants, rooms, is_selected, pricing_mode, markup_type, markup_val, gst_pct, round_rule)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'pct', 12, 18, 'exact')`
        ).run(id, params.id, String(b.option_name || '4 Star Option'), String(b.star_category || '4 Star'), Number(b.adults || t.adults), Number(b.children || t.children), Number(b.infants || t.infants), Number(b.rooms || t.rooms), String(b.pricing_mode || 'margin_gst'));
      }
      recalculateOption(db, id);
      logAudit(db, user.n, `Added option ${id} to trip ${params.id}`, b.option_name || id);
      return hydrateTrip(db, params.id);
    });
    json(res, 201, { trip });
  }, { perm: 'planner' });

  router.add('PATCH', '/api/planner/trips/:id/options/:optId', async (req, res, { params, user }) => {
    const b = await readBody(req);
    const trip = withTransaction((db) => {
      const cur = db.prepare('SELECT * FROM quotation_options WHERE id = ? AND trip_id = ?').get(params.optId, params.id);
      if (!cur) throw new HttpError(404, 'Option not found');
      if (b.is_selected) {
        db.prepare('UPDATE quotation_options SET is_selected = 0 WHERE trip_id = ?').run(params.id);
      }
      db.prepare(
        `UPDATE quotation_options
         SET option_name=?, star_category=?, adults=?, children=?, infants=?, rooms=?, is_selected=?, pricing_mode=?, markup_type=?, markup_val=?, gst_pct=?, discount=?, single_supp=?, child_rate_pct=?, infant_fee=?, extra_room_charge=?, round_rule=?, manual_per_adult=?
         WHERE id=?`
      ).run(
        b.option_name !== undefined ? String(b.option_name) : cur.option_name,
        b.star_category !== undefined ? String(b.star_category) : cur.star_category,
        b.adults !== undefined ? Math.max(1, Number(b.adults)) : cur.adults,
        b.children !== undefined ? Math.max(0, Number(b.children)) : cur.children,
        b.infants !== undefined ? Math.max(0, Number(b.infants)) : cur.infants,
        b.rooms !== undefined ? Math.max(1, Number(b.rooms)) : cur.rooms,
        b.is_selected !== undefined ? (b.is_selected ? 1 : 0) : cur.is_selected,
        b.pricing_mode !== undefined ? String(b.pricing_mode) : cur.pricing_mode,
        b.markup_type !== undefined ? String(b.markup_type) : cur.markup_type,
        b.markup_val !== undefined ? Math.max(0, Number(b.markup_val)) : cur.markup_val,
        b.gst_pct !== undefined ? Math.max(0, Number(b.gst_pct)) : cur.gst_pct,
        b.discount !== undefined ? Math.max(0, Number(b.discount)) : cur.discount,
        b.single_supp !== undefined ? Math.max(0, Number(b.single_supp)) : cur.single_supp,
        b.child_rate_pct !== undefined ? Math.min(100, Math.max(0, Number(b.child_rate_pct))) : cur.child_rate_pct,
        b.infant_fee !== undefined ? Math.max(0, Number(b.infant_fee)) : cur.infant_fee,
        b.extra_room_charge !== undefined ? Math.max(0, Number(b.extra_room_charge)) : cur.extra_room_charge,
        b.round_rule !== undefined ? String(b.round_rule) : cur.round_rule,
        b.manual_per_adult !== undefined ? (Number(b.manual_per_adult) > 0 ? Math.round(Number(b.manual_per_adult)) : null) : cur.manual_per_adult,
        cur.id
      );
      recalculateOption(db, cur.id);
      logAudit(db, user.n, `Updated costing rules on ${cur.id}`, params.id);
      return hydrateTrip(db, params.id);
    });
    json(res, 200, { trip });
  }, { perm: 'planner' });

  router.add('DELETE', '/api/planner/trips/:id/options/:optId', (_req, res, { params }) => {
    const trip = withTransaction((db) => {
      const cnt = db.prepare('SELECT COUNT(*) AS n FROM quotation_options WHERE trip_id = ?').get(params.id).n;
      if (cnt <= 1) throw new HttpError(400, 'At least one costing option must remain on the trip.');
      db.prepare('DELETE FROM quotation_options WHERE id = ? AND trip_id = ?').run(params.optId, params.id);
      const first = db.prepare('SELECT id FROM quotation_options WHERE trip_id = ? LIMIT 1').get(params.id);
      if (first) db.prepare('UPDATE quotation_options SET is_selected = 1 WHERE id = ?').run(first.id);
      return hydrateTrip(db, params.id);
    });
    json(res, 200, { trip });
  }, { perm: 'planner' });

  router.add('PUT', '/api/planner/trips/:id/options/:optId/costs', async (req, res, { params, user }) => {
    const b = await readBody(req);
    const items = Array.isArray(b.items) ? b.items : [];
    const trip = withTransaction((db) => {
      const cur = db.prepare('SELECT id FROM quotation_options WHERE id = ? AND trip_id = ?').get(params.optId, params.id);
      if (!cur) throw new HttpError(404, 'Option not found');
      db.prepare('DELETE FROM trip_cost_items WHERE option_id = ?').run(cur.id);
      const ins = db.prepare(
        `INSERT INTO trip_cost_items (trip_id, option_id, trip_day_id, category, vendor_id, rate_card_id, item_name, city, spec, meal_plan, calc_mode, qty, units, unit_rate, driver_allowance, toll, parking, extra_charge, override_total, computed_total, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const raw of items) {
        const comp = computeCostItem(raw);
        ins.run(
          params.id,
          cur.id,
          raw.trip_day_id ? Number(raw.trip_day_id) : null,
          String(raw.category || 'other'),
          raw.vendor_id || null,
          raw.rate_card_id || null,
          String(raw.item_name || ''),
          String(raw.city || ''),
          String(raw.spec || ''),
          String(raw.meal_plan || ''),
          String(raw.calc_mode || 'lump_sum'),
          Math.max(0, Number(raw.qty ?? 1)),
          Math.max(0, Number(raw.units ?? 1)),
          Math.max(0, Number(raw.unit_rate || 0)),
          Math.max(0, Number(raw.driver_allowance || 0)),
          Math.max(0, Number(raw.toll || 0)),
          Math.max(0, Number(raw.parking || 0)),
          Math.max(0, Number(raw.extra_charge || 0)),
          raw.override_total !== null && raw.override_total !== undefined && raw.override_total !== '' ? Math.max(0, Number(raw.override_total)) : null,
          comp.computed_total,
          String(raw.notes || '')
        );
      }
      recalculateOption(db, cur.id);
      db.prepare("UPDATE trips SET updated_by=?, updated_at=datetime('now') WHERE id=?").run(user.n, params.id);
      logAudit(db, user.n, `Saved cost breakdown for ${cur.id}`, `${items.length} line items`);
      return hydrateTrip(db, params.id);
    });
    json(res, 200, { trip });
  }, { perm: 'planner' });

  // Employee Workflow: Comments, Cost Verification, Manager Approval
  router.add('POST', '/api/planner/trips/:id/comments', async (req, res, { params, user }) => {
    const b = await readBody(req);
    const comment = String(b.comment || '').trim();
    if (!comment) throw new HttpError(400, 'Comment text is required.');
    const trip = withTransaction((db) => {
      if (!db.prepare('SELECT 1 FROM trips WHERE id = ?').get(params.id)) throw new HttpError(404, 'Trip not found');
      db.prepare('INSERT INTO trip_comments (trip_id, author_id, author_name, comment, kind) VALUES (?, ?, ?, ?, ?)')
        .run(params.id, user.id, user.n, comment, String(b.kind || 'comment'));
      return hydrateTrip(db, params.id);
    });
    json(res, 201, { trip });
  }, { perm: 'planner' });

  router.add('POST', '/api/planner/trips/:id/verify', (_req, res, { params, user }) => {
    const trip = withTransaction((db) => {
      const t = db.prepare('SELECT id, title FROM trips WHERE id = ?').get(params.id);
      if (!t) throw new HttpError(404, 'Trip not found');
      db.prepare("UPDATE trips SET status='Cost Verified', verified_by=?, verified_at=datetime('now'), updated_by=? WHERE id=?")
        .run(user.n, user.n, params.id);
      db.prepare('INSERT INTO trip_comments (trip_id, author_id, author_name, comment, kind) VALUES (?, ?, ?, ?, ?)')
        .run(params.id, user.id, user.n, 'Verified hotel, transport, and tax costing formulas.', 'verification');
      logAudit(db, user.n, `Cost-verified trip ${params.id}`, t.title);
      return hydrateTrip(db, params.id);
    });
    json(res, 200, { trip });
  }, { perm: 'planner' });

  router.add('POST', '/api/planner/trips/:id/approve', (_req, res, { params, user }) => {
    if (!['Owner', 'Sales manager'].includes(user.role)) {
      throw new HttpError(403, 'Only Owner or Sales manager can grant manager approval.');
    }
    const trip = withTransaction((db) => {
      const t = db.prepare('SELECT id, title FROM trips WHERE id = ?').get(params.id);
      if (!t) throw new HttpError(404, 'Trip not found');
      db.prepare("UPDATE trips SET status='Approved', approved_by=?, approved_at=datetime('now'), updated_by=? WHERE id=?")
        .run(user.n, user.n, params.id);
      db.prepare('INSERT INTO trip_comments (trip_id, author_id, author_name, comment, kind) VALUES (?, ?, ?, ?, ?)')
        .run(params.id, user.id, user.n, 'Manager approved trip costing for quotation publishing.', 'approval');
      logAudit(db, user.n, `Manager-approved trip ${params.id}`, t.title);
      return hydrateTrip(db, params.id);
    });
    json(res, 200, { trip });
  }, { perm: 'planner' });

  // Publish Trip Plan -> Multi-Option Quotation (+ optional immutable Sent snapshot)
  router.add('POST', '/api/planner/trips/:id/publish-quote', async (req, res, { params, user }) => {
    const b = await readBody(req);
    const status = String(b.status || 'Draft');
    const out = withTransaction((db) => {
      const trip = hydrateTrip(db, params.id);
      if (!trip) throw new HttpError(404, 'Trip plan not found');
      const cust = trip.cust_id ? db.prepare('SELECT name, phone FROM customers WHERE id = ?').get(trip.cust_id) : null;
      const qName = String(b.name || (cust ? `${trip.title} · ${cust.name}` : trip.title));
      const qPhone = String(b.phone || cust?.phone || '');
      const pkgId = trip.template_pkg_id || db.prepare('SELECT id FROM packages LIMIT 1').get()?.id || 'P1';
      const sheet = tripToQuoteSheet(db, trip.id);
      const selOpt = sheet.options[sheet.selectedOpt || 0];
      const existingQ = db.prepare('SELECT * FROM quotations WHERE trip_id = ? AND locked = 0 ORDER BY rowid DESC LIMIT 1').get(trip.id);

      let qId;
      let version = 1;
      if (existingQ) {
        qId = existingQ.id;
        version = existingQ.version;
        db.prepare(
          `UPDATE quotations SET name=?, phone=?, pkg_id=?, pax=?, travel_date=?, gst=?, total=?, status=?, created_at=?, lead_id=?, sheet_json=?, locked=? WHERE id=?`
        ).run(qName, qPhone, pkgId, selOpt.pax, trip.start_date, selOpt.gstPct, selOpt.total, status, TODAY, trip.lead_id, JSON.stringify(sheet), status === 'Sent' ? 1 : 0, qId);
      } else {
        const lastVer = db.prepare('SELECT MAX(version) AS mv FROM quotations WHERE trip_id = ?').get(trip.id)?.mv || 0;
        version = lastVer + 1;
        qId = nextTableId(db, 'quotations', 'id', 'Q-', 2050);
        db.prepare(
          `INSERT INTO quotations (id, name, phone, pkg_id, pax, travel_date, add_json, disc, gst, terms, total, status, version, created_at, done, lead_id, sheet_json, trip_id, locked, verified_by, approved_by)
           VALUES (?, ?, ?, ?, ?, ?, '{}', 0, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`
        ).run(qId, qName, qPhone, pkgId, selOpt.pax, trip.start_date, selOpt.gstPct, String(b.terms || '30% advance to confirm, balance 7 days before travel.'), selOpt.total, status, version, TODAY, trip.lead_id, JSON.stringify(sheet), trip.id, status === 'Sent' ? 1 : 0, trip.verified_by, trip.approved_by);
      }

      if (status === 'Sent') {
        const snapId = nextTableId(db, 'quotation_snapshots', 'id', 'SNP-', 1);
        db.prepare(
          'INSERT INTO quotation_snapshots (id, quote_id, version, option_id, snapshot_json, created_by) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(snapId, qId, version, selOpt.id || '', JSON.stringify({ name: qName, phone: qPhone, pkg: pkgId, pax: selOpt.pax, date: trip.start_date, gst: selOpt.gstPct, total: selOpt.total, sheet }), user.n);
      }

      db.prepare("UPDATE trips SET status='Quoted', updated_by=? WHERE id=?").run(user.n, trip.id);
      logAudit(db, user.n, `Published quotation ${qId} (v${version}) from trip ${trip.id}`, status);
      return {
        trip: hydrateTrip(db, trip.id),
        quote: {
          id: qId, name: qName, phone: qPhone, pkg: pkgId, pax: selOpt.pax, date: trip.start_date,
          add: {}, disc: 0, gst: selOpt.gstPct, total: selOpt.total, status, v: version, d: TODAY,
          done: false, lead: trip.lead_id, trip_id: trip.id, locked: status === 'Sent', sheet,
        },
      };
    });
    json(res, 201, out);
  }, { perm: 'planner' });
}
