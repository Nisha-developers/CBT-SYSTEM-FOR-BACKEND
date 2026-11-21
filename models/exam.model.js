const pool = require('../config/db');
const TYPES = require('../constants/examTypes');

const db = (conn) => conn || pool;

// ---------- config rows (one joined SELECT for both exam types) ----------
const COMMON_COLS = `e.exam_config_id, e.uid, e.title, e.instructions,
  e.open_exam, e.duration, e.time_of_exam, e.date_of_exam, e.subject_kind, e.subject_id,
  e.class_id, e.term_id, e.created_at`;
const EXTRA_COLS = {
  OBJ: 'e.total_question_set, e.question_display, e.passage, e.true_or_false, e.percentage_marks',
  THEORY: '0 AS question_display, 0 AS passage, 0 AS true_or_false, e.percentage_marks',
};

function selectConfig(t) {
  return `
    SELECT ${COMMON_COLS}, ${EXTRA_COLS[t.type]}, '${t.type}' AS exam_type,
           COALESCE(s.uid, os.uid) AS subject_uid,
           COALESCE(s.subject_name, os.subject_name) AS subject_name,
           c.uid AS class_uid, c.class_name,
           term.name AS term_name, sess.name AS session_name,
           (SELECT COUNT(*) FROM ${t.link} l WHERE l.exam_config_id = e.exam_config_id) AS uploaded,
           (SELECT COUNT(*) FROM exam_attempts at2
             WHERE at2.exam_type = '${t.type}' AND at2.exam_config_id = e.exam_config_id) AS attempts
      FROM ${t.cfg} e
      LEFT JOIN subjects s ON e.subject_kind = 'compulsory' AND s.id = e.subject_id
      LEFT JOIN optional_subjects os ON e.subject_kind = 'optional' AND os.id = e.subject_id
      JOIN class c ON c.class_id = e.class_id
      JOIN terms term ON term.id = e.term_id
      JOIN academic_sessions sess ON sess.id = term.academic_session_id`;
}

async function findConfigByUid(t, uid, conn) {
  const [rows] = await db(conn).query(`${selectConfig(t)} WHERE e.uid = ?`, [uid]);
  return rows[0] || null;
}

async function findConfigById(t, id, conn) {
  const [rows] = await db(conn).query(`${selectConfig(t)} WHERE e.exam_config_id = ?`, [id]);
  return rows[0] || null;
}

async function listConfigs(t, termId) {
  const [rows] = await pool.query(
    `${selectConfig(t)} ${termId ? 'WHERE e.term_id = ?' : ''} ORDER BY e.created_at DESC, e.exam_config_id DESC`,
    termId ? [termId] : []);
  return rows;
}

async function listConfigsForClass(t, classId, classArmId, termId) {
  const [rows] = await pool.query(
    `${selectConfig(t)}
      WHERE e.class_id = ? AND e.term_id = ?
        AND (
          (e.subject_kind = 'compulsory' AND EXISTS (
            SELECT 1 FROM subject_class_junction j
             WHERE j.subject_id = e.subject_id AND j.class_arm_id = ?
          ))
          OR
          (e.subject_kind = 'optional' AND EXISTS (
            SELECT 1 FROM optional_subject_class_junction j
             WHERE j.subject_id = e.subject_id AND j.class_arm_id = ?
          ))
        )
      ORDER BY e.date_of_exam, e.time_of_exam`,
    [classId, termId, classArmId, classArmId]);
  return rows;
}

