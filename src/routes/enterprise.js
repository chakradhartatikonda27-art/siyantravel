import { withTransaction, getDb } from '../../db/database.js';
import {
  addDays,
  calcPanTcs,
  fd,
  fxToInr,
  HttpError,
  inr,
  json,
  logActivity,
  logAudit,
  nextTableId,
  normalizePhone,
  parseIntegrations,
  parseWebsiteCms,
  pickLeadOwner,
  readBody,
  TODAY,
  waAutoDb,
} from '../helpers.js';
import { hydrateSettings } from './bootstrap.js';

export function registerEnterpriseRoutes(router) {
  // ── 1. STAFF TO-DO TASKS ────────────────────────────────────────────
  router.add('GET', '/api/todos', (_req, res) => {
    const db = getDb();
    const todos = db
      .prepare("SELECT * FROM todos ORDER BY CASE WHEN status = 'Done' THEN 1 ELSE 0 END, due_date ASC, rowid DESC")
      .all();
    json(res, 200, { todos });
  }, { auth: true });

  router.add('POST', '/api/todos', async (req, res, { user }) => {
    const b = await readBody(req);
    const title = String(b.title || '').trim();
    if (!title) throw new HttpError(400, 'Task title is required.');
    const todo = withTransaction((db) => {
      const id = nextTableId(db, 'todos', 'id', 'TD', 1);
      const owner = String(b.owner || user.n || 'Kiran').trim();
      const dueDate = String(b.due_date || b.dueDate || TODAY).trim();
      const priority = ['High', 'Normal', 'Low'].includes(b.priority) ? b.priority : 'Normal';
      const status = ['Open', 'In Progress', 'Done'].includes(b.status) ? b.status : 'Open';
      const entityType = String(b.entity_type || b.entityType || '').trim();
      const entityId = String(b.entity_id || b.entityId || '').trim();
      const notes = String(b.notes || '').trim();
      db.prepare(
        `INSERT INTO todos (id, title, owner, due_date, priority, status, entity_type, entity_id, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, title, owner, dueDate, priority, status, entityType, entityId, notes);
      logAudit(db, user.n, `Created To-Do "${title}"`, id);
      return db.prepare('SELECT * FROM todos WHERE id = ?').get(id);
    });
    json(res, 201, { todo });
  }, { auth: true });

  router.add('PATCH', '/api/todos/:id', async (req, res, { params, user }) => {
    const b = await readBody(req);
    const todo = withTransaction((db) => {
      const cur = db.prepare('SELECT * FROM todos WHERE id = ?').get(params.id);
      if (!cur) throw new HttpError(404, 'To-Do task not found.');
      const title = b.title !== undefined ? String(b.title).trim() || cur.title : cur.title;
      const owner = b.owner !== undefined ? String(b.owner).trim() || cur.owner : cur.owner;
      const dueDate = b.due_date !== undefined ? String(b.due_date).trim() : (b.dueDate !== undefined ? String(b.dueDate).trim() : cur.due_date);
      const priority = b.priority !== undefined ? String(b.priority) : cur.priority;
      const status = b.status !== undefined ? String(b.status) : cur.status;
      const notes = b.notes !== undefined ? String(b.notes) : cur.notes;
      db.prepare('UPDATE todos SET title=?, owner=?, due_date=?, priority=?, status=?, notes=? WHERE id=?').run(
        title, owner, dueDate, priority, status, notes, params.id
      );
      if (status !== cur.status) {
        logAudit(db, user.n, `Marked task "${title}" ${status}`, params.id);
      }
      return db.prepare('SELECT * FROM todos WHERE id = ?').get(params.id);
    });
    json(res, 200, { todo });
  }, { auth: true });

  router.add('DELETE', '/api/todos/:id', (_req, res, { params, user }) => {
    withTransaction((db) => {
      const cur = db.prepare('SELECT id, title FROM todos WHERE id = ?').get(params.id);
      if (!cur) throw new HttpError(404, 'To-Do task not found.');
      db.prepare('DELETE FROM todos WHERE id = ?').run(params.id);
      logAudit(db, user.n, `Deleted To-Do "${cur.title}"`, params.id);
    });
    json(res, 200, { ok: true });
  }, { auth: true });

  // ── 2. VISA MASTERS ─────────────────────────────────────────────────
  router.add('GET', '/api/visas', (_req, res) => {
    const db = getDb();
    const visas = db
      .prepare('SELECT * FROM visa_masters ORDER BY country ASC')
      .all()
      .map((v) => ({
        ...v,
        active: !!v.active,
        checklist: (() => { try { return JSON.parse(v.checklist_json || '[]'); } catch { return []; } })(),
      }));
    json(res, 200, { visas });
  }, { auth: true });

  router.add('POST', '/api/visas', async (req, res, { user }) => {
    const b = await readBody(req);
    const country = String(b.country || '').trim();
    if (!country) throw new HttpError(400, 'Country name is required.');
    const visa = withTransaction((db) => {
      const id = nextTableId(db, 'visa_masters', 'id', 'VM', 1);
      const visaType = String(b.visa_type || b.visaType || 'Tourist E-Visa').trim();
      const procDays = Math.max(1, Number(b.processing_days ?? b.processingDays ?? 5));
      const feeInr = Math.max(0, Number(b.fee_inr ?? b.feeInr ?? 0));
      const serviceFee = Math.max(0, Number(b.service_fee ?? b.serviceFee ?? 1000));
      const validity = String(b.validity || '30 Days').trim();
      const checklist = Array.isArray(b.checklist)
        ? b.checklist.map((x) => String(x).trim()).filter(Boolean)
        : String(b.checklist || '').split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
      const notes = String(b.notes || '').trim();
      db.prepare(
        `INSERT INTO visa_masters (id, country, visa_type, processing_days, fee_inr, service_fee, validity, checklist_json, notes, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      ).run(id, country, visaType, procDays, feeInr, serviceFee, validity, JSON.stringify(checklist), notes);
      logAudit(db, user.n, `Added Visa Master for ${country}`, id);
      const row = db.prepare('SELECT * FROM visa_masters WHERE id = ?').get(id);
      return { ...row, active: !!row.active, checklist };
    });
    json(res, 201, { visa });
  }, { perm: ['packages', 'quotations', 'planner'] });

  router.add('PATCH', '/api/visas/:id', async (req, res, { params, user }) => {
    const b = await readBody(req);
    const visa = withTransaction((db) => {
      const cur = db.prepare('SELECT * FROM visa_masters WHERE id = ?').get(params.id);
      if (!cur) throw new HttpError(404, 'Visa master not found.');
      const country = b.country !== undefined ? String(b.country).trim() || cur.country : cur.country;
      const visaType = b.visa_type !== undefined ? String(b.visa_type).trim() : (b.visaType !== undefined ? String(b.visaType).trim() : cur.visa_type);
      const procDays = b.processing_days !== undefined ? Number(b.processing_days) : (b.processingDays !== undefined ? Number(b.processingDays) : cur.processing_days);
      const feeInr = b.fee_inr !== undefined ? Number(b.fee_inr) : (b.feeInr !== undefined ? Number(b.feeInr) : cur.fee_inr);
      const serviceFee = b.service_fee !== undefined ? Number(b.service_fee) : (b.serviceFee !== undefined ? Number(b.serviceFee) : cur.service_fee);
      const validity = b.validity !== undefined ? String(b.validity).trim() : cur.validity;
      const checklist = b.checklist !== undefined
        ? (Array.isArray(b.checklist) ? b.checklist.map((x) => String(x).trim()).filter(Boolean) : String(b.checklist).split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean))
        : (() => { try { return JSON.parse(cur.checklist_json || '[]'); } catch { return []; } })();
      const notes = b.notes !== undefined ? String(b.notes) : cur.notes;
      const active = b.active !== undefined ? (b.active ? 1 : 0) : cur.active;
      db.prepare(
        `UPDATE visa_masters SET country=?, visa_type=?, processing_days=?, fee_inr=?, service_fee=?, validity=?, checklist_json=?, notes=?, active=? WHERE id=?`
      ).run(country, visaType, procDays, feeInr, serviceFee, validity, JSON.stringify(checklist), notes, active, params.id);
      logAudit(db, user.n, `Updated Visa Master ${country}`, params.id);
      const row = db.prepare('SELECT * FROM visa_masters WHERE id = ?').get(params.id);
      return { ...row, active: !!row.active, checklist };
    });
    json(res, 200, { visa });
  }, { perm: ['packages', 'quotations', 'planner'] });

  router.add('DELETE', '/api/visas/:id', (_req, res, { params, user }) => {
    withTransaction((db) => {
      const cur = db.prepare('SELECT id, country FROM visa_masters WHERE id = ?').get(params.id);
      if (!cur) throw new HttpError(404, 'Visa master not found.');
      db.prepare('DELETE FROM visa_masters WHERE id = ?').run(params.id);
      logAudit(db, user.n, `Deleted Visa Master ${cur.country}`, params.id);
    });
    json(res, 200, { ok: true });
  }, { perm: ['packages', 'quotations', 'planner'] });

  // ── 3. CONTRACTING INVENTORY, ALLOTMENT, SPLIT-STAY & MULTI-CURRENCY ─
  router.add('GET', '/api/contracting', (_req, res) => {
    const db = getDb();
    const items = db.prepare('SELECT * FROM inventory_masters ORDER BY kind ASC, city ASC, name ASC').all().map((r) => ({ ...r, active: !!r.active }));
    json(res, 200, { items });
  }, { auth: true });

  router.add('POST', '/api/contracting', async (req, res, { user }) => {
    const b = await readBody(req);
    const name = String(b.name || '').trim();
    if (!name) throw new HttpError(400, 'Inventory item name is required.');
    const item = withTransaction((db) => {
      const id = nextTableId(db, 'inventory_masters', 'id', 'IM', 1);
      const kind = ['hotel', 'sightseeing', 'transfer'].includes(b.kind) ? b.kind : 'hotel';
      const city = String(b.city || '').trim();
      const country = String(b.country || 'India').trim();
      const currency = String(b.currency || 'INR').toUpperCase();
      const weekday = Number(b.weekday_rate ?? b.weekdayRate ?? 0);
      const weekend = Number(b.weekend_rate ?? b.weekendRate ?? weekday);
      const peak = Number(b.peak_rate ?? b.peakRate ?? weekend);
      const mealPlan = String(b.meal_plan || b.mealPlan || 'CP').trim();
      const allotTotal = Math.max(0, Number(b.allotment_total ?? b.allotmentTotal ?? 0));
      const allotUsed = Math.max(0, Number(b.allotment_used ?? b.allotmentUsed ?? 0));
      const minNights = Math.max(1, Number(b.min_nights ?? b.minNights ?? 1));
      const promoType = String(b.promo_type || b.promoType || '').trim();
      const promoVal = Math.max(0, Number(b.promo_val ?? b.promoVal ?? 0));
      const promoNote = String(b.promo_note || b.promoNote || '').trim();
      const vendorId = String(b.vendor_id || b.vendorId || '').trim();
      const splitPairId = String(b.split_pair_id || b.splitPairId || '').trim();
      const notes = String(b.notes || '').trim();
      db.prepare(
        `INSERT INTO inventory_masters (id, kind, name, city, country, currency, weekday_rate, weekend_rate, peak_rate, meal_plan, allotment_total, allotment_used, min_nights, promo_type, promo_val, promo_note, vendor_id, split_pair_id, notes, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      ).run(id, kind, name, city, country, currency, weekday, weekend, peak, mealPlan, allotTotal, allotUsed, minNights, promoType, promoVal, promoNote, vendorId, splitPairId, notes);
      logAudit(db, user.n, `Added ${kind} contract "${name}" (${currency})`, id);
      const row = db.prepare('SELECT * FROM inventory_masters WHERE id = ?').get(id);
      return { ...row, active: !!row.active };
    });
    json(res, 201, { item });
  }, { perm: ['vendors', 'packages', 'planner'] });

  router.add('PATCH', '/api/contracting/:id', async (req, res, { params, user }) => {
    const b = await readBody(req);
    const item = withTransaction((db) => {
      const cur = db.prepare('SELECT * FROM inventory_masters WHERE id = ?').get(params.id);
      if (!cur) throw new HttpError(404, 'Contract inventory item not found.');
      const next = {
        name: b.name !== undefined ? String(b.name).trim() || cur.name : cur.name,
        city: b.city !== undefined ? String(b.city).trim() : cur.city,
        country: b.country !== undefined ? String(b.country).trim() : cur.country,
        currency: b.currency !== undefined ? String(b.currency).toUpperCase() : cur.currency,
        weekday_rate: b.weekday_rate !== undefined ? Number(b.weekday_rate) : (b.weekdayRate !== undefined ? Number(b.weekdayRate) : cur.weekday_rate),
        weekend_rate: b.weekend_rate !== undefined ? Number(b.weekend_rate) : (b.weekendRate !== undefined ? Number(b.weekendRate) : cur.weekend_rate),
        peak_rate: b.peak_rate !== undefined ? Number(b.peak_rate) : (b.peakRate !== undefined ? Number(b.peakRate) : cur.peak_rate),
        meal_plan: b.meal_plan !== undefined ? String(b.meal_plan) : (b.mealPlan !== undefined ? String(b.mealPlan) : cur.meal_plan),
        allotment_total: b.allotment_total !== undefined ? Number(b.allotment_total) : (b.allotmentTotal !== undefined ? Number(b.allotmentTotal) : cur.allotment_total),
        allotment_used: b.allotment_used !== undefined ? Number(b.allotment_used) : (b.allotmentUsed !== undefined ? Number(b.allotmentUsed) : cur.allotment_used),
        min_nights: b.min_nights !== undefined ? Math.max(1, Number(b.min_nights)) : (b.minNights !== undefined ? Math.max(1, Number(b.minNights)) : cur.min_nights),
        promo_type: b.promo_type !== undefined ? String(b.promo_type) : (b.promoType !== undefined ? String(b.promoType) : cur.promo_type),
        promo_val: b.promo_val !== undefined ? Number(b.promo_val) : (b.promoVal !== undefined ? Number(b.promoVal) : cur.promo_val),
        promo_note: b.promo_note !== undefined ? String(b.promo_note) : (b.promoNote !== undefined ? String(b.promoNote) : cur.promo_note),
        split_pair_id: b.split_pair_id !== undefined ? String(b.split_pair_id) : cur.split_pair_id,
        notes: b.notes !== undefined ? String(b.notes) : cur.notes,
        active: b.active !== undefined ? (b.active ? 1 : 0) : cur.active,
      };
      db.prepare(
        `UPDATE inventory_masters SET name=?, city=?, country=?, currency=?, weekday_rate=?, weekend_rate=?, peak_rate=?, meal_plan=?, allotment_total=?, allotment_used=?, min_nights=?, promo_type=?, promo_val=?, promo_note=?, split_pair_id=?, notes=?, active=? WHERE id=?`
      ).run(
        next.name, next.city, next.country, next.currency, next.weekday_rate, next.weekend_rate, next.peak_rate,
        next.meal_plan, next.allotment_total, next.allotment_used, next.min_nights, next.promo_type, next.promo_val,
        next.promo_note, next.split_pair_id, next.notes, next.active, params.id
      );
      logAudit(db, user.n, `Updated contract inventory "${next.name}"`, params.id);
      const row = db.prepare('SELECT * FROM inventory_masters WHERE id = ?').get(params.id);
      return { ...row, active: !!row.active };
    });
    json(res, 200, { item });
  }, { perm: ['vendors', 'packages', 'planner'] });

  router.add('DELETE', '/api/contracting/:id', (_req, res, { params, user }) => {
    withTransaction((db) => {
      const cur = db.prepare('SELECT id, name FROM inventory_masters WHERE id = ?').get(params.id);
      if (!cur) throw new HttpError(404, 'Contract inventory item not found.');
      db.prepare('DELETE FROM inventory_masters WHERE id = ?').run(params.id);
      logAudit(db, user.n, `Deleted contract "${cur.name}"`, params.id);
    });
    json(res, 200, { ok: true });
  }, { perm: ['vendors', 'packages', 'planner'] });

  router.add('POST', '/api/contracting/build-quote', async (req, res) => {
    const b = await readBody(req);
    const itemsReq = Array.isArray(b.items) ? b.items : [];
    if (!itemsReq.length) throw new HttpError(400, 'Select at least one contracted item.');
    const applyPromo = b.applyPromo !== false;
    const db = getDb();
    const ws = db.prepare('SELECT integrations_json FROM workspace_settings WHERE id = 1').get();
    const fxMap = parseIntegrations(ws?.integrations_json).fx;

    const lines = [];
    const warnings = [];
    let baseInr = 0;

    for (const reqItem of itemsReq) {
      const row = db.prepare('SELECT * FROM inventory_masters WHERE id = ?').get(String(reqItem.id || ''));
      if (!row) continue;
      const tier = reqItem.rateTier === 'peak' ? 'peak' : reqItem.rateTier === 'weekend' ? 'weekend' : 'weekday';
      const unitRate = tier === 'peak' ? row.peak_rate : tier === 'weekend' ? row.weekend_rate : row.weekday_rate;
      const nights = Math.max(1, Number(reqItem.nights || row.min_nights || 1));
      const rooms = Math.max(1, Number(reqItem.rooms || 1));
      const pax = Math.max(1, Number(reqItem.pax || 2));
      const daysPrior = Math.max(0, Number(reqItem.daysPrior ?? 30));

      if (row.kind === 'hotel') {
        if (nights < row.min_nights) {
          warnings.push(`${row.name} requires a minimum stay of ${row.min_nights} nights (selected ${nights}N).`);
        }
        if (row.allotment_total > 0) {
          const left = Math.max(0, row.allotment_total - row.allotment_used);
          if (rooms > left) {
            warnings.push(`${row.name} has only ${left} allotted rooms available (requested ${rooms}).`);
          }
        }
      }

      const qtyMult = row.kind === 'hotel' ? nights * rooms : pax;
      const grossOrig = unitRate * qtyMult;
      let promoPct = 0;
      if (applyPromo && row.promo_val > 0) {
        if (
          (row.promo_type === 'early_bird' && daysPrior >= 21) ||
          (row.promo_type === 'last_minute' && daysPrior <= 7) ||
          (row.promo_type === 'bulk' && (rooms >= 3 || pax >= 6)) ||
          !row.promo_type
        ) {
          promoPct = row.promo_val;
        }
      }
      const discountOrig = Math.round((grossOrig * promoPct) / 100);
      const netOrig = grossOrig - discountOrig;
      const netInr = fxToInr(row.currency, netOrig, fxMap);
      baseInr += netInr;

      lines.push({
        id: row.id,
        kind: row.kind,
        name: row.name,
        city: row.city,
        currency: row.currency,
        rateTier: tier,
        unitRate,
        qtyMult,
        grossOrig,
        promoPct,
        promoNote: promoPct > 0 ? row.promo_note : '',
        netOrig,
        netInr,
      });
    }

    let agent = null;
    let agentMarkupPct = 0;
    if (b.b2bAgentId) {
      agent = db.prepare('SELECT * FROM b2b_agents WHERE id = ?').get(String(b.b2bAgentId));
      if (agent) agentMarkupPct = Number(agent.markup_pct || 0);
    }
    const agentMarkupAmt = Math.round((baseInr * agentMarkupPct) / 100);
    const finalInr = baseInr + agentMarkupAmt;

    json(res, 200, {
      lines,
      baseInr,
      agentMarkupPct,
      agentMarkupAmt,
      finalInr,
      agent: agent ? { id: agent.id, agencyName: agent.agency_name } : null,
      warnings,
      fxUsed: fxMap,
    });
  }, { auth: true });

  // ── 4. OPERATIONS VOUCHERS & WHATSAPP DELIVERY ─────────────────────
  router.add('GET', '/api/vouchers', (_req, res) => {
    const db = getDb();
    const vouchers = db.prepare('SELECT * FROM vouchers ORDER BY rowid DESC').all().map((v) => ({ ...v, sharedWa: !!v.shared_wa }));
    json(res, 200, { vouchers });
  }, { auth: true });

  router.add('POST', '/api/vouchers', async (req, res, { user }) => {
    const b = await readBody(req);
    const bookingId = String(b.bookingId || b.booking_id || '').trim();
    const title = String(b.title || '').trim();
    if (!bookingId || !title) throw new HttpError(400, 'Booking ID and voucher title are required.');
    const voucher = withTransaction((db) => {
      const bk = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
      if (!bk) throw new HttpError(404, 'Booking not found.');
      const id = nextTableId(db, 'vouchers', 'id', 'VCH-', 1001);
      const voucherType = String(b.voucherType || b.voucher_type || 'Hotel & Tour Voucher').trim();
      const provider = String(b.providerName || b.provider_name || '').trim();
      const confNo = String(b.confirmationNo || b.confirmation_no || 'CNF-' + id.replace(/\D/g, '')).trim();
      const checkin = String(b.checkinDate || b.checkin_date || bk.travel_date || TODAY).trim();
      const checkout = String(b.checkoutDate || b.checkout_date || addDays(checkin, 3)).trim();
      const notes = String(b.notes || '').trim();
      db.prepare(
        `INSERT INTO vouchers (id, booking_id, voucher_type, title, provider_name, confirmation_no, checkin_date, checkout_date, notes, shared_wa, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      ).run(id, bookingId, voucherType, title, provider, confNo, checkin, checkout, notes, user.n);
      logAudit(db, user.n, `Issued voucher ${id} (${confNo})`, bookingId);
      logActivity(db, `Issued voucher ${id} for ${bookingId}`, 'ticket');
      const row = db.prepare('SELECT * FROM vouchers WHERE id = ?').get(id);
      return { ...row, sharedWa: !!row.shared_wa };
    });
    json(res, 201, { voucher });
  }, { perm: ['operations', 'bookings'] });

  router.add('DELETE', '/api/vouchers/:id', (_req, res, { params, user }) => {
    withTransaction((db) => {
      const cur = db.prepare('SELECT id, booking_id FROM vouchers WHERE id = ?').get(params.id);
      if (!cur) throw new HttpError(404, 'Voucher not found.');
      db.prepare('DELETE FROM vouchers WHERE id = ?').run(params.id);
      logAudit(db, user.n, `Deleted voucher ${params.id}`, cur.booking_id);
    });
    json(res, 200, { ok: true });
  }, { perm: ['operations', 'bookings'] });

  router.add('POST', '/api/vouchers/:id/share-wa', (_req, res, { params, user }) => {
    const out = withTransaction((db) => {
      const vch = db.prepare('SELECT * FROM vouchers WHERE id = ?').get(params.id);
      if (!vch) throw new HttpError(404, 'Voucher not found.');
      const bk = db.prepare('SELECT * FROM bookings WHERE id = ?').get(vch.booking_id);
      const cust = bk ? db.prepare('SELECT * FROM customers WHERE id = ?').get(bk.cust_id) : null;
      if (!cust) throw new HttpError(404, 'Customer for booking not found.');
      const msg = `Hi ${cust.name.split(' ')[0]}, your confirmed ${vch.voucher_type} (${vch.id}) is ready! Title: ${vch.title}. Supplier: ${vch.provider_name || 'Partner'}. Confirmation #: ${vch.confirmation_no}. Dates: ${fd(vch.checkin_date)} to ${fd(vch.checkout_date)}.${vch.notes ? ' Note: ' + vch.notes : ''}`;
      db.prepare('UPDATE vouchers SET shared_wa = 1 WHERE id = ?').run(params.id);
      waAutoDb(db, cust.name, msg);
      logAudit(db, user.n, `Shared voucher ${vch.id} via WhatsApp`, cust.name);
      logActivity(db, `Sent voucher ${vch.id} to ${cust.name} on WhatsApp`, 'message-circle');
      const waDigits = String(cust.phone || '').replace(/\D/g, '');
      const waPhone = waDigits.length === 10 ? '91' + waDigits : waDigits;
      return {
        voucher: { ...vch, shared_wa: 1, sharedWa: true },
        message: msg,
        waUrl: `https://api.whatsapp.com/send?phone=${waPhone}&text=${encodeURIComponent(msg)}`,
      };
    });
    json(res, 200, out);
  }, { perm: ['operations', 'bookings'] });

  // ── 5. PAN VERIFICATION, TCS & DEBTORS AGING ────────────────────────
  router.add('POST', '/api/bookings/:id/verify-pan', async (req, res, { params, user }) => {
    const b = await readBody(req);
    const out = withTransaction((db) => {
      const bk = db.prepare('SELECT * FROM bookings WHERE id = ?').get(params.id);
      if (!bk) throw new HttpError(404, 'Booking not found.');
      const pkg = db.prepare('SELECT region, name FROM packages WHERE id = ?').get(bk.pkg_id);
      const { pan, tcsRate, tcsAmt } = calcPanTcs(b.pan, pkg?.region || 'Domestic', bk.total, b.tcsRate);
      db.prepare('UPDATE bookings SET pan_number = ?, pan_verified = 1, tcs_rate = ?, tcs_amt = ? WHERE id = ?').run(
        pan, tcsRate, tcsAmt, params.id
      );
      logAudit(db, user.n, `Verified PAN ${pan} · TCS ${tcsRate}% (${inr(tcsAmt)})`, params.id);
      logActivity(db, `PAN verified & TCS (${inr(tcsAmt)}) updated for ${params.id}`, 'shield-check');
      return { id: params.id, pan, panOk: true, tcsRate, tcsAmt, region: pkg?.region || 'Domestic' };
    });
    json(res, 200, out);
  }, { perm: ['bookings', 'finance', 'billing'] });

  router.add('GET', '/api/finance/aging', (_req, res) => {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT b.*, c.name AS cust_name, c.phone AS cust_phone, p.name AS pkg_name, p.region AS pkg_region,
         COALESCE((SELECT SUM(bp.amount) FROM booking_payments bp WHERE bp.booking_id = b.id), 0) AS paid_amt
         FROM bookings b
         JOIN customers c ON c.id = b.cust_id
         JOIN packages p ON p.id = b.pkg_id
         WHERE b.status != 'Cancelled'`
      )
      .all();

    const buckets = { '0-7d': 0, '8-30d': 0, '31-60d': 0, '60+d': 0 };
    const debtors = [];
    let totalDue = 0;
    let totalTcs = 0;
    const todayTs = new Date(TODAY + 'T00:00:00Z').getTime();

    for (const r of rows) {
      totalTcs += Number(r.tcs_amt || 0);
      const netReceivable = Number(r.total || 0) + Number(r.tcs_amt || 0);
      const due = Math.max(0, netReceivable - Number(r.paid_amt || 0));
      if (due <= 0) continue;
      const bookedTs = new Date((r.booked_at || TODAY) + 'T00:00:00Z').getTime();
      const ageDays = Math.max(0, Math.round((todayTs - bookedTs) / 86400000));
      const bucket = ageDays <= 7 ? '0-7d' : ageDays <= 30 ? '8-30d' : ageDays <= 60 ? '31-60d' : '60+d';
      buckets[bucket] += due;
      totalDue += due;
      debtors.push({
        bookingId: r.id,
        custName: r.cust_name,
        custPhone: r.cust_phone,
        pkgName: r.pkg_name,
        bookedAt: r.booked_at,
        ageDays,
        bucket,
        total: netReceivable,
        paid: r.paid_amt,
        due,
        pan: r.pan_number || '',
        panOk: !!r.pan_verified,
        tcsAmt: Number(r.tcs_amt || 0),
      });
    }
    json(res, 200, { buckets, totalDue, totalTcs, debtors });
  }, { perm: ['finance', 'billing', 'reports', 'bookings'] });

  // ── 6. B2B SUB-AGENTS ───────────────────────────────────────────────
  router.add('GET', '/api/b2b-agents', (_req, res) => {
    const db = getDb();
    const agents = db.prepare('SELECT * FROM b2b_agents ORDER BY agency_name ASC').all().map((a) => ({ ...a, active: !!a.active }));
    json(res, 200, { agents });
  }, { auth: true });

  router.add('POST', '/api/b2b-agents', async (req, res, { user }) => {
    const b = await readBody(req);
    const agencyName = String(b.agency_name || b.agencyName || '').trim();
    if (!agencyName) throw new HttpError(400, 'Partner agency name is required.');
    const agent = withTransaction((db) => {
      const id = nextTableId(db, 'b2b_agents', 'id', 'B2B', 1);
      db.prepare(
        `INSERT INTO b2b_agents (id, agency_name, contact_name, phone, email, city, gst_no, markup_pct, credit_limit, balance_due, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      ).run(
        id,
        agencyName,
        String(b.contact_name || b.contactName || '').trim(),
        String(b.phone || '').trim(),
        String(b.email || '').trim(),
        String(b.city || '').trim(),
        String(b.gst_no || b.gstNo || '').trim(),
        Number(b.markup_pct ?? b.markupPct ?? 8),
        Number(b.credit_limit ?? b.creditLimit ?? 100000),
        Number(b.balance_due ?? b.balanceDue ?? 0)
      );
      logAudit(db, user.n, `Added B2B Sub-Agent "${agencyName}"`, id);
      const row = db.prepare('SELECT * FROM b2b_agents WHERE id = ?').get(id);
      return { ...row, active: !!row.active };
    });
    json(res, 201, { agent });
  }, { perm: ['vendors', 'quotations', 'workspace'] });

  router.add('PATCH', '/api/b2b-agents/:id', async (req, res, { params, user }) => {
    const b = await readBody(req);
    const agent = withTransaction((db) => {
      const cur = db.prepare('SELECT * FROM b2b_agents WHERE id = ?').get(params.id);
      if (!cur) throw new HttpError(404, 'B2B agent not found.');
      const agencyName = b.agency_name !== undefined ? String(b.agency_name).trim() || cur.agency_name : cur.agency_name;
      const contactName = b.contact_name !== undefined ? String(b.contact_name).trim() : cur.contact_name;
      const phone = b.phone !== undefined ? String(b.phone).trim() : cur.phone;
      const city = b.city !== undefined ? String(b.city).trim() : cur.city;
      const markupPct = b.markup_pct !== undefined ? Number(b.markup_pct) : (b.markupPct !== undefined ? Number(b.markupPct) : cur.markup_pct);
      const creditLimit = b.credit_limit !== undefined ? Number(b.credit_limit) : cur.credit_limit;
      const balanceDue = b.balance_due !== undefined ? Number(b.balance_due) : cur.balance_due;
      const active = b.active !== undefined ? (b.active ? 1 : 0) : cur.active;
      db.prepare(
        `UPDATE b2b_agents SET agency_name=?, contact_name=?, phone=?, city=?, markup_pct=?, credit_limit=?, balance_due=?, active=? WHERE id=?`
      ).run(agencyName, contactName, phone, city, markupPct, creditLimit, balanceDue, active, params.id);
      logAudit(db, user.n, `Updated B2B Sub-Agent "${agencyName}"`, params.id);
      const row = db.prepare('SELECT * FROM b2b_agents WHERE id = ?').get(params.id);
      return { ...row, active: !!row.active };
    });
    json(res, 200, { agent });
  }, { perm: ['vendors', 'quotations', 'workspace'] });

  router.add('DELETE', '/api/b2b-agents/:id', (_req, res, { params, user }) => {
    withTransaction((db) => {
      const cur = db.prepare('SELECT id, agency_name FROM b2b_agents WHERE id = ?').get(params.id);
      if (!cur) throw new HttpError(404, 'B2B agent not found.');
      db.prepare('DELETE FROM b2b_agents WHERE id = ?').run(params.id);
      logAudit(db, user.n, `Removed B2B Sub-Agent "${cur.agency_name}"`, params.id);
    });
    json(res, 200, { ok: true });
  }, { perm: ['vendors', 'quotations', 'workspace'] });

  // ── 7. INTEGRATIONS & WEBSITE CMS SETTINGS ──────────────────────────
  router.add('PATCH', '/api/workspace/integrations', async (req, res, { user }) => {
    const b = await readBody(req);
    const integrations = withTransaction((db) => {
      const curRow = db.prepare('SELECT integrations_json FROM workspace_settings WHERE id = 1').get();
      const cur = parseIntegrations(curRow?.integrations_json);
      const merged = {
        whatsapp: { ...cur.whatsapp, ...(b.whatsapp || {}) },
        meta: { ...cur.meta, ...(b.meta || {}) },
        payment: { ...cur.payment, ...(b.payment || {}) },
        ivr: { ...cur.ivr, ...(b.ivr || {}) },
        email: { ...cur.email, ...(b.email || {}) },
        fx: { ...cur.fx, ...(b.fx || {}) },
        roundRobin: b.roundRobin !== undefined ? !!b.roundRobin : cur.roundRobin,
        roundRobinIdx: cur.roundRobinIdx,
      };
      db.prepare("UPDATE workspace_settings SET integrations_json = ?, updated_at = datetime('now') WHERE id = 1").run(
        JSON.stringify(merged)
      );
      logAudit(db, user.n, 'Updated integrations & round-robin configuration', 'Integrations');
      return merged;
    });
    json(res, 200, { integrations });
  }, { perm: 'workspace' });

  router.add('PATCH', '/api/workspace/cms', async (req, res, { user }) => {
    const b = await readBody(req);
    const websiteCms = withTransaction((db) => {
      const curRow = db.prepare('SELECT website_cms_json FROM workspace_settings WHERE id = 1').get();
      const cur = parseWebsiteCms(curRow?.website_cms_json);
      const trending = Array.isArray(b.trending)
        ? b.trending.map((x) => String(x).trim()).filter(Boolean)
        : (typeof b.trending === 'string'
          ? b.trending.split(',').map((x) => x.trim()).filter(Boolean)
          : cur.trending);
      const merged = {
        ...cur,
        heroBadge: b.heroBadge !== undefined ? String(b.heroBadge).trim() : cur.heroBadge,
        bannerOffer: b.bannerOffer !== undefined ? String(b.bannerOffer).trim() : cur.bannerOffer,
        featuredPkgId: b.featuredPkgId !== undefined ? String(b.featuredPkgId).trim() : cur.featuredPkgId,
        trending: trending.length ? trending : cur.trending,
      };
      db.prepare("UPDATE workspace_settings SET website_cms_json = ?, updated_at = datetime('now') WHERE id = 1").run(
        JSON.stringify(merged)
      );
      logAudit(db, user.n, 'Updated customer website CMS banner & trending tags', 'Website CMS');
      return merged;
    });
    json(res, 200, { websiteCms });
  }, { perm: 'workspace' });

  // ── 8. MARKETING EMAIL CAMPAIGN + LANDING OFFER URL ─────────────────
  router.add('POST', '/api/marketing/email-campaign', async (req, res, { user }) => {
    const b = await readBody(req);
    const subject = String(b.subject || b.name || '').trim();
    const audience = String(b.audience || 'All customers').trim();
    const pkgId = String(b.pkgId || 'P2').trim();
    if (!subject) throw new HttpError(400, 'Email campaign subject is required.');
    const out = withTransaction((db) => {
      const count = audience === 'Open leads'
        ? db.prepare("SELECT COUNT(*) AS c FROM leads WHERE status NOT IN ('Converted','Lost')").get().c
        : db.prepare('SELECT COUNT(*) AS c FROM customers').get().c;
      const recipientCount = Math.max(1, count);
      const label = `Email: ${subject}`;
      db.prepare(
        'INSERT INTO marketing_campaigns (name, audience, count, sent_date, status, read_count, reply_count) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(label, audience, recipientCount, TODAY, 'Sent', Math.max(1, Math.round(recipientCount * 0.6)), 0);
      logAudit(db, user.n, `Sent emailer "${subject}" (${recipientCount} recipients)`, pkgId);
      logActivity(db, `Email campaign "${subject}" sent to ${recipientCount} contacts`, 'mail');
      return {
        campaign: { n: label, aud: audience, cnt: recipientCount, d: TODAY, status: 'Sent', read: Math.max(1, Math.round(recipientCount * 0.6)), rep: 0 },
        landingPath: `/#offer/${pkgId.toLowerCase()}`,
      };
    });
    json(res, 201, out);
  }, { perm: 'marketing' });

  // ── 9. REAL WEBHOOKS: META LEAD ADS, WHATSAPP BOT, IVR CALL LOGS ────
  router.add('GET', '/api/webhooks/meta-leads', (_req, res, { query }) => {
    const mode = query.get('hub.mode');
    const token = query.get('hub.verify_token');
    const challenge = query.get('hub.challenge') || 'OK';
    const db = getDb();
    const ws = db.prepare('SELECT integrations_json FROM workspace_settings WHERE id = 1').get();
    const expected = parseIntegrations(ws?.integrations_json).meta.verifyToken;
    if (mode === 'subscribe' && token !== expected) {
      throw new HttpError(403, 'Meta verify token mismatch.');
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(String(challenge));
  });

  router.add('POST', '/api/webhooks/meta-leads', async (req, res) => {
    const b = await readBody(req);
    // Support both Meta Graph field_data array and flat CRM test JSON payload
    const fields = b.entry?.[0]?.changes?.[0]?.value?.field_data || [];
    const getField = (k) => fields.find((f) => String(f.name || '').toLowerCase().includes(k))?.values?.[0] || '';
    const name = String(b.name || getField('name') || 'Meta Lead').trim();
    const phone = String(b.phone || getField('phone') || '').trim();
    const email = String(b.email || getField('email') || '').trim();
    const pkgId = String(b.pkg || b.pkgId || 'P1').trim();
    const pax = Math.max(1, Number(b.pax || 2));
    const channel = String(b.channel || 'Instagram');
    if (phone.replace(/\D/g, '').length < 10) {
      throw new HttpError(400, 'Meta Lead webhook requires a valid 10-digit phone.');
    }
    const lead = withTransaction((db) => {
      const np = normalizePhone(phone);
      const dup = db
        .prepare("SELECT * FROM leads WHERE status NOT IN ('Converted', 'Lost')")
        .all()
        .find((l) => normalizePhone(l.phone) === np);
      if (dup) {
        db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(
          dup.id, 'Just now', `Duplicate ${channel} Meta Lead ignored/merged: ${b.adName || 'Lead Ad'}`
        );
        return { duplicate: true, leadId: dup.id, owner: dup.owner };
      }
      const p = db.prepare('SELECT id, price, name FROM packages WHERE id = ?').get(pkgId) || db.prepare('SELECT id, price, name FROM packages LIMIT 1').get();
      const id = nextTableId(db, 'leads', 'id', 'L', 1);
      const owner = pickLeadOwner(db, b.owner || 'Auto', 'Kiran');
      const budget = pax * (p?.price || 25000);
      db.prepare(
        `INSERT INTO leads (id, name, phone, email, pkg_id, travel_date, pax, budget, source, owner, status, follow_up, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New', ?, ?)`
      ).run(id, name, phone, email, p.id, addDays(TODAY, 25), pax, budget, channel, owner, TODAY, TODAY);
      db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(
        id, 'Just now', `${channel} Meta Lead Ad captured (${b.adName || p.name}) · Auto-assigned to ${owner}`
      );
      logActivity(db, `${channel} Lead Ad "${name}" captured → assigned to ${owner}`, 'instagram');
      return { duplicate: false, leadId: id, owner, source: channel };
    });
    json(res, lead.duplicate ? 200 : 201, lead);
  });

  router.add('GET', '/api/webhooks/whatsapp', (_req, res, { query }) => {
    const mode = query.get('hub.mode');
    const token = query.get('hub.verify_token');
    const challenge = query.get('hub.challenge') || 'OK';
    const db = getDb();
    const ws = db.prepare('SELECT integrations_json FROM workspace_settings WHERE id = 1').get();
    const expected = parseIntegrations(ws?.integrations_json).whatsapp.webhookSecret;
    if (mode === 'subscribe' && token !== expected) {
      throw new HttpError(403, 'WhatsApp webhook verify token mismatch.');
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(String(challenge));
  });

  router.add('POST', '/api/webhooks/whatsapp', async (req, res) => {
    const b = await readBody(req);
    const metaMsg = b.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    const metaName = b.entry?.[0]?.changes?.[0]?.value?.contacts?.[0]?.profile?.name;
    const phone = String(b.from || b.phone || metaMsg?.from || '').trim();
    const name = String(b.name || metaName || (phone ? 'WhatsApp ' + phone.slice(-4) : 'WhatsApp Guest')).trim();
    const text = String(b.text || metaMsg?.text?.body || '').trim();
    if (!text) throw new HttpError(400, 'Inbound WhatsApp message text is required.');

    const result = withTransaction((db) => {
      const settings = hydrateSettings(db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get());
      // Record inbound message in CRM Conversation Inbox
      let conv = db.prepare('SELECT id, customer_name FROM conversations WHERE lower(trim(customer_name)) = ? LIMIT 1').get(name.toLowerCase());
      if (!conv) {
        const cid = nextTableId(db, 'conversations', 'id', 'M', 1);
        db.prepare('INSERT INTO conversations (id, customer_name, channel) VALUES (?, ?, ?)').run(cid, name, 'WhatsApp');
        conv = { id: cid, customer_name: name };
      } else {
        db.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").run(conv.id);
      }
      db.prepare('INSERT INTO messages (conv_id, is_me, text, when_label) VALUES (?, 0, ?, ?)').run(conv.id, text, 'Just now');

      const cmd = text.trim().toUpperCase();
      let botReply = '';
      if (cmd === '1' || cmd.includes('STATUS')) {
        const np = normalizePhone(phone);
        const cust = np.length >= 10
          ? db.prepare('SELECT id, name FROM customers').all().find((c) => normalizePhone(c.phone) === np)
          : null;
        const bk = cust ? db.prepare('SELECT id, status, travel_date FROM bookings WHERE cust_id = ? ORDER BY rowid DESC LIMIT 1').get(cust.id) : null;
        botReply = bk
          ? `Hi ${cust.name}, your booking ${bk.id} is ${bk.status}${bk.travel_date ? ' (Travel: ' + fd(bk.travel_date) + ')' : ''}. Reply 3 for an executive callback.`
          : `We couldn't find an active booking for this number yet. Reply 2 for Top Packages or 3 for a Callback.`;
      } else if (cmd === '2' || cmd.includes('PKG') || cmd.includes('PACKAGE')) {
        const topPkgs = db.prepare('SELECT id, name, nights, price FROM packages ORDER BY rowid ASC LIMIT 3').all();
        botReply = `Top Packages at ${settings.agency_name}: ` + topPkgs.map((p) => `${p.name} (${p.nights}N · ${inr(p.price)} pp)`).join(' | ') + `. Reply 3 for Callback!`;
      } else {
        // Default or '3' Callback -> Ensure Lead exists cleanly
        const np = normalizePhone(phone);
        const existingLead = np.length >= 10
          ? db.prepare("SELECT id, owner FROM leads WHERE status NOT IN ('Converted', 'Lost')").all().find((l) => normalizePhone(l.phone) === np)
          : null;
        if (!existingLead && np.length >= 10) {
          const lid = nextTableId(db, 'leads', 'id', 'L', 1);
          const owner = pickLeadOwner(db, 'Auto', 'Kiran');
          db.prepare(
            `INSERT INTO leads (id, name, phone, email, pkg_id, travel_date, pax, budget, source, owner, status, follow_up, created_at)
             VALUES (?, ?, ?, '', 'P1', ?, 2, 50000, 'WhatsApp', ?, 'New', ?, ?)`
          ).run(lid, name, phone, addDays(TODAY, 20), owner, TODAY, TODAY);
          db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(lid, 'Just now', 'WhatsApp Bot enquiry: ' + text);
          botReply = `Thank you ${name.split(' ')[0]}! Enquiry Ref ${lid} assigned to ${owner}. Options: Reply 1 for Booking Status, 2 for Top Packages.`;
        } else {
          botReply = `Thanks ${name.split(' ')[0]}, our travel advisor has received your WhatsApp message. Reply 1 for Booking Status or 2 for Top Packages.`;
        }
      }
      db.prepare('INSERT INTO messages (conv_id, is_me, text, when_label) VALUES (?, 1, ?, ?)').run(conv.id, botReply, 'Just now');
      logActivity(db, `WhatsApp Bot replied to ${name}`, 'message-circle');
      return { convId: conv.id, inbound: text, botReply };
    });
    json(res, 200, result);
  });

  router.add('POST', '/api/webhooks/ivr', async (req, res) => {
    const b = await readBody(req);
    const phone = String(b.phone || b.caller || '').trim();
    const durationSec = Math.max(0, Number(b.durationSec ?? b.duration ?? 0));
    const agent = String(b.agent || 'Kiran').trim();
    const recordingUrl = String(b.recordingUrl || '').trim();
    const outcome = String(b.outcome || 'Connected').trim();
    if (normalizePhone(phone).length < 10) {
      throw new HttpError(400, 'IVR call log requires a valid 10-digit phone.');
    }
    const out = withTransaction((db) => {
      const np = normalizePhone(phone);
      const lead = db.prepare('SELECT id, name, phone FROM leads ORDER BY rowid DESC').all().find((l) => normalizePhone(l.phone) === np);
      const summary = `IVR Call (${outcome}, ${durationSec}s · ${agent})${recordingUrl ? ' Recording: ' + recordingUrl : ''}`;
      if (lead) {
        db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(lead.id, 'Just now', summary);
      }
      logActivity(db, `IVR call logged for ${lead ? lead.name : phone} (${durationSec}s)`, 'phone-call');
      return { logged: true, leadId: lead ? lead.id : null, summary };
    });
    json(res, 200, out);
  });
}
