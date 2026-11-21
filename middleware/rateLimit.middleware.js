const { rateLimit } = require('express-rate-limit');
const { sha256 } = require('../utils/hash');
const { readRefreshCookie } = require('../utils/cookies');

const tooMany = (text) => ({ success: false, message: text });
const base = { standardHeaders: true, legacyHeaders: false };
const clean = (v) => String(v || '').trim().toLowerCase().slice(0, 100);

// Limits are keyed on WHO is acting (the account / session), never on the IP address,
// so a whole school sharing one public IP is never blocked because of one person.
const loginIdentity = (req) => clean(req.body?.emailOrUsername || req.body?.admissionNumber);

// Wrong-password attempts only (successful logins don't count), per account.
const loginLimiter = rateLimit({
  ...base, windowMs: 15 * 60 * 1000, limit: 5, skipSuccessfulRequests: true,
  skip: (req) => !loginIdentity(req),                       // an empty form is rejected by validation anyway
  keyGenerator: (req) => `login|${loginIdentity(req)}`,
  message: tooMany('Too many failed attempts for this account. Try again in 15 minutes.'),
});

// One-time school / first-admin set-up, limited per e-mail address being registered.
const signupIdentity = (req) => clean(req.body?.email);
const signupLimiter = rateLimit({
  ...base, windowMs: 60 * 60 * 1000, limit: 10,
  skip: (req) => !signupIdentity(req),
  keyGenerator: (req) => `signup|${signupIdentity(req)}`,
  message: tooMany('Too many sign-up attempts. Try again later.'),
});

// Per session (hash of the refresh cookie). Visitors with no cookie are not counted:
// they are rejected immediately and cost nothing.
const refreshLimiter = rateLimit({
  ...base, windowMs: 15 * 60 * 1000, limit: 30,
  skip: (req) => !readRefreshCookie(req),
  keyGenerator: (req) => `refresh|${sha256(readRefreshCookie(req)).slice(0, 16)}`,
  message: tooMany('Too many session refreshes. Please log in again.'),
});

// Question-import uploads are CPU heavy: limited per signed-in user.
const uploadLimiter = rateLimit({
  ...base, windowMs: 60 * 60 * 1000, limit: 40,
  skip: (req) => !req.user?.id,
  keyGenerator: (req) => `upload|${req.user.type}:${req.user.id}`,
  message: tooMany('Too many uploads. Try again later.'),
});

module.exports = { loginLimiter, signupLimiter, refreshLimiter, uploadLimiter };