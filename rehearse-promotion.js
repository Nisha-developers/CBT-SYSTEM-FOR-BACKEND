/*
 * Rehearse the yearly promotion on a COPY of the production database. Never on the live one.
 *
 *   PROMOTION_TEST_DATE=2027-08-15 node scripts/rehearse-promotion.js                 (report only)
 *   PROMOTION_TEST_DATE=2027-08-15 node scripts/rehearse-promotion.js --force-ready   (fix what blocks, in the copy)
 *   PROMOTION_TEST_DATE=2027-08-15 node scripts/rehearse-promotion.js --force-ready --apply   (promote, then check)
 *
 * The database name must contain "rehears" or end in "_test", and NODE_ENV must not be production.
 */
const env = require('../config/env');
const pool = require('../config/db');

if (env.isProd || !/rehears|_test$/i.test(env.DB_NAME || '')) {
  console.error(`REFUSED: "${env.DB_NAME}" is not a rehearsal database (its name must contain "rehears" or end in "_test").`);
  process.exit(2);
}

const promo = require('../services/promotion.service');
const promotionModel = require('../models/promotion.model');
const termService = require('../services/term.service');
const resultService = require('../services/result.service');
const studentModel = require('../models/student.model');
const { withTransaction } = require('../utils/transaction');

const args = new Set(process.argv.slice(2));
const q = async (sql, p = []) => (await pool.query(sql, p))[0];
const line = (c = '-') => console.log(c.repeat(64));

// every (class, term) that has exams: this is what a class sheet is built from
async function resultPairs() {
  return q(`SELECT DISTINCT class_id, term_id FROM exam_config_obj UNION SELECT DISTINCT class_id, term_id FROM exam_config_theory`);
}
async function resultsFingerprint() {
  const out = {};
  for (const p of await resultPairs()) {
    const sc = await resultService.termScores(p.class_id, p.term_id);
    out[`${p.class_id}:${p.term_id}`] = JSON.stringify(sc.students.map((s) => [s.dbId, s.average, s.position, s.status]));
  }
  return out;
}

async function makeReady() {
  const cur = await termService.getCurrentTerm();
  if (cur.term !== 'Third Term') await termService.setCurrentTerm(cur.session, 'Third Term');

  const classes = await promotionModel.listClasses();
  if (classes.some((c) => c.level_order === null)) {
    await withTransaction((conn) => promotionModel.setClassOrder(classes.map((c) => c.class_id), conn));
    console.log('  fixed: class order set from the order the classes were created');
  }
  await q("UPDATE exam_attempts SET status = 'submitted', submitted_at = NOW() WHERE status = 'in_progress'");
  await withTransaction((conn) => promotionModel.deleteGraduates(null, conn));
  await studentModel.enrolActiveInSession(cur.sessionId);

  for (let round = 0; round < 6; round += 1) {
    const st = await promo.status();
    const missing = st.blockers.filter((b) => b.code === 'RESULTS_NOT_RELEASED');
    for (const b of missing) {
      await q(`INSERT IGNORE INTO result_releases (class_id, term_id)
               SELECT c.class_id, t.id FROM class c JOIN terms t ON t.name = ? AND t.academic_session_id = ?
                WHERE c.class_name = ?`, [b.details.term, cur.sessionId, b.details.class]);
      console.log(`  fixed: released ${b.details.class} ${b.details.term}`);
    }
    const dec = await promo.listDecisions();
    const open = dec.students.filter((s) => !s.decision);
    if (open.length) {
      const admin = (await q("SELECT id FROM admin WHERE role = 'super_admin' LIMIT 1"))[0];
      await promo.setDecisions({ decisions: open.map((s) => ({ studentId: s.id, decision: 'promote' })) }, { id: admin?.id || null });
      console.log(`  fixed: ${open.length} undecided student(s) set to Promote`);
    }
    if (!missing.length && !open.length) break;
  }
}

