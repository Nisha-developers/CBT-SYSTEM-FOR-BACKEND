const pool = require('../config/db');
const COLS = `
  id, uid, student_id, exam_type, exam_config_id,
  exam_session_family_id, student_session_family_id,
  started_at, ends_at, submitted_at, status, released_at,
  timer_state, remaining_seconds, paused_at, last_heartbeat_at
`;
const db = (conn) => conn || pool;


async function find(studentId, type, cfgId, conn, { lock = false } = {}) {
  const [rows] = await db(conn).execute(
    `SELECT ${COLS} FROM exam_attempts WHERE student_id = ? AND exam_type = ? AND exam_config_id = ?
     ${lock ? 'FOR UPDATE' : ''}`, [studentId, type, cfgId]);
  return rows[0] || null;
}


async function findByUidForStudent(uid, studentId, conn, { lock = false } = {}) {
  const [rows] = await db(conn).execute(
    `SELECT ${COLS} FROM exam_attempts WHERE uid = ? AND student_id = ? ${lock ? 'FOR UPDATE' : ''}`, [uid, studentId]);
  return rows[0] || null;
}

async function insert(
  {uid,
  studentId,
  type,
  cfgId,
  examSessionFamilyId = null,
  startedAt,
  endsAt },
  conn
) {
  
    const [r] = await db(conn).execute(
    `INSERT INTO exam_attempts
       (uid, student_id, exam_type, exam_config_id,
        exam_session_family_id,
        started_at, ends_at, timer_state, last_heartbeat_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'running', UTC_TIMESTAMP())`,
    [
      uid,
      studentId,
      type,
      cfgId,
      examSessionFamilyId,
      startedAt,
      endsAt,
    ]
  );

  return r.insertId;
}
async function insertQuestions(attemptId, questionIds, conn) {
  for (let i = 0; i < questionIds.length; i += 1) {
    await db(conn).execute(
      'INSERT INTO attempt_questions (attempt_id, question_id, position) VALUES (?, ?, ?)', [attemptId, questionIds[i], i + 1]);
  }
}

// Only an in-progress attempt keeps the student in exam mode. Submitted attempts do not block later exams.
async function findInProgressForStudent(studentId) {
  const [rows] = await pool.execute(
    `SELECT at.id, at.uid, at.student_id, at.exam_type, at.exam_config_id, at.started_at, at.ends_at,
            at.submitted_at, at.status,at.exam_session_family_id, at.student_session_family_id,at.timer_state, at.remaining_seconds, at.paused_at, at.last_heartbeat_at,
            COALESCE(eo.uid, et.uid) AS exam_uid, COALESCE(eo.title, et.title) AS exam_title
       FROM exam_attempts at
       LEFT JOIN exam_config_obj eo ON at.exam_type = 'OBJ' AND eo.exam_config_id = at.exam_config_id
       LEFT JOIN exam_config_theory et ON at.exam_type = 'THEORY' AND et.exam_config_id = at.exam_config_id
      WHERE at.student_id = ? AND at.status = 'in_progress'
      ORDER BY at.started_at DESC LIMIT 1`, [studentId]);
  return rows[0] || null;
}
// The attempt (if any) that currently keeps this student in exam mode, with its exam's public uid + title.
async function setExamSessionFamilyIfMissing(attemptId, familyId, conn) {
  const [result] = await db(conn).execute(
    `UPDATE exam_attempts
        SET exam_session_family_id = ?
      WHERE id = ?
        AND exam_session_family_id IS NULL
        AND status = 'in_progress'`,
    [familyId, attemptId]
  );

  return result.affectedRows;
}
// Hand an unfinished attempt to the exam session that is resuming it (e.g. on another computer).
async function setExamSessionFamily(attemptId, familyId, conn) {
  const [result] = await db(conn).execute(
    `UPDATE exam_attempts
        SET exam_session_family_id = ?
      WHERE id = ? AND status = 'in_progress'`,
    [familyId, attemptId]
  );
  return result.affectedRows;
}
async function setStudentSessionFamilyIfMissing(attemptId, familyId, conn) {
  const [result] = await db(conn).execute(
    `UPDATE exam_attempts
        SET student_session_family_id = ?
      WHERE id = ?
        AND student_session_family_id IS NULL
        AND status = 'in_progress'`,
    [familyId, attemptId]
  );

  return result.affectedRows;
}

