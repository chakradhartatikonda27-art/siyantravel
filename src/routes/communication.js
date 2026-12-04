import { withTransaction } from '../../db/database.js';
import { HttpError, json, nextTableId, readBody } from '../helpers.js';

export function registerCommunicationRoutes(router) {
  router.add(
    'POST',
    '/api/conversations',
    async (req, res) => {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const ch = String(b.ch || 'WhatsApp');
      if (!name) throw new HttpError(400, 'Customer name is required');
      const conv = withTransaction((db) => {
        let existing = db.prepare('SELECT * FROM conversations WHERE customer_name = ? LIMIT 1').get(name);
        if (existing) {
          const msgs = db
            .prepare('SELECT is_me, text, when_label FROM messages WHERE conv_id = ? ORDER BY id ASC')
            .all(existing.id)
            .map((m) => ({ me: m.is_me ? 1 : 0, t: m.text, w: m.when_label }));
          return { id: existing.id, name: existing.customer_name, ch: existing.channel, msgs };
        }
        const id = nextTableId(db, 'conversations', 'id', 'M', 1);
        db.prepare('INSERT INTO conversations (id, customer_name, channel) VALUES (?, ?, ?)').run(id, name, ch);
        return { id, name, ch, msgs: [] };
      });
      json(res, 200, { conversation: conv });
    },
    { perm: 'communication' }
  );

  router.add(
    'POST',
    '/api/conversations/:id/messages',
    async (req, res, { params }) => {
      const b = await readBody(req);
      const text = String(b.text || '').trim();
      if (!text) throw new HttpError(400, 'Message cannot be empty');
      const msg = withTransaction((db) => {
        const c = db.prepare('SELECT id FROM conversations WHERE id = ?').get(params.id);
        if (!c) throw new HttpError(404, 'Conversation not found');
        db.prepare('INSERT INTO messages (conv_id, is_me, text, when_label) VALUES (?, 1, ?, ?)').run(
          params.id, text, 'Just now'
        );
        db.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").run(params.id);
        return { me: 1, t: text, w: 'Just now' };
      });
      json(res, 201, { message: msg });
    },
    { perm: 'communication' }
  );
}
