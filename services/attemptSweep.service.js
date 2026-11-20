const attemptModel = require('../models/attempt.model');
const attemptClose = require('./attemptClose.service');
const activityService = require('./activity.service');
const { ANSWER_GRACE_MS } = require('../constants');

// Submit every attempt whose time has run out. The student stays in exam mode (awaiting release).
// Safe to run on several servers at once: each attempt is locked while it is closed.
async function sweepExpiredAttempts() {
  const expired = await attemptModel.findExpiredInProgress(Math.ceil(ANSWER_GRACE_MS / 1000));
  let closed = 0;
  for (const attempt of expired) {
    try {
      if (await attemptClose.closeIfTimeUp(attempt)) closed += 1;
    } catch (err) {
      console.error(`Could not auto-submit attempt ${attempt.uid}:`, err.message);   // keep going with the others
    }
  }
  if (closed) {
    await activityService.log({
      type: 'exam', activity: `Auto-submitted ${closed} exam${closed === 1 ? '' : 's'} whose time ran out`,
    });
  }
  return closed;
}

module.exports = { sweepExpiredAttempts };