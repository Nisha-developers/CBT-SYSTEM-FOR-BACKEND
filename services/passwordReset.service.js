// services/passwordReset.service.js
const crypto = require('crypto');
const env = require('../config/env');
const { sha256, hashPassword } = require('../utils/hash');
const { badRequest } = require('../utils/errors');
const { withTransaction } = require('../utils/transaction');
const passwordResetModel = require('../models/passwordReset.model');
const adminModel = require('../models/admin.model');
const tokenService = require('./token.service');
const mailer = require('../utils/mailer');
const activityService = require('./activity.service');
// NO mailer import yet — add it when you wire real email

const TOKEN_TTL_MIN = 30;
const MAX_REQUESTS_PER_HOUR_PER_IP = 10;
const SUBJECT = 'admin';

// 32 random bytes → 64-char hex. Only this raw value is emailed. Only its SHA-256 is stored.
const newRawToken = () => crypto.randomBytes(32).toString('hex');

// Public reset URL the email links to.
const resetUrlFor = (rawToken) =>
  `${String('http://localhost:5173'|| '').replace(/\/$/, '')}/admin/reset-password/${rawToken}`;

// --------------------------------------------------------------------------
// Step 1: request reset.
// --------------------------------------------------------------------------
async function requestReset({ email, meta }) {
  const ip = meta?.ip || null;

  if (ip && (await passwordResetModel.countRecentByIp(ip, 60)) >= MAX_REQUESTS_PER_HOUR_PER_IP) {
    return { delivered: false };
  }

  const admin = await adminModel.findForLogin(String(email).toLowerCase());
  if (!admin || admin.status !== 'active') return { delivered: false };

  const rawToken = newRawToken();
  const tokenHash = sha256(rawToken);
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MIN * 60 * 1000);

  await withTransaction(async (conn) => {
    await passwordResetModel.revokeOpenForSubject(SUBJECT, admin.id, conn);
    await passwordResetModel.insert({
      tokenHash, subjectType: SUBJECT, subjectId: admin.id, expiresAt,
      requestedIp: ip, userAgent: meta?.userAgent,
    }, conn);
    await activityService.log({
      adminId: admin.id, type: 'auth',
      activity: `Requested a password reset (expires in ${TOKEN_TTL_MIN} min)`, conn,
    });
  });

    const resetUrl = resetUrlFor(rawToken);

  // Real email delivery
  try {
    await mailer.sendPasswordResetEmail({
      to: admin.email,
      fullName: admin.full_name,
      resetUrl,
      ttlMinutes: TOKEN_TTL_MIN,
    });

  } catch (err) {
    console.log(err);
    // Never fail the request if email delivery hiccups — token is already stored.
    console.error('Password reset email failed:', err.message);
  }

  return { delivered: true };
}

// --------------------------------------------------------------------------
// Step 2: validate the token when the user opens the link.
// --------------------------------------------------------------------------
async function inspectToken(rawToken) {
  if (!rawToken || typeof rawToken !== 'string' || rawToken.length !== 64) {
    throw badRequest('This reset link is invalid.');
  }
  const row = await passwordResetModel.findByHash(sha256(rawToken));
  if (!row || row.subject_type !== SUBJECT) throw badRequest('This reset link is invalid.');
  if (row.used_at) throw badRequest('This reset link has already been used.');
  if (row.revoked_at) throw badRequest('This reset link has been revoked. Request a new one.');
  if (new Date(row.expires_at) <= new Date()) throw badRequest('This reset link has expired. Request a new one.');
  return row;
}

// --------------------------------------------------------------------------
// Step 3: consume the token and set the new password.
// --------------------------------------------------------------------------
async function resetPassword({ token, newPassword, confirmPassword }) {
  if (newPassword !== confirmPassword) {
    throw badRequest('The two passwords do not match.');
  }

  await inspectToken(token);        // pre-check (also rejects expired/used)
  const newHash = await hashPassword(newPassword);

  const adminId = await withTransaction(async (conn) => {
    const locked = await passwordResetModel.findByHash(sha256(token), conn, { lock: true });
    if (!locked || locked.used_at || locked.revoked_at || new Date(locked.expires_at) <= new Date()) {
      throw badRequest('This reset link is no longer valid.');
    }

    // 👇 password change INSIDE the transaction, using the passed conn
    await adminModel.updatePassword(locked.subject_id, newHash, conn);

    await passwordResetModel.consume(locked.id, SUBJECT, locked.subject_id, conn);
    await activityService.log({
      adminId: locked.subject_id, type: 'auth',
      activity: 'Password reset completed', conn,
    });
    return locked.subject_id;
  });

  await tokenService.revokeAllForSubject(SUBJECT, adminId, null);
  return { adminId };
}

module.exports = { requestReset, inspectToken, resetPassword };