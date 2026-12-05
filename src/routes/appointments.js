import { withTransaction } from '../../db/database.js';
import { addDays, fd, HttpError, json, nextTableId, readBody, TODAY, waAutoDb } from '../helpers.js';

export function registerAppointmentRoutes(router) {
  router.add(
    'POST',
    '/api/appointments',
    async (req, res) => {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const phone = String(b.phone || '').trim();
      if (!name || phone.replace(/\D/g, '').length < 10) {
        throw new HttpError(400, 'Valid name and 10-digit phone number are required.');
      }
      const appt = withTransaction((db) => {
        const id = nextTableId(db, 'appointments', 'id', 'A', 1);
        const date = String(b.date || addDays(TODAY, 1));
        const time = String(b.time || '10:00 am');
        const mode = String(b.mode || 'Phone call');
        const email = String(b.email || '');
        const topic = String(b.topic || '');
        db.prepare(
          `INSERT INTO appointments (id, name, phone, email, date, time, mode, topic, status, src)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Confirmed', 'Team')`
        ).run(id, name, phone, email, date, time, mode, topic);
        return { id, name, phone, email, date, time, mode, topic, status: 'Confirmed', src: 'Team' };
      });
      json(res, 201, { appointment: appt });
    },
    { perm: 'appointments' }
  );

  router.add(
    'PATCH',
    '/api/appointments/:id',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const appt = withTransaction((db) => {
        const a = db.prepare('SELECT * FROM appointments WHERE id = ?').get(params.id);
        if (!a) throw new HttpError(404, 'Appointment not found');
        const status = b.status !== undefined ? String(b.status).trim() : a.status;
        if (!['Requested', 'Confirmed', 'Done'].includes(status)) {
          throw new HttpError(400, 'Invalid status');
        }
        const name = b.name !== undefined ? String(b.name).trim() || a.name : a.name;
        const phone = b.phone !== undefined ? String(b.phone).trim() || a.phone : a.phone;
        const email = b.email !== undefined ? String(b.email).trim() : a.email;
        const date = b.date !== undefined ? String(b.date).trim() || a.date : a.date;
        const time = b.time !== undefined ? String(b.time).trim() || a.time : a.time;
        const mode = b.mode !== undefined ? String(b.mode).trim() || a.mode : a.mode;
        const topic = b.topic !== undefined ? String(b.topic).trim() : a.topic;
        db.prepare(
          'UPDATE appointments SET name=?, phone=?, email=?, date=?, time=?, mode=?, topic=?, status=? WHERE id=?'
        ).run(name, phone, email, date, time, mode, topic, status, params.id);
        if (b.status === 'Confirmed' && a.status !== 'Confirmed') {
          waAutoDb(db, name, `Hi ${name.split(' ')[0]}, your appointment on ${fd(date)} at ${time} is confirmed.`);
        }
        return { id: a.id, name, phone, email, date, time, mode, topic, status, src: a.src };
      });
      json(res, 200, { ok: true, status: appt.status, appointment: appt });
    },
    { perm: 'appointments' }
  );

  router.add(
    'DELETE',
    '/api/appointments/:id',
    (_req, res, { params }) => {
      withTransaction((db) => {
        const info = db.prepare('DELETE FROM appointments WHERE id = ?').run(params.id);
        if (info.changes === 0) throw new HttpError(404, 'Appointment not found');
      });
      json(res, 200, { ok: true });
    },
    { perm: 'appointments' }
  );
}
