const pool = require('../config/db');
const TYPES = require('../constants/examTypes');

// ---------- classes ----------
async function findClasses({ classUid, className }) {
  const where = [];
  const params = [];
  if (classUid) { where.push('c.uid = ?'); params.push(classUid); }
  if (className) { where.push('c.class_name = ?'); params.push(className); }
  const [rows] = await pool.query(
    `SELECT c.class_id, c.uid, c.class_name
       FROM class c ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY c.class_id`, params);
  return rows;
}

async function findClassByUid(uid) {
  const [rows] = await pool.execute('SELECT class_id, uid, class_name FROM class WHERE uid = ?', [uid]);
  return rows[0] || null;
}
async function sessionIdOfTerm(termId) {
  const [rows] = await pool.execute('SELECT academic_session_id FROM terms WHERE id = ?', [termId]);
  return rows[0]?.academic_session_id || null;
}

// ---------- raw data for the class sheet ----------
async function examConfigsFor(t, classId, termId) {
  const [rows] = await pool.query(
    `SELECT e.exam_config_id, e.percentage_marks AS max_mark, e.subject_kind, e.subject_id,
            COALESCE(s.subject_name, os.subject_name) AS name
       FROM ${t.cfg} e
       LEFT JOIN subjects s ON e.subject_kind = 'compulsory' AND s.id = e.subject_id
       LEFT JOIN optional_subjects os ON e.subject_kind = 'optional' AND os.id = e.subject_id
      WHERE e.class_id = ? AND e.term_id = ?`, [classId, termId]);
  return rows;
}

async function scoresFor(t, classId, termId) {
  const [rows] = await pool.query(
    `SELECT r.student_id, r.exam_config_id, r.score FROM ${t.results} r
       JOIN ${t.cfg} e ON e.exam_config_id = r.exam_config_id
      WHERE e.class_id = ? AND e.term_id = ?`, [classId, termId]);
  return rows;
}

// ---------- release ----------
async function releasedClassIds(termId) {
  const [rows] = await pool.execute('SELECT class_id FROM result_releases WHERE term_id = ?', [termId]);
  return rows.map((r) => r.class_id);
}
async function isReleased(classId, termId) {
  const [rows] = await pool.execute('SELECT 1 AS ok FROM result_releases WHERE class_id = ? AND term_id = ?', [classId, termId]);
  return rows.length > 0;
}
const upsertRelease = (classId, termId, adminId) => pool.execute(
  `INSERT INTO result_releases (class_id, term_id, released_by) VALUES (?, ?, ?)
   ON DUPLICATE KEY UPDATE released_by = VALUES(released_by), released_at = NOW()`, [classId, termId, adminId]);
const deleteRelease = (classId, termId) =>
  pool.execute('DELETE FROM result_releases WHERE class_id = ? AND term_id = ?', [classId, termId]);

// ---------- theory marking ----------
async function theorySheetRows(cfg) {
  const subjectJunction = cfg.subject_kind === 'optional'
    ? 'optional_subject_class_junction'
    : 'subject_class_junction';
  const [rows] = await pool.query(
    `SELECT s.id, s.uid, s.student_id, s.first_name, s.last_name,
            at.status AS attempt_status, rt.score, rt.remarks
             FROM students s
      JOIN student_enrolments en ON en.student_id = s.id
           AND en.academic_session_id = (SELECT academic_session_id FROM terms WHERE id = ?)
      JOIN class_arm ca ON ca.class_arm_id = en.class_arm_id
      JOIN ${subjectJunction} sj ON sj.subject_id = ? AND sj.class_arm_id = en.class_arm_id
       LEFT JOIN exam_attempts at ON at.student_id = s.id AND at.exam_type = 'THEORY' AND at.exam_config_id = ?
       LEFT JOIN results_theory rt ON rt.student_id = s.id AND rt.exam_config_id = ?
       LEFT JOIN student_optional_subjects sos
              ON sos.student_id = s.id AND ? = 'optional' AND sos.optional_subject_id = ?
      WHERE ca.class_id = ? AND (? = 'compulsory' OR sos.student_id IS NOT NULL)
      ORDER BY s.last_name, s.first_name`,
       [cfg.term_id, cfg.subject_id, cfg.exam_config_id, cfg.exam_config_id, cfg.subject_kind, cfg.subject_id, cfg.class_id, cfg.subject_kind]);
  return rows;
}


const upsertTheoryResult = ({ studentId, cfgId, score, remarks, adminId }) => pool.execute(
  `INSERT INTO results_theory (student_id, exam_config_id, score, remarks, recorded_by) VALUES (?, ?, ?, ?, ?)
   ON DUPLICATE KEY UPDATE score = VALUES(score), remarks = VALUES(remarks), recorded_by = VALUES(recorded_by)`,
  [studentId, cfgId, score, remarks || null, adminId]);

