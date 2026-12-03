const pool = require('../config/db');

const db = (conn) => conn || pool;

async function lockPromotionState(sessionId, conn) {
  await conn.execute('SELECT id FROM academic_sessions WHERE id = ? FOR UPDATE', [sessionId]);
  await conn.execute(
    'SELECT id FROM terms WHERE academic_session_id = ? ORDER BY id FOR UPDATE',
    [sessionId]
  );
  await conn.execute(
    'SELECT id FROM promotion_batches WHERE from_session_id = ? OR to_session_id = ? ORDER BY id FOR UPDATE',
    [sessionId, sessionId]
  );
  await conn.execute(
    'SELECT id FROM student_enrolments WHERE academic_session_id = ? ORDER BY id FOR UPDATE',
    [sessionId]
  );
  await conn.execute("SELECT id FROM students WHERE status = 'active' ORDER BY id FOR UPDATE");
  await conn.execute('SELECT class_id FROM class ORDER BY class_id FOR UPDATE');
  await conn.execute('SELECT class_arm_id FROM class_arm ORDER BY class_arm_id FOR UPDATE');
  await conn.execute('SELECT arm_id FROM arm ORDER BY arm_id FOR UPDATE');
  await conn.execute(
    "SELECT id FROM exam_attempts WHERE status = 'in_progress' ORDER BY id FOR UPDATE"
  );
  await conn.execute(
    'SELECT 1 FROM promotion_decisions WHERE academic_session_id = ? FOR UPDATE',
    [sessionId]
  );
  await conn.execute(
    'SELECT 1 FROM third_term_exemptions WHERE academic_session_id = ? FOR UPDATE',
    [sessionId]
  );
  await conn.execute(
    'SELECT 1 FROM promotion_shuffles WHERE academic_session_id = ? FOR UPDATE',
    [sessionId]
  );
  await conn.execute('SELECT id FROM result_releases ORDER BY id FOR UPDATE');
  await conn.execute('SELECT id FROM results_obj ORDER BY id FOR UPDATE');
  await conn.execute('SELECT id FROM results_theory ORDER BY id FOR UPDATE');
}

// ---------- classes ----------
async function listClasses() {
  const [rows] = await pool.query(
    'SELECT class_id, uid, class_name, level_order FROM class ORDER BY level_order IS NULL, level_order, class_id');
  return rows;
}

// Give every class its place in line. Clears first so the unique order numbers never clash midway.
async function setClassOrder(classIds, conn) {
  await conn.execute('UPDATE class SET level_order = NULL WHERE class_id > 0');
  for (let i = 0; i < classIds.length; i += 1) {
    await conn.execute('UPDATE class SET level_order = ? WHERE class_id = ?', [i + 1, classIds[i]]);
  }
}
async function listArms() {
  const [rows] = await pool.query('SELECT arm_id, uid, arm_name FROM arm ORDER BY arm_id');
  return rows;
}

// ---------- arm shuffles chosen before a new session ----------
async function listShuffles(sessionId) {
  const [rows] = await pool.execute(
    'SELECT class_id, arm_ids, seed FROM promotion_shuffles WHERE academic_session_id = ?', [sessionId]);
  return rows;
}
async function upsertShuffle(sessionId, classId, armIds, seed, adminId) {
  await pool.execute(
    `INSERT INTO promotion_shuffles (academic_session_id, class_id, arm_ids, seed, shuffled_by) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE arm_ids = VALUES(arm_ids), seed = VALUES(seed), shuffled_by = VALUES(shuffled_by)`,
    [sessionId, classId, armIds, seed, adminId]);
}
async function deleteShuffle(sessionId, classId) {
  await pool.execute('DELETE FROM promotion_shuffles WHERE academic_session_id = ? AND class_id = ?', [sessionId, classId]);
}

async function listClassArms() {
  const [rows] = await pool.query('SELECT class_arm_id, class_id, arm_id FROM class_arm');
  return rows;
}

