
const attemptModel = require('../models/attempt.model');
const { withTransaction } = require('../utils/transaction');

const HEARTBEAT_TIMEOUT_SECONDS = 45;
const MAX_ATTEMPTS_PER_CHECK = 200;

// Pause an attempt only when its heartbeat has genuinely gone stale.
async function pauseStaleAttempt(attemptId) {
  return withTransaction(async (conn) => {
    // Lock the attempt before checking its latest state.
    const fresh = await attemptModel.findByIdForUpdate(attemptId, conn);

    if (
      !fresh ||
      fresh.status !== 'in_progress' ||
      fresh.timer_state !== 'running' ||
      !fresh.last_heartbeat_at
    ) {
      return false;
    }

    // MySQL checks heartbeat age and remaining time using UTC.
    const snapshot = await attemptModel.getHeartbeatSnapshot(
      attemptId,
      HEARTBEAT_TIMEOUT_SECONDS,
      conn
    );

    if (!snapshot || Number(snapshot.heartbeat_stale) !== 1) {
      return false;
    }

    const remainingSeconds = Number(snapshot.remaining_seconds);

    // Let the existing expiry sweep handle expired exams.
    if (remainingSeconds <= 0) {
      return false;
    }

    const affectedRows = await attemptModel.pauseTimer(
      attemptId,
      remainingSeconds,
      conn
    );

    return affectedRows > 0;
  });
}

// Check all attempts whose heartbeat has been missing for 45 seconds.
async function pauseStaleAttempts() {
  const staleAttempts = await attemptModel.findStaleHeartbeatAttempts(
    HEARTBEAT_TIMEOUT_SECONDS
  );

  let paused = 0;

  for (const attempt of staleAttempts.slice(0, MAX_ATTEMPTS_PER_CHECK)) {
    try {
      if (await pauseStaleAttempt(attempt.id)) {
        paused += 1;
      }
    } catch (err) {
      console.error(
        `Could not pause stale attempt ${attempt.uid}:`,
        err.message
      );
    }
  }

  return paused;
}

// Record that the student is still connected to the exam page.

// Record that the student is still connected to the exam page.
async function recordHeartbeat(attemptUid, user) {
  const attempt = await attemptModel.findByUidForStudent(attemptUid, user.id);
  if (!attempt) return { active: false };

  const updated = await attemptModel.updateHeartbeat(attempt.id);
  return { active: updated > 0 };
}

// Explicitly pause an attempt when the student leaves the exam page.
async function pauseAttempt(attemptUid, user) {
  const attempt = await attemptModel.findByUidForStudent(attemptUid, user.id);
  if (!attempt) return { paused: false, remainingSeconds: null };

  return withTransaction(async (conn) => {
    const fresh = await attemptModel.findByIdForUpdate(attempt.id, conn);

    if (!fresh || fresh.status !== 'in_progress' || fresh.timer_state !== 'running') {
      return { paused: false, remainingSeconds: null };
    }

    const snapshot = await attemptModel.getHeartbeatSnapshot(
      fresh.id,
      HEARTBEAT_TIMEOUT_SECONDS,
      conn
    );
    if (!snapshot) return { paused: false, remainingSeconds: null };

    const remainingSeconds = Number(snapshot.remaining_seconds);

    // Expired attempts are left for the expiry sweep to submit.
    if (remainingSeconds <= 0) return { paused: false, remainingSeconds: 0 };

    const updated = await attemptModel.pauseTimer(fresh.id, remainingSeconds, conn);
    return {
      paused: updated > 0,
      remainingSeconds: updated > 0 ? remainingSeconds : null,
    };
  });
}

// Restart the countdown of a paused attempt (e.g. after a network drop longer than 45s).
async function resumeAttempt(attemptUid, user) {
  const attempt = await attemptModel.findByUidForStudent(attemptUid, user.id);
  if (!attempt) return { resumed: false, remainingSeconds: null, endsAt: null };

  return withTransaction(async (conn) => {
    const fresh = await attemptModel.findByIdForUpdate(attempt.id, conn);

    if (!fresh || fresh.status !== 'in_progress') {
      return { resumed: false, remainingSeconds: null, endsAt: null };
    }

    if (fresh.timer_state === 'running') {
      await attemptModel.updateHeartbeat(fresh.id, conn);
      const left = Math.max(0, Math.floor((new Date(fresh.ends_at).getTime() - Date.now()) / 1000));
      return { resumed: true, remainingSeconds: left, endsAt: fresh.ends_at };
    }

    const seconds = Math.max(0, Number(fresh.remaining_seconds ?? 0));
    if (seconds === 0) return { resumed: false, remainingSeconds: 0, endsAt: null };

    const newEndsAt = new Date(Date.now() + seconds * 1000);
    await attemptModel.resumeTimer(fresh.id, newEndsAt, conn);
    return { resumed: true, remainingSeconds: seconds, endsAt: newEndsAt };
  });
}


module.exports = {
  pauseStaleAttempts,
  recordHeartbeat,
  pauseAttempt,
  resumeAttempt
};