async function findUnreleasedForStudent(studentId) {
  const [rows] = await pool.execute(
    `SELECT at.id, at.uid, at.student_id, at.exam_type, at.exam_config_id, at.started_at, at.ends_at,
            at.submitted_at, at.status, at.released_at,
            COALESCE(eo.uid, et.uid) AS exam_uid, COALESCE(eo.title, et.title) AS exam_title
       FROM exam_attempts at
       LEFT JOIN exam_config_obj eo ON at.exam_type = 'OBJ' AND eo.exam_config_id = at.exam_config_id
       LEFT JOIN exam_config_theory et ON at.exam_type = 'THEORY' AND et.exam_config_id = at.exam_config_id
      WHERE at.student_id = ? AND at.released_at IS NULL
      ORDER BY at.started_at DESC LIMIT 1`, [studentId]);
  return rows[0] || null;
}
async function statusesFor(studentId, type) {
  const [rows] = await pool.execute(
    'SELECT exam_config_id, status FROM exam_attempts WHERE student_id = ? AND exam_type = ?', [studentId, type]);
  return rows;
}
// Everyone currently in exam mode (taking an exam, or submitted and waiting for the admin) — for the admin screen.
async function listInExamMode() {
  const [rows] = await pool.query(
    `SELECT at.id, at.uid, at.student_id, at.exam_type, at.exam_config_id,
at.status, at.timer_state, at.remaining_seconds,
at.started_at, at.ends_at, at.submitted_at,
            s.uid AS student_uid, s.student_id AS student_code, s.first_name, s.last_name,
            ca.full_class_name, c.class_name, a.arm_name,
            COALESCE(eo.uid, et.uid) AS exam_uid, COALESCE(eo.title, et.title) AS exam_title
       FROM exam_attempts at
       JOIN students s ON s.id = at.student_id
       JOIN class_arm ca ON ca.class_arm_id = s.class_arm_id
       JOIN class c ON c.class_id = ca.class_id
       JOIN arm a ON a.arm_id = ca.arm_id
       LEFT JOIN exam_config_obj eo ON at.exam_type = 'OBJ' AND eo.exam_config_id = at.exam_config_id
       LEFT JOIN exam_config_theory et ON at.exam_type = 'THEORY' AND et.exam_config_id = at.exam_config_id
      WHERE at.released_at IS NULL
      ORDER BY ca.class_arm_id, s.last_name, s.first_name`);
  return rows;
}

async function findManyByUid(uids) {
  const [rows] = await pool.query(
    `SELECT at.id, at.uid, at.student_id, at.status, at.released_at, s.first_name, s.last_name
       FROM exam_attempts at JOIN students s ON s.id = at.student_id WHERE at.uid IN (?)`, [uids]);
  return rows;
}
async function findStaleHeartbeatAttempts(timeoutSeconds = 45) {
  const [rows] = await db().execute(
    `SELECT id, uid
       FROM exam_attempts
      WHERE status = 'in_progress'
        AND timer_state = 'running'
        AND last_heartbeat_at IS NOT NULL
        AND last_heartbeat_at < UTC_TIMESTAMP() - INTERVAL ? SECOND
      ORDER BY last_heartbeat_at ASC
      LIMIT 200`,
    [timeoutSeconds]
  );

  return rows;
}

// Only submitted, not-yet-released attempts can be released.
async function markReleased(ids, adminId, conn) {
  const [r] = await (conn || pool).query(
    "UPDATE exam_attempts SET released_at = NOW(), released_by = ? WHERE id IN (?) AND status = 'submitted' AND released_at IS NULL",
    [adminId, ids]);
  return r.affectedRows;
}

