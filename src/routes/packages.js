import { withTransaction } from '../../db/database.js';
import { HttpError, json, logAudit, nextTableId, readBody } from '../helpers.js';
import { loadPackages } from './bootstrap.js';

function getPkg(db, id) {
  const all = loadPackages(db);
  return all.find((p) => p.id === id) || null;
}

export function registerPackageRoutes(router) {
  router.add(
    'POST',
    '/api/packages',
    async (req, res) => {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const dest = String(b.dest || '').trim();
      const from = String(b.from || '').trim();
      const nights = Number(b.nights || 0);
      const price = Number(b.price || 0);
      if (!name || !dest || !from || !(nights > 0) || !(price > 0)) {
        throw new HttpError(400, 'Name, destination, departure location, nights, and price are required.');
      }
      const pkg = withTransaction((db) => {
        const id = nextTableId(db, 'packages', 'id', 'P', 1);
        const region = String(b.region || 'Domestic');
        const scene = region === 'International' ? 'beach' : 'forest';
        const cost = Math.round(price * 0.72);
        const hotel = String(b.hotel || '').trim() || 'To be decided';
        const fallbackImg = region === 'International'
          ? 'https://images.unsplash.com/photo-1676220022985-f8de09546464?auto=format&fit=crop&w=1200&q=80'
          : 'https://images.unsplash.com/photo-1692718679610-51e5fbfa2646?auto=format&fit=crop&w=1200&q=80';
        const img = String(b.img || '').trim() || fallbackImg;
        const rawGal = Array.isArray(b.gallery)
          ? b.gallery
          : String(b.gallery || '').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
        const gallery = rawGal.length ? rawGal : [
          'https://images.unsplash.com/photo-1507061549437-b86e34070cb4?auto=format&fit=crop&w=1200&q=80',
          'https://images.unsplash.com/photo-1739191758500-1b81fe5430a2?auto=format&fit=crop&w=1200&q=80',
        ];
        const inc = Array.isArray(b.inc) && b.inc.length ? b.inc.map((s) => String(s)) : ['Stay', 'Transfers'];
        const exc = Array.isArray(b.exc) && b.exc.length ? b.exc.map((s) => String(s)) : ['Personal expenses'];
        const transport = String(b.transport || '').trim() || 'To be decided';
        const meals = String(b.meals || '').trim() || 'Breakfast';
        db.prepare(
          `INSERT INTO packages (id, name, dest, region, nights, from_loc, price, cost, art, hue, scene, hotel, transport, meals, inc_json, exc_json, image_url, gallery_json, custom)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'hill', 250, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
        ).run(id, name, dest, region, nights, from, price, cost, scene, hotel, transport, meals, JSON.stringify(inc), JSON.stringify(exc), img, JSON.stringify(gallery));

        const insertDay = db.prepare(
          'INSERT INTO package_days (package_id, sort_order, title, location, acts_json, meals) VALUES (?, ?, ?, ?, ?, ?)'
        );
        const aiDays = Array.isArray(b.days) && b.days.length ? b.days : null;
        if (aiDays) {
          aiDays.forEach((dy, idx) => {
            insertDay.run(
              id,
              idx,
              String(dy.t || (idx ? 'Day ' + (idx + 1) : 'Arrival')),
              String(dy.loc || dest),
              JSON.stringify(Array.isArray(dy.acts) && dy.acts.length ? dy.acts : ['Sightseeing']),
              String(dy.meals || meals)
            );
          });
        } else {
          for (let i = 0; i < nights + 1; i++) {
            insertDay.run(
              id, i, i ? 'Day ' + (i + 1) : 'Arrival', dest, JSON.stringify(['Add activities for this day']), 'Breakfast'
            );
          }
        }
        return getPkg(db, id);
      });
      json(res, 201, { pkg });
    },
    { perm: 'packages' }
  );

  router.add(
    'POST',
    '/api/packages/:id/copy',
    (_req, res, { params }) => {
      const copy = withTransaction((db) => {
        const src = db.prepare('SELECT * FROM packages WHERE id = ?').get(params.id);
        if (!src) throw new HttpError(404, 'Package not found');
        const id = nextTableId(db, 'packages', 'id', 'P', 1);
        db.prepare(
          `INSERT INTO packages (id, name, dest, region, nights, from_loc, price, cost, art, hue, scene, hotel, transport, meals, inc_json, exc_json, image_url, gallery_json, custom)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
        ).run(
          id, src.name + ' (custom copy)', src.dest, src.region, src.nights, src.from_loc, src.price, src.cost,
          src.art, src.hue, src.scene, src.hotel, src.transport, src.meals, src.inc_json, src.exc_json, src.image_url || '', src.gallery_json || '[]'
        );
        const days = db.prepare('SELECT * FROM package_days WHERE package_id = ? ORDER BY sort_order ASC').all(params.id);
        const insertDay = db.prepare(
          'INSERT INTO package_days (package_id, sort_order, title, location, acts_json, meals) VALUES (?, ?, ?, ?, ?, ?)'
        );
        for (const d of days) {
          insertDay.run(id, d.sort_order, d.title, d.location, d.acts_json, d.meals);
        }
        return getPkg(db, id);
      });
      json(res, 201, { pkg: copy });
    },
    { perm: 'packages' }
  );

  router.add(
    'PATCH',
    '/api/packages/:id',
    async (req, res, { params, user }) => {
      const b = await readBody(req);
      const pkg = withTransaction((db) => {
        const cur = db.prepare('SELECT * FROM packages WHERE id = ?').get(params.id);
        if (!cur) throw new HttpError(404, 'Package not found');
        const name = b.name !== undefined ? String(b.name).trim() || cur.name : cur.name;
        const dest = b.dest !== undefined ? String(b.dest).trim() || cur.dest : cur.dest;
        const fromLoc = b.from !== undefined ? String(b.from).trim() || cur.from_loc : cur.from_loc;
        const region = b.region !== undefined ? String(b.region).trim() || cur.region : cur.region;
        const nights = b.nights !== undefined && Number(b.nights) > 0 ? Number(b.nights) : cur.nights;
        const price = b.price !== undefined && Number(b.price) > 0 ? Number(b.price) : cur.price;
        const cost = b.cost !== undefined && Number(b.cost) >= 0 ? Number(b.cost) : cur.cost;
        const hotel = b.hotel !== undefined ? String(b.hotel).trim() || cur.hotel : cur.hotel;
        const transport = b.transport !== undefined ? String(b.transport).trim() || cur.transport : cur.transport;
        const meals = b.meals !== undefined ? String(b.meals).trim() || cur.meals : cur.meals;
        const img = b.img !== undefined ? String(b.img).trim() : cur.image_url;
        let galleryJson = cur.gallery_json || '[]';
        if (b.gallery !== undefined) {
          const arr = Array.isArray(b.gallery)
            ? b.gallery
            : String(b.gallery || '').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
          galleryJson = JSON.stringify(arr);
        }
        db.prepare(
          `UPDATE packages SET name = ?, dest = ?, from_loc = ?, region = ?, nights = ?, price = ?, cost = ?, hotel = ?, transport = ?, meals = ?, image_url = ?, gallery_json = ? WHERE id = ?`
        ).run(name, dest, fromLoc, region, nights, price, cost, hotel, transport, meals, img, galleryJson, params.id);
        logAudit(db, user.n, `Updated package ${name}`, params.id);
        return getPkg(db, params.id);
      });
      json(res, 200, { pkg });
    },
    { perm: 'packages' }
  );

  router.add(
    'DELETE',
    '/api/packages/:id',
    (_req, res, { params, user }) => {
      withTransaction((db) => {
        const cur = db.prepare('SELECT id, name FROM packages WHERE id = ?').get(params.id);
        if (!cur) throw new HttpError(404, 'Package not found');
        const usedBk = db.prepare('SELECT COUNT(*) AS cnt FROM bookings WHERE pkg_id = ?').get(params.id).cnt;
        if (usedBk > 0) {
          throw new HttpError(409, `Cannot delete "${cur.name}" because ${usedBk} booking(s) reference it.`);
        }
        const usedDep = db.prepare('SELECT COUNT(*) AS cnt FROM departures WHERE pkg_id = ?').get(params.id).cnt;
        if (usedDep > 0) {
          throw new HttpError(409, `Cannot delete "${cur.name}" because ${usedDep} departure(s) reference it.`);
        }
        db.prepare('DELETE FROM quotations WHERE pkg_id = ?').run(params.id);
        db.prepare('DELETE FROM leads WHERE pkg_id = ?').run(params.id);
        db.prepare('DELETE FROM packages WHERE id = ?').run(params.id);
        logAudit(db, user.n, `Deleted package ${cur.name}`, params.id);
      });
      json(res, 200, { ok: true });
    },
    { perm: 'packages' }
  );

  router.add(
    'PUT',
    '/api/packages/:id/days/reorder',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const from = Number(b.from);
      const to = Number(b.to);
      const pkg = withTransaction((db) => {
        const days = db.prepare('SELECT * FROM package_days WHERE package_id = ? ORDER BY sort_order ASC').all(params.id);
        if (!days.length) throw new HttpError(404, 'Package not found');
        if (from < 0 || from >= days.length || to < 0 || to >= days.length) {
          throw new HttpError(400, 'Invalid day index');
        }
        const [moved] = days.splice(from, 1);
        days.splice(to, 0, moved);
        const upd = db.prepare('UPDATE package_days SET sort_order = ? WHERE id = ?');
        days.forEach((d, idx) => upd.run(idx, d.id));
        return getPkg(db, params.id);
      });
      json(res, 200, { pkg });
    },
    { perm: 'itinerary' }
  );

  router.add(
    'PATCH',
    '/api/packages/:id/days/:index',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const index = Number(params.index);
      const pkg = withTransaction((db) => {
        const days = db.prepare('SELECT * FROM package_days WHERE package_id = ? ORDER BY sort_order ASC').all(params.id);
        const day = days[index];
        if (!day) throw new HttpError(404, 'Day not found');
        const title = b.title !== undefined ? String(b.title).trim() || day.title : day.title;
        const location = b.location !== undefined ? String(b.location).trim() || day.location : day.location;
        const meals = b.meals !== undefined ? String(b.meals).trim() || day.meals : day.meals;
        const actsJson = Array.isArray(b.acts) ? JSON.stringify(b.acts.map((x) => String(x).trim()).filter(Boolean)) : day.acts_json;
        db.prepare('UPDATE package_days SET title = ?, location = ?, meals = ?, acts_json = ? WHERE id = ?').run(
          title, location, meals, actsJson, day.id
        );
        return getPkg(db, params.id);
      });
      json(res, 200, { pkg });
    },
    { perm: 'itinerary' }
  );

  router.add(
    'DELETE',
    '/api/packages/:id/days/:index',
    (_req, res, { params }) => {
      const index = Number(params.index);
      const pkg = withTransaction((db) => {
        const days = db.prepare('SELECT * FROM package_days WHERE package_id = ? ORDER BY sort_order ASC').all(params.id);
        if (!days[index]) throw new HttpError(404, 'Day not found');
        if (days.length <= 1) throw new HttpError(400, 'An itinerary must have at least 1 day.');
        db.prepare('DELETE FROM package_days WHERE id = ?').run(days[index].id);
        const rest = days.filter((_, i) => i !== index);
        const upd = db.prepare('UPDATE package_days SET sort_order = ? WHERE id = ?');
        rest.forEach((d, idx) => upd.run(idx, d.id));
        return getPkg(db, params.id);
      });
      json(res, 200, { pkg });
    },
    { perm: 'itinerary' }
  );

  router.add(
    'POST',
    '/api/packages/:id/days',
    (_req, res, { params }) => {
      const pkg = withTransaction((db) => {
        const p = db.prepare('SELECT dest FROM packages WHERE id = ?').get(params.id);
        if (!p) throw new HttpError(404, 'Package not found');
        const row = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS mx FROM package_days WHERE package_id = ?').get(params.id);
        db.prepare(
          'INSERT INTO package_days (package_id, sort_order, title, location, acts_json, meals) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(params.id, row.mx + 1, 'New day', p.dest, JSON.stringify(['Add activities for this day']), 'Breakfast');
        return getPkg(db, params.id);
      });
      json(res, 201, { pkg });
    },
    { perm: 'itinerary' }
  );

  router.add(
    'POST',
    '/api/packages/:id/days/:index/activities',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const index = Number(params.index);
      const text = String(b.text || '').trim();
      if (!text) throw new HttpError(400, 'Activity text is required');
      const pkg = withTransaction((db) => {
        const days = db.prepare('SELECT * FROM package_days WHERE package_id = ? ORDER BY sort_order ASC').all(params.id);
        if (!days[index]) throw new HttpError(404, 'Day not found');
        const acts = JSON.parse(days[index].acts_json || '[]');
        acts.push(text);
        db.prepare('UPDATE package_days SET acts_json = ? WHERE id = ?').run(JSON.stringify(acts), days[index].id);
        return getPkg(db, params.id);
      });
      json(res, 201, { pkg });
    },
    { perm: 'itinerary' }
  );

  router.add(
    'DELETE',
    '/api/packages/:id/days/:index/activities/:actIndex',
    (_req, res, { params }) => {
      const index = Number(params.index);
      const actIndex = Number(params.actIndex);
      const pkg = withTransaction((db) => {
        const days = db.prepare('SELECT * FROM package_days WHERE package_id = ? ORDER BY sort_order ASC').all(params.id);
        if (!days[index]) throw new HttpError(404, 'Day not found');
        const acts = JSON.parse(days[index].acts_json || '[]');
        if (actIndex < 0 || actIndex >= acts.length) throw new HttpError(404, 'Activity not found');
        acts.splice(actIndex, 1);
        db.prepare('UPDATE package_days SET acts_json = ? WHERE id = ?').run(JSON.stringify(acts), days[index].id);
        return getPkg(db, params.id);
      });
      json(res, 200, { pkg });
    },
    { perm: 'itinerary' }
  );
}
