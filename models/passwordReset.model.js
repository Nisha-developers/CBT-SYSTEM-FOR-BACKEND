// models/passwordReset.model.js
const pool = require('../config/db');

const db = (conn) => conn || pool;

// Store only the SHA-256 of the raw token. The raw token lives only in the email.
async function insert({ tokenHash, subjectType, subjectId, expiresAt, requestedIp, userAgent }, conn) {
  const [r] = await db(conn).execute(
    `INSERT INTO password_resets (token_hash, subject_type, subject_id, expires_at, requested_ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [tokenHash, subjectType, subjectId, expiresAt, requestedIp || null, userAgent ? userAgent.slice(0, 255) : null]);
  return r.insertId;
}

// Find a live (not used, not revoked) reset request by its hashed token.
async function findByHash(tokenHash, conn, { lock = false } = {}) {
  const [rows] = await db(conn).execute(
    `SELECT id, subject_type, subject_id, expires_at, used_at, revoked_at, attempts
       FROM password_resets
      WHERE token_hash = ? ${lock ? 'FOR UPDATE' : ''}`,
    [tokenHash]);
  return rows[0] || null;
}

// Mark this token used (single-use). Also kill any other outstanding tokens for the same admin.
async function consume(id, subjectType, subjectId, conn) {
  const c = db(conn);
  await c.execute('UPDATE password_resets SET used_at = NOW() WHERE id = ?', [id]);
  await c.execute(
    `UPDATE password_resets SET revoked_at = NOW()
      WHERE subject_type = ? AND subject_id = ? AND id <> ? AND used_at IS NULL AND revoked_at IS NULL`,
    [subjectType, subjectId, id]);
}

// When a new reset is requested, invalidate older unused ones.
async function revokeOpenForSubject(subjectType, subjectId, conn) {
  await db(conn).execute(
    `UPDATE password_resets SET revoked_at = NOW()
      WHERE subject_type = ? AND subject_id = ? AND used_at IS NULL AND revoked_at IS NULL`,
    [subjectType, subjectId]);
}

// Count recent requests from one IP (simple in-DB rate limit).
async function countRecentByIp(ip, windowMinutes, conn) {
  const [[row]] = await db(conn).execute(
    `SELECT COUNT(*) AS c FROM password_resets
      WHERE requested_ip = ? AND created_at >= (NOW() - INTERVAL ? MINUTE)`,
    [ip, windowMinutes]);
  return row.c;
}

// Bump the wrong-code/attempts counter; used to cap brute force.
async function bumpAttempts(id, conn) {
  await db(conn).execute('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?', [id]);
}

// Housekeeping — safe to call on a cron.
async function deleteStale() {
  const [r] = await pool.execute(
    'DELETE FROM password_resets WHERE expires_at < (NOW() - INTERVAL 1 DAY) OR used_at < (NOW() - INTERVAL 7 DAY)');
  return r.affectedRows;
}

module.exports = {
  insert, findByHash, consume, revokeOpenForSubject,
  countRecentByIp, bumpAttempts, deleteStale,
};
