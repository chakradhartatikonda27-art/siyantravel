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
      const status = String(b.status || '').trim();
      if (!['Requested', 'Confirmed', 'Done'].includes(status)) {
        throw new HttpError(400, 'Invalid status');
      }
      withTransaction((db) => {
        const a = db.prepare('SELECT * FROM appointments WHERE id = ?').get(params.id);
        if (!a) throw new HttpError(404, 'Appointment not found');
        db.prepare('UPDATE appointments SET status = ? WHERE id = ?').run(status, params.id);
        if (status === 'Confirmed') {
          waAutoDb(
            db,
            a.name,
            `Hi ${a.name.split(' ')[0]}, your appointment on ${fd(a.date)} at ${a.time} is confirmed.`
          );
        }
      });
      json(res, 200, { ok: true, status });
    },
    { perm: 'appointments' }
  );
}
