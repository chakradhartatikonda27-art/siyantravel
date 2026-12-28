import { getDb } from '../../db/database.js';
import { json, parseIntegrations, parseWebsiteCms } from '../helpers.js';
import { loadAllTrips } from './planner.js';

export function loadPackages(db) {
  const pkgs = db.prepare('SELECT * FROM packages ORDER BY rowid ASC').all();
  const days = db.prepare('SELECT * FROM package_days ORDER BY package_id, sort_order ASC').all();
  const daysByPkg = new Map();
  for (const d of days) {
    if (!daysByPkg.has(d.package_id)) daysByPkg.set(d.package_id, []);
    daysByPkg.get(d.package_id).push({
      id: d.id,
      t: d.title,
      loc: d.location,
      acts: JSON.parse(d.acts_json),
      meals: d.meals,
    });
  }
  return pkgs.map((p) => ({
    id: p.id,
    name: p.name,
    dest: p.dest,
    region: p.region,
    nights: p.nights,
    from: p.from_loc,
    price: p.price,
    cost: p.cost,
    art: p.art,
    hue: p.hue,
    scene: p.scene,
    hotel: p.hotel,
    transport: p.transport,
    meals: p.meals,
    inc: JSON.parse(p.inc_json),
    exc: JSON.parse(p.exc_json),
    img: p.image_url || '',
    gallery: (() => {
      let g = [];
      try {
        g = JSON.parse(p.gallery_json || '[]');
      } catch {}
      return [...new Set([p.image_url, ...(Array.isArray(g) ? g : [])].filter(Boolean))];
    })(),
    custom: !!p.custom,
    days: daysByPkg.get(p.id) || [],
  }));
}

const DEFAULT_SOCIAL = {
  whatsapp: '918915550142',
  instagram: 'https://instagram.com/bluepeakholidays',
  youtube: 'https://youtube.com/@bluepeakholidays',
  facebook: 'https://facebook.com/bluepeakholidays',
  x: 'https://x.com/bluepeaktravel',
  linkedin: 'https://linkedin.com/company/bluepeakholidays',
};

export const DEFAULT_SEASON = {
  theme: 'none',
  effects: true,
  applyCrm: true,
  applySite: true,
};

export function hydrateSettings(row) {
  if (!row) return row;
  let social = {};
  let season = {};
  try {
    social = JSON.parse(row.social_json || '{}');
  } catch {}
  try {
    season = JSON.parse(row.season_json || '{}');
  } catch {}
  return {
    ...row,
    social: { ...DEFAULT_SOCIAL, ...social },
    season: { ...DEFAULT_SEASON, ...season },
    integrations: parseIntegrations(row.integrations_json),
    websiteCms: parseWebsiteCms(row.website_cms_json),
  };
}

export function sanitizePublicSettings(settings) {
  if (!settings) return settings;
  const integ = settings.integrations || {};
  return {
    ...settings,
    integrations: {
      payment: { gateway: integ.payment?.gateway || 'Razorpay', enabled: !!integ.payment?.enabled, mode: integ.payment?.mode || 'test' },
      fx: integ.fx || {},
      roundRobin: !!integ.roundRobin,
    },
  };
}

