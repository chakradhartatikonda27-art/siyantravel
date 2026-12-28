import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { PassThrough, Writable } from 'node:stream';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yatralane-test-'));
process.env.YATRALANE_DB = path.join(tmpDir, 'test.db');
process.env.YATRALANE_UPLOAD_DIR = path.join(tmpDir, 'uploads');

const { createRequestHandler } = await import('../server.js');
const { closeDb } = await import('../db/database.js');

let handler;
let ownerToken;
let accountantToken;

function req(method, urlPath, body, token) {
  return new Promise((resolve, reject) => {
    const reqStream = new PassThrough();
    reqStream.method = method;
    reqStream.url = urlPath;
    reqStream.headers = { 'content-type': 'application/json' };
    if (token) reqStream.headers['authorization'] = `Bearer ${token}`;
    if (body !== undefined) {
      reqStream.end(JSON.stringify(body));
    } else {
      reqStream.end();
    }

    const chunks = [];
    let statusCode = 200;
    let respHeaders = {};

    const resStream = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(Buffer.from(chunk));
        cb();
      },
    });
    resStream.writeHead = (code, hdrs = {}) => {
      statusCode = code;
      respHeaders = hdrs;
    };
    resStream.on('finish', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      let data = text;
      try {
        data = JSON.parse(text);
      } catch {}
      resolve({ status: statusCode, headers: respHeaders, data, text });
    });
    resStream.on('error', reject);

    Promise.resolve(handler(reqStream, resStream)).catch(reject);
  });
}