// ---------- answers ----------
async function answersOf(attemptId) {
  const [rows] = await pool.execute('SELECT question_id, answer FROM attempt_answers WHERE attempt_id = ?', [attemptId]);
  return rows;
}

async function questionUidMap(attemptId, type) {
  const [rows] = await pool.query(
    `SELECT aq.question_id, COALESCE(oq.uid, tq.uid) AS uid
       FROM attempt_questions aq
       LEFT JOIN obj_questions oq ON ? = 'OBJ' AND oq.id = aq.question_id
       LEFT JOIN theory_questions tq ON ? = 'THEORY' AND tq.id = aq.question_id
      WHERE aq.attempt_id = ?`, [type, type, attemptId]);
  return rows;
}

async function findQuestionInAttempt(questionTable, attemptId, questionUid) {
  const [rows] = await pool.execute(
    `SELECT q.id FROM ${questionTable} q JOIN attempt_questions aq ON aq.question_id = q.id AND aq.attempt_id = ?
      WHERE q.uid = ?`, [attemptId, questionUid]);
  return rows[0]?.id || null;
}

const upsertAnswer = (attemptId, questionId, answer) => pool.execute(
  `INSERT INTO attempt_answers (attempt_id, question_id, answer) VALUES (?, ?, ?)
   ON DUPLICATE KEY UPDATE answer = VALUES(answer)`, [attemptId, questionId, answer]);
const deleteAnswer = (attemptId, questionId) => pool.execute(
  'DELETE FROM attempt_answers WHERE attempt_id = ? AND question_id = ?', [attemptId, questionId]);

// ---------- the paper a student sees (never includes correct answers) ----------
async function objPaper(attemptId) {
  const [rows] = await pool.query(
    `SELECT q.id, q.uid, q.question, q.passage, q.passage_id, q.is_true_false, q.position,
            q.option_a, q.option_b, q.option_c, q.option_d,
            p.uid AS passage_uid, p.title AS passage_title, p.body AS passage_body,
            p.is_compulsory AS passage_compulsory, p.position AS passage_position
       FROM obj_questions q
       JOIN attempt_questions aq ON aq.question_id = q.id
       LEFT JOIN obj_passages p ON p.id = q.passage_id
      WHERE aq.attempt_id = ?
      ORDER BY p.position IS NULL, p.position, p.id, q.position, q.id`, [attemptId]);
  return rows;
}

async function theoryPaper(attemptId, cfgId) {
  const [rows] = await pool.query(
    `SELECT q.uid, q.question
       FROM attempt_questions aq
       JOIN theory_questions q ON q.id = aq.question_id
       JOIN exam_theory_questions l ON l.question_id = q.id AND l.exam_config_id = ?
      WHERE aq.attempt_id = ? ORDER BY aq.position`, [cfgId, attemptId]);
  return rows;
}
async function findQuestionMeta(table, id, conn) {
  const [rows] = await db(conn).execute(`SELECT is_true_false FROM ${table} WHERE id = ?`, [id]);
  return rows[0] || null;
}

// ---------- marking ----------
async function countCorrect(attemptId, conn) {
  const [[row]] = await db(conn).execute(
    `SELECT COUNT(*) AS correct
       FROM attempt_questions aq
       JOIN attempt_answers aa ON aa.attempt_id = aq.attempt_id AND aa.question_id = aq.question_id
       JOIN obj_questions q ON q.id = aq.question_id
      WHERE aq.attempt_id = ? AND aa.answer = q.correct_option`, [attemptId]);
  return row.correct;
}

const upsertObjResult = (studentId, cfgId, score, conn) => db(conn).execute(
  `INSERT INTO results_obj (student_id, exam_config_id, score) VALUES (?, ?, ?)
   ON DUPLICATE KEY UPDATE score = VALUES(score)`, [studentId, cfgId, score]);