// ---------- who is in the session ----------
async function enrolledActiveStudents(sessionId) {
  const [rows] = await pool.execute(
    `SELECT s.id, s.uid, s.student_id, s.first_name, s.last_name,
            en.class_arm_id, ca.class_id, ca.arm_id, c.class_name, a.arm_name
       FROM student_enrolments en
       JOIN students s ON s.id = en.student_id AND s.status = 'active'
       JOIN class_arm ca ON ca.class_arm_id = en.class_arm_id
       JOIN class c ON c.class_id = ca.class_id
       JOIN arm a ON a.arm_id = ca.arm_id
      WHERE en.academic_session_id = ?
      ORDER BY c.class_id, a.arm_id, s.last_name, s.first_name`, [sessionId]);
  return rows;
}

async function countActiveWithoutEnrolment(sessionId) {
  const [[row]] = await pool.execute(
    `SELECT COUNT(*) AS n FROM students s
      WHERE s.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM student_enrolments en WHERE en.student_id = s.id AND en.academic_session_id = ?)`,
    [sessionId]);
  return Number(row.n);
}

async function countEnrolments(sessionId) {
  const [[row]] = await pool.execute('SELECT COUNT(*) AS n FROM student_enrolments WHERE academic_session_id = ?', [sessionId]);
  return Number(row.n);
}

async function termsOfSession(sessionId) {
  const [rows] = await pool.execute('SELECT id, name FROM terms WHERE academic_session_id = ?', [sessionId]);
  return rows;
}

async function countInProgressAttempts() {
  const [[row]] = await pool.query("SELECT COUNT(*) AS n FROM exam_attempts WHERE status = 'in_progress'");
  return Number(row.n);
}

async function findBatchFrom(sessionId) {
  const [rows] = await pool.execute('SELECT * FROM promotion_batches WHERE from_session_id = ?', [sessionId]);
  return rows[0] || null;
}

async function latestBatch() {
  const [rows] = await pool.query(
    `SELECT b.*, f.name AS from_session, t.name AS to_session
       FROM promotion_batches b
       JOIN academic_sessions f ON f.id = b.from_session_id
       JOIN academic_sessions t ON t.id = b.to_session_id
      ORDER BY b.id DESC LIMIT 1`);
  return rows[0] || null;
}

// ---------- "third term not applicable" ----------
async function listExemptions(sessionId) {
  const [rows] = await pool.execute(
    `SELECT e.class_id, e.promotion_mode FROM third_term_exemptions e WHERE e.academic_session_id = ?`, [sessionId]);
  return rows;
}
async function upsertExemption(sessionId, classId, mode, adminId) {
  await pool.execute(
    `INSERT INTO third_term_exemptions (academic_session_id, class_id, promotion_mode, marked_by) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE promotion_mode = VALUES(promotion_mode), marked_by = VALUES(marked_by), marked_at = NOW()`,
    [sessionId, classId, mode, adminId]);
}
async function deleteExemption(sessionId, classId) {
  await pool.execute('DELETE FROM third_term_exemptions WHERE academic_session_id = ? AND class_id = ?', [sessionId, classId]);
}

// ---------- decisions for students who did not pass ----------
async function listDecisions(sessionId) {
  const [rows] = await pool.execute(
    "SELECT student_id, decision FROM promotion_decisions WHERE academic_session_id = ? AND decision <> 'pending'", [sessionId]);
  return rows;
}
async function upsertDecision(sessionId, studentId, decision, adminId) {
  await pool.execute(
    `INSERT INTO promotion_decisions (academic_session_id, student_id, decision, decided_by, decided_at) VALUES (?, ?, ?, ?, NOW())
     ON DUPLICATE KEY UPDATE decision = VALUES(decision), decided_by = VALUES(decided_by), decided_at = NOW()`,
    [sessionId, studentId, decision, adminId]);
}
async function deleteDecision(sessionId, studentId) {
  await pool.execute('DELETE FROM promotion_decisions WHERE academic_session_id = ? AND student_id = ?', [sessionId, studentId]);
}

