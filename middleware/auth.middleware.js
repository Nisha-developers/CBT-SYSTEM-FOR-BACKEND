const { verifyAccessToken } = require('../utils/jwt');
const { HttpError, unauthorized, forbidden } = require('../utils/errors');
const adminModel = require('../models/admin.model');
const studentModel = require('../models/student.model');
const { ROLES } = require('../constants');
const { enforceExamMode } = require('./examMode.middleware');
const refreshTokenModel = require('../models/refreshToken.model');
const attemptModel = require('../models/attempt.model');
const examService = require('../services/exam.service');

const EXAM_OPERATOR_SCOPE = 'exam_operator';
const EXAM_OPERATOR_PATHS = [
  ['GET', /^\/api\/auth\/me$/],
  ['POST', /^\/api\/exams\/room\/available$/],
  ['POST', /^\/api\/exams\/room\/open$/],
];

function requestPath(req) {
  return req.originalUrl.split('?')[0].replace(/\/+$/, '');
}

function assertExamOperatorAccess(req) {
  if (!EXAM_OPERATOR_PATHS.some(([method, path]) => method === req.method && path.test(requestPath(req)))) {
    throw forbidden('This restricted session cannot access that area.');
  }
}

// 1. Verify the short-lived access token (Authorization: Bearer ...).
// 2. Re-check the account in the database, so a deactivated / deleted / demoted user loses access
//    immediately instead of when the token happens to expire.
const authenticate = async (req, res, next) => {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return next(unauthorized('Access token required'));

  let payload;
  try {
    payload = verifyAccessToken(header.slice(7));
  } catch (err) {
    const expired = err.name === 'TokenExpiredError';
    return next(new HttpError(401, expired ? 'Access token expired' : 'Invalid access token', { code: expired ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID' }));
  }
    // The login session behind this token must still be alive (logout / admin OK / password change end it at once).
  if (!(await refreshTokenModel.isFamilyActive(payload.fid))) {
    return next(new HttpError(401, 'Your session has ended. Please log in again.', { code: 'SESSION_ENDED' }));
  }

  if (payload.type === 'admin') {
    const admin = await adminModel.findAuthByUid(payload.sub);
    if (!admin || admin.status !== 'active') return next(unauthorized('This account is no longer active'));
    if (payload.scope && payload.scope !== EXAM_OPERATOR_SCOPE) return next(unauthorized('Invalid access token'));
    req.user = {
      id: admin.id, uid: admin.uid, type: 'admin',
      role: payload.scope === EXAM_OPERATOR_SCOPE ? EXAM_OPERATOR_SCOPE : admin.role,
      ...(payload.scope ? { scope: payload.scope } : {}),
      familyId: payload.fid,
    };
    if (payload.scope === EXAM_OPERATOR_SCOPE) assertExamOperatorAccess(req);
  } else if (payload.type === 'student') {
    const student = await studentModel.findAuthByUid(payload.sub);
    if (!student) return next(unauthorized('This account no longer exists'));
    req.user = { id: student.id, uid: student.uid, type: 'student', role: ROLES.STUDENT, classArmId: student.class_arm_id, familyId: payload.fid };
    await enforceExamMode(req)
  }
  else {
    return next(unauthorized('Invalid access token'));
  }
  return next();
};

const requireRoles = (...roles) => (req, res, next) =>
  (roles.includes(req.user?.role) ? next() : next(forbidden()));

const asAdmin = [authenticate, requireRoles(ROLES.ADMIN, ROLES.SUPER_ADMIN)];
const asSuperAdmin = [authenticate, requireRoles(ROLES.SUPER_ADMIN)];
const asStudent = [authenticate, requireRoles(ROLES.STUDENT)];
const asAnyUser = [authenticate];

async function authenticateBoundExamToken(req, tokenType) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) throw unauthorized('Access token required');

  let payload;
  try {
    payload = verifyAccessToken(header.slice(7));
  } catch (err) {
    const expired = err.name === 'TokenExpiredError';
    throw new HttpError(401, expired ? 'Access token expired' : 'Invalid access token', {
      code: expired ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID',
    });
  }

  if (payload.type !== tokenType || !payload.fid || !(await refreshTokenModel.isFamilyActive(payload.fid))) {
    throw unauthorized('This exam session is no longer valid.');
  }
  return payload;
}

const asExamOperator = [authenticate, (req, res, next) => (
  req.user?.scope === EXAM_OPERATOR_SCOPE ? next() : next(forbidden('A restricted exam login is required.'))
)];

const asExamSession = async (req, res, next) => {
  const payload = await authenticateBoundExamToken(req, 'exam_session');
  if (!payload.studentUid) throw unauthorized('This exam session has no selected student.');
  if (req.params.id && req.params.id.toLowerCase() !== String(payload.examId).toLowerCase()) {
    throw forbidden('This exam session is for a different exam.');
  }
  const admin = await adminModel.findAuthByUid(payload.sub);
  if (!admin || admin.status !== 'active') throw unauthorized('This account is no longer active.');
  req.examSession = payload;
  req.user = {
    id: admin.id, uid: admin.uid, type: 'admin', role: EXAM_OPERATOR_SCOPE,
    scope: EXAM_OPERATOR_SCOPE, familyId: payload.fid,
  };
  return next();
};
const asStudentExamIdentity = async (req, res, next) => {
  try {
    const header = req.get('X-Student-Authorization');

    if (!header || !header.startsWith('Bearer ')) {
      throw unauthorized('Student login session is required.');
    }

    const token = header.slice(7);

    let payload;

    try {
      payload = verifyAccessToken(token);
    } catch {
      throw unauthorized('Student login session is invalid or expired.');
    }

    if (payload.type !== 'student' || !payload.fid) {
      throw unauthorized('A valid student login session is required.');
    }

    const familyIsActive = await refreshTokenModel.isFamilyActive(payload.fid);

    if (!familyIsActive) {
      throw unauthorized('Student login session is no longer active.');
    }

    const student = await studentModel.findAuthByUid(payload.sub);

    if (!student) {
      throw unauthorized('This student account no longer exists.');
    }

    req.studentSession = {
      id: student.id,
      uid: student.uid,
      familyId: payload.fid,
    };

    return next();
  } catch (error) {
    return next(error);
  }
};

const asExamCandidate = async (req, res, next) => {
  const payload = await authenticateBoundExamToken(req, 'exam_candidate');
  const pathAttemptId = req.params.attemptId;
  const pathExamId = req.params.id;
  if ((pathAttemptId && pathAttemptId.toLowerCase() !== String(payload.attemptId).toLowerCase())
    || (pathExamId && pathExamId.toLowerCase() !== String(payload.examId).toLowerCase())) {
    throw forbidden('This exam access token is for a different exam attempt.');
  }

  const student = await studentModel.findAuthByUid(payload.sub);
if (!student) throw unauthorized('This account no longer exists.');

const attempt = await attemptModel.findByUidForStudent(payload.attemptId, student.id);

if (!attempt) {
  throw forbidden('This examination attempt is not available.');
}

// Verify administrator's session.
if (
  !attempt.exam_session_family_id ||
  attempt.exam_session_family_id !== payload.fid
) {
  throw forbidden('This examination belongs to another administrator session.');
}

// Verify student's normal login session.

// Block access after the administrator releases the attempt.
if (attempt.released_at) {
  throw forbidden('This examination has been released.');
}
// Verify that the attempt belongs to the correct exam configuration.
const { t, row } = await examService.loadRow(payload.examId);

if (
  row.exam_config_id !== attempt.exam_config_id ||
  t.type !== attempt.exam_type
) {
  throw unauthorized('This exam access token is invalid.');
}

// Verify the attempt status.
if (!['in_progress', 'submitted'].includes(attempt.status)) {
  throw forbidden('This exam attempt is no longer in progress.');
}req.candidate = payload;
  req.user = {
    id: student.id, uid: student.uid, type: 'student', role: ROLES.STUDENT,
    classArmId: student.class_arm_id, amilyId: payload.fid,
  };
  return next();
};

module.exports = {
  authenticate, requireRoles, asAdmin, asSuperAdmin, asStudent, asAnyUser,
  asExamOperator, asExamSession, asExamCandidate,   asStudentExamIdentity,
};
