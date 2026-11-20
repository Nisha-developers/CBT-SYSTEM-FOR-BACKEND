const { HttpError } = require('../utils/errors');
const examModeService = require('../services/examMode.service');

const UID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const EXAM_ID = `(?:obj|theory)-${UID}`;

const IN_EXAM = ['in_exam'];
const ANY_PHASE = IN_EXAM;

// DEFAULT DENY. While a student is in exam mode these are the ONLY calls they may make.
// `owns` means the id in the URL must be THEIR exam / THEIR attempt, not someone else's.
const ALLOWED = [
  { phases: ANY_PHASE, method: 'GET',  path: /^\/api\/exams\/mode$/ },
  { phases: ANY_PHASE, method: 'GET',  path: /^\/api\/auth\/me$/ },
  { phases: ANY_PHASE, method: 'POST', path: /^\/api\/auth\/logout-all$/ },
  { phases: IN_EXAM,   method: 'GET',  path: new RegExp(`^/api/exams/(${EXAM_ID})$`, 'i'), owns: 'exam' },
  { phases: IN_EXAM,   method: 'POST', path: new RegExp(`^/api/exams/(${EXAM_ID})/start$`, 'i'), owns: 'exam' },
  { phases: IN_EXAM,   method: 'PUT',  path: new RegExp(`^/api/exams/attempts/(${UID})/answer$`, 'i'), owns: 'attempt' },
  { phases: IN_EXAM,   method: 'POST', path: new RegExp(`^/api/exams/attempts/(${UID})/submit$`, 'i'), owns: 'attempt' },
    { phases: IN_EXAM, method: 'POST', path: /^\/api\/exams\/attempts\/restore$/ },
];
// (/auth/refresh and /auth/logout don't use the access token, so they are never affected.)

function isAllowed(req, mode) {
  const path = req.originalUrl.split('?')[0].replace(/\/+$/, '');
  return ALLOWED.some((rule) => {
    if (rule.method !== req.method || !rule.phases.includes(mode.phase)) return false;
    const match = rule.path.exec(path);
    if (!match) return false;
    if (rule.owns === 'exam') return match[1].toLowerCase() === mode.examId.toLowerCase();
    if (rule.owns === 'attempt') return match[1].toLowerCase() === mode.attemptId.toLowerCase();
    return true;
  });
}

// Called by `authenticate` for every student request.
async function enforceExamMode(req) {
  const mode = await examModeService.getState(req.user.id);
  req.user.examMode = mode;
  if (mode.active && !isAllowed(req, mode)) {
    throw new HttpError(403, 'You are in exam mode. Finish your exam first.', {
      code: 'EXAM_MODE_LOCKED', examMode: mode,
    });
  }
}

module.exports = { enforceExamMode };