(async () => {
  line('=');
  console.log(`Rehearsal on database "${env.DB_NAME}"${env.PROMOTION_TEST_DATE ? `, pretending today is ${env.PROMOTION_TEST_DATE}` : ''}`);
  line('=');

  if (args.has('--force-ready')) { console.log('\nPreparing the copy so nothing blocks:'); await makeReady(); }

  const st = await promo.status();
  console.log(`\nSession ${st.currentSession} (${st.currentTerm}) -> ${st.nextSession}`);
  console.log(`Window ${st.window?.from} to ${st.window?.to}, today ${st.window?.today}`);
  console.log(`Preview: ${st.totals.promote} promote, ${st.totals.repeat} repeat, ${st.totals.graduate} graduate, ${st.totals.pending} pending`);
  st.classes.forEach((c) => console.log(`  ${String(c.name).padEnd(10)} ${String(c.students).padStart(4)} students -> ${c.graduating ? 'GRADUATE' : (c.nextClass || '?')}${c.thirdTermNotApplicable ? '  [no Third Term]' : ''}`));
  if (st.blockers.length) {
    console.log('\nBlockers:');
    st.blockers.forEach((b) => console.log(`  - [${b.code}] ${b.message}${b.details ? ` ${JSON.stringify(b.details)}` : ''}`));
  } else console.log('\nNo blockers: ready to start.');

  if (!args.has('--apply')) { console.log('\n(report only: add --apply to run the promotion on this copy)'); await pool.end(); return; }
  if (!st.canStart) {
    const arms = st.blockers.some((b) => b.code === 'MISSING_ARM');
    console.log(arms
      ? '\nCannot apply: some students would move to a class that has no matching arm. Create the missing arm in Settings (or decide those students Repeat), then run again. The script cannot fix this one.'
      : '\nCannot apply: fix the blockers above first (try --force-ready).');
    await pool.end(); process.exit(1);
  }

  const before = await resultsFingerprint();
  const beforeIds = (await q('SELECT id, student_id FROM students')).length;
  const admin = (await q("SELECT id FROM admin WHERE role = 'super_admin' LIMIT 1"))[0];
  console.log('\nRunning the promotion...');
  const res = await promo.startNewSession({ confirm: 'PROMOTE', planHash: st.planHash }, { id: admin?.id || null });
  console.log(`  ${res.promoted} promoted, ${res.repeated} repeating, ${res.graduated} graduated -> ${res.toSession}`);

  const checks = [];
  const check = (name, pass, extra = '') => { checks.push(pass); console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? `  (${extra})` : ''}`); };
  console.log('\nChecks:');
  const after = await resultsFingerprint();
  const changed = Object.keys(before).filter((k) => before[k] !== after[k]);
  check('every class sheet of every earlier term is exactly the same as before', changed.length === 0, changed.length ? `${changed.length} differ` : `${Object.keys(before).length} sheets compared`);
  const cur = await termService.getCurrentTerm();
  check(`current term is First Term of ${res.toSession}`, cur.session === res.toSession && cur.term === 'First Term');
  const noRecord = await promotionModel.countActiveWithoutEnrolment(cur.sessionId);
  check('every active student has a class record in the new session', noRecord === 0, `${noRecord} missing`);
  const grads = (await q("SELECT COUNT(*) n FROM students WHERE status = 'graduated'"))[0].n;
  check('graduates match the preview', grads === res.graduated, `${grads}`);
  const dup = (await q('SELECT LOWER(student_id) c, COUNT(*) n FROM students GROUP BY c HAVING n > 1')).length;
  check('no two students share a Student ID', dup === 0);
  const bad = (await q("SELECT student_id FROM students WHERE status = 'active' AND student_id NOT REGEXP ?", [`/${res.toSession.slice(0, 4)}-${res.toSession.slice(7)}/[0-9]{3}$`])).length;
  check('every moved student has a new-format ID (…/session/NNN)', bad === 0, `${bad} wrong`);
  const hist = (await q('SELECT COUNT(*) n FROM student_id_history'))[0].n;
  check('old IDs saved in the history', hist >= res.promoted + res.repeated, `${hist}`);
  const snap = (await q('SELECT COUNT(*) n FROM promotion_snapshot WHERE batch_id = ?', [res.batchId]))[0].n;
  check('the safety snapshot has every student', snap === res.promoted + res.repeated + res.graduated, `${snap}`);
  const total = (await q('SELECT COUNT(*) n FROM students'))[0].n;
  check('no student was lost', total === beforeIds, `${total} of ${beforeIds}`);

  line('=');
  const failed = checks.filter((c) => !c).length;
  console.log(failed ? `REHEARSAL FAILED: ${failed} check(s)` : 'REHEARSAL PASSED');
  await pool.end();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('ERROR', e.stack || e.message); process.exit(2); });