/*
 * Automated test for the yearly promotion (Section 3 of the promotion feature).
 *
 * It EMPTIES many tables, so it only runs against a database whose name ends in "_test":
 *   1. create an empty database, e.g.  cbt_test
 *   2. give it your current schema (see the test guide)
 *   3. TEST_DB_NAME=cbt_test npm run test:promotion
 *      (PowerShell:  $env:TEST_DB_NAME='cbt_test'; npm run test:promotion)
 */
const testDb = process.env.TEST_DB_NAME;
if (!testDb || !/_test$/i.test(testDb)) {
  throw new Error('REFUSED: set TEST_DB_NAME to a database whose name ends in "_test". This test empties tables.');
}
if (process.env.NODE_ENV === 'production') throw new Error('REFUSED: never run this test with NODE_ENV=production.');
process.env.DB_NAME = testDb;   // must be set before the app's config is loaded

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../config/db');
const promo = require('../services/promotion.service');
const termService = require('../services/term.service');
const schoolService = require('../services/school.service');
const studentService = require('../services/student.service');
const resultService = require('../services/result.service');
const studentModel = require('../models/student.model');

const actor = { id: 1, role: 'super_admin' };
const q = async (sql, p = []) => (await pool.query(sql, p))[0];
const codes = (st) => st.blockers.map((b) => b.code);
const at = (iso) => ({ now: new Date(iso) });
const ids = {};          // database ids of the people in the story
let classUid = {};

async function seed() {
  await q('SET FOREIGN_KEY_CHECKS=0');
  for (const t of ['promotion_snapshot', 'promotion_decisions', 'promotion_batches', 'student_id_history', 'third_term_exemptions', 'student_enrolments',
    'result_releases', 'results_obj', 'exam_config_obj', 'student_optional_subjects', 'students', 'subject_class_junction', 'subjects', 'class_arm',
    'class', 'arm', 'terms', 'academic_sessions', 'activities', 'refresh_tokens', 'exam_attempts', 'schools']) await q(`DELETE FROM ${t}`);
  await q('SET FOREIGN_KEY_CHECKS=1');
  await q("INSERT IGNORE INTO admin (id,uid,full_name,username,email,password_hash,role) VALUES (1,UUID(),'T','t','t@t.t','x','super_admin')");
  await q("INSERT INTO schools (name,phone,email,motto,description,headline,address) VALUES ('Bethel College','1','b@b.b','m','d','h','a')");
  for (const [i, n] of ['JSS3', 'SS1', 'SS2', 'SS3'].entries()) await q('INSERT INTO class (uid,class_name,level_order) VALUES (UUID(),?,?)', [n, i + 1]);
  await q("INSERT INTO arm (uid,arm_name) VALUES (UUID(),'A'),(UUID(),'B')");
  // every class has arm A; JSS3 also has arm B, SS1 has no B yet (so a JSS3-B student cannot move up)
  await q("INSERT INTO class_arm (uid,arm_id,class_id,full_class_name) SELECT UUID(),a.arm_id,c.class_id,CONCAT(c.class_name,' ',a.arm_name) FROM class c JOIN arm a WHERE a.arm_name='A' OR c.class_name='JSS3'");
  await q("INSERT INTO academic_sessions (name) VALUES ('2026/2027')");
  await q("INSERT INTO terms (name,academic_session_id,is_current) SELECT n,(SELECT id FROM academic_sessions),(n='Third Term') FROM (SELECT 'First Term' n UNION SELECT 'Second Term' UNION SELECT 'Third Term') x");
  await q("INSERT INTO subjects (uid,subject_name) VALUES (UUID(),'Maths')");
  await q('INSERT INTO subject_class_junction (subject_id,class_arm_id) SELECT (SELECT id FROM subjects),class_arm_id FROM class_arm');
  classUid = Object.fromEntries((await q('SELECT class_name, uid FROM class')).map((c) => [c.class_name, c.uid]));
}
const arm = async (cls, a) => (await q('SELECT ca.class_arm_id id FROM class_arm ca JOIN class c ON c.class_id=ca.class_id JOIN arm x ON x.arm_id=ca.arm_id WHERE c.class_name=? AND x.arm_name=?', [cls, a]))[0].id;
const sess = async () => (await q("SELECT id FROM academic_sessions WHERE name='2026/2027'"))[0].id;
async function student(code, first, last, cls, a) {
  const id = (await q("INSERT INTO students (uid,student_id,first_name,last_name,class_arm_id,password_hash) VALUES (UUID(),?,?,?,?,'x')", [code, first, last, await arm(cls, a)])).insertId;
  await q('INSERT INTO student_enrolments (student_id,academic_session_id,class_arm_id) VALUES (?,?,?)', [id, await sess(), await arm(cls, a)]);
  return id;
}
async function exam(cls, term, mark = 100) {
  const t = (await q('SELECT t.id FROM terms t WHERE t.name=?', [term]))[0].id;
  const c = (await q('SELECT class_id FROM class WHERE class_name=?', [cls]))[0].class_id;
  return (await q("INSERT INTO exam_config_obj (uid,title,total_question_set,question_display,percentage_marks,duration,time_of_exam,date_of_exam,subject_id,class_id,term_id) VALUES (UUID(),?,10,10,?,30,'10:00:00','2027-01-01',(SELECT id FROM subjects),?,?)", [`${cls} ${term}`, mark, c, t])).insertId;
}
const score = (sid, eid, s) => q('INSERT INTO results_obj (student_id,exam_config_id,score) VALUES (?,?,?)', [sid, eid, s]);
const release = (cls, term) => q('INSERT IGNORE INTO result_releases (class_id,term_id) SELECT (SELECT class_id FROM class WHERE class_name=?),(SELECT id FROM terms WHERE name=?)', [cls, term]);
const uidOf = async (id) => (await q('SELECT uid FROM students WHERE id=?', [id]))[0].uid;
const row = async (id) => (await q('SELECT s.student_id code, s.status, c.class_name cls, a.arm_name arm FROM students s JOIN class_arm ca ON ca.class_arm_id=s.class_arm_id JOIN class c ON c.class_id=ca.class_id JOIN arm a ON a.arm_id=ca.arm_id WHERE s.id=?', [id]))[0];