// ---------- the promotion itself (all take the open transaction) ----------
async function allStudentCodes(conn) {
  const [rows] = await conn.query('SELECT LOWER(student_id) AS code FROM students');
  return new Set(rows.map((r) => r.code));
}
async function insertBatch(fromSessionId, toSessionId, adminId, conn) {
  const [r] = await conn.execute(
    'INSERT INTO promotion_batches (from_session_id, to_session_id, performed_by) VALUES (?, ?, ?)',
    [fromSessionId, toSessionId, adminId]);
  return r.insertId;
}
async function finishBatch(batchId, { promoted, repeated, graduated }, conn) {
  await conn.execute(
    'UPDATE promotion_batches SET promoted_count = ?, repeated_count = ?, graduated_count = ? WHERE id = ?',
    [promoted, repeated, graduated, batchId]);
}
async function moveStudent(studentId, classArmId, newCode, conn) {
  await conn.execute('UPDATE students SET class_arm_id = ?, student_id = ? WHERE id = ?', [classArmId, newCode, studentId]);
}
async function markGraduated(studentId, conn) {
  await conn.execute("UPDATE students SET status = 'graduated', graduated_at = NOW() WHERE id = ?", [studentId]);
}
async function clearOptional(studentId, conn) {
  await conn.execute('DELETE FROM student_optional_subjects WHERE student_id = ?', [studentId]);
}
async function insertEnrolment(studentId, sessionId, classArmId, conn) {
  await conn.execute(
    'INSERT INTO student_enrolments (student_id, academic_session_id, class_arm_id) VALUES (?, ?, ?)',
    [studentId, sessionId, classArmId]);
}
async function insertIdHistory(studentId, oldCode, newCode, sessionId, conn) {
  await conn.execute(
    'INSERT INTO student_id_history (student_id, old_student_code, new_student_code, academic_session_id) VALUES (?, ?, ?, ?)',
    [studentId, oldCode, newCode, sessionId]);
}
async function insertSnapshot(batchId, row, conn) {
  await conn.execute(
        `INSERT INTO promotion_snapshot (batch_id, student_code, full_name, old_class_name, old_arm_name,
                                     new_class_name, new_arm_name, new_student_code, outcome, average)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [batchId, row.studentCode, row.fullName, row.oldClass, row.oldArm, row.newClass, row.newArm, row.newCode, row.outcome, row.average]);
}

async function snapshotOfBatch(batchId) {
  const [rows] = await pool.execute(
        `SELECT student_code, full_name, old_class_name, old_arm_name, new_class_name, new_arm_name, new_student_code, outcome, average
       FROM promotion_snapshot WHERE batch_id = ? ORDER BY old_class_name, old_arm_name, full_name`, [batchId]);
  return rows;
}

// ---------- graduates ----------
async function listGraduates() {
  const [rows] = await pool.query(
    `SELECT s.id, s.uid, s.student_id, s.first_name, s.last_name, s.graduated_at, c.class_name, a.arm_name
       FROM students s
       JOIN class_arm ca ON ca.class_arm_id = s.class_arm_id
       JOIN class c ON c.class_id = ca.class_id
       JOIN arm a ON a.arm_id = ca.arm_id
      WHERE s.status = 'graduated'
      ORDER BY c.class_id, a.arm_id, s.last_name, s.first_name`);
  return rows;
}
async function countGraduates() {
  const [[row]] = await pool.query("SELECT COUNT(*) AS n FROM students WHERE status = 'graduated'");
  return Number(row.n);
}
// Deletes graduates for good (their results, attempts and reviews go with them). Passing no uids means all of them.
async function deleteGraduates(uids, conn) {
  const [rows] = uids && uids.length
    ? await conn.query("SELECT id FROM students WHERE status = 'graduated' AND uid IN (?)", [uids])
    : await conn.query("SELECT id FROM students WHERE status = 'graduated'");
  const ids = rows.map((r) => r.id);
  if (!ids.length) return 0;
  await conn.query("DELETE FROM refresh_tokens WHERE subject_type = 'student' AND subject_id IN (?)", [ids]);
  await conn.query("DELETE FROM password_resets WHERE subject_type = 'student' AND subject_id IN (?)", [ids]);
  await conn.query('DELETE FROM students WHERE id IN (?)', [ids]);
  return ids.length;
}

module.exports = {
  lockPromotionState, listClasses, setClassOrder, listClassArms, enrolledActiveStudents, countActiveWithoutEnrolment, countEnrolments,
  termsOfSession, countInProgressAttempts, findBatchFrom, latestBatch,
  listExemptions, upsertExemption, deleteExemption, listDecisions, upsertDecision, deleteDecision,
  allStudentCodes, insertBatch, finishBatch, moveStudent, markGraduated, clearOptional, insertEnrolment,
  insertIdHistory, insertSnapshot, snapshotOfBatch, listGraduates, countGraduates, deleteGraduates,
     listArms, listShuffles, upsertShuffle, deleteShuffle
};