const markSubmitted = (attemptId, conn) => db(conn).execute(
  "UPDATE exam_attempts SET status = 'submitted', submitted_at = NOW() WHERE id = ?", [attemptId]);

// Attempts still "in progress" although their time ran out (a closed tab, a dead battery...).
async function findExpiredInProgress(graceSeconds, limit = 200) {
  const [rows] = await pool.query(
    `SELECT ${COLS} FROM exam_attempts
      WHERE status = 'in_progress'
        AND timer_state = 'running'
        AND ends_at < (UTC_TIMESTAMP() - INTERVAL ? SECOND)
      ORDER BY ends_at
      LIMIT ?`,
    [graceSeconds, limit]
  );

  return rows;
}


// Re-read one attempt and lock it, so two things closing it at once can't both score it.
async function findByIdForUpdate(id, conn) {
  const [rows] = await conn.execute(`SELECT ${COLS} FROM exam_attempts WHERE id = ? FOR UPDATE`, [id]);
  return rows[0] || null;
}
// Update the last successful heartbeat from the examination page.
async function updateHeartbeat(attemptId, conn) {
  const [result] = await db(conn).execute(
    `UPDATE exam_attempts
        SET last_heartbeat_at = UTC_TIMESTAMP()
      WHERE id = ?
        AND status = 'in_progress'
        AND timer_state = 'running'`,
    [attemptId]
  );

  return result.affectedRows;
}

// Freeze the remaining time and pause the attempt.
async function pauseTimer(attemptId, remainingSeconds, conn) {
  const [result] = await db(conn).execute(
    `UPDATE exam_attempts
        SET timer_state = 'paused',
            remaining_seconds = ?,
            paused_at = UTC_TIMESTAMP(),
            last_heartbeat_at = NULL
      WHERE id = ?
        AND status = 'in_progress'
        AND timer_state = 'running'`,
    [remainingSeconds, attemptId]
  );

  return result.affectedRows;
}

// Restore the countdown using a newly calculated deadline.
async function resumeTimer(attemptId, endsAt, conn) {
  const [result] = await db(conn).execute(
    `UPDATE exam_attempts
        SET timer_state = 'running',
            ends_at = ?,
            remaining_seconds = NULL,
            paused_at = NULL,
            last_heartbeat_at = UTC_TIMESTAMP()
      WHERE id = ?
        AND status = 'in_progress'
        AND timer_state = 'paused'`,
    [endsAt, attemptId]
  );

  return result.affectedRows;
}
async function getHeartbeatSnapshot(attemptId, timeoutSeconds, conn) {
  const [rows] = await db(conn).execute(
    `SELECT
       GREATEST(
         0,
         TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), ends_at)
       ) AS remaining_seconds,

       CASE
         WHEN last_heartbeat_at IS NOT NULL
          AND last_heartbeat_at < UTC_TIMESTAMP() - INTERVAL ? SECOND
         THEN 1
         ELSE 0
       END AS heartbeat_stale

     FROM exam_attempts
     WHERE id = ?`,
    [timeoutSeconds, attemptId]
  );

  return rows[0] || null;
}
module.exports = {
  findInProgressForStudent, markReleased, findManyByUid, listInExamMode, findUnreleasedForStudent, find, findByUidForStudent, insert, insertQuestions, statusesFor, answersOf, questionUidMap,
  findQuestionInAttempt, findByIdForUpdate,findExpiredInProgress, upsertAnswer, deleteAnswer, objPaper, theoryPaper, countCorrect, upsertObjResult, markSubmitted,updateHeartbeat,
pauseTimer,
resumeTimer,
setExamSessionFamilyIfMissing,
setStudentSessionFamilyIfMissing,
setExamSessionFamily,
findStaleHeartbeatAttempts,
findQuestionMeta,
getHeartbeatSnapshot,
};