export function loadFullState(db) {
  const settings = hydrateSettings(db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get());
  const branches = db.prepare('SELECT * FROM branches ORDER BY id ASC').all();
  const users = db
    .prepare('SELECT id, name, role, icon, email, branch, access_json, description, status FROM users ORDER BY id ASC')
    .all();

  const P = loadPackages(db);

  const leads = db.prepare('SELECT * FROM leads ORDER BY rowid ASC').all();
  const leadNotes = db.prepare('SELECT * FROM lead_notes ORDER BY id ASC').all();
  const notesByLead = new Map();
  for (const n of leadNotes) {
    if (!notesByLead.has(n.lead_id)) notesByLead.set(n.lead_id, []);
    notesByLead.get(n.lead_id).push({ d: n.note_date, t: n.text });
  }
  const L = leads.map((l) => ({
    id: l.id,
    name: l.name,
    phone: l.phone,
    email: l.email,
    pkg: l.pkg_id,
    date: l.travel_date,
    pax: l.pax,
    budget: l.budget,
    source: l.source,
    owner: l.owner,
    status: l.status,
    follow: l.follow_up,
    created: l.created_at,
    notes: notesByLead.get(l.id) || [],
  }));

  const custs = db.prepare('SELECT * FROM customers ORDER BY rowid ASC').all();
  const travs = db.prepare('SELECT * FROM customer_travellers ORDER BY id ASC').all();
  const docs = db.prepare('SELECT * FROM customer_docs ORDER BY id ASC').all();
  const cNotes = db.prepare('SELECT * FROM customer_notes ORDER BY id DESC').all();
  const C = custs.map((c) => ({
    id: c.id,
    name: c.name,
    phone: c.phone,
    email: c.email,
    city: c.city,
    prefs: c.prefs,
    travellers: travs.filter((t) => t.customer_id === c.id).map((t) => ({ n: t.name, rel: t.relation, ok: !!t.verified })),
    docs: docs.filter((d) => d.customer_id === c.id).map((d) => ({
      n: d.doc_name,
      ok: !!d.received,
      file: d.file_path ? `/api/uploads/docs/${encodeURIComponent(d.file_path)}` : '',
      fileName: d.file_name || '',
      mime: d.mime_type || '',
      expiry: d.expiry_date || '',
    })),
    notes: cNotes.filter((n) => n.customer_id === c.id).map((n) => ({ t: n.text, d: n.note_date })),
  }));

  const waitlist = db.prepare('SELECT * FROM departure_waitlist ORDER BY rowid ASC').all();
  const D = db
    .prepare('SELECT * FROM departures ORDER BY rowid ASC')
    .all()
    .map((d) => {
      const wl = waitlist.filter((w) => w.dep_id === d.id && w.status === 'Waiting');
      return {
        id: d.id,
        pkg: d.pkg_id,
        start: d.start_date,
        cap: d.capacity,
        coord: d.coordinator,
        wait: wl.length || d.waitlist,
        waitlist: wl.map((w) => ({ id: w.id, name: w.name, phone: w.phone, pax: w.pax, notes: w.notes })),
        checks: JSON.parse(d.checks_json || '{}'),
      };
    });

  const bookings = db.prepare('SELECT * FROM bookings ORDER BY rowid ASC').all();
  const payments = db.prepare('SELECT * FROM booking_payments ORDER BY pay_date ASC, rowid ASC').all();
  const allocs = db.prepare('SELECT * FROM booking_allocations ORDER BY id ASC').all();
  const paysByBk = new Map();
  for (const p of payments) {
    if (!paysByBk.has(p.booking_id)) paysByBk.set(p.booking_id, []);
    paysByBk.get(p.booking_id).push({ d: p.pay_date, a: p.amount, m: p.mode, r: p.receipt_no });
  }
  const B = bookings.map((b) => ({
    id: b.id,
    cust: b.cust_id,
    pkg: b.pkg_id,
    dep: b.dep_id,
    date: b.travel_date,
    pax: b.pax,
    total: b.total,
    booked: b.booked_at,
    status: b.status,
    refund: b.refund,
    pan: b.pan_number || '',
    panOk: !!b.pan_verified,
    tcsRate: Number(b.tcs_rate || 0),
    tcsAmt: Number(b.tcs_amt || 0),
    pgRef: b.payment_gateway_ref || '',
    pgStatus: b.payment_status || '',
    pays: paysByBk.get(b.id) || [],
    allocs: allocs
      .filter((a) => a.booking_id === b.id)
      .map((a) => ({ traveller: a.traveller_name, room: a.room_no, seat: a.seat_no, meal: a.meal_pref })),
  }));

  const V = db.prepare('SELECT * FROM vendors ORDER BY rowid ASC').all();
  const E = db
    .prepare('SELECT * FROM vendor_expenses ORDER BY rowid ASC')
    .all()
    .map((e) => ({
      id: e.id,
      d: e.exp_date,
      vendor: e.vendor_id,
      dep: e.dep_id,
      billed: e.billed,
      paid: e.paid,
    }));

  const Q = db
    .prepare('SELECT * FROM quotations ORDER BY rowid DESC')
    .all()
    .map((q) => ({
      id: q.id,
      name: q.name,
      phone: q.phone,
      pkg: q.pkg_id,
      pax: q.pax,
      date: q.travel_date,
      add: JSON.parse(q.add_json || '{}'),
      disc: q.disc,
      gst: q.gst,
      terms: q.terms,
      total: q.total,
      status: q.status,
      v: q.version,
      d: q.created_at,
      done: !!q.done,
      lead: q.lead_id,
      tripId: q.trip_id || null,
      locked: !!q.locked,
      verifiedBy: q.verified_by || null,
      approvedBy: q.approved_by || null,
      sheet: (() => { try { return JSON.parse(q.sheet_json || '{}'); } catch { return {}; } })(),
    }));

  const ACT = db
    .prepare('SELECT id, text AS t, when_label AS w, icon AS i FROM activities ORDER BY id DESC LIMIT 50')
    .all();

  const convs = db.prepare('SELECT * FROM conversations ORDER BY updated_at DESC, rowid ASC').all();
  const msgs = db.prepare('SELECT * FROM messages ORDER BY id ASC').all();
  const CONV = convs.map((c) => ({
    id: c.id,
    name: c.customer_name,
    ch: c.channel,
    msgs: msgs.filter((m) => m.conv_id === c.id).map((m) => ({ me: m.is_me ? 1 : 0, t: m.text, w: m.when_label })),
  }));

  const TPL = db.prepare('SELECT name AS n, body AS b FROM message_templates ORDER BY id ASC').all();
  const AUTO = db
    .prepare('SELECT id, trigger_text AS t, action_text AS a, channel AS ch, enabled FROM automations ORDER BY id ASC')
    .all()
    .map((a) => ({ ...a, on: !!a.enabled }));

  const SVC = db
    .prepare('SELECT id, name AS n, price AS p, icon AS i, unit AS u FROM services ORDER BY rowid ASC')
    .all();

  const INV = db
    .prepare('SELECT * FROM invoices ORDER BY rowid DESC')
    .all()
    .map((i) => ({
      id: i.id,
      d: i.inv_date,
      cust: i.cust_name,
      phone: i.phone,
      email: i.email,
      items: JSON.parse(i.items_json),
      sub: i.sub,
      disc: i.disc,
      gst: i.gst,
      tax: i.tax,
      total: i.total,
      paid: i.paid,
      mode: i.mode,
    }));

  const APPT = db.prepare('SELECT * FROM appointments ORDER BY rowid ASC').all();
  const CH = db
    .prepare('SELECT key AS k, icon AS i, description AS d, spend, enabled FROM lead_channels ORDER BY rowid ASC')
    .all()
    .map((c) => ({ ...c, on: !!c.enabled }));
  const POOL = db
    .prepare('SELECT id, name, phone, pkg_id AS pkg, pax, src, msg FROM lead_pool ORDER BY id ASC')
    .all();
  const MT = db.prepare('SELECT name AS n, body AS b FROM marketing_templates ORDER BY id ASC').all();
  const CAMP = db
    .prepare('SELECT name AS n, audience AS aud, count AS cnt, sent_date AS d, status, read_count AS read, reply_count AS rep FROM marketing_campaigns ORDER BY id DESC')
    .all();
  const OPT = db.prepare('SELECT phone FROM opt_outs').all().map((r) => r.phone);
  const CPN = db
    .prepare('SELECT code, val AS v, is_pct AS pct, valid_till AS till, used_count AS used, active AS on_flag FROM coupons ORDER BY rowid DESC')
    .all()
    .map((c) => ({ code: c.code, v: c.v, pct: c.pct, till: c.till, used: c.used, on: !!c.on_flag }));
  const AUDIT = db.prepare('SELECT id, actor, action, target, created_at FROM audit_logs ORDER BY id DESC LIMIT 60').all();
  const RATES = db.prepare('SELECT * FROM rate_cards ORDER BY kind ASC, city ASC, name ASC').all();
  const TRIPS = loadAllTrips(db);
  const EXCEL_IMPORTS = db
    .prepare('SELECT * FROM excel_imports ORDER BY rowid DESC LIMIT 30')
    .all()
    .map((r) => ({
      id: r.id,
      fileHash: r.file_hash,
      fileName: r.file_name,
      worksheetCount: r.worksheet_count,
      sheetNames: (() => { try { return JSON.parse(r.sheet_names_json || '[]'); } catch { return []; } })(),
      warnings: (() => { try { return JSON.parse(r.warnings_json || '[]'); } catch { return []; } })(),
      status: r.status,
      importedBy: r.imported_by,
      createdTripId: r.created_trip_id,
      createdQuoteId: r.created_quote_id,
      createdAt: r.created_at,
    }));

  const TODOS = db.prepare("SELECT * FROM todos ORDER BY CASE WHEN status = 'Done' THEN 1 ELSE 0 END, due_date ASC, rowid DESC").all();
  const VISAS = db
    .prepare('SELECT * FROM visa_masters ORDER BY country ASC')
    .all()
    .map((v) => ({
      ...v,
      active: !!v.active,
      checklist: (() => { try { return JSON.parse(v.checklist_json || '[]'); } catch { return []; } })(),
    }));
  const CONTRACTING = db
    .prepare('SELECT * FROM inventory_masters ORDER BY kind ASC, city ASC, name ASC')
    .all()
    .map((m) => ({ ...m, active: !!m.active }));
  const VOUCHERS = db
    .prepare('SELECT * FROM vouchers ORDER BY rowid DESC')
    .all()
    .map((v) => ({ ...v, sharedWa: !!v.shared_wa }));
  const B2B_AGENTS = db
    .prepare('SELECT * FROM b2b_agents ORDER BY agency_name ASC')
    .all()
    .map((a) => ({ ...a, active: !!a.active }));

  return {
    settings,
    branches,
    team: users.map((u) => [u.name, u.role, u.branch]),
    users: users.map((u) => ({
      id: u.id,
      n: u.name,
      role: u.role,
      i: u.icon,
      e: u.email,
      branch: u.branch,
      acc: JSON.parse(u.access_json),
      d: u.description,
      status: u.status,
    })),
    P, L, C, D, B, V, E, Q, ACT, CONV, TPL, AUTO, SVC, INV, APPT, CH, POOL, MT, CAMP, OPT, CPN, AUDIT, RATES, TRIPS, EXCEL_IMPORTS,
    TODOS, VISAS, CONTRACTING, VOUCHERS, B2B_AGENTS,
  };
}

export function registerBootstrapRoutes(router) {
  router.add('GET', '/api/public/bootstrap', (_req, res) => {
    const db = getDb();
    const settings = sanitizePublicSettings(hydrateSettings(db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get()));
    const P = loadPackages(db);
    const D = db
      .prepare(
        `SELECT d.id, d.pkg_id AS pkg, d.start_date AS start, d.capacity AS cap, d.coordinator AS coord, d.waitlist AS wait,
         COALESCE((SELECT SUM(b.pax) FROM bookings b WHERE b.dep_id = d.id AND b.status != 'Cancelled'), 0) AS booked
         FROM departures d`
      )
      .all();
    const VISAS = db
      .prepare('SELECT id, country, visa_type, processing_days, fee_inr, service_fee, validity, checklist_json, notes FROM visa_masters WHERE active = 1 ORDER BY country ASC')
      .all()
      .map((v) => ({
        ...v,
        checklist: (() => { try { return JSON.parse(v.checklist_json || '[]'); } catch { return []; } })(),
      }));
    json(res, 200, { settings, P, D, VISAS });
  });

  router.add('GET', '/api/bootstrap', (_req, res) => {
    const db = getDb();
    json(res, 200, loadFullState(db));
  }, { auth: true });
}