before(async () => {
  await seed();
  ids.ada = await student('BET/JSS3/A/001', 'Ada', 'Obi', 'JSS3', 'A');
  ids.bola = await student('BET/JSS3/A/002', 'Bola', 'Eze', 'JSS3', 'A');
  ids.kemi = await student('BET/JSS3/B/001', 'Kemi', 'Ola', 'JSS3', 'B');
  ids.chi = await student('BET/SS1/A/001', 'Chi', 'Ade', 'SS1', 'A');
  ids.dayo = await student('BET/SS1/A/002', 'Dayo', 'Bello', 'SS1', 'A');
  ids.eze = await student('BET/SS3/A/001', 'Eze', 'Nwa', 'SS3', 'A');
  ids.femi = await student('BET/SS3/A/002', 'Femi', 'Ojo', 'SS3', 'A');
  // session average = mean of the term averages
  const j1 = await exam('JSS3', 'First Term'); const j3 = await exam('JSS3', 'Third Term');
  await score(ids.ada, j1, 90); await score(ids.ada, j3, 70);      // 80  pass
  await score(ids.bola, j1, 40); await score(ids.bola, j3, 20);    // 30  fail
  await score(ids.kemi, j1, 80); await score(ids.kemi, j3, 80);    // 80  pass (but JSS3 B has no SS1 B)
  const s1 = await exam('SS1', 'First Term'); const s3 = await exam('SS1', 'Third Term');
  await score(ids.chi, s1, 70); await score(ids.chi, s3, 60);      // 65  pass; Dayo has no results (0, fail)
  const e1 = await exam('SS3', 'First Term'); const e2 = await exam('SS3', 'Second Term');   // SS3 never did a Third Term
  await score(ids.eze, e1, 75); await score(ids.eze, e2, 65); await score(ids.femi, e1, 20); await score(ids.femi, e2, 30);
});
after(async () => { await pool.end(); });

describe('the promotion window (1 July to 31 October, school time)', () => {
  it('is closed in March and December, open in the window', async () => {
    assert.ok(codes(await promo.status(at('2027-03-01T10:00:00Z'))).includes('OUTSIDE_WINDOW'));
    assert.ok(codes(await promo.status(at('2027-12-01T10:00:00Z'))).includes('OUTSIDE_WINDOW'));
    assert.ok(!codes(await promo.status(at('2027-08-15T10:00:00Z'))).includes('OUTSIDE_WINDOW'));
  });
  it('uses school time (+01:00) at the edges', async () => {
    assert.ok(codes(await promo.status(at('2027-06-30T22:30:00Z'))).includes('OUTSIDE_WINDOW'), '30 June 23:30 is closed');
    assert.ok(!codes(await promo.status(at('2027-06-30T23:30:00Z'))).includes('OUTSIDE_WINDOW'), '1 July 00:30 is open');
    assert.ok(!codes(await promo.status(at('2027-10-31T22:30:00Z'))).includes('OUTSIDE_WINDOW'), '31 October 23:30 is open');
    assert.ok(codes(await promo.status(at('2027-10-31T23:30:00Z'))).includes('OUTSIDE_WINDOW'), '1 November 00:30 is closed');
  });
});