async function insertConfig(t, d, conn) {
  const c = db(conn);
  if (t.type === 'OBJ') {
    const [r] = await c.execute(
      `INSERT INTO exam_config_obj
        (uid, title, instructions, total_question_set, question_display,  passage, true_or_false,
         open_exam, duration, time_of_exam, date_of_exam, subject_kind, subject_id,
         class_id, percentage_marks, term_id, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [d.uid, d.title, d.instructions, d.totalQuestions, d.questionsToDisplay,  d.passage,
        d.trueOrFalse, d.openExam, d.durationMinutes, d.time, d.date, d.subjectKind,
        d.subjectId, d.classId, d.percentageMark, d.termId, d.createdBy]);
    return r.insertId;
  }
  const [r] = await c.execute(
    `INSERT INTO exam_config_theory
      (uid, title, instructions, percentage_marks, open_exam, duration, time_of_exam,
       date_of_exam, subject_kind, subject_id, class_id, term_id, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [d.uid, d.title, d.instructions, d.percentageMark, d.openExam, d.durationMinutes, d.time,
      d.date, d.subjectKind, d.subjectId, d.classId, d.termId, d.createdBy]);
  return r.insertId;
}

const setOpen = (t, id, open) => pool.execute(`UPDATE ${t.cfg} SET open_exam = ? WHERE exam_config_id = ?`, [open, id]);
const removeConfig = (t, id, conn) => db(conn).execute(`DELETE FROM ${t.cfg} WHERE exam_config_id = ?`, [id]);

// ---------- lookups used when creating an exam ----------
async function findClassByUid(uid, conn) {
  const [rows] = await db(conn).execute(
    'SELECT class_id, uid, class_name FROM class WHERE uid = ?', [uid]);
  return rows[0] || null;
}

async function findSubjectIdByUid(kind, uid, conn) {
  const table = kind === 'optional' ? 'optional_subjects' : 'subjects';
  const [rows] = await db(conn).execute(`SELECT id FROM ${table} WHERE uid = ?`, [uid]);
  return rows[0]?.id || null;
}

async function lockClass(classId, conn) {
  await db(conn).execute('SELECT class_id FROM class WHERE class_id = ? FOR UPDATE', [classId]);
}

async function findPairedExamMark(type, { subjectKind, subjectId, classId, termId }, conn) {
  const table = type === 'OBJ' ? 'exam_config_theory' : 'exam_config_obj';
  const [rows] = await db(conn).execute(
    `SELECT percentage_marks AS mark FROM ${table}
      WHERE subject_kind = ? AND subject_id = ? AND class_id = ? AND term_id = ?`,
    [subjectKind, subjectId, classId, termId]);
  return rows[0]?.mark ?? null;
}

// ---------- questions ----------
async function listObjQuestions(cfgId) {
  const [rows] = await pool.query(
    `SELECT q.uid, q.question, q.passage, q.option_a, q.option_b, q.option_c, q.option_d, q.correct_option
       FROM obj_questions q JOIN exam_obj_questions l ON l.question_id = q.id
      WHERE l.exam_config_id = ? ORDER BY q.id`, [cfgId]);
  return rows;
}

async function listTheoryQuestions(cfgId) {
  const [rows] = await pool.query(
    `SELECT q.uid, q.question FROM theory_questions q
       JOIN exam_theory_questions l ON l.question_id = q.id
      WHERE l.exam_config_id = ? ORDER BY q.id`, [cfgId]);
  return rows;
}

async function questionIdsOf(t, cfgId, conn) {
  const [rows] = await db(conn).query(`SELECT question_id FROM ${t.link} WHERE exam_config_id = ? ORDER BY question_id`, [cfgId]);
  return rows.map((r) => r.question_id);
}

async function insertObjQuestion(q, conn) {
  const [r] = await db(conn).execute(
    `INSERT INTO obj_questions (uid, question, passage, option_a, option_b, option_c, option_d, correct_option,
                                subject_kind, subject_id, class_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [q.uid, q.text, q.passage, q.options.A, q.options.B, q.options.C || null, q.options.D || null,
      q.correctOption, q.subjectKind, q.subjectId, q.classId]);
  return r.insertId;
}

async function insertTheoryQuestion(q, conn) {
  const [r] = await db(conn).execute(
    'INSERT INTO theory_questions (uid, question, subject_kind, subject_id, class_id) VALUES (?,?,?,?,?)',
    [q.uid, q.text, q.subjectKind, q.subjectId, q.classId]);
  return r.insertId;
}

const linkObjQuestion = (cfgId, qId, conn) =>
  db(conn).execute('INSERT INTO exam_obj_questions (exam_config_id, question_id) VALUES (?, ?)', [cfgId, qId]);
const linkTheoryQuestion = (cfgId, qId, conn) =>
  db(conn).execute('INSERT INTO exam_theory_questions (exam_config_id, question_id) VALUES (?, ?)', [cfgId, qId]);

async function findQuestionInExam(t, cfgId, questionUid) {
  const [rows] = await pool.execute(
    `SELECT q.id FROM ${t.q} q JOIN ${t.link} l ON l.question_id = q.id
      WHERE q.uid = ? AND l.exam_config_id = ?`, [questionUid, cfgId]);
  return rows[0]?.id || null;
}

const removeQuestion = (t, id) => pool.execute(`DELETE FROM ${t.q} WHERE id = ?`, [id]);
const removeQuestions = (t, ids, conn) => (ids.length ? db(conn).query(`DELETE FROM ${t.q} WHERE id IN (?)`, [ids]) : null);

// Every exam (both types) of a class whose date falls in [dateFrom, dateTo] — used to detect clashes.
async function listScheduleForClass(classId, { dateFrom, dateTo, termId = null, classArmId = null }) {
  const part = (t) => `
    SELECT '${t.type}' AS exam_type, e.uid, e.title, e.date_of_exam, e.time_of_exam, e.duration,
           e.subject_kind, e.subject_id, COALESCE(s.subject_name, os.subject_name) AS subject_name
      FROM ${t.cfg} e
      LEFT JOIN subjects s ON e.subject_kind = 'compulsory' AND s.id = e.subject_id
      LEFT JOIN optional_subjects os ON e.subject_kind = 'optional' AND os.id = e.subject_id
     WHERE e.class_id = ? AND e.date_of_exam BETWEEN ? AND ? ${termId ? 'AND e.term_id = ?' : ''}
       ${classArmId ? `AND (
         (e.subject_kind = 'compulsory' AND EXISTS (
           SELECT 1 FROM subject_class_junction j WHERE j.subject_id = e.subject_id AND j.class_arm_id = ?
         ))
         OR
         (e.subject_kind = 'optional' AND EXISTS (
           SELECT 1 FROM optional_subject_class_junction j WHERE j.subject_id = e.subject_id AND j.class_arm_id = ?
         ))
       )` : ''}`;
  const args = (t) => [
    classId, dateFrom, dateTo, ...(termId ? [termId] : []),
    ...(classArmId ? [classArmId, classArmId] : []),
  ];
  const [rows] = await pool.query(
    `${part(TYPES.OBJ)} UNION ALL ${part(TYPES.THEORY)} ORDER BY date_of_exam, time_of_exam`,
    [...args(TYPES.OBJ), ...args(TYPES.THEORY)]);
  return rows;
}
async function insertPassage({ uid, examConfigId, title, body, isCompulsory, position }, conn) {
  console.log(uid);
  const [r] = await db(conn).execute(
    `INSERT INTO obj_passages (uid, exam_config_id, title, body, is_compulsory, position)
     VALUES (?,?,?,?,?,?)`,
    [uid, examConfigId, title || null, body, isCompulsory ? 1 : 0, position || 0]);
  return r.insertId;
}
async function listPassages(examConfigId, conn) {
  const [rows] = await db(conn).query(
    `SELECT id, uid, title, body, is_compulsory, position
       FROM obj_passages WHERE exam_config_id = ? ORDER BY position, id`, [examConfigId]);
  return rows;
}
async function findPassageByUid(examConfigId, uid, conn) {
  const [rows] = await db(conn).execute(
    `SELECT * FROM obj_passages WHERE exam_config_id = ? AND uid = ?`, [examConfigId, uid]);
  return rows[0] || null;
}
async function updatePassage(id, { title, body, isCompulsory, position }, conn) {
  await db(conn).execute(
    `UPDATE obj_passages
        SET title = COALESCE(?, title), body = COALESCE(?, body),
            is_compulsory = COALESCE(?, is_compulsory), position = COALESCE(?, position)
      WHERE id = ?`,
    [title ?? null, body ?? null, isCompulsory == null ? null : (isCompulsory ? 1 : 0), position ?? null, id]);
}
async function passageHasQuestions(passageId, conn) {
  const [rows] = await db(conn).execute(`SELECT COUNT(*) AS n FROM obj_questions WHERE passage_id = ?`, [passageId]);
  return rows[0].n > 0;
}
async function removePassage(id, conn) {
  await db(conn).execute(`DELETE FROM obj_passages WHERE id = ?`, [id]);
}

async function insertObjQuestion(q, conn) {
  const [r] = await db(conn).execute(
    `INSERT INTO obj_questions
       (uid, question, passage, passage_id, is_true_false, position,
        option_a, option_b, option_c, option_d, correct_option,
        subject_kind, subject_id, class_id)
     VALUES (?,?,NULL,?,?,?,?,?,?,?,?,?,?,?)`,
    [q.uid, q.text, q.passageId || null, q.isTrueFalse ? 1 : 0, q.position || 0,
     q.options.A, q.options.B, q.options.C || null, q.options.D || null,
     q.correctOption, q.subjectKind, q.subjectId, q.classId]);
  return r.insertId;
}

async function listObjQuestions(cfgId) {
  const [rows] = await pool.query(
    `SELECT q.uid, q.question, q.passage_id, q.is_true_false, q.position,
            q.option_a, q.option_b, q.option_c, q.option_d, q.correct_option,
            p.uid AS passage_uid, p.title AS passage_title, p.body AS passage_body,
            p.is_compulsory AS passage_compulsory, p.position AS passage_position
       FROM obj_questions q
       JOIN exam_obj_questions l ON l.question_id = q.id
       LEFT JOIN obj_passages p ON p.id = q.passage_id
      WHERE l.exam_config_id = ?
      ORDER BY p.position IS NULL, p.position, p.id, q.position, q.id`, [cfgId]);
  return rows;
}

async function objQuestionPassageMap(cfgId, conn) {
  const [rows] = await db(conn).query(
    `SELECT q.id, q.passage_id FROM obj_questions q
       JOIN exam_obj_questions l ON l.question_id = q.id
      WHERE l.exam_config_id = ?`, [cfgId]);
  return Object.fromEntries(rows.map(r => [r.id, r.passage_id]));
}
const setPassageMode   = (cfgId, on, conn) => db(conn).execute(`UPDATE exam_config_obj SET passage = ? WHERE exam_config_id = ?`, [on ? 1 : 0, cfgId]);
const setTrueFalseMode = (cfgId, on, conn) => db(conn).execute(`UPDATE exam_config_obj SET true_or_false = ? WHERE exam_config_id = ?`, [on ? 1 : 0, cfgId]);

module.exports = {
  listScheduleForClass, TYPES, selectConfig, findConfigByUid, findConfigById, listConfigs, listConfigsForClass, insertConfig, setOpen,
  removeConfig, findClassByUid, findSubjectIdByUid, lockClass, findPairedExamMark, listObjQuestions, listTheoryQuestions, questionIdsOf,
  insertObjQuestion, insertTheoryQuestion, linkObjQuestion, linkTheoryQuestion, findQuestionInExam,
  removeQuestion, removeQuestions,insertPassage, listPassages, findPassageByUid, updatePassage, passageHasQuestions, removePassage, objQuestionPassageMap, setPassageMode,setTrueFalseMode
};
