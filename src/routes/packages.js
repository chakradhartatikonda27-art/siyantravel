import { withTransaction } from '../../db/database.js';
import { HttpError, json, nextTableId, readBody } from '../helpers.js';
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
        const inc = ['Stay', 'Transfers'];
        const exc = ['Personal expenses'];
        db.prepare(
          `INSERT INTO packages (id, name, dest, region, nights, from_loc, price, cost, art, hue, scene, hotel, transport, meals, inc_json, exc_json, image_url, gallery_json, custom)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'hill', 250, ?, ?, 'To be decided', 'Breakfast', ?, ?, ?, ?, 1)`
        ).run(id, name, dest, region, nights, from, price, cost, scene, hotel, JSON.stringify(inc), JSON.stringify(exc), img, JSON.stringify(gallery));

        const insertDay = db.prepare(
          'INSERT INTO package_days (package_id, sort_order, title, location, acts_json, meals) VALUES (?, ?, ?, ?, ?, ?)'
        );
        for (let i = 0; i < nights + 1; i++) {
          insertDay.run(
            id, i, i ? 'Day ' + (i + 1) : 'Arrival', dest, JSON.stringify(['Add activities for this day']), 'Breakfast'
          );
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
    async (req, res, { params }) => {
      const b = await readBody(req);
      const pkg = withTransaction((db) => {
        const cur = db.prepare('SELECT * FROM packages WHERE id = ?').get(params.id);
        if (!cur) throw new HttpError(404, 'Package not found');
        const name = b.name !== undefined ? String(b.name).trim() || cur.name : cur.name;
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
          `UPDATE packages SET name = ?, price = ?, cost = ?, hotel = ?, transport = ?, meals = ?, image_url = ?, gallery_json = ? WHERE id = ?`
        ).run(name, price, cost, hotel, transport, meals, img, galleryJson, params.id);
        return getPkg(db, params.id);
      });
      json(res, 200, { pkg });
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
      const title = String(b.title || '').trim();
      const pkg = withTransaction((db) => {
        const days = db.prepare('SELECT * FROM package_days WHERE package_id = ? ORDER BY sort_order ASC').all(params.id);
        if (!days[index]) throw new HttpError(404, 'Day not found');
        db.prepare('UPDATE package_days SET title = ? WHERE id = ?').run(title, days[index].id);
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
}
