const attemptModel = require('../models/attempt.model');
const examModel = require('../models/exam.model');
const TYPES = require('../constants/examTypes');
const { ANSWER_GRACE_MS } = require('../constants');
const { withTransaction } = require('../utils/transaction');
const { round2 } = require('../utils/datetime');

const timeIsUp = (attempt) => {
  if (attempt.timer_state === 'paused') return false;

  return new Date(attempt.ends_at).getTime() + ANSWER_GRACE_MS < Date.now();
};
// Mark an attempt submitted. OBJ scores are calculated here; theory is marked manually later.
async function finalise(conn, attempt, row) {
  if (attempt.status === 'submitted') return;
  if (attempt.exam_type === 'OBJ') {
    const correct = await attemptModel.countCorrect(attempt.id, conn);
    const score = round2(correct / Number(row.question_display) * Number(row.percentage_marks));
    console.log(correct);
    console.log(row.question_display)
    console.log(score);

    await attemptModel.upsertObjResult(attempt.student_id, attempt.exam_config_id, score, conn);
  }
  await attemptModel.markSubmitted(attempt.id, conn);
}

// If the timer has run out on an unsubmitted attempt, submit it now. Returns true when it did.
async function closeIfTimeUp(attempt) {
  if (
    attempt.status !== 'in_progress' ||
    attempt.timer_state === 'paused' ||
    !timeIsUp(attempt)
  ) {
    return false;
  }

  const row = await examModel.findConfigById(
    TYPES[attempt.exam_type],
    attempt.exam_config_id
  );

  await withTransaction(async (conn) => {
    const fresh = await attemptModel.findByIdForUpdate(attempt.id, conn);

    // Check the latest database state, not the old attempt object.
    if (
      fresh &&
      fresh.status === 'in_progress' &&
      fresh.timer_state === 'running' &&
      timeIsUp(fresh)
    ) {
      await finalise(conn, fresh, row);
    }
  });

  return true;
}

module.exports = { timeIsUp, finalise, closeIfTimeUp };
