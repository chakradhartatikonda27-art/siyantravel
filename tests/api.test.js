import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yatralane-test-'));
process.env.YATRALANE_DB = path.join(tmpDir, 'test.db');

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
    assert.match(sw.text, /yatralane-shell-v9/);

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
      phone: '9848066554',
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
});
