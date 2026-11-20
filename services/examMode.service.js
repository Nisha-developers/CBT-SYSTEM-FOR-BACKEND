const attemptModel = require('../models/attempt.model');
const attemptClose = require('./attemptClose.service');
const { publicId } = require('./exam.service');

// Only an in-progress attempt keeps a student in exam mode. Submission unlocks the next exam.
const OFF = {
  active: false, phase: 'off', examId: null, examTitle: null, attemptId: null,
  endsAt: null, remainingSeconds: 0, submittedAt: null,
};

async function getState(studentId) {
  let attempt = await attemptModel.findInProgressForStudent(studentId);
  // a student who let the clock run out (or closed the tab) is submitted automatically
  if (attempt && (await attemptClose.closeIfTimeUp(attempt))) attempt = await attemptModel.findInProgressForStudent(studentId);
  if (!attempt) return OFF;

  return {
    active: true,
    phase: 'in_exam',
    examId: publicId(attempt.exam_type, attempt.exam_uid),
    examTitle: attempt.exam_title,
    attemptId: attempt.uid,
    endsAt: attempt.ends_at,
 remainingSeconds:
  attempt.timer_state === 'paused'
    ? Math.max(0, Number(attempt.remaining_seconds ?? 0))
    : Math.max(
        0,
        Math.floor(
          (new Date(attempt.ends_at).getTime() - Date.now()) / 1000
        )
      ),
    submittedAt: null,
  };
}

module.exports = { getState };
