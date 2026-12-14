'use strict';
const { randomBytes, createHash } = require('node:crypto');

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const digest = value => createHash('sha256').update(value).digest('hex');
const newToken = () => randomBytes(24).toString('hex');

function transfers(db, lifetime = 300000) {
  db.exec(`CREATE TABLE IF NOT EXISTS transfers(
    code TEXT, seat INTEGER, ticket TEXT UNIQUE, expires INTEGER, PRIMARY KEY(code, seat)
  )`);
  const store = db.prepare('INSERT OR REPLACE INTO transfers VALUES(?,?,?,?)');
  const purge = db.prepare('DELETE FROM transfers WHERE expires <= ?');
  const cancel = db.prepare('DELETE FROM transfers WHERE code = ? AND seat = ?');
  const find = db.prepare('SELECT code, seat FROM transfers WHERE ticket = ? AND expires > ?');
  const update = db.prepare('UPDATE games SET slots = json_set(slots, ?, ?) WHERE code = ?');
  return {
    issue(code, seat) {
      purge.run(Date.now());
      const key = Array.from(randomBytes(10), byte => alphabet[byte % alphabet.length]).join('');
      store.run(code, seat, digest(key), Date.now() + lifetime);
      return { type: 'ticket', key: key.slice(0, 5) + '-' + key.slice(5), lifetime };
    },
    cancel(code, seat) { cancel.run(code, seat); },
    claim(input) {
      if (typeof input !== 'string' || input.length > 32) return;
      const key = input.replace(/[\s-]/g, '').toUpperCase();
      if (key.length !== 10) return;
      const row = find.get(digest(key), Date.now());
      if (!row) return;
      const { code, seat } = row, token = newToken();
      // A restart between the transfer and the next world checkpoint must
      // retain the new owner. The old token and ticket expire together.
      db.exec('BEGIN IMMEDIATE');
      try {
        if (update.run('$[' + seat + '].token', token, code).changes !== 1 ||
            cancel.run(code, seat).changes !== 1) {
          db.exec('ROLLBACK');
          return;
        }
        db.exec('COMMIT');
        return { code, seat, token };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
  };
}
module.exports = { transfers, newToken };
