const env = require('./config/env');
const db = require('./config/db');
const app = require('./app');
const { sweepExpiredAttempts } = require('./services/attemptSweep.service');
const { pauseStaleAttempts } = require('./services/attemptHeartbeat.service');
const { ATTEMPT_SWEEP_MS } = require('./constants');
const tokenService = require('./services/token.service');
const { verifyTransport } = require('./utils/mailer');

const HOUR = 60 * 60 * 1000;
const HEARTBEAT_CHECK_MS = 5000;
verifyTransport();

(async () => {
  try {
    (await db.getConnection()).release();
    console.log('MySQL connected');
  } catch (err) {
    console.error('Failed to connect to MySQL:', err.message);
    process.exit(1);
  }
  // auto-submit attempts whose time ran out (tab closed, battery died...) — once at boot to catch up, then every minute
  const sweep = () => sweepExpiredAttempts().catch((e) => console.error('Attempt sweep failed:', e.message));
  sweep();
  setInterval(sweep, ATTEMPT_SWEEP_MS).unref();
  // housekeeping: drop expired / long-revoked refresh tokens
  const purge = () => tokenService.purgeExpired().catch((e) => console.error('Token cleanup failed:', e.message));
  purge();
  setInterval(purge, HOUR).unref();
  // Pause attempts only when their connection heartbeat has been missing for 45 seconds.
const heartbeatCheck = () =>
  pauseStaleAttempts().catch((e) =>
    console.error('Heartbeat check failed:', e.message)
  );

heartbeatCheck();
setInterval(heartbeatCheck, HEARTBEAT_CHECK_MS).unref();
 


  app.listen(env.PORT, () => console.log(`Server running on port ${env.PORT} (${env.NODE_ENV})`));
})();
