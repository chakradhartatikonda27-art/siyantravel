import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withTransaction } from '../../db/database.js';
import { findCustomerByMatch, HttpError, json, logAudit, nextTableId, readBody } from '../helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UPLOAD_DIR =
  process.env.YATRALANE_UPLOADS ||
  (process.env.VERCEL ? '/tmp/yatralane-uploads/docs' : path.resolve(__dirname, '../../uploads/docs'));

export function registerCustomerRoutes(router) {
  router.add(
    'POST',
    '/api/customers',
    async (req, res) => {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const phone = String(b.phone || '').trim();
      if (!name || phone.replace(/\D/g, '').length < 10) {
        throw new HttpError(400, 'Valid name and 10-digit phone number are required.');
      }
      const customer = withTransaction((db) => {
        if (!b.allowDuplicate) {
          const dup = findCustomerByMatch(db, phone, '');
          if (dup) {
            throw new HttpError(409, `Customer already exists with this phone number: ${dup.name} (${dup.id}).`);
          }
        }
        const id = nextTableId(db, 'customers', 'id', 'C', 1);
        const email = String(b.email || '');
        const city = String(b.city || '');
        const prefs = String(b.prefs || '');
        db.prepare('INSERT INTO customers (id, name, phone, email, city, prefs) VALUES (?, ?, ?, ?, ?, ?)').run(
          id, name, phone, email, city, prefs
        );
        db.prepare('INSERT INTO customer_travellers (customer_id, name, relation, verified) VALUES (?, ?, ?, 0)').run(
          id, name, 'Self'
        );
        db.prepare('INSERT INTO customer_docs (customer_id, doc_name, received) VALUES (?, ?, 0)').run(id, 'Aadhaar card');
        db.prepare('INSERT INTO customer_docs (customer_id, doc_name, received) VALUES (?, ?, 0)').run(id, 'Passport');
        return {
          id, name, phone, email, city, prefs,
          travellers: [{ n: name, rel: 'Self', ok: false }],
          docs: [{ n: 'Aadhaar card', ok: false }, { n: 'Passport', ok: false }],
          notes: [],
        };
      });
      json(res, 201, { customer });
    },
    { perm: 'customers' }
  );

  router.add(
    'POST',
    '/api/customers/:id/docs',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const docName = String(b.name || '').trim();
      if (!docName) throw new HttpError(400, 'Document name is required');
      withTransaction((db) => {
        const info = db
          .prepare('UPDATE customer_docs SET received = 1 WHERE customer_id = ? AND doc_name = ?')
          .run(params.id, docName);
        if (info.changes === 0) throw new HttpError(404, 'Customer document not found');
      });
      json(res, 200, { ok: true });
    },
    { perm: 'customers' }
  );

  router.add(
    'POST',
    '/api/customers/:id/docs/upload',
    async (req, res, { params, user }) => {
      const b = await readBody(req);
      const docName = String(b.docName || '').trim();
      const fileName = String(b.fileName || 'document').replace(/[^a-zA-Z0-9._-]/g, '_');
      const mimeType = String(b.mimeType || 'application/octet-stream');
      const expiryDate = String(b.expiryDate || '').trim();
      const dataUrl = String(b.dataUrl || '');
      if (!docName || !dataUrl) throw new HttpError(400, 'Document name and file are required');

      const allowedMime = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];
      if (!allowedMime.includes(mimeType)) {
        throw new HttpError(400, 'Only PDF, PNG, JPG, and WEBP files are supported');
      }
      const match = dataUrl.match(/^data:[^;]+;base64,(.+)$/);
      if (!match) throw new HttpError(400, 'Invalid file encoding');
      const buf = Buffer.from(match[1], 'base64');
      if (buf.length > 5 * 1024 * 1024) throw new HttpError(400, 'File must be 5 MB or smaller');

      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
      const storedName = `${params.id}_${Date.now()}_${fileName}`;
      fs.writeFileSync(path.join(UPLOAD_DIR, storedName), buf);

      withTransaction((db) => {
        const row = db
          .prepare('SELECT id FROM customer_docs WHERE customer_id = ? AND doc_name = ?')
          .get(params.id, docName);
        if (row) {
          db.prepare(
            'UPDATE customer_docs SET received = 1, file_path = ?, file_name = ?, mime_type = ?, expiry_date = ? WHERE id = ?'
          ).run(storedName, fileName, mimeType, expiryDate, row.id);
        } else {
          db.prepare(
            'INSERT INTO customer_docs (customer_id, doc_name, received, file_path, file_name, mime_type, expiry_date) VALUES (?, ?, 1, ?, ?, ?, ?)'
          ).run(params.id, docName, storedName, fileName, mimeType, expiryDate);
        }
        logAudit(db, user.n, `Uploaded ${docName} (${fileName})`, params.id);
      });

      json(res, 201, {
        doc: {
          n: docName,
          ok: true,
          file: `/api/uploads/docs/${encodeURIComponent(storedName)}`,
          fileName,
          mime: mimeType,
          expiry: expiryDate,
        },
      });
    },
    { perm: 'customers' }
  );

  router.add(
    'GET',
    '/api/uploads/docs/:filename',
    (_req, res, { params }) => {
      const safeName = path.basename(String(params.filename || ''));
      const fullPath = path.join(UPLOAD_DIR, safeName);
      if (!fullPath.startsWith(UPLOAD_DIR) || !fs.existsSync(fullPath)) {
        throw new HttpError(404, 'File not found');
      }
      const ext = path.extname(safeName).toLowerCase();
      const mime = ext === '.pdf' ? 'application/pdf' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      res.writeHead(200, { 'Content-Type': mime, 'Content-Disposition': `inline; filename="${safeName}"` });
      fs.createReadStream(fullPath).pipe(res);
    },
    { perm: 'customers' }
  );

  router.add(
    'POST',
    '/api/customers/:id/notes',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const text = String(b.text || '').trim();
      if (!text) throw new HttpError(400, 'Note text is required');
      withTransaction((db) => {
        const c = db.prepare('SELECT id FROM customers WHERE id = ?').get(params.id);
        if (!c) throw new HttpError(404, 'Customer not found');
        db.prepare('INSERT INTO customer_notes (customer_id, note_date, text) VALUES (?, ?, ?)').run(
          params.id, 'Just now', text
        );
      });
      json(res, 201, { note: { t: text, d: 'Just now' } });
    },
    { perm: 'customers' }
  );

  router.add(
    'PATCH',
    '/api/customers/:id',
    async (req, res, { params, user }) => {
      const b = await readBody(req);
      const customer = withTransaction((db) => {
        const cur = db.prepare('SELECT * FROM customers WHERE id = ?').get(params.id);
        if (!cur) throw new HttpError(404, 'Customer not found');
        const name = b.name !== undefined ? String(b.name || '').trim() : cur.name;
        const phone = b.phone !== undefined ? String(b.phone || '').trim() : cur.phone;
        if (!name || phone.replace(/\D/g, '').length < 10) {
          throw new HttpError(400, 'Valid name and 10-digit phone number are required.');
        }
        const email = b.email !== undefined ? String(b.email).trim() : cur.email;
        const city = b.city !== undefined ? String(b.city).trim() : cur.city;
        const prefs = b.prefs !== undefined ? String(b.prefs).trim() : cur.prefs;
        db.prepare('UPDATE customers SET name = ?, phone = ?, email = ?, city = ?, prefs = ? WHERE id = ?').run(
          name, phone, email, city, prefs, params.id
        );
        logAudit(db, user.n, `Updated customer ${name}`, params.id);
        return { id: params.id, name, phone, email, city, prefs };
      });
      json(res, 200, { customer });
    },
    { perm: 'customers' }
  );

  router.add(
    'DELETE',
    '/api/customers/:id',
    (_req, res, { params, user }) => {
      withTransaction((db) => {
        const cur = db.prepare('SELECT id, name FROM customers WHERE id = ?').get(params.id);
        if (!cur) throw new HttpError(404, 'Customer not found');
        const activeBk = db.prepare("SELECT COUNT(*) AS cnt FROM bookings WHERE cust_id = ? AND status != 'Cancelled'").get(params.id).cnt;
        if (activeBk > 0) {
          throw new HttpError(409, `Cannot delete ${cur.name}: ${activeBk} active booking(s) exist.`);
        }
        db.prepare('DELETE FROM bookings WHERE cust_id = ?').run(params.id);
        db.prepare('DELETE FROM customers WHERE id = ?').run(params.id);
        logAudit(db, user.n, `Deleted customer ${cur.name}`, params.id);
      });
      json(res, 200, { ok: true });
    },
    { perm: 'customers' }
  );

  router.add(
    'POST',
    '/api/customers/:id/travellers',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const name = String(b.n || b.name || '').trim();
      const rel = String(b.rel || 'Co-traveller').trim();
      const ok = !!b.ok;
      if (!name) throw new HttpError(400, 'Traveller name is required.');
      const travellers = withTransaction((db) => {
        const cur = db.prepare('SELECT id FROM customers WHERE id = ?').get(params.id);
        if (!cur) throw new HttpError(404, 'Customer not found');
        db.prepare('INSERT INTO customer_travellers (customer_id, name, relation, verified) VALUES (?, ?, ?, ?)').run(
          params.id, name, rel, ok ? 1 : 0
        );
        return db
          .prepare('SELECT name AS n, relation AS rel, verified AS ok FROM customer_travellers WHERE customer_id = ? ORDER BY id ASC')
          .all(params.id)
          .map((t) => ({ n: t.n, rel: t.rel, ok: !!t.ok }));
      });
      json(res, 201, { travellers });
    },
    { perm: 'customers' }
  );

  router.add(
    'PATCH',
    '/api/customers/:id/travellers/:idx',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const idx = Number(params.idx);
      const travellers = withTransaction((db) => {
        const rows = db.prepare('SELECT * FROM customer_travellers WHERE customer_id = ? ORDER BY id ASC').all(params.id);
        const row = rows[idx];
        if (!row) throw new HttpError(404, 'Traveller not found');
        const nextName = b.n !== undefined ? String(b.n).trim() || row.name : row.name;
        const nextRel = b.rel !== undefined ? String(b.rel).trim() || row.relation : row.relation;
        const nextOk = b.ok !== undefined ? (b.ok ? 1 : 0) : row.verified ? 0 : 1;
        db.prepare('UPDATE customer_travellers SET name = ?, relation = ?, verified = ? WHERE id = ?').run(
          nextName, nextRel, nextOk, row.id
        );
        return db
          .prepare('SELECT name AS n, relation AS rel, verified AS ok FROM customer_travellers WHERE customer_id = ? ORDER BY id ASC')
          .all(params.id)
          .map((t) => ({ n: t.n, rel: t.rel, ok: !!t.ok }));
      });
      json(res, 200, { travellers });
    },
    { perm: 'customers' }
  );

  router.add(
    'DELETE',
    '/api/customers/:id/travellers/:idx',
    (_req, res, { params }) => {
      const idx = Number(params.idx);
      const travellers = withTransaction((db) => {
        const rows = db.prepare('SELECT * FROM customer_travellers WHERE customer_id = ? ORDER BY id ASC').all(params.id);
        const row = rows[idx];
        if (!row) throw new HttpError(404, 'Traveller not found');
        db.prepare('DELETE FROM customer_travellers WHERE id = ?').run(row.id);
        return db
          .prepare('SELECT name AS n, relation AS rel, verified AS ok FROM customer_travellers WHERE customer_id = ? ORDER BY id ASC')
          .all(params.id)
          .map((t) => ({ n: t.n, rel: t.rel, ok: !!t.ok }));
      });
      json(res, 200, { travellers });
    },
    { perm: 'customers' }
  );
}
