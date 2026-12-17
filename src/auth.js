'use strict';
const crypto = require('node:crypto');

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

const isStaff = (role) => role === 'staff' || role === 'admin';

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function bearerToken(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
}

async function startSession(db, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.run('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)',
    [token, userId, new Date().toISOString()]);
  return token;
}

async function endSession(db, token) {
  if (token) await db.run('DELETE FROM sessions WHERE token = ?', [token]);
}

async function publicUser(db, userId) {
  return db.get('SELECT id, email, name, role, department_id AS "departmentId" FROM users WHERE id = ?', [userId]);
}

async function currentUser(db, req) {
  const token = bearerToken(req);
  if (!token) return null;
  const row = await db.get(
    `SELECT u.id, u.email, u.name, u.role, u.department_id AS "departmentId", s.created_at AS "sessionAt"
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ?`,
    [token],
  );
  if (!row) return null;
  if (Date.now() - new Date(row.sessionAt).getTime() > SESSION_MS) {
    await endSession(db, token);
    return null;
  }
  const { sessionAt, ...user } = row;
  return user;
}

module.exports = {
  isStaff,
  hashPassword,
  verifyPassword,
  bearerToken,
  startSession,
  endSession,
  publicUser,
  currentUser,
};
