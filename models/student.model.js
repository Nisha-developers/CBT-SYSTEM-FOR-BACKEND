const pool = require('../config/db');

const db = (conn) => conn || pool;

// Student + class/arm names in one row.
const SELECT = `
  SELECT s.id, s.uid, s.student_id, s.first_name, s.last_name, s.gender, s.status, s.class_arm_id, ca.class_id, s.password_changed,
         s.created_at, ca.uid AS class_arm_uid, ca.full_class_name, c.class_name, a.arm_name
    FROM students s
    JOIN class_arm ca ON ca.class_arm_id = s.class_arm_id
    JOIN class c ON c.class_id = ca.class_id
    JOIN arm a ON a.arm_id = ca.arm_id`;

function buildFilter({ classArmUid, classUid, armUid, className, armName, search }) {
  const where = ["s.status = 'active'"];   // graduates are managed from the Graduates screen
  const params = [];
  if (classArmUid) { where.push('ca.uid = ?'); params.push(classArmUid); }
  if (classUid) { where.push('c.uid = ?'); params.push(classUid); }
  if (armUid) { where.push('a.uid = ?'); params.push(armUid); }
  if (className) { where.push('c.class_name = ?'); params.push(className); }
  if (armName) { where.push('a.arm_name = ?'); params.push(armName); }
  if (search) {
    where.push(`(LOWER(s.first_name) LIKE ? OR LOWER(s.last_name) LIKE ? OR LOWER(s.student_id) LIKE ?
                 OR LOWER(CONCAT(s.first_name, ' ', s.last_name)) LIKE ?)`);
    const like = `%${search.toLowerCase().replace(/[%_\\]/g, '\\$&')}%`;
    params.push(like, like, like, like);
  }
  return { clause: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

async function list(filters, limit, offset) {
  const { clause, params } = buildFilter(filters);
  const [rows] = await pool.query(
    `${SELECT} ${clause} ORDER BY c.class_id, a.arm_id, s.last_name, s.first_name LIMIT ? OFFSET ?`,
    [...params, limit, offset]);
  return rows;
}

async function count(filters) {
  const { clause, params } = buildFilter(filters);
  const [[row]] = await pool.query(
    `SELECT COUNT(*) AS total FROM students s
       JOIN class_arm ca ON ca.class_arm_id = s.class_arm_id
       JOIN class c ON c.class_id = ca.class_id JOIN arm a ON a.arm_id = ca.arm_id ${clause}`, params);
  return row.total;
}

async function findByUid(uid) {
  const [rows] = await pool.execute(`${SELECT} WHERE s.uid = ?`, [uid]);
  return rows[0] || null;
}

async function findById(id) {
  const [rows] = await pool.execute(`${SELECT} WHERE s.id = ?`, [id]);
  return rows[0] || null;
}

async function findForLogin(studentId) {
  const [rows] = await pool.execute(
    `${SELECT.replace('s.password_changed,', 's.password_changed, s.password_hash,')} WHERE LOWER(s.student_id) = ? LIMIT 1`,
    [studentId.toLowerCase()]);
  return rows[0] || null;
}
// True when this ID was a student's ID before a promotion changed it.
async function hasOldStudentId(code) {
  const [rows] = await pool.execute(
    'SELECT 1 AS ok FROM student_id_history WHERE LOWER(old_student_code) = ? LIMIT 1', [String(code).trim().toLowerCase()]);
  return rows.length > 0;
}
async function findAuthById(id) {
  const [rows] = await pool.execute('SELECT id, uid, class_arm_id FROM students WHERE id = ?', [id]);
  return rows[0] || null;
}

async function findAuthByUid(uid) {
  const [rows] = await pool.execute('SELECT id, uid, class_arm_id FROM students WHERE uid = ?', [uid]);
  return rows[0] || null;
}

async function findCredentials(id) {
  const [rows] = await pool.execute('SELECT id, password_hash, password_changed FROM students WHERE id = ?', [id]);
  return rows[0] || null;
}

async function findBasicByUid(uid, conn, { lock = false } = {}) {
  const [rows] = await db(conn).execute(
    `SELECT s.id, s.student_id, s.first_name, s.last_name, s.gender, s.class_arm_id, ca.class_id
       FROM students s JOIN class_arm ca ON ca.class_arm_id = s.class_arm_id
      WHERE s.uid = ? ${lock ? 'FOR UPDATE' : ''}`,
    [uid]);
  return rows[0] || null;
}

async function findByClass(classId) {
  const [rows] = await pool.execute(
    `SELECT s.id, s.uid, s.student_id, s.first_name, s.last_name, s.gender, s.class_arm_id, a.arm_name
       FROM students s JOIN class_arm ca ON ca.class_arm_id = s.class_arm_id
       JOIN arm a ON a.arm_id = ca.arm_id
      WHERE ca.class_id = ? ORDER BY a.arm_id, s.last_name, s.first_name`, [classId]);
  return rows;
}

// Students who were in a class during one session (reads the enrolment record, so past sessions stay correct).
async function findByClassInSession(classId, sessionId) {
  const [rows] = await pool.execute(
    `SELECT s.id, s.uid, s.student_id, s.first_name, s.last_name, s.gender, en.class_arm_id, a.arm_name
       FROM student_enrolments en
       JOIN students s ON s.id = en.student_id
       JOIN class_arm ca ON ca.class_arm_id = en.class_arm_id
       JOIN arm a ON a.arm_id = ca.arm_id
      WHERE en.academic_session_id = ? AND ca.class_id = ?
      ORDER BY a.arm_id, s.last_name, s.first_name`, [sessionId, classId]);
  return rows;
}

// Record (or correct) the class + arm a student is in for a session.
async function upsertEnrolment(studentId, sessionId, classArmId, conn) {
  await db(conn).execute(
    `INSERT INTO student_enrolments (student_id, academic_session_id, class_arm_id) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE class_arm_id = VALUES(class_arm_id)`, [studentId, sessionId, classArmId]);
}

// When a session becomes the current one, every active student who has no record for it yet
// keeps the class they are in now.
async function enrolActiveInSession(sessionId, conn) {
  await db(conn).execute(
    `INSERT IGNORE INTO student_enrolments (student_id, academic_session_id, class_arm_id)
     SELECT s.id, ?, s.class_arm_id FROM students s WHERE s.status = 'active'`, [sessionId]);
}

async function insert({ uid, studentId, firstName, lastName, gender, classArmId, passwordHash }, conn) {
  const [r] = await db(conn).execute(
    `INSERT INTO students (uid, student_id, first_name, last_name, gender, class_arm_id, password_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [uid, studentId, firstName, lastName, gender, classArmId, passwordHash]);
  return r.insertId;
}

async function update(id, { studentId, firstName, lastName, gender, classArmId }, conn) {
  await db(conn).execute(
    'UPDATE students SET student_id = ?, first_name = ?, last_name = ?, gender = ?, class_arm_id = ? WHERE id = ?',
    [studentId, firstName, lastName, gender, classArmId, id]);
}

async function remove(id) {
  await pool.execute('DELETE FROM students WHERE id = ?', [id]);
}

async function updatePassword(id, passwordHash, changed) {
  await pool.execute('UPDATE students SET password_hash = ?, password_changed = ? WHERE id = ?', [passwordHash, changed, id]);
}

// ---------- optional subjects ----------
async function optionalSubjectsOf(studentIds) {
  if (!studentIds.length) return [];
  const [rows] = await pool.query(
    `SELECT sos.student_id, o.uid, o.subject_name
       FROM student_optional_subjects sos JOIN optional_subjects o ON o.id = sos.optional_subject_id
      WHERE sos.student_id IN (?)`, [studentIds]);
  return rows;
}

async function enrolledOptionalUids(studentId) {
  const [rows] = await pool.execute(
    `SELECT o.uid FROM student_optional_subjects sos JOIN optional_subjects o ON o.id = sos.optional_subject_id
      WHERE sos.student_id = ?`, [studentId]);
  return rows.map((r) => r.uid);
}

async function enrolledPairs(studentIds) {
  if (!studentIds.length) return [];
  const [rows] = await pool.query(
    'SELECT student_id, optional_subject_id FROM student_optional_subjects WHERE student_id IN (?)', [studentIds]);
  return rows;
}

// uids → internal ids, but only those offered in the given class arm
async function resolveOptionalIds(classArmId, uids, conn) {
  if (!uids.length) return [];
  const [rows] = await db(conn).query(
    `SELECT o.id FROM optional_subjects o
       JOIN optional_subject_class_junction j ON j.subject_id = o.id AND j.class_arm_id = ?
      WHERE o.uid IN (?)`, [classArmId, uids]);
  return rows.map((r) => r.id);
}

// Students of a class arm registered for EVERY one of the given optional subjects.
async function countStudentsTakingExamPair(classId, a, b) {
  const offered = (subject) => {
    const junction = subject.subject_kind === 'optional'
      ? 'optional_subject_class_junction'
      : 'subject_class_junction';
    const enrollment = subject.subject_kind === 'optional'
      ? ' AND EXISTS (SELECT 1 FROM student_optional_subjects sos WHERE sos.student_id = s.id AND sos.optional_subject_id = ?)'
      : '';
    return {
      sql: `EXISTS (SELECT 1 FROM ${junction} j WHERE j.subject_id = ? AND j.class_arm_id = ca.class_arm_id)${enrollment}`,
      params: subject.subject_kind === 'optional' ? [subject.subject_id, subject.subject_id] : [subject.subject_id],
    };
  };
  const subjectA = offered(a);
  const subjectB = offered(b);
  const [[row]] = await pool.execute(
    `SELECT COUNT(DISTINCT s.id) AS c
       FROM students s JOIN class_arm ca ON ca.class_arm_id = s.class_arm_id
      WHERE ca.class_id = ? AND ${subjectA.sql} AND ${subjectB.sql}`,
    [classId, ...subjectA.params, ...subjectB.params]);
  return row.c;
}

async function replaceOptionalSubjects(studentId, optionalIds, conn) {
  const c = db(conn);
  await c.execute('DELETE FROM student_optional_subjects WHERE student_id = ?', [studentId]);
  for (const id of optionalIds) {
    await c.execute('INSERT INTO student_optional_subjects (student_id, optional_subject_id) VALUES (?, ?)', [studentId, id]);
  }
}
// Class + arm names for an arm's public id (used to build the next Student ID).
async function findClassArmNames(classArmUid) {
  const [rows] = await pool.execute(
    `SELECT c.class_name, a.arm_name FROM class_arm ca
       JOIN class c ON c.class_id = ca.class_id JOIN arm a ON a.arm_id = ca.arm_id WHERE ca.uid = ? LIMIT 1`, [classArmUid]);
  return rows[0] || null;
}

// The biggest serial number already used under an ID prefix such as BET/SS2/A/2026-27/
async function maxSerial(prefix) {
  const like = `${prefix.replace(/[\\%_]/g, '\\$&')}%`;
  const [[row]] = await pool.execute(
    "SELECT MAX(CAST(SUBSTRING_INDEX(student_id, '/', -1) AS UNSIGNED)) AS m FROM students WHERE student_id LIKE ?", [like]);
  return Number(row.m || 0);
}

module.exports = {
  list, count, findByUid, findById, findForLogin, findAuthById, findAuthByUid, findCredentials, findBasicByUid,
  findByClass, insert, update, remove, updatePassword,
  countStudentsTakingExamPair, optionalSubjectsOf, enrolledOptionalUids, enrolledPairs, resolveOptionalIds, replaceOptionalSubjects,
     findByClassInSession, upsertEnrolment, enrolActiveInSession, hasOldStudentId,findClassArmNames, maxSerial
};