describe('Yatralane Travel CRM Full-Stack Integration Tests', () => {
  before(() => {
    handler = createRequestHandler({ seed: true });
  });

  after(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves static frontend files cleanly', async () => {
    const html = await req('GET', '/');
    assert.equal(html.status, 200);
    assert.match(html.text, /Yatralane Travel CRM/);

    const css = await req('GET', '/styles.css');
    assert.equal(css.status, 200);
    assert.match(css.text, /--pri:#0B7A84/);

    const js = await req('GET', '/app.js');
    assert.equal(js.status, 200);
    assert.match(js.text, /api\/bootstrap/);

    const manifest = await req('GET', '/manifest.webmanifest');
    assert.equal(manifest.status, 200);
    assert.equal(manifest.data.display, 'standalone');

    const sw = await req('GET', '/sw.js');
    assert.equal(sw.status, 200);
    assert.match(sw.text, /yatralane-shell-v17/);

    const icon = await req('GET', '/icons/icon-192.png');
    assert.equal(icon.status, 200);
  });

  it('provides demo accounts and enforces authentication + RBAC', async () => {
    const demos = await req('GET', '/api/auth/demo-accounts');
    assert.equal(demos.status, 200);
    assert.equal(demos.data.accounts.length, 5);

    const badLogin = await req('POST', '/api/auth/login', { email: 'owner@bluepeak.example', password: 'wrong' });
    assert.equal(badLogin.status, 401);

    const unauth = await req('GET', '/api/bootstrap');
    assert.equal(unauth.status, 401);

    const ownerLogin = await req('POST', '/api/auth/login', { email: 'owner@bluepeak.example', password: 'demo123' });
    assert.equal(ownerLogin.status, 200);
    ownerToken = ownerLogin.data.token;
    assert.equal(ownerLogin.data.user.role, 'Owner');

    const accLogin = await req('POST', '/api/auth/login', { email: 'accounts@bluepeak.example', password: 'demo123' });
    assert.equal(accLogin.status, 200);
    accountantToken = accLogin.data.token;

    // Accountant cannot create leads or update workspace settings
    const forbiddenLead = await req('POST', '/api/leads', { name: 'Test', phone: '9848000000' }, accountantToken);
    assert.equal(forbiddenLead.status, 403);

    const forbiddenWorkspace = await req('PATCH', '/api/workspace', { agency_name: 'Hacked' }, accountantToken);
    assert.equal(forbiddenWorkspace.status, 403);
  });

  it('hydrates full seeded dataset in /api/bootstrap', async () => {
    const boot = await req('GET', '/api/bootstrap', undefined, ownerToken);
    assert.equal(boot.status, 200);
    assert.equal(boot.data.P.length, 6);
    assert.ok(boot.data.P.every((p) => p.img && p.img.startsWith('https://images.unsplash.com/')));
    assert.ok(boot.data.P.every((p) => Array.isArray(p.gallery) && p.gallery.length >= 4));
    assert.equal(boot.data.L.length, 15);
    assert.equal(boot.data.C.length, 8);
    assert.equal(boot.data.D.length, 8);
    assert.equal(boot.data.B.length, 11);
    assert.equal(boot.data.V.length, 8);
    assert.equal(boot.data.E.length, 9);
    assert.equal(boot.data.Q.length, 4);
    assert.equal(boot.data.SVC.length, 8);
    assert.equal(boot.data.INV.length, 3);
    assert.equal(boot.data.APPT.length, 2);
    assert.equal(boot.data.CPN.length, 3);
  });

  it('handles public website enquiry and appointment submissions', async () => {
    const pub = await req('GET', '/api/public/bootstrap');
    assert.equal(pub.status, 200);
    assert.equal(pub.data.P.length, 6);

    const enq = await req('POST', '/api/public/enquiries', {
      name: 'Kaveri Rao',
      phone: '98480 99001',
      email: 'kaveri@example.com',
      pkg: 'P1',
      pax: 3,
      msg: 'Need snow rooms',
    });
    assert.equal(enq.status, 201);
    assert.equal(enq.data.lead.source, 'Website');

    const appt = await req('POST', '/api/public/appointments', {
      name: 'Vikram Seth',
      phone: '98480 99002',
      date: '2026-12-06',
      time: '11:30 am',
      mode: 'Phone call',
      topic: 'Kashmir trip',
    });
    assert.equal(appt.status, 201);
    assert.equal(appt.data.appointment.status, 'Requested');
  });

  it('supports leads -> quotations -> bookings -> payments -> cancel lifecycle', async () => {
    const leadRes = await req('POST', '/api/leads', {
      name: 'Tarun Mehta',
      phone: '98480 88111',
      pkg: 'P2',
      pax: 2,
      source: 'WhatsApp',
      owner: 'Sravani',
    }, ownerToken);
    assert.equal(leadRes.status, 201);
    const leadId = leadRes.data.lead.id;

    const callRes = await req('POST', `/api/leads/${leadId}/call`, {}, ownerToken);
    assert.equal(callRes.status, 200);
    assert.equal(callRes.data.status, 'Contacted');

    const fuRes = await req('POST', `/api/leads/${leadId}/follow-up`, { date: '2026-12-08', topic: 'Send quote' }, ownerToken);
    assert.equal(fuRes.status, 200);

    const qRes = await req('POST', '/api/quotations', {
      name: 'Tarun Mehta',
      phone: '98480 88111',
      pkg: 'P2',
      pax: 2,
      date: '2027-01-15',
      add: { ins: true },
      disc: 1000,
      gst: 5,
      status: 'Sent',
      lead: leadId,
    }, ownerToken);
    assert.equal(qRes.status, 201);
    const qId = qRes.data.quote.id;

    const verRes = await req('POST', `/api/quotations/${qId}/version`, {}, ownerToken);
    assert.equal(verRes.status, 200);
    assert.equal(verRes.data.v, 2);

    const convRes = await req('POST', `/api/quotations/${qId}/convert`, {}, ownerToken);
    assert.equal(convRes.status, 201);
    const bkId = convRes.data.booking.id;
    assert.ok(convRes.data.newCustomer);

    const payRes = await req('POST', `/api/bookings/${bkId}/payments`, { a: 20000, m: 'UPI' }, accountantToken);
    assert.equal(payRes.status, 201);
    assert.match(payRes.data.payment.r, /^RC-/);

    const cancelRes = await req('POST', `/api/bookings/${bkId}/cancel`, {}, ownerToken);
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.refund, 20000);
  });

  it('supports packages, itinerary reordering, departures, vendors, billing POS, marketing, comm, settings', async () => {
    const copyPkg = await req('POST', '/api/packages/P1/copy', {}, ownerToken);
    assert.equal(copyPkg.status, 201);
    assert.ok(copyPkg.data.pkg.img.startsWith('https://images.unsplash.com/'));
    assert.ok(copyPkg.data.pkg.gallery.length >= 4);
    const customId = copyPkg.data.pkg.id;

    const editPkg = await req('PATCH', `/api/packages/${customId}`, {
      price: 19900,
      hotel: 'Cedar Wood Resort',
      gallery: ['https://images.unsplash.com/photo-1597167231350-d057a45dc868?auto=format&fit=crop&w=1200&q=80'],
    }, ownerToken);
    assert.equal(editPkg.status, 200);
    assert.equal(editPkg.data.pkg.price, 19900);
    assert.equal(editPkg.data.pkg.hotel, 'Cedar Wood Resort');

    const reordered = await req('PUT', `/api/packages/${customId}/days/reorder`, { from: 0, to: 1 }, ownerToken);
    assert.equal(reordered.status, 200);
    assert.equal(reordered.data.pkg.days[0].t, 'Arrive and Mall Road');

    const addedDay = await req('POST', `/api/packages/${customId}/days`, {}, ownerToken);
    assert.equal(addedDay.status, 201);

    const chk = await req('PATCH', '/api/departures/D1/checks', { index: 0, checked: true }, ownerToken);
    assert.equal(chk.status, 200);
    assert.equal(chk.data.checks['0'], true);

    const vPay = await req('POST', '/api/vendors/V3/pay', { a: 10000 }, accountantToken);
    assert.equal(vPay.status, 200);

    const svc = await req('POST', '/api/services', { n: 'Luggage Tag', p: 200, u: 'per person', i: 'package' }, ownerToken);
    assert.equal(svc.status, 201);

    const charge = await req('POST', '/api/billing/charge', {
      cart: [{ n: 'Luggage Tag', p: 200, qty: 2 }],
      name: 'Sumanth P',
      phone: '98480 66554',
      email: 'sumanth@example.com',
      coupon: 'SANKRANTI10',
      gst: 5,
      mode: 'UPI',
    }, ownerToken);
    assert.equal(charge.status, 201);
    assert.ok(charge.data.newCustomer);
    assert.equal(charge.data.usedCoupon, 'SANKRANTI10');

    const sync = await req('POST', '/api/marketing/channels/sync', { key: 'Instagram' }, ownerToken);
    assert.equal(sync.status, 200);
    assert.equal(sync.data.added.length, 2);

    const camp = await req('POST', '/api/marketing/campaigns', {
      name: 'Test Blast',
      audienceLabel: 'Open leads',
      message: 'Hi {{name}}, check our offers!',
      recipients: [{ name: 'Harika Reddy', phone: '98480 12001' }],
    }, ownerToken);
    assert.equal(camp.status, 201);

    const cpn = await req('POST', '/api/coupons', { code: 'WINTER15', kind: 'pct', v: 15, till: '2027-02-28' }, ownerToken);
    assert.equal(cpn.status, 201);

    const msg = await req('POST', '/api/conversations/M1/messages', { text: 'Yes, Phi Phi tour is included!' }, ownerToken);
    assert.equal(msg.status, 201);

    const auto = await req('PATCH', '/api/automations/1', {}, ownerToken);
    assert.equal(auto.status, 200);

    const ws = await req('PATCH', '/api/workspace', {
      agency_name: 'Blue Peak Holidays Pvt Ltd',
      support_phone: '0891 555 9999',
      gst_number: '37ABCDE1234F1Z9',
      social: {
        whatsapp: '918915559999',
        instagram: 'https://instagram.com/bluepeak_official',
        youtube: 'https://youtube.com/@bluepeak_official',
      },
    }, ownerToken);
    assert.equal(ws.status, 200);
    assert.equal(ws.data.settings.agency_name, 'Blue Peak Holidays Pvt Ltd');
    assert.equal(ws.data.settings.social.youtube, 'https://youtube.com/@bluepeak_official');

    const finalBoot = await req('GET', '/api/bootstrap', undefined, ownerToken);
    assert.equal(finalBoot.status, 200);
    assert.equal(finalBoot.data.settings.agency_name, 'Blue Peak Holidays Pvt Ltd');
    assert.ok(finalBoot.data.CH.some((c) => c.k === 'YouTube'));
    assert.ok(finalBoot.data.INV.some((i) => i.cust === 'Sumanth P'));
    assert.ok(finalBoot.data.CPN.some((c) => c.code === 'WINTER15'));
  });

  it('supports public quotes/itineraries/tracker, doc uploads, waitlist, allocations, automations & team/branches', async () => {
    // 1. Public shareable quotation + online accept + public itinerary + trip tracker
    const qCreate = await req('POST', '/api/quotations', {
      name: 'Neha Kulkarni',
      phone: '98480 77889',
      pkg: 'P1',
      pax: 2,
      date: '2027-01-20',
      add: { ins: true },
      disc: 0,
      gst: 5,
      status: 'Sent',
    }, ownerToken);
    assert.equal(qCreate.status, 201);
    const qId = qCreate.data.quote.id;

    const pubQ = await req('GET', `/api/public/quotations/${qId}`);
    assert.equal(pubQ.status, 200);
    assert.equal(pubQ.data.quote.status, 'Viewed');

    const acceptQ = await req('POST', `/api/public/quotations/${qId}/accept`, {});
    assert.equal(acceptQ.status, 200);
    assert.match(acceptQ.data.bookingId, /^BK-/);

    const pubTrip = await req('GET', '/api/public/itineraries/P1');
    assert.equal(pubTrip.status, 200);
    assert.ok(pubTrip.data.pkg.days.length >= 1);

    const track = await req('POST', '/api/public/track', {
      bookingId: acceptQ.data.bookingId,
      phone: '7889',
    });
    assert.equal(track.status, 200);
    assert.equal(track.data.customer.name, 'Neha Kulkarni');

    // 2. Customer document upload + file retrieval
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const docUp = await req('POST', '/api/customers/C1/docs/upload', {
      docName: 'Passport',
      fileName: 'passport.png',
      mimeType: 'image/png',
      expiryDate: '2027-03-01',
      dataUrl: tinyPng,
    }, ownerToken);
    assert.equal(docUp.status, 201);
    assert.equal(docUp.data.doc.ok, true);
    assert.match(docUp.data.doc.file, /^\/api\/uploads\/docs\//);

    const unauthDoc = await req('GET', docUp.data.doc.file);
    assert.equal(unauthDoc.status, 401);

    const fetchedDoc = await req('GET', docUp.data.doc.file, undefined, ownerToken);
    assert.equal(fetchedDoc.status, 200);

    // 3. Departure waitlist add/promote/delete + booking room/seat/meal allocations
    const depNew = await req('POST', '/api/departures', {
      pkg: 'P1',
      start: '2027-02-15',
      cap: 10,
      coord: 'Arjun',
    }, ownerToken);
    assert.equal(depNew.status, 201);
    const depId = depNew.data.departure.id;

    const wl1 = await req('POST', `/api/departures/${depId}/waitlist`, {
      name: 'Rohan Desai',
      phone: '98480 44332',
      pax: 2,
      notes: 'Window seats preferred',
    }, ownerToken);
    assert.equal(wl1.status, 201);

    const wl2 = await req('POST', `/api/departures/${depId}/waitlist`, {
      name: 'Meera Nair',
      phone: '98480 44339',
      pax: 1,
    }, ownerToken);
    assert.equal(wl2.status, 201);

    const promo = await req('POST', `/api/departures/${depId}/waitlist/${wl1.data.entry.id}/promote`, {}, ownerToken);
    assert.equal(promo.status, 201);
    assert.match(promo.data.booking.id, /^BK-/);

    const delWl = await req('DELETE', `/api/departures/${depId}/waitlist/${wl2.data.entry.id}`, undefined, ownerToken);
    assert.equal(delWl.status, 200);

    const alloc = await req('PUT', `/api/bookings/${promo.data.booking.id}/allocations`, {
      allocs: [{ traveller: 'Rohan Desai', room: 'Room 101', seat: 'B2', meal: 'Jain' }],
    }, ownerToken);
    assert.equal(alloc.status, 200);
    assert.equal(alloc.data.allocs[0].room, 'Room 101');

    // 4. Live automation runner + team/branches + audit logs
    const autoRun = await req('POST', '/api/automations/run', {}, ownerToken);
    assert.equal(autoRun.status, 200);
    assert.ok(Array.isArray(autoRun.data.triggered));

    const newStaff = await req('POST', '/api/settings/team', {
      name: 'Ananya Verma',
      email: 'ananya@bluepeak.example',
      role: 'Sales executive',
      branch: 'Visakhapatnam',
      password: 'password123',
    }, ownerToken);
    assert.equal(newStaff.status, 201);
    const staffId = newStaff.data.member.id;

    const patchStaff = await req('PATCH', `/api/settings/team/${staffId}`, {
      status: 'Paused',
    }, ownerToken);
    assert.equal(patchStaff.status, 200);
    assert.equal(patchStaff.data.member.status, 'Paused');

    const pausedLogin = await req('POST', '/api/auth/login', {
      email: 'ananya@bluepeak.example',
      password: 'password123',
    });
    assert.equal(pausedLogin.status, 403);

    const newBranch = await req('POST', '/api/settings/branches', {
      name: 'Bengaluru',
      location: 'Indiranagar, Bengaluru',
    }, ownerToken);
    assert.equal(newBranch.status, 201);

    const bootAfter = await req('GET', '/api/bootstrap', undefined, ownerToken);
    assert.equal(bootAfter.status, 200);
    assert.ok(bootAfter.data.AUDIT.length >= 3);
    assert.ok(bootAfter.data.branches.some((b) => b.name === 'Bengaluru'));
  });

  it('supports full Add/Edit/Update/Delete CRUD across all CRM entities', async () => {
    // Package + Itinerary day & activity CRUD
    const pkgAdd = await req('POST', '/api/packages', {
      name: 'Spiti Valley Loop',
      dest: 'Spiti',
      from: 'Chandigarh',
      nights: 4,
      price: 29500,
      region: 'Domestic',
      hotel: 'Himalayan Stay',
    }, ownerToken);
    assert.equal(pkgAdd.status, 201);
    const pkgId = pkgAdd.data.pkg.id;

    const pkgPatch = await req('PATCH', `/api/packages/${pkgId}`, {
      name: 'Spiti Expedition Pro',
      dest: 'Kaza & Spiti',
      nights: 5,
      price: 31500,
    }, ownerToken);
    assert.equal(pkgPatch.status, 200);
    assert.equal(pkgPatch.data.pkg.name, 'Spiti Expedition Pro');
    assert.equal(pkgPatch.data.pkg.nights, 5);

    const dayAdd = await req('POST', `/api/packages/${pkgId}/days`, {}, ownerToken);
    assert.equal(dayAdd.status, 201);
    const dayPatch = await req('PATCH', `/api/packages/${pkgId}/days/0`, {
      title: 'Arrive Kaza',
      location: 'Kaza',
      meals: 'Dinner',
    }, ownerToken);
    assert.equal(dayPatch.status, 200);
    assert.equal(dayPatch.data.pkg.days[0].loc, 'Kaza');

    const actAdd = await req('POST', `/api/packages/${pkgId}/days/0/activities`, { text: 'Key Monastery visit' }, ownerToken);
    assert.equal(actAdd.status, 201);
    const actIdx = actAdd.data.pkg.days[0].acts.length - 1;
    const actDel = await req('DELETE', `/api/packages/${pkgId}/days/0/activities/${actIdx}`, undefined, ownerToken);
    assert.equal(actDel.status, 200);
    assert.ok(!actDel.data.pkg.days[0].acts.includes('Key Monastery visit'));

    const daysBefore = actDel.data.pkg.days.length;
    const dayDel = await req('DELETE', `/api/packages/${pkgId}/days/${daysBefore - 1}`, undefined, ownerToken);
    assert.equal(dayDel.status, 200);
    assert.equal(dayDel.data.pkg.days.length, daysBefore - 1);

    // Lead CRUD
    const leadAdd = await req('POST', '/api/leads', {
      name: 'Vikram Sethi',
      phone: '9848099887',
      pkg: pkgId,
      pax: 3,
      budget: 90000,
    }, ownerToken);
    assert.equal(leadAdd.status, 201);
    const leadId = leadAdd.data.lead.id;
    const leadPatch = await req('PATCH', `/api/leads/${leadId}`, {
      name: 'Vikram Sethi Jr',
      pax: 4,
      status: 'Contacted',
    }, ownerToken);
    assert.equal(leadPatch.status, 200);
    assert.equal(leadPatch.data.lead.name, 'Vikram Sethi Jr');
    const leadDel = await req('DELETE', `/api/leads/${leadId}`, undefined, ownerToken);
    assert.equal(leadDel.status, 200);

    // Quotation create + delete
    const qAdd = await req('POST', '/api/quotations', {
      name: 'Tarun Rao',
      phone: '9848055441',
      pkg: pkgId,
      pax: 2,
      date: '2027-04-10',
      status: 'Draft',
    }, ownerToken);
    assert.equal(qAdd.status, 201);
    const qDel = await req('DELETE', `/api/quotations/${qAdd.data.quote.id}`, undefined, ownerToken);
    assert.equal(qDel.status, 200);

    // Appointment CRUD
    const apAdd = await req('POST', '/api/appointments', {
      name: 'Divya Menon',
      phone: '9848077665',
      date: '2027-03-10',
      time: '11:30 am',
      mode: 'Video call',
    }, ownerToken);
    assert.equal(apAdd.status, 201);
    const apPatch = await req('PATCH', `/api/appointments/${apAdd.data.appointment.id}`, {
      name: 'Divya M',
      status: 'Confirmed',
    }, ownerToken);
    assert.equal(apPatch.status, 200);
    assert.equal(apPatch.data.appointment.name, 'Divya M');
    const apDel = await req('DELETE', `/api/appointments/${apAdd.data.appointment.id}`, undefined, ownerToken);
    assert.equal(apDel.status, 200);

    // Customer & Co-travellers CRUD
    const custAdd = await req('POST', '/api/customers', {
      name: 'Raghav Joshi',
      phone: '9848066559',
      city: 'Pune',
    }, ownerToken);
    assert.equal(custAdd.status, 201);
    const custId = custAdd.data.customer.id;
    const custPatch = await req('PATCH', `/api/customers/${custId}`, {
      city: 'Mumbai',
      prefs: 'Window seats',
    }, ownerToken);
    assert.equal(custPatch.status, 200);
    assert.equal(custPatch.data.customer.city, 'Mumbai');

    const trAdd = await req('POST', `/api/customers/${custId}/travellers`, {
      n: 'Pooja Joshi',
      rel: 'Spouse',
      ok: false,
    }, ownerToken);
    assert.equal(trAdd.status, 201);
    assert.equal(trAdd.data.travellers.length, 2);

    const trPatch = await req('PATCH', `/api/customers/${custId}/travellers/1`, { ok: true }, ownerToken);
    assert.equal(trPatch.status, 200);
    assert.equal(trPatch.data.travellers[1].ok, true);

    const trDel = await req('DELETE', `/api/customers/${custId}/travellers/1`, undefined, ownerToken);
    assert.equal(trDel.status, 200);
    assert.equal(trDel.data.travellers.length, 1);

    // Departure, Booking, Vendor & Expense CRUD (+ delete guards)
    const depAdd = await req('POST', '/api/departures', {
      pkg: pkgId,
      start: '2027-05-01',
      cap: 12,
      coord: 'Arjun',
    }, ownerToken);
    assert.equal(depAdd.status, 201);
    const depId = depAdd.data.departure.id;
    const depPatch = await req('PATCH', `/api/departures/${depId}`, {
      cap: 16,
      coord: 'Kiran',
    }, ownerToken);
    assert.equal(depPatch.status, 200);
    assert.equal(depPatch.data.departure.cap, 16);

    const bkAdd = await req('POST', '/api/bookings', {
      cust: custId,
      pkg: pkgId,
      dep: depId,
      pax: 2,
      adv: 10000,
    }, ownerToken);
    assert.equal(bkAdd.status, 201);
    const bkId = bkAdd.data.booking.id;

    // Cannot delete customer/departure/package while active booking exists
    assert.equal((await req('DELETE', `/api/customers/${custId}`, undefined, ownerToken)).status, 409);
    assert.equal((await req('DELETE', `/api/departures/${depId}`, undefined, ownerToken)).status, 409);
    assert.equal((await req('DELETE', `/api/packages/${pkgId}`, undefined, ownerToken)).status, 409);

    const venAdd = await req('POST', '/api/vendors', {
      name: 'Spiti Inn',
      type: 'Hotel',
      city: 'Kaza',
      phone: '9848011122',
    }, ownerToken);
    assert.equal(venAdd.status, 201);
    const venId = venAdd.data.vendor.id;
    const venPatch = await req('PATCH', `/api/vendors/${venId}`, { city: 'Manali' }, ownerToken);
    assert.equal(venPatch.status, 200);
    assert.equal(venPatch.data.vendor.city, 'Manali');

    const expAdd = await req('POST', '/api/expenses', {
      vendor: venId,
      dep: depId,
      billed: 15000,
      paid: 0,
    }, ownerToken);
    assert.equal(expAdd.status, 201);
    const expId = expAdd.data.expense.id;
    const expPatch = await req('PATCH', `/api/expenses/${expId}`, { paid: 5000, billed: 16000 }, ownerToken);
    assert.equal(expPatch.status, 200);
    assert.equal(expPatch.data.expense.paid, 5000);

    // Clean teardown in dependency order
    assert.equal((await req('DELETE', `/api/expenses/${expId}`, undefined, ownerToken)).status, 200);
    assert.equal((await req('DELETE', `/api/vendors/${venId}`, undefined, ownerToken)).status, 200);
    assert.equal((await req('DELETE', `/api/bookings/${bkId}`, undefined, ownerToken)).status, 200);
    assert.equal((await req('DELETE', `/api/customers/${custId}`, undefined, ownerToken)).status, 200);
    assert.equal((await req('DELETE', `/api/departures/${depId}`, undefined, ownerToken)).status, 200);
    assert.equal((await req('DELETE', `/api/packages/${pkgId}`, undefined, ownerToken)).status, 200);

    // Team & Branch Add + Edit + Delete (+ 409 branch delete guard)
    const brAdd = await req('POST', '/api/settings/branches', {
      name: 'Kochi',
      location: 'MG Road, Kochi',
    }, ownerToken);
    assert.equal(brAdd.status, 201);
    const brId = brAdd.data.branch.id;

    const brStaff = await req('POST', '/api/settings/team', {
      name: 'Nikhil Thomas',
      email: 'nikhil@bluepeak.example',
      role: 'Sales executive',
      branch: 'Kochi',
      password: 'password123',
    }, ownerToken);
    assert.equal(brStaff.status, 201);

    const brPatch = await req('PATCH', `/api/settings/branches/${brId}`, {
      name: 'Kochi Fort',
      location: 'Fort Kochi, Kerala',
    }, ownerToken);
    assert.equal(brPatch.status, 200);
    assert.equal(brPatch.data.branch.name, 'Kochi Fort');

    assert.equal((await req('DELETE', `/api/settings/branches/${brId}`, undefined, ownerToken)).status, 409);
    assert.equal((await req('DELETE', `/api/settings/team/${brStaff.data.member.id}`, undefined, ownerToken)).status, 200);
    assert.equal((await req('DELETE', `/api/settings/branches/${brId}`, undefined, ownerToken)).status, 200);
  });

  it('supports optional seasonal themes (Owner/Manager), WhatsApp package leads, and AI Travel Planner', async () => {
    // 1. Default season is 'none' (Classic UI preserved)
    const pubBoot = await req('GET', '/api/public/bootstrap');
    assert.equal(pubBoot.status, 200);
    assert.equal(pubBoot.data.settings.season.theme, 'none');

    // 2. Sales manager and Owner can update seasonal theme; Accountant gets 403
    const accForbidden = await req('PATCH', '/api/workspace/season', { theme: 'winter' }, accountantToken);
    assert.equal(accForbidden.status, 403);

    const mgrLogin = await req('POST', '/api/auth/login', { email: 'kiran@bluepeak.example', password: 'demo123' });
    assert.equal(mgrLogin.status, 200);
    const mgrToken = mgrLogin.data.token;

    const winterSet = await req('PATCH', '/api/workspace/season', {
      theme: 'winter',
      effects: true,
      applyCrm: true,
      applySite: true,
    }, mgrToken);
    assert.equal(winterSet.status, 200);
    assert.equal(winterSet.data.settings.season.theme, 'winter');

    const pubAfter = await req('GET', '/api/public/bootstrap');
    assert.equal(pubAfter.data.settings.season.theme, 'winter');

    // Reset back to 'none' cleanly
    const resetTheme = await req('PATCH', '/api/workspace/season', { theme: 'none' }, ownerToken);
    assert.equal(resetTheme.status, 200);
    assert.equal(resetTheme.data.settings.season.theme, 'none');

    // 3. Automated WhatsApp package selection -> WhatsApp Lead + CRM Inbox reply + waUrl
    const waEnq = await req('POST', '/api/public/enquiries', {
      name: 'Siddharth Rao',
      phone: '9848022334',
      pkg: 'P2',
      pax: 2,
      source: 'WhatsApp',
      msg: 'Looking for snowfall dates',
    });
    assert.equal(waEnq.status, 201);
    assert.equal(waEnq.data.lead.source, 'WhatsApp');
    assert.match(waEnq.data.waUrl, /^https:\/\/api\.whatsapp\.com\/send\?/);

    const crmAfter = await req('GET', '/api/bootstrap', undefined, ownerToken);
    assert.ok(crmAfter.data.CONV.some((c) => c.name === 'Siddharth Rao' && c.ch === 'WhatsApp'));

    // 4. AI Travel Planner (public & CRM) + saving AI itinerary as a custom package
    const aiPub = await req('POST', '/api/public/ai-plan', {
      season: 'christmas',
      mood: 'Snow & Mountains',
      budget: 24000,
      nights: 4,
      pax: 2,
      from: 'Hyderabad',
      notes: 'honeymoon snow',
    });
    assert.equal(aiPub.status, 200);
    assert.ok(aiPub.data.plan.destinations.length >= 2);
    assert.ok(aiPub.data.plan.budgetBreakdown.items.length === 5);
    assert.equal(aiPub.data.plan.itinerary.days.length, 5);

    const aiPkg = await req('POST', '/api/packages', {
      name: aiPub.data.plan.itinerary.packageTitle,
      dest: aiPub.data.plan.itinerary.dest,
      from: aiPub.data.plan.itinerary.from,
      nights: aiPub.data.plan.itinerary.nights,
      price: aiPub.data.plan.itinerary.price,
      region: aiPub.data.plan.itinerary.region,
      hotel: aiPub.data.plan.itinerary.hotel,
      transport: aiPub.data.plan.itinerary.transport,
      meals: aiPub.data.plan.itinerary.meals,
      days: aiPub.data.plan.itinerary.days,
    }, ownerToken);
    assert.equal(aiPkg.status, 201);
    assert.equal(aiPkg.data.pkg.days.length, 5);
    assert.equal((await req('DELETE', `/api/packages/${aiPkg.data.pkg.id}`, undefined, ownerToken)).status, 200);
  });

  it('supports Excel Costing Sheet multi-option quotes, Rate Cards, margin GST, export, and customer selection', async () => {
    // 1. Hotel & Vehicle Rate Cards CRUD
    const rcAdd = await req('POST', '/api/rate-cards', {
      kind: 'hotel',
      name: 'Samrat Beach Resort',
      city: 'Gokarna',
      category: '4 Star',
      room_type: 'Sea Facing',
      meal_plan: 'MAP',
      tariff: 9400,
      unit: 'per night',
    }, ownerToken);
    assert.equal(rcAdd.status, 201);
    const rcId = rcAdd.data.rate.id;

    const rcPatch = await req('PATCH', `/api/rate-cards/${rcId}`, { tariff: 9800 }, ownerToken);
    assert.equal(rcPatch.status, 200);
    assert.equal(rcPatch.data.rate.tariff, 9800);

    // 2. Multi-option Costing Sheet Quotation (matches uploaded Coastal Karnataka Excel math)
    const sheetQuote = await req('POST', '/api/quotations', {
      name: 'COASTAL KARNATAKA · Mrs. Poornima',
      phone: '9848055112',
      pkg: 'P1',
      date: '2027-01-12',
      status: 'Sent',
      sheet: {
        mode: 'sheet',
        selectedOpt: 0,
        options: [
          {
            label: '4 Star · Innova Crysta',
            star: '4 Star',
            pax: 4,
            rooms: 2,
            marginPct: 15,
            gstMode: 'margin',
            gstPct: 18,
            roundRule: 'exact',
            rows: [
              { day: 'Day 1', date: '2027-01-12', prog: 'Hubballi - Gokarna', city: 'Gokarna', hotel: 'Hotel Om International', room: 'Deluxe', tariff: 8500, transport: 52000, vehicle: 'Innova Crysta', meal: 'CP' },
              { day: 'Day 2', date: '2027-01-13', prog: 'Gokarna - Murudeshwar', city: 'Murudeshwar', hotel: 'Sri Devi Comforts', room: 'Deluxe', tariff: 6300, transport: 0, vehicle: '', meal: '' },
              { day: 'Day 3', date: '2027-01-14', prog: 'Murudeshwar - Udupi', city: 'Udupi', hotel: 'Sri Durga Paradise', room: 'Deluxe', tariff: 5800, transport: 0, vehicle: '', meal: '' },
              { day: 'Day 4', date: '2027-01-15', prog: 'Udupi - Dharmasthala', city: 'Dharmasthala', hotel: 'Ocean Pearl Ujjire', room: 'Deluxe', tariff: 11200, transport: 0, vehicle: '', meal: '' },
              { day: 'Day 5', date: '2027-01-16', prog: 'Dharmasthala - Kukke', city: 'Kukke', hotel: 'Hotel Rns One', room: 'Deluxe', tariff: 7600, transport: 0, vehicle: '', meal: '' },
              { day: 'Day 6', date: '2027-01-17', prog: 'Kukke - Mangalore', city: 'Mangalore', hotel: 'Hotel Heera International', room: 'Deluxe', tariff: 5200, transport: 0, vehicle: '', meal: '' },
              { day: 'Day 7', date: '2027-01-18', prog: 'Mangalore Departure', city: '', hotel: '', room: '', tariff: 0, transport: 0, vehicle: '', meal: '' },
            ],
          },
          {
            label: '3 Star · Maharaja Tempo',
            star: '3 Star',
            pax: 6,
            rooms: 3,
            marginPct: 12,
            gstMode: 'margin',
            gstPct: 18,
            roundRule: 'ceil100',
            rows: [
              { day: 'Day 1', date: '2026-03-31', prog: 'Mangalore - Udupi', city: 'Udupi', hotel: 'The Ocean Pearl / Similar', room: 'Deluxe Room', tariff: 11500, transport: 55000, vehicle: 'Maharaja Tempo', meal: 'CP' },
              { day: 'Day 2', date: '2026-04-01', prog: 'Udupi - Gokarna', city: 'Gokarna', hotel: 'Hotel Om International / Similar', room: 'Deluxe Room', tariff: 12300, transport: 0, vehicle: '', meal: '' },
              { day: 'Day 3', date: '2026-04-02', prog: 'Gokarna - Dharmasthala', city: 'Dharmasthala', hotel: 'Ocean Pearl Ujjire / Similar', room: 'Deluxe Room', tariff: 15200, transport: 0, vehicle: '', meal: '' },
              { day: 'Day 4', date: '2026-04-03', prog: 'Dharmasthala - Mangalore', city: 'Mangalore', hotel: 'Ginger Mangalore / Similar', room: 'Deluxe Room', tariff: 12000, transport: 0, vehicle: '', meal: '' },
              { day: 'Day 5', date: '2026-04-04', prog: 'Mangalore Departure', city: '', hotel: '', room: '', tariff: 0, transport: 0, vehicle: '', meal: '' },
            ],
          },
        ],
      },
    }, ownerToken);
    assert.equal(sheetQuote.status, 201);
    const sqId = sheetQuote.data.quote.id;
    assert.equal(sheetQuote.data.quote.sheet.options[0].total, 113698);
    assert.equal(sheetQuote.data.quote.sheet.options[0].offerPerAdult, 28425);
    assert.equal(sheetQuote.data.quote.sheet.options[1].total, 121010);
    assert.equal(sheetQuote.data.quote.sheet.options[1].offerPerAdult, 20200);

    // 3. Public Customer View strips internal margin/net/tariff fields
    const pubSq = await req('GET', `/api/public/quotations/${sqId}`);
    assert.equal(pubSq.status, 200);
    assert.equal(pubSq.data.quote.sheet.options.length, 2);
    assert.equal(pubSq.data.quote.sheet.options[0].marginPct, undefined);
    assert.equal(pubSq.data.quote.sheet.options[0].netCost, undefined);
    assert.equal(pubSq.data.quote.sheet.options[0].rows[0].tariff, undefined);

    // 4. Customer accepts Option #2 online -> creates booking with 6 pax & ₹121,010
    const accOpt2 = await req('POST', `/api/public/quotations/${sqId}/accept`, { optionIndex: 1 });
    assert.equal(accOpt2.status, 200);
    assert.match(accOpt2.data.bookingId, /^BK-/);

    const bootCheck = await req('GET', '/api/bootstrap', undefined, ownerToken);
    const createdBk = bootCheck.data.B.find((b) => b.id === accOpt2.data.bookingId);
    assert.equal(createdBk.pax, 6);
    assert.equal(createdBk.total, 121010);

    // 5. Excel Export (.xls SpreadsheetML with live formulas)
    const expXls = await req('GET', `/api/quotations/${sqId}/export-xls`, undefined, ownerToken);
    assert.equal(expXls.status, 200);
    assert.match(expXls.text, /<Workbook/);
    assert.match(expXls.text, /=SUM\(/);

    // 6. Excel (.xlsx) Import test with minimal OOXML archive
    const makeZip = (files) => {
      const locals = [];
      const centrals = [];
      let offset = 0;
      for (const [name, content] of files) {
        const data = Buffer.from(content, 'utf8');
        const nameBuf = Buffer.from(name, 'utf8');
        const crc = zlib.crc32(data) >>> 0;
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt32LE(crc, 14);
        lh.writeUInt32LE(data.length, 18);
        lh.writeUInt32LE(data.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        locals.push(lh, nameBuf, data);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt32LE(crc, 16);
        cd.writeUInt32LE(data.length, 20);
        cd.writeUInt32LE(data.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt32LE(offset, 42);
        centrals.push(cd, nameBuf);
        offset += 30 + nameBuf.length + data.length;
      }
      const cdBuf = Buffer.concat(centrals);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(files.length, 8);
      eocd.writeUInt16LE(files.length, 10);
      eocd.writeUInt32LE(cdBuf.length, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...locals, cdBuf, eocd]);
    };
    const xlBuf = makeZip([
      ['xl/workbook.xml', '<workbook><sheets><sheet name="3 star"/></sheets></workbook>'],
      ['xl/worksheets/sheet1.xml', `<worksheet><sheetData>
        <row r="1"><c r="A1" t="inlineStr"><is><t>Quote for Mr. Test 2 Adults</t></is></c></row>
        <row r="2"><c r="A2" t="inlineStr"><is><t>Day</t></is></c><c r="B2" t="inlineStr"><is><t>Date</t></is></c><c r="C2" t="inlineStr"><is><t>Programme</t></is></c><c r="D2" t="inlineStr"><is><t>Overnight</t></is></c><c r="E2" t="inlineStr"><is><t>Hotel</t></is></c><c r="F2" t="inlineStr"><is><t>Room Type</t></is></c><c r="G2" t="inlineStr"><is><t>Tariff</t></is></c><c r="H2" t="inlineStr"><is><t>Transport</t></is></c><c r="I2" t="inlineStr"><is><t>Vehicle</t></is></c><c r="J2" t="inlineStr"><is><t>Meal Plan</t></is></c></row>
        <row r="3"><c r="A3" t="inlineStr"><is><t>Day 1</t></is></c><c r="B3" t="inlineStr"><is><t>2027-02-01</t></is></c><c r="C3" t="inlineStr"><is><t>Jaipur Arrival</t></is></c><c r="D3" t="inlineStr"><is><t>Jaipur</t></is></c><c r="E3" t="inlineStr"><is><t>Hotel Royal View</t></is></c><c r="F3" t="inlineStr"><is><t>Standard</t></is></c><c r="G3"><v>15000</v></c><c r="H3"><v>8000</v></c><c r="I3" t="inlineStr"><is><t>Ertiga</t></is></c><c r="J3" t="inlineStr"><is><t>CP</t></is></c></row>
        <row r="5"><c r="F5" t="inlineStr"><is><t>Margin</t></is></c><c r="G5"><v>12</v></c></row>
        <row r="6"><c r="F6" t="inlineStr"><is><t>GST</t></is></c><c r="G6"><v>18</v></c></row>
      </sheetData></worksheet>`],
    ]);
    const imp = await req('POST', '/api/quotations/import-xlsx', { base64: xlBuf.toString('base64') }, ownerToken);
    assert.equal(imp.status, 200);
    assert.equal(imp.data.sheet.options.length, 1);
    assert.equal(imp.data.sheet.options[0].netCost, 23000);
    assert.equal(imp.data.sheet.options[0].marginPct, 12);

    // Clean up test booking & rate card
    assert.equal((await req('DELETE', `/api/bookings/${accOpt2.data.bookingId}`, undefined, ownerToken)).status, 200);
    assert.equal((await req('DELETE', `/api/quotations/${sqId}`, undefined, ownerToken)).status, 200);
    assert.equal((await req('DELETE', `/api/rate-cards/${rcId}`, undefined, ownerToken)).status, 200);
  });

  it('supports Trip Planner Workspace, Granular Costing, Multi-Options, Approvals, Immutable Snapshots & Staged Excel Import', async () => {
    const boot0 = await req('GET', '/api/bootstrap', undefined, ownerToken);
    const existingCust = boot0.data.C[0];
    const existingVendor = boot0.data.V[0];
    assert.ok(existingCust && existingVendor);

    // 1. Vendor-linked rate card
    const vRc = await req('POST', '/api/rate-cards', {
      kind: 'hotel',
      vendor_id: existingVendor.id,
      name: 'Coastal Resort Linked',
      city: 'Gokarna',
      category: '4 Star',
      room_type: 'Sea View',
      meal_plan: 'CP',
      tariff: 5000,
      unit: 'per night',
    }, ownerToken);
    assert.equal(vRc.status, 201);
    assert.equal(vRc.data.rate.vendor_id, existingVendor.id);

    // 2. Create Trip Plan Workspace reusing existing customer
    const trRes = await req('POST', '/api/planner/trips', {
      title: 'Coastal Karnataka Family Circuit',
      cust_id: existingCust.id,
      dest: 'Udupi · Gokarna',
      start_city: 'Mangalore',
      start_date: '2027-06-01',
      nights: 2,
      adults: 4,
      children: 1,
      rooms: 2,
      trip_type: 'Family',
    }, ownerToken);
    assert.equal(trRes.status, 201);
    let trip = trRes.data.trip;
    assert.equal(trip.cust_id, existingCust.id);
    assert.equal(trip.days.length, 3);
    assert.equal(trip.days[1].travel_date, '2027-06-02');
    const opt1Id = trip.options[0].id;

    // 3. Day Duplicate + Reorder preserves content & recalculates sequential dates
    const dupDay = await req('POST', `/api/planner/trips/${trip.id}/days/${trip.days[1].id}/duplicate`, {}, ownerToken);
    assert.equal(dupDay.status, 201);
    assert.equal(dupDay.data.trip.days.length, 4);
    const reord = await req('PUT', `/api/planner/trips/${trip.id}/days/reorder`, { from: 1, to: 2 }, ownerToken);
    assert.equal(reord.status, 200);
    assert.equal(reord.data.trip.days[0].travel_date, '2027-06-01');
    assert.equal(reord.data.trip.days[2].travel_date, '2027-06-03');

    // 4. Granular Costing: Hotel nightly + Transport per-day (+ driver/toll/parking) + Activity + Ticket
    const costSave = await req('PUT', `/api/planner/trips/${trip.id}/options/${opt1Id}/costs`, {
      items: [
        { category: 'hotel', trip_day_id: trip.days[0].id, vendor_id: existingVendor.id, rate_card_id: vRc.data.rate.id, item_name: 'Coastal Resort Linked', city: 'Gokarna', spec: 'Sea View', meal_plan: 'CP', calc_mode: 'nightly', qty: 2, units: 2, unit_rate: 5000, extra_charge: 500 },
        { category: 'transport', trip_day_id: trip.days[0].id, item_name: 'Innova Crysta', calc_mode: 'per_day', qty: 1, units: 3, unit_rate: 3500, driver_allowance: 1200, toll: 500, parking: 300 },
        { category: 'activity', item_name: 'Murdeshwar Boating', calc_mode: 'lump_sum', qty: 4, units: 1, unit_rate: 400 },
        { category: 'ticket', item_name: 'Heritage Museum Pass', calc_mode: 'lump_sum', qty: 4, units: 1, unit_rate: 150 },
      ],
    }, ownerToken);
    assert.equal(costSave.status, 200);
    const o1 = costSave.data.trip.options[0];
    // Hotel: 2*2*5000 + 500 = 20500; Transport: 1*3*3500 + 1200 + 500 + 300 = 12500; Activity: 1600; Ticket: 600 -> Base = 35200
    assert.equal(o1.base_cost, 35200);
    assert.equal(o1.markup_amt, 4224); // 12% of 35200
    assert.equal(o1.tax_amt, 760); // round(4224 * 18 / 100)
    assert.equal(o1.selling_total, 40184);

    // 5. Independent Option Cloning: Option 2 changes do NOT mutate Option 1
    const cloneRes = await req('POST', `/api/planner/trips/${trip.id}/options`, {
      duplicateOptionId: opt1Id,
      option_name: '4 Star Deluxe · Gross GST',
      star_category: '4 Star',
    }, ownerToken);
    assert.equal(cloneRes.status, 201);
    const opt2Id = cloneRes.data.trip.options[1].id;
    const updOpt2 = await req('PATCH', `/api/planner/trips/${trip.id}/options/${opt2Id}`, {
      pricing_mode: 'gross_gst',
      gst_pct: 5,
      markup_val: 15,
      single_supp: 2000,
    }, ownerToken);
    assert.equal(updOpt2.status, 200);
    assert.equal(updOpt2.data.trip.options[0].selling_total, 40184); // Option 1 untouched!
    assert.notEqual(updOpt2.data.trip.options[1].selling_total, 40184);

    // 6. Workflow: Comments, Verify, RBAC Approve (403 non-manager, 200 Owner)
    const cmtRes = await req('POST', `/api/planner/trips/${trip.id}/comments`, { comment: 'Ready for margin review' }, ownerToken);
    assert.equal(cmtRes.status, 201);
    assert.equal(cmtRes.data.trip.comments.length, 1);

    const verRes = await req('POST', `/api/planner/trips/${trip.id}/verify`, {}, ownerToken);
    assert.equal(verRes.status, 200);
    assert.equal(verRes.data.trip.status, 'Cost Verified');

    const execLogin = await req('POST', '/api/auth/login', { email: 'meghana@bluepeak.example', password: 'demo123' });
    assert.equal(execLogin.status, 200);
    const denyApprove = await req('POST', `/api/planner/trips/${trip.id}/approve`, {}, execLogin.data.token);
    assert.equal(denyApprove.status, 403);

    const okApprove = await req('POST', `/api/planner/trips/${trip.id}/approve`, {}, ownerToken);
    assert.equal(okApprove.status, 200);
    assert.equal(okApprove.data.trip.status, 'Approved');

    // 7. Publish Sent Quote -> Immutable Snapshot + 409 Lock Guard + Public Snapshot Read + New Version Unlock
    const pubSent = await req('POST', `/api/planner/trips/${trip.id}/publish-quote`, { status: 'Sent' }, ownerToken);
    assert.equal(pubSent.status, 201);
    const qId = pubSent.data.quote.id;
    assert.equal(pubSent.data.quote.locked, true);

    const editLocked = await req('PUT', `/api/quotations/${qId}`, { name: 'Tampered', pax: 4, status: 'Draft' }, ownerToken);
    assert.equal(editLocked.status, 409);

    const pubSnap = await req('GET', `/api/public/quotations/${qId}`);
    assert.equal(pubSnap.status, 200);
    assert.equal(pubSnap.data.quote.sheet.options.length, 2);
    assert.equal(pubSnap.data.quote.sheet.options[0].marginPct, undefined);

    const newVer = await req('POST', `/api/quotations/${qId}/version`, {}, ownerToken);
    assert.equal(newVer.status, 200);
    assert.equal(newVer.data.locked, false);
    assert.equal(newVer.data.v, 2);

    // 8. Reuse Existing Booking Workflow from Linked Trip Quotation
    const convRes = await req('POST', `/api/quotations/${qId}/convert`, { optionIndex: 0 }, ownerToken);
    assert.equal(convRes.status, 201);
    assert.equal(convRes.data.tripId, trip.id);
    assert.match(convRes.data.booking.id, /^BK-/);

    // 9. Staged Excel Import: Preview + Duplicate SHA-256 Prevention + Confirm Import + Preserve Attachment File
    const makeZip = (files) => {
      const locals = [];
      const centrals = [];
      let offset = 0;
      for (const [name, content] of files) {
        const data = Buffer.from(content, 'utf8');
        const nameBuf = Buffer.from(name, 'utf8');
        const crc = zlib.crc32(data) >>> 0;
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt32LE(crc, 14);
        lh.writeUInt32LE(data.length, 18);
        lh.writeUInt32LE(data.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        locals.push(lh, nameBuf, data);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt32LE(crc, 16);
        cd.writeUInt32LE(data.length, 20);
        cd.writeUInt32LE(data.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt32LE(offset, 42);
        centrals.push(cd, nameBuf);
        offset += 30 + nameBuf.length + data.length;
      }
      const cdBuf = Buffer.concat(centrals);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(files.length, 8);
      eocd.writeUInt16LE(files.length, 10);
      eocd.writeUInt32LE(cdBuf.length, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...locals, cdBuf, eocd]);
    };
    const stgBuf = makeZip([
      ['xl/workbook.xml', '<workbook><sheets><sheet name="4 star"/></sheets></workbook>'],
      ['xl/worksheets/sheet1.xml', `<worksheet><sheetData>
        <row r="1"><c r="A1" t="inlineStr"><is><t>Staged Excel · Mr. Ravindra 4 Adults</t></is></c></row>
        <row r="2"><c r="A2" t="inlineStr"><is><t>Day</t></is></c><c r="B2" t="inlineStr"><is><t>Date</t></is></c><c r="C2" t="inlineStr"><is><t>Programme</t></is></c><c r="D2" t="inlineStr"><is><t>Overnight</t></is></c><c r="E2" t="inlineStr"><is><t>Hotel</t></is></c><c r="F2" t="inlineStr"><is><t>Room Type</t></is></c><c r="G2" t="inlineStr"><is><t>Tariff</t></is></c><c r="H2" t="inlineStr"><is><t>Transport</t></is></c><c r="I2" t="inlineStr"><is><t>Vehicle</t></is></c><c r="J2" t="inlineStr"><is><t>Meal Plan</t></is></c></row>
        <row r="3"><c r="A3" t="inlineStr"><is><t>Day 1</t></is></c><c r="B3" t="inlineStr"><is><t>2027-07-01</t></is></c><c r="C3" t="inlineStr"><is><t>Jodhpur Palace Visit</t></is></c><c r="D3" t="inlineStr"><is><t>Jodhpur</t></is></c><c r="E3" t="inlineStr"><is><t>Indana Palace</t></is></c><c r="F3" t="inlineStr"><is><t>Deluxe</t></is></c><c r="G3"><v>25000</v></c><c r="H3"><v>15000</v></c><c r="I3" t="inlineStr"><is><t>Crysta</t></is></c><c r="J3" t="inlineStr"><is><t>MAP</t></is></c></row>
        <row r="4"><c r="F4" t="inlineStr"><is><t>Margin</t></is></c><c r="G4"><v>12</v></c></row>
        <row r="5"><c r="F5" t="inlineStr"><is><t>GST</t></is></c><c r="G5"><v>18</v></c></row>
      </sheetData></worksheet>`],
    ]);
    const stgPrev = await req('POST', '/api/excel-imports/preview', {
      fileName: 'ravindra.xlsx',
      base64: stgBuf.toString('base64'),
    }, ownerToken);
    assert.equal(stgPrev.status, 200);
    const impId = stgPrev.data.importRecord.id;
    assert.equal(stgPrev.data.rowsPreview.length, 1);

    const stgConf = await req('POST', `/api/excel-imports/${impId}/confirm`, {
      custId: existingCust.id,
      publishQuote: true,
    }, ownerToken);
    assert.equal(stgConf.status, 201);
    assert.match(stgConf.data.trip.id, /^TR-/);
    assert.ok(stgConf.data.quote?.id);

    // Duplicate workbook SHA-256 must be blocked with 409 unless allowDuplicate is set
    const dupPrev = await req('POST', '/api/excel-imports/preview', {
      fileName: 'ravindra-copy.xlsx',
      base64: stgBuf.toString('base64'),
    }, ownerToken);
    assert.equal(dupPrev.status, 409);

    // Original uploaded Excel file attachment must download cleanly
    const dlOrig = await req('GET', `/api/excel-imports/${impId}/file`, undefined, ownerToken);
    assert.equal(dlOrig.status, 200);
    assert.match(dlOrig.headers['Content-Disposition'] || dlOrig.headers['content-disposition'] || '', /ravindra\.xlsx/);

    // Clean up staged quote, trip, rate card
    assert.equal((await req('DELETE', `/api/bookings/${convRes.data.booking.id}`, undefined, ownerToken)).status, 200);
    assert.equal((await req('DELETE', `/api/quotations/${qId}`, undefined, ownerToken)).status, 200);
    assert.equal((await req('DELETE', `/api/quotations/${stgConf.data.quote.id}`, undefined, ownerToken)).status, 200);
    assert.equal((await req('DELETE', `/api/planner/trips/${stgConf.data.trip.id}`, undefined, ownerToken)).status, 200);
    assert.equal((await req('DELETE', `/api/rate-cards/${vRc.data.rate.id}`, undefined, ownerToken)).status, 200);
  });

  it('verifies zero duplicates and full cross-module workflow across all 5 logins + public portal', async () => {
    const login = async (email) => {
      const r = await req('POST', '/api/auth/login', { email, password: 'demo123' });
      assert.equal(r.status, 200, `Login failed for ${email}`);
      return r.data.token;
    };
    const [ownTok, mgrTok, execTok, coordTok] = await Promise.all([
      login('owner@bluepeak.example'),
      login('kiran@bluepeak.example'),
      login('meghana@bluepeak.example'),
      login('arjun@bluepeak.example'),
    ]);

    // 1. Verify seeded TR-101 & Q-2051 cross-links
    const boot = await req('GET', '/api/bootstrap', undefined, ownTok);
    assert.ok(boot.data.TRIPS.some((t) => t.id === 'TR-101' && t.cust_id === 'C1'));
    assert.equal(boot.data.Q.find((q) => q.id === 'Q-2051')?.lead, 'L1');

    // 2. Duplicate prevention across Website Enquiry, CRM Lead, Customer, and Double Conversion
    const web1 = await req('POST', '/api/public/enquiries', {
      name: 'Pranav Rao', phone: '98480 77111', pkg: 'P2', pax: 2, msg: 'First click',
    });
    assert.equal(web1.status, 201);
    const web2 = await req('POST', '/api/public/enquiries', {
      name: 'Pranav Rao', phone: '+91 9848077111', pkg: 'P2', pax: 2, msg: 'Accidental double submit',
    });
    assert.equal(web2.status, 201);
    assert.equal(web2.data.lead.id, web1.data.lead.id); // Deduplicated!

    const dupLead = await req('POST', '/api/leads', {
      name: 'Pranav Copy', phone: '9848077111', pkg: 'P1', pax: 2,
    }, execTok);
    assert.equal(dupLead.status, 409);

    const dupCust = await req('POST', '/api/customers', {
      name: 'Raghav Duplicate', phone: '+91 98490-45001', city: 'Vizag',
    }, execTok);
    assert.equal(dupCust.status, 409);

    // 3. Full Handover E2E: Public Appt -> Exec Confirm & Lead -> Coord Trip Plan & Verify -> Manager Approve -> Exec Quote -> Public Accept -> Coord Alloc -> Accountant Pay & Invoice -> Public Track
    const ap = await req('POST', '/api/public/appointments', {
      name: 'Neha Kapoor', phone: '98480 77222', date: '2026-12-22', time: '03:00 pm', mode: 'Video call', topic: 'Goa Honeymoon',
    });
    assert.equal(ap.status, 201);

    const apConf = await req('PATCH', `/api/appointments/${ap.data.appointment.id}`, { status: 'Confirmed' }, execTok);
    assert.equal(apConf.status, 200);

    const ldRes = await req('POST', '/api/leads', {
      name: 'Neha Kapoor', phone: '98480 77222', pkg: 'P4', pax: 2, source: 'Website', owner: 'Meghana', note: 'From Appt',
    }, execTok);
    assert.equal(ldRes.status, 201);
    const ldId = ldRes.data.lead.id;

    // Seed C1 -> wait: create customer once first so Trip Plan auto-links existing customer by Lead phone!
    const nehaCust = await req('POST', '/api/customers', {
      name: 'Neha Kapoor', phone: '98480 77222', email: 'neha@example.com', city: 'Hyderabad',
    }, execTok);
    assert.equal(nehaCust.status, 201);

    const tripRes = await req('POST', '/api/planner/trips', {
      title: 'Neha & Sid Goa Escape', lead_id: ldId, dest: 'Goa', start_city: 'Hyderabad', start_date: '2027-02-10', nights: 3, adults: 2, rooms: 1,
    }, coordTok);
    assert.equal(tripRes.status, 201);
    assert.equal(tripRes.data.trip.cust_id, nehaCust.data.customer.id); // Auto-linked, no duplicate!
    const trId = tripRes.data.trip.id;
    const optId = tripRes.data.trip.options[0].id;

    const costAdd = await req('PUT', `/api/planner/trips/${trId}/options/${optId}/costs`, {
      items: [
        { category: 'hotel', item_name: 'Taj Holiday Village', city: 'Goa', spec: 'Sea Cottages', meal_plan: 'CP', calc_mode: 'nightly', qty: 1, units: 3, unit_rate: 8000 },
        { category: 'transport', item_name: 'Ertiga AC', city: 'Goa', calc_mode: 'lump_sum', qty: 1, units: 1, unit_rate: 6000 },
      ],
    }, coordTok);
    assert.equal(costAdd.status, 200);
    assert.equal(costAdd.data.trip.options[0].base_cost, 30000);

    // Coord verifies costs, cannot approve (403); Sales Manager approves (200)
    assert.equal((await req('POST', `/api/planner/trips/${trId}/verify`, {}, coordTok)).status, 200);
    assert.equal((await req('POST', `/api/planner/trips/${trId}/approve`, {}, coordTok)).status, 403);
    assert.equal((await req('POST', `/api/planner/trips/${trId}/approve`, {}, mgrTok)).status, 200);

    // Sales Exec publishes & locks Sent quote
    const pq = await req('POST', `/api/planner/trips/${trId}/publish-quote`, { status: 'Sent' }, execTok);
    assert.equal(pq.status, 201);
    const qId = pq.data.quote.id;

    // Customer views & accepts quote online -> links existing Customer (no duplicate!) & converts Booking
    const pubQ = await req('GET', `/api/public/quotations/${qId}`);
    assert.equal(pubQ.status, 200);
    const acc = await req('POST', `/api/public/quotations/${qId}/accept`, { optionIndex: 0 });
    assert.equal(acc.status, 200);
    const bkId = acc.data.bookingId;

    // Double conversion via CRM must fail 409 (no duplicate booking!)
    const dblConv = await req('POST', `/api/quotations/${qId}/convert`, {}, ownTok);
    assert.equal(dblConv.status, 409);

    // Coordinator allocates room/seat; Accountant collects payment + issues POS invoice
    assert.equal((await req('PUT', `/api/bookings/${bkId}/allocations`, {
      allocs: [{ traveller: 'Neha Kapoor', room: 'Villa-12', seat: 'SUV-1', meal: 'Veg' }],
    }, coordTok)).status, 200);

    const payRes = await req('POST', `/api/bookings/${bkId}/payments`, { a: 15000, m: 'UPI' }, accountantToken);
    assert.equal(payRes.status, 201);

    const invRes = await req('POST', '/api/billing/charge', {
      name: 'Neha Kapoor', phone: '98480 77222', cart: [{ n: 'Goa Resort Package', qty: 1, p: 34248 }],
      disc: 0, gst: 5, recv: 15000, mode: 'UPI',
    }, accountantToken);
    assert.equal(invRes.status, 201);
    assert.equal(invRes.data.newCustomer, null); // Reused existing customer!

    // Customer Self-Service Tracker confirms end-to-end linkage
    const trk = await req('POST', '/api/public/track', { bookingId: bkId, phone: '7222' });
    assert.equal(trk.status, 200);
    assert.equal(trk.data.customer.name, 'Neha Kapoor');
    assert.equal(trk.data.booking.pays[0].a, 15000);
    assert.equal(trk.data.booking.allocs[0].room, 'Villa-12');

    // 4. Bulk Excel (.csv / .xlsx) Lead + Draft Quotation Import with 10-digit phone deduplication
    const csvSample = [
      'Name,Phone,Destination,Travel Date,Pax,Budget,Source,Notes',
      'Siddharth Rao,98480 66111,Manali,2027-03-10,4,74000,WhatsApp,Family trip',
      'Siddharth Dup,+91 9848066111,Goa,2027-03-12,2,40000,Instagram,Duplicate in file',
      'Harika Existing,98480 12001,Malaysia,2027-03-15,2,90000,Website,Duplicate active L1',
      'Bad Row,12345,Kerala,2027-03-20,2,50000,Walk-in,Invalid short phone',
    ].join('\n');
    const prevCsv = await req('POST', '/api/leads/import-preview', {
      fileName: 'leads.csv',
      base64: Buffer.from(csvSample, 'utf8').toString('base64'),
    }, execTok);
    assert.equal(prevCsv.status, 200);
    assert.equal(prevCsv.data.summary.valid, 1);
    assert.equal(prevCsv.data.summary.duplicates, 2);
    assert.equal(prevCsv.data.summary.invalid, 1);

    const confCsv = await req('POST', '/api/leads/import-confirm', {
      rows: prevCsv.data.rows.filter((r) => r.status === 'valid'),
      generateQuotes: true,
      assignOwner: 'Meghana',
    }, execTok);
    assert.equal(confCsv.status, 201);
    assert.equal(confCsv.data.createdLeads.length, 1);
    assert.equal(confCsv.data.createdQuotes.length, 1);
    assert.equal(confCsv.data.createdQuotes[0].lead, confCsv.data.createdLeads[0].id);

    // 5. Costing .xlsx Import -> Also creates Lead + Trip Plan + Draft Quotation
    const makeZip = (files) => {
      const locals = [];
      const centrals = [];
      let offset = 0;
      for (const [name, content] of files) {
        const data = Buffer.from(content, 'utf8');
        const nameBuf = Buffer.from(name, 'utf8');
        const crc = zlib.crc32(data) >>> 0;
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt32LE(crc, 14);
        lh.writeUInt32LE(data.length, 18);
        lh.writeUInt32LE(data.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        locals.push(lh, nameBuf, data);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt32LE(crc, 16);
        cd.writeUInt32LE(data.length, 20);
        cd.writeUInt32LE(data.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt32LE(offset, 42);
        centrals.push(cd, nameBuf);
        offset += 30 + nameBuf.length + data.length;
      }
      const cdBuf = Buffer.concat(centrals);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(files.length, 8);
      eocd.writeUInt16LE(files.length, 10);
      eocd.writeUInt32LE(cdBuf.length, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...locals, cdBuf, eocd]);
    };
    const costXlsx = makeZip([
      ['xl/workbook.xml', '<workbook><sheets><sheet name="3 star"/></sheets></workbook>'],
      ['xl/worksheets/sheet1.xml', `<worksheet><sheetData>
        <row r="1"><c r="A1" t="inlineStr"><is><t>Lead+Quote Excel · Priya Nair 2 Adults</t></is></c></row>
        <row r="2"><c r="A2" t="inlineStr"><is><t>Day</t></is></c><c r="B2" t="inlineStr"><is><t>Date</t></is></c><c r="C2" t="inlineStr"><is><t>Programme</t></is></c><c r="D2" t="inlineStr"><is><t>Overnight</t></is></c><c r="E2" t="inlineStr"><is><t>Hotel</t></is></c><c r="F2" t="inlineStr"><is><t>Room Type</t></is></c><c r="G2" t="inlineStr"><is><t>Tariff</t></is></c><c r="H2" t="inlineStr"><is><t>Transport</t></is></c><c r="I2" t="inlineStr"><is><t>Vehicle</t></is></c><c r="J2" t="inlineStr"><is><t>Meal Plan</t></is></c></row>
        <row r="3"><c r="A3" t="inlineStr"><is><t>Day 1</t></is></c><c r="B3" t="inlineStr"><is><t>2027-08-10</t></is></c><c r="C3" t="inlineStr"><is><t>Kochi to Munnar</t></is></c><c r="D3" t="inlineStr"><is><t>Munnar</t></is></c><c r="E3" t="inlineStr"><is><t>Tea Valley Resort</t></is></c><c r="F3" t="inlineStr"><is><t>Deluxe</t></is></c><c r="G3"><v>12000</v></c><c r="H3"><v>8000</v></c><c r="I3" t="inlineStr"><is><t>Etios</t></is></c><c r="J3" t="inlineStr"><is><t>CP</t></is></c></row>
      </sheetData></worksheet>`],
    ]);
    const stgLd = await req('POST', '/api/excel-imports/preview', {
      fileName: 'priya-kerala.xlsx',
      base64: costXlsx.toString('base64'),
    }, execTok);
    assert.equal(stgLd.status, 200);
    const confLd = await req('POST', `/api/excel-imports/${stgLd.data.importRecord.id}/confirm`, {
      createLead: true,
      phone: '98480 66222',
      publishQuote: true,
    }, execTok);
    assert.equal(confLd.status, 201);
    assert.ok(confLd.data.lead?.id);
    assert.equal(confLd.data.trip.lead_id, confLd.data.lead.id);
    assert.equal(confLd.data.quote.lead, confLd.data.lead.id);
  });

  it('supports helloGTX enterprise features end-to-end: round-robin, to-dos, visas, contracting, vouchers, PAN/TCS, aging, b2b, webhooks, checkout & customer portal', async () => {
    const loginRes = await req('POST', '/api/auth/login', { email: 'owner@bluepeak.example', password: 'demo123' });
    assert.equal(loginRes.status, 200);
    const ownerTok = loginRes.data.token;

    // 1. Public bootstrap strips private tokens/secrets while exposing safe CMS + FX + gateway
    const pubBoot = await req('GET', '/api/public/bootstrap');
    assert.equal(pubBoot.status, 200);
    assert.equal(pubBoot.data.settings.integrations.whatsapp, undefined);
    assert.equal(pubBoot.data.settings.integrations.meta, undefined);
    assert.ok(pubBoot.data.settings.websiteCms.bannerOffer);
    assert.ok(pubBoot.data.VISAS.length >= 4);

    // 2. Integrations & CMS + Round-Robin Auto-Allocation
    const integ = await req('PATCH', '/api/workspace/integrations', {
      roundRobin: true,
      fx: { USD: 85.0, THB: 2.5, INR: 1 },
      whatsapp: { phoneId: '100998877', webhookSecret: 'sec-wa-1' },
      meta: { verifyToken: 'sec-meta-1' },
    }, ownerTok);
    assert.equal(integ.status, 200);
    assert.equal(integ.data.integrations.roundRobin, true);

    const cms = await req('PATCH', '/api/workspace/cms', {
      bannerOffer: 'Flash Winter Offer: 15% Off Kashmir & Manali',
      trending: 'Kashmir, Maldives, Thailand',
    }, ownerTok);
    assert.equal(cms.status, 200);
    assert.deepEqual(cms.data.websiteCms.trending, ['Kashmir', 'Maldives', 'Thailand']);

    const l1 = await req('POST', '/api/leads', { name: 'RR Lead One', phone: '98480 55101', owner: 'Auto' }, ownerTok);
    const l2 = await req('POST', '/api/leads', { name: 'RR Lead Two', phone: '98480 55102', owner: 'Auto' }, ownerTok);
    assert.equal(l1.status, 201);
    assert.equal(l2.status, 201);
    assert.notEqual(l1.data.lead.owner, l2.data.lead.owner);

    // 3. Webhooks: Meta Lead Ads, WhatsApp Bot & IVR
    const metaChallenge = await req('GET', '/api/webhooks/meta-leads?hub.mode=subscribe&hub.verify_token=sec-meta-1&hub.challenge=CHALLENGE_OK');
    assert.equal(metaChallenge.status, 200);
    assert.equal(metaChallenge.text, 'CHALLENGE_OK');

    const metaPost = await req('POST', '/api/webhooks/meta-leads', {
      name: 'Meta Ad Traveller',
      phone: '98480 55103',
      pkg: 'P2',
      pax: 4,
      channel: 'Instagram',
    });
    assert.equal(metaPost.status, 201);
    assert.ok(metaPost.data.leadId);

    const waBot = await req('POST', '/api/webhooks/whatsapp', {
      name: 'Vamsi Krishna',
      phone: '98480 12002',
      text: '2',
    });
    assert.equal(waBot.status, 200);
    assert.match(waBot.data.botReply, /Top Packages/);

    const ivrLog = await req('POST', '/api/webhooks/ivr', {
      phone: '98480 55103',
      durationSec: 95,
      agent: 'Kiran',
      outcome: 'Connected',
    });
    assert.equal(ivrLog.status, 200);
    assert.equal(ivrLog.data.leadId, metaPost.data.leadId);

    // 4. Staff To-Do Task CRUD
    const tdAdd = await req('POST', '/api/todos', { title: 'Follow up Meta Ad Lead', owner: 'Kiran', priority: 'High' }, ownerTok);
    assert.equal(tdAdd.status, 201);
    const tdDone = await req('PATCH', `/api/todos/${tdAdd.data.todo.id}`, { status: 'Done' }, ownerTok);
    assert.equal(tdDone.status, 200);
    assert.equal(tdDone.data.todo.status, 'Done');
    const tdDel = await req('DELETE', `/api/todos/${tdAdd.data.todo.id}`, undefined, ownerTok);
    assert.equal(tdDel.status, 200);

    // 5. Visa Master CRUD
    const vAdd = await req('POST', '/api/visas', {
      country: 'Singapore',
      visaType: '30-Day E-Visa',
      processingDays: 4,
      feeInr: 2500,
      serviceFee: 1000,
      checklist: ['Passport', 'Photo', 'Form 14A'],
    }, ownerTok);
    assert.equal(vAdd.status, 201);
    assert.equal(vAdd.data.visa.checklist.length, 3);
    const vDel = await req('DELETE', `/api/visas/${vAdd.data.visa.id}`, undefined, ownerTok);
    assert.equal(vDel.status, 200);

    // 6. B2B Sub-Agents + Multi-Currency Split-Stay Contracting Quote Builder
    const b2bAdd = await req('POST', '/api/b2b-agents', { agencyName: 'Vizag Holidays B2B', contactName: 'Ramesh', phone: '98480 99004', markupPct: 10 }, ownerTok);
    assert.equal(b2bAdd.status, 201);

    const splitQuote = await req('POST', '/api/contracting/build-quote', {
      items: [
        { id: 'IM1', nights: 2, rooms: 1, rateTier: 'weekday', daysPrior: 35 },
        { id: 'IM2', nights: 2, rooms: 1, rateTier: 'weekend', daysPrior: 35 },
      ],
      applyPromo: true,
      b2bAgentId: b2bAdd.data.agent.id,
    }, ownerTok);
    assert.equal(splitQuote.status, 200);
    assert.equal(splitQuote.data.lines.length, 2);
    assert.equal(splitQuote.data.lines[0].promoPct, 10);
    assert.equal(splitQuote.data.agentMarkupPct, 10);
    assert.ok(splitQuote.data.finalInr > splitQuote.data.baseInr);

    // 7. Vouchers + WhatsApp Delivery, PAN Verification + TCS & Debtors Aging
    const vch = await req('POST', '/api/vouchers', {
      bookingId: 'BK-1041',
      title: 'Manali Volvo Confirmation Voucher',
      providerName: 'Snow Peak Resort',
      confirmationNo: 'CNF-MNL-777',
    }, ownerTok);
    assert.equal(vch.status, 201);

    const vchWa = await req('POST', `/api/vouchers/${vch.data.voucher.id}/share-wa`, {}, ownerTok);
    assert.equal(vchWa.status, 200);
    assert.equal(vchWa.data.voucher.sharedWa, true);
    assert.match(vchWa.data.waUrl, /api\.whatsapp\.com/);

    const panBad = await req('POST', '/api/bookings/BK-1042/verify-pan', { pan: 'INVALID' }, ownerTok);
    assert.equal(panBad.status, 400);
    const panOk = await req('POST', '/api/bookings/BK-1042/verify-pan', { pan: 'ABCDE1234F', tcsRate: 5 }, ownerTok);
    assert.equal(panOk.status, 200);
    assert.equal(panOk.data.panOk, true);
    assert.equal(panOk.data.tcsRate, 5);

    const aging = await req('GET', '/api/finance/aging', undefined, ownerTok);
    assert.equal(aging.status, 200);
    assert.ok(aging.data.totalDue >= 0);
    assert.ok(aging.data.totalTcs >= 9000);

    // 8. Marketing Email Campaign & Dynamic Website Search
    const emCamp = await req('POST', '/api/marketing/email-campaign', {
      subject: 'Winter Kashmir Escape',
      audience: 'All customers',
      pkgId: 'P2',
    }, ownerTok);
    assert.equal(emCamp.status, 201);
    assert.equal(emCamp.data.landingPath, '/#offer/p2');

    const pkgFilter = await req('GET', '/api/public/packages?region=International&maxPrice=60000');
    assert.equal(pkgFilter.status, 200);
    assert.ok(pkgFilter.data.packages.every((p) => p.region === 'International' && p.price <= 60000));

    // 9. Public Fixed Departure Buy Online Checkout + Customer Login Portal
    const openDepPkg = (await req('GET', '/api/public/packages?region=Domestic')).data.packages.find((p) => p.departures.some((d) => d.seatsLeft >= 1));
    const chk = await req('POST', '/api/public/checkout', {
      name: 'Ananya Deshmukh',
      phone: '98480 55199',
      pkgId: openDepPkg ? openDepPkg.id : 'P1',
      depId: openDepPkg ? openDepPkg.departures.find((d) => d.seatsLeft >= 1).id : '',
      pax: 1,
      mode: 'Razorpay / UPI',
    });
    assert.equal(chk.status, 201);
    assert.ok(chk.data.bookingId.startsWith('BK-'));
    assert.ok(chk.data.receiptNo.startsWith('RC-'));
    assert.ok(chk.data.gatewayRef.startsWith('PG-'));
    assert.ok(chk.data.voucherId.startsWith('VCH-'));

    const cLoginBad = await req('POST', '/api/public/customer-login', { identifier: '98480 55199', pin: '0000' });
    assert.equal(cLoginBad.status, 401);

    const cLogin = await req('POST', '/api/public/customer-login', { identifier: '98480 55199', pin: '1234' });
    assert.equal(cLogin.status, 200);
    assert.ok(cLogin.data.token);

    const portal = await req('GET', `/api/public/customer-portal?token=${encodeURIComponent(cLogin.data.token)}`);
    assert.equal(portal.status, 200);
    assert.ok(portal.data.bookings.some((b) => b.id === chk.data.bookingId));
    assert.ok(portal.data.bookings.some((b) => (b.vouchers || []).some((v) => v.id === chk.data.voucherId)));

    // 10. Custom Extra Services with custom names & pricing on Quotations (Ready Package + Public Quote)
    const cq = await req('POST', '/api/quotations', {
      name: 'Meera Custom Services',
      phone: '98480 55188',
      pkg: 'P1',
      pax: 2,
      date: '2026-12-25',
      add: {
        ins: true,
        custom: [
          { id: 'cs-1', n: 'Solang Snow Suit Rental', p: 1200, pp: 1, qty: 1 },
          { id: 'cs-2', n: 'Private Bonfire & Guitar Night', p: 3500, pp: 0, qty: 1 },
        ],
      },
      disc: 0,
      gst: 5,
      status: 'Sent',
    }, ownerTok);
    assert.equal(cq.status, 201);
    // Base (18500*2=37000) + ins (450*2=900) + Solang Snow Suit (1200*2=2400) + Bonfire (3500) = 43800 + 5% GST (2190) = 45990
    assert.equal(cq.data.quote.total, 45990);
    assert.equal(cq.data.quote.add.custom.length, 2);
    assert.equal(cq.data.quote.add.custom[0].n, 'Solang Snow Suit Rental');

    const pubCq = await req('GET', `/api/public/quotations/${cq.data.quote.id}`);
    assert.equal(pubCq.status, 200);
    assert.equal(pubCq.data.quote.add.custom.length, 2);
    assert.equal(pubCq.data.quote.total, 45990);

    // 11. Custom / Negotiated Package Price override directly at Quotation level (e.g. 30k -> 25k)
    const negQ = await req('POST', '/api/quotations', {
      name: 'Ramesh Negotiated Quote',
      phone: '98480 55177',
      pkg: 'P1',
      pax: 2,
      date: '2026-12-26',
      add: { pkgPrice: 25000 },
      disc: 0,
      gst: 5,
      status: 'Sent',
    }, ownerTok);
    assert.equal(negQ.status, 201);
    // 25000 * 2 = 50000 + 5% GST (2500) = 52500
    assert.equal(negQ.data.quote.pkgPrice, 25000);
    assert.equal(negQ.data.quote.total, 52500);
    const pubNeg = await req('GET', `/api/public/quotations/${negQ.data.quote.id}`);
    assert.equal(pubNeg.status, 200);
    assert.equal(pubNeg.data.quote.add.pkgPrice, 25000);
    assert.equal(pubNeg.data.quote.total, 52500);
    assert.equal(pubNeg.data.pkg.price, 18500); // catalog price untouched
  });
});