// ---------- history ----------
async function historyPairs(studentId) {
  const pairs = [];
  for (const t of [TYPES.OBJ, TYPES.THEORY]) {
    const [rows] = await pool.query(
      `SELECT DISTINCT e.term_id, e.class_id FROM ${t.results} r
         JOIN ${t.cfg} e ON e.exam_config_id = r.exam_config_id WHERE r.student_id = ?`, [studentId]);
    pairs.push(...rows);
  }
  return pairs;
}

async function termAndClassName(termId, classId) {
  const [rows] = await pool.execute(
    `SELECT t.name AS term, s.name AS session, c.class_name
       FROM terms t JOIN academic_sessions s ON s.id = t.academic_session_id
       JOIN class c ON c.class_id = ?
      WHERE t.id = ?`, [classId, termId]);
  return rows[0] || null;
}

// Total marks available for one subject in one term (OBJ + theory) in the student's class.
async function maxMarkFor({ session, term, subject, studentId }) {
  const part = (cfg, maxScoreColumn) => `(SELECT COALESCE(SUM(${maxScoreColumn}), 0) FROM ${cfg} e
      JOIN terms t ON t.id = e.term_id JOIN academic_sessions s ON s.id = t.academic_session_id
      LEFT JOIN subjects su ON e.subject_kind = 'compulsory' AND su.id = e.subject_id
      LEFT JOIN optional_subjects os ON e.subject_kind = 'optional' AND os.id = e.subject_id
     WHERE s.name = ? AND t.name = ? AND COALESCE(su.subject_name, os.subject_name) = ?
             AND e.class_id = (SELECT ca.class_id FROM student_enrolments en JOIN class_arm ca ON ca.class_arm_id = en.class_arm_id
                          WHERE en.student_id = ? AND en.academic_session_id = s.id))`;
  const [rows] = await pool.query(
    `SELECT ${part('exam_config_obj', 'e.percentage_marks')} + ${part('exam_config_theory', 'e.percentage_marks')} AS total`,
    [session, term, subject, studentId, session, term, subject, studentId]);
  return Number(rows[0].total);
}

// ---------- teacher reviews ----------
async function findReview(studentId, termId) {
  const [rows] = await pool.execute(
    `SELECT cognitive, behavioral, academic_remark, cognitive_remark, behavioral_remark, teacher_remark
       FROM student_reviews WHERE student_id = ? AND term_id = ?`, [studentId, termId]);
  return rows[0] || null;
}

const upsertReview = (r) => pool.execute(
  `INSERT INTO student_reviews (student_id, term_id, cognitive, behavioral, academic_remark, cognitive_remark,
                                behavioral_remark, teacher_remark, reviewed_by)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON DUPLICATE KEY UPDATE cognitive = VALUES(cognitive), behavioral = VALUES(behavioral),
     academic_remark = VALUES(academic_remark), cognitive_remark = VALUES(cognitive_remark),
     behavioral_remark = VALUES(behavioral_remark), teacher_remark = VALUES(teacher_remark),
     reviewed_by = VALUES(reviewed_by)`,
  [r.studentId, r.termId, r.cognitive, r.behavioral, r.academicRemark, r.cognitiveRemark,
    r.behavioralRemark, r.teacherRemark, r.adminId]);

async function reviewsOfStudent(studentId) {
  const [rows] = await pool.execute(
    `SELECT s.name AS session, t.name AS term, v.cognitive, v.behavioral, v.academic_remark, v.cognitive_remark,
            v.behavioral_remark, v.teacher_remark
       FROM student_reviews v JOIN terms t ON t.id = v.term_id JOIN academic_sessions s ON s.id = t.academic_session_id
      WHERE v.student_id = ?`, [studentId]);
  return rows;
}
// ---------- one student's theory submission for one exam ----------
async function findSubmittedTheoryByStudent(studentId, cfgId ) {
  const [rows] = await pool.execute(
    `SELECT s.id            AS student_id_int,
            s.uid           AS student_uid,
            s.student_id    AS admission_number,
            s.first_name,
            s.last_name,
            at.id           AS attempt_id,
            at.uid          AS attempt_uid,
            at.status       AS attempt_status,
            at.started_at,
            at.submitted_at,
            rt.score        AS score,
            rt.remarks      AS remarks,
            rt.recorded_by  AS recorded_by,
            rt.created_at   AS recorded_at
       FROM students s
       LEFT JOIN exam_attempts at
              ON at.student_id = s.id
             AND at.exam_type = 'THEORY'
             AND at.exam_config_id = ?
       LEFT JOIN results_theory rt
              ON rt.student_id = s.id
             AND rt.exam_config_id = ?
      WHERE s.id = ?
      LIMIT 1`,
    [cfgId, cfgId, studentId]);
  return rows[0] || null;
}

module.exports = {
  findClasses, findClassByUid, examConfigsFor, scoresFor, releasedClassIds, isReleased, upsertRelease,
  deleteRelease, theorySheetRows, upsertTheoryResult, historyPairs, termAndClassName,
  maxMarkFor, findReview, upsertReview, reviewsOfStudent,findSubmittedTheoryByStudent, sessionIdOfTerm
};