describe('the checklist', () => {
  const now = '2027-08-15T10:00:00Z';
  it('blocks on unreleased results, pending decisions and a missing arm; the highest class graduates', async () => {
    const st = await promo.status(at(now));
    for (const c of ['RESULTS_NOT_RELEASED', 'PENDING_DECISIONS', 'MISSING_ARM']) assert.ok(codes(st).includes(c), c);
    assert.equal(st.totals.graduate, 2);
    const ss3 = st.classes.find((c) => c.name === 'SS3');
    assert.ok(ss3.graduating); assert.equal(ss3.nextClass, null);
  });
  it('"Third Term not applicable" asks only for the last term that exists', async () => {
    await promo.setExemption({ classUid: classUid.SS3, mode: 'manual' }, actor);
    assert.equal((await promo.status(at(now))).classes.find((c) => c.name === 'SS3').requiredTerm, 'Second Term');
    for (const [c, t] of [['JSS3', 'Third Term'], ['SS1', 'Third Term'], ['SS3', 'Second Term']]) await release(c, t);
    assert.ok(!codes(await promo.status(at(now))).includes('RESULTS_NOT_RELEASED'));
  });
  it('only students who did not pass need a decision', async () => {
    const d = await promo.listDecisions(at(now));
    assert.deepEqual(d.students.map((s) => s.name).sort(), ['Bola Eze', 'Dayo Bello']);
    const adaUid = await uidOf(ids.ada);
    await assert.rejects(() => promo.setDecisions({ decisions: [{ studentId: adaUid, decision: 'promote' }] }, actor, at(now)), /do not need a decision/);
  });
  it('decisions clear the blocker; a missing arm and a running exam still block', async () => {
    await promo.setDecisions({ decisions: [{ studentId: await uidOf(ids.bola), decision: 'promote' }, { studentId: await uidOf(ids.dayo), decision: 'repeat' }] }, actor, at(now));
    let st = await promo.status(at(now));
    assert.ok(!codes(st).includes('PENDING_DECISIONS')); assert.ok(codes(st).includes('MISSING_ARM'));
    await q("INSERT INTO class_arm (uid,arm_id,class_id,full_class_name) SELECT UUID(),a.arm_id,c.class_id,'SS1 B' FROM class c JOIN arm a WHERE c.class_name='SS1' AND a.arm_name='B'");
    await q("INSERT INTO exam_attempts (uid,student_id,exam_type,exam_config_id,started_at,ends_at,status) VALUES (UUID(),?, 'OBJ', 1, NOW(), NOW(), 'in_progress')", [ids.ada]);
    assert.deepEqual(codes(await promo.status(at(now))), ['EXAMS_IN_PROGRESS']);
    await q('DELETE FROM exam_attempts');
    st = await promo.status(at(now));
    assert.ok(st.canStart);
    assert.deepEqual([st.totals.promote, st.totals.repeat, st.totals.graduate], [4, 1, 2]);
  });
});

