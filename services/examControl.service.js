const attemptModel = require('../models/attempt.model');
const attemptClose = require('./attemptClose.service');
const tokenService = require('./token.service');
const activityService = require('./activity.service');
const { publicId } = require('./exam.service');
const { withTransaction } = require('../utils/transaction');

const shape = (r) => {
  const inExam = r.status === 'in_progress';
  const isPaused = inExam && r.timer_state === 'paused';

  const seconds = !inExam
    ? 0
    : isPaused
      ? Math.max(0, Number(r.remaining_seconds ?? 0))
      : Math.max(
          0,
          Math.floor((new Date(r.ends_at).getTime() - Date.now()) / 1000)
        );

  return {
    attemptId: r.uid,
    studentId: r.student_uid,
    studentCode: r.student_code,
    name: `${r.first_name} ${r.last_name}`,
    class: r.class_name,
    arm: r.arm_name,
    fullClassName: r.full_class_name,
    examId: publicId(r.exam_type, r.exam_uid),
    examTitle: r.exam_title,
    phase: inExam ? 'in_exam' : 'awaiting_release',
    timerState: isPaused ? 'paused' : inExam ? 'running' : null,
    startedAt: r.started_at,
    endsAt: r.ends_at,
    submittedAt: r.submitted_at,
    remainingSeconds: seconds,
  };
};

// Everyone currently in exam mode. Attempts whose time ran out are submitted first, so they show as "waiting".
async function list() {
  let rows = await attemptModel.listInExamMode();
  const closed = await Promise.all(rows.map((r) => attemptClose.closeIfTimeUp(r)));
  if (closed.some(Boolean)) rows = await attemptModel.listInExamMode();

  const students = rows.map(shape);
  return {
    students,
    counts: {
      inExam: students.filter((s) => s.phase === 'in_exam').length,
      awaitingRelease: students.filter((s) => s.phase === 'awaiting_release').length,
    },
  };
}

// The admin presses OK: exam mode goes OFF for these students and they are logged out everywhere.
async function release(attemptUids, admin) {
  const unique = [...new Set(attemptUids)];
  const found = await attemptModel.findManyByUid(unique);
  const byUid = new Map(found.map((r) => [r.uid, r]));

  const skipped = [];
  const toRelease = [];
  for (const uid of unique) {
    const r = byUid.get(uid);
    if (!r) skipped.push({ attemptId: uid, reason: 'Attempt not found' });
    else if (r.released_at) skipped.push({ attemptId: uid, reason: 'Already released' });
    else if (r.status !== 'submitted') skipped.push({ attemptId: uid, reason: 'Still taking the exam — wait until they submit' });
    else toRelease.push(r);
  }

  let released = 0;
  if (toRelease.length) {
    released = await withTransaction(async (conn) => {
      const n = await attemptModel.markReleased(toRelease.map((r) => r.id), admin.id, conn);
      const names = toRelease.slice(0, 5).map((r) => `${r.first_name} ${r.last_name}`).join(', ');
      await activityService.log({
        adminId: admin.id, type: 'exam',
        activity: `Released ${n} student${n === 1 ? '' : 's'} from exam mode`,
        description: toRelease.length > 5 ? `${names} and ${toRelease.length - 5} more` : names, conn,
      });
      return n;
    });
    // log them out everywhere: their sessions die on the very next request
    await Promise.all(toRelease.map((r) => tokenService.revokeAllForSubject('student', r.student_id, null)));
  }
  return { released, skipped };
}

module.exports = { list, release };