describe('starting the new session', () => {
  const now = '2027-08-15T10:00:00Z';
  let res;
  it('needs the word PROMOTE', async () => {
    await assert.rejects(() => promo.startNewSession({ confirm: 'yes' }, actor, at(now)), /PROMOTE/);
  });
  it('refuses a stale reviewed plan', async () => {
    await assert.rejects(
      () => promo.startNewSession({ confirm: 'PROMOTE', planHash: '0000000000000000000000000000000000000000' }, actor, at(now)),
      /plan changed|Review/
    );
  });
  it('moves everyone as planned', async () => {
    const statusBeforeStart = await promo.status(at(now));
    res = await promo.startNewSession({ confirm: 'PROMOTE', planHash: statusBeforeStart.planHash }, actor, at(now));
    assert.deepEqual([res.promoted, res.repeated, res.graduated], [4, 1, 2]);
    const [A, B, K, C, D, E] = await Promise.all([ids.ada, ids.bola, ids.kemi, ids.chi, ids.dayo, ids.eze].map(row));
    assert.deepEqual([A.cls, A.arm], ['SS1', 'A']);       // passed
    assert.equal(B.cls, 'SS1');                           // failed, Super Admin said promote
    assert.deepEqual([K.cls, K.arm], ['SS1', 'B']);       // keeps her arm
    assert.equal(C.cls, 'SS2');
    assert.equal(D.cls, 'SS1');                           // repeating
    assert.equal(E.status, 'graduated'); assert.equal(E.cls, 'SS3');
  });
  it('gives unique new IDs numbered per class + arm in surname order, and keeps the old ones', async () => {
    assert.equal((await row(ids.dayo)).code, 'BET/SS1/A/2027-28/001');   // Bello
    assert.equal((await row(ids.bola)).code, 'BET/SS1/A/2027-28/002');   // Eze
    assert.equal((await row(ids.ada)).code, 'BET/SS1/A/2027-28/003');    // Obi
    assert.equal((await q('SELECT COUNT(*) n FROM student_id_history'))[0].n, 5);
    assert.equal((await q('SELECT COUNT(*) n FROM promotion_snapshot'))[0].n, 7);
  });
  it('enrols the five movers in the new session and sets the current term', async () => {
    assert.equal((await q("SELECT COUNT(*) n FROM student_enrolments e JOIN academic_sessions s ON s.id=e.academic_session_id WHERE s.name='2027/2028'"))[0].n, 5);
    const cur = await termService.getCurrentTerm();
    assert.deepEqual([cur.session, cur.term], ['2027/2028', 'First Term']);
  });
  it('keeps last year\'s class sheets correct', async () => {
    const jss3 = (await q("SELECT class_id FROM class WHERE class_name='JSS3'"))[0].class_id;
    const t3 = (await q("SELECT t.id FROM terms t JOIN academic_sessions s ON s.id=t.academic_session_id WHERE s.name='2026/2027' AND t.name='Third Term'"))[0].id;
    const sheet = await resultService.termScores(jss3, t3);
    assert.equal(sheet.students.map((x) => x.name).sort().join(), 'Ada Obi,Bola Eze,Kemi Ola');
  });
  it('old IDs stop working, new ones work, and the old one is recognised', async () => {
    assert.equal(await studentModel.findForLogin('BET/JSS3/A/001'), null);
    assert.ok(await studentModel.hasOldStudentId('bet/jss3/a/001'));
    assert.ok(await studentModel.findForLogin('BET/SS1/A/2027-28/003'));
  });
  it('cannot be started again, and Set Term cannot jump to another session', async () => {
    assert.ok(codes(await promo.status(at('2027-09-01T10:00:00Z'))).includes('NOT_THIRD_TERM'));
    await assert.rejects(() => schoolService.setAcademicTerm({ session: '2029/2030', term: 'First Term' }, actor), /Start New Session/);
    await schoolService.setAcademicTerm({ session: '2027/2028', term: 'Second Term' }, actor);
    assert.equal((await termService.getCurrentTerm()).term, 'Second Term');
  });
  it('gives the next new student the next free ID', async () => {
    const ss1A = (await q("SELECT ca.uid FROM class_arm ca JOIN class c ON c.class_id=ca.class_id JOIN arm a ON a.arm_id=ca.arm_id WHERE c.class_name='SS1' AND a.arm_name='A'"))[0].uid;
    assert.equal((await studentService.nextId(ss1A)).studentId, 'BET/SS1/A/2027-28/004');
    await assert.rejects(() => studentService.nextId('00000000-0000-0000-0000-000000000000'), /does not exist/);
  });
});

describe('graduates', () => {
  it('are listed, exported, and deleted only with the word DELETE', async () => {
    assert.equal((await promo.listGraduates()).graduates.length, 2);
    const csv = await promo.graduatesCsv();
    for (const s of ['Eze Nwa', 'Femi Ojo', 'First Term', 'Second Term']) assert.ok(csv.includes(s), s);
    await assert.rejects(() => promo.deleteGraduates({ confirm: 'no' }, actor), /DELETE/);
    assert.equal((await promo.deleteGraduates({ confirm: 'DELETE' }, actor)).deleted, 2);
    assert.equal((await q('SELECT COUNT(*) n FROM results_obj WHERE student_id IN (?,?)', [ids.eze, ids.femi]))[0].n, 0);
  });
  it('left undeleted, they block the next session', async () => {
    await q("UPDATE students SET status='graduated' WHERE id=?", [ids.chi]);
    await termService.ensureTermId('2027/2028', 'Third Term');
    await q('UPDATE terms SET is_current=FALSE');
    await q("UPDATE terms t JOIN academic_sessions s ON s.id=t.academic_session_id SET t.is_current=TRUE WHERE s.name='2027/2028' AND t.name='Third Term'");
    const st = await promo.status(at('2028-07-10T10:00:00Z'));
    assert.ok(codes(st).includes('GRADUATES_NOT_DELETED'));
    assert.equal(st.window.from, '2028-07-01');
  });
});