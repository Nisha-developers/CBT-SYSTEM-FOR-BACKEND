const attemptModel = require('../models/attempt.model');
const examModel = require('../models/exam.model');
const schoolModel = require('../models/school.model');
const studentModel = require('../models/student.model');
const examService = require('./exam.service');
const termService = require('./term.service');
const activityService = require('./activity.service');
const examModeService = require('./examMode.service');
const { finalise, timeIsUp } = require('./attemptClose.service');
const TYPES = require('../constants/examTypes');
const { newUid } = require('../utils/uid');
const { forbidden, notFound, conflict, badRequest, unprocessable } = require('../utils/errors');
const { withTransaction } = require('../utils/transaction');
const { fmtDate, hhmm } = require('../utils/datetime');

const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

async function selectQuestions(examConfigId, displayCount, conn) {
  const passages = await examModel.listPassages(examConfigId, conn);
  const allIds = await examModel.questionIdsOf(TYPES.OBJ, examConfigId, conn);
  const qMap = await examModel.objQuestionPassageMap(examConfigId, conn);

  // Group question IDs by passage; collect standalone.
  const byPassage = new Map();
  const standalone = [];
  for (const id of allIds) {
    const p = qMap[id] ?? null;
    if (p == null) standalone.push(id);
    else {
      if (!byPassage.has(p)) byPassage.set(p, []);
      byPassage.get(p).push(id);
    }
  }

  // Compulsory passages: always included in full (they consume N slots each,
  // where N = number of questions in the passage).
  const compulsoryIds = [];
  const optionalUnits = [];
  for (const p of passages) {
    const ids = byPassage.get(p.id) || [];
    if (!ids.length) continue;
    if (p.is_compulsory) compulsoryIds.push(...ids);
    else optionalUnits.push({ kind: 'passage', ids });
  }

  // Standalone questions are individual units.
  const standaloneUnits = standalone.map((id) => ({ kind: 'standalone', ids: [id] }));

  // Start with compulsory passages.
  const picked = [...compulsoryIds];
  let usedSlots = picked.length;                 // each question = 1 slot

  // Shuffle optional passages + standalone questions.
  const pool = shuffle([...optionalUnits, ...standaloneUnits]);

  for (const unit of pool) {
    if (usedSlots >= displayCount) break;
    // Passages must fit entirely; standalones are single.
    if (usedSlots + unit.ids.length > displayCount) continue;
    picked.push(...unit.ids);
    usedSlots += unit.ids.length;
  }

  return picked;
}

const remainingSeconds = (attempt) => {
  if (attempt.timer_state === 'paused') {
    return Math.max(0, Number(attempt.remaining_seconds ?? 0));
  }

  return Math.max(
    0,
    Math.floor(
      (new Date(attempt.ends_at).getTime() - Date.now()) / 1000
    )
  );
};

async function loadStudent(id) {
  const s = await studentModel.findById(id);
  if (!s) throw notFound('Your account no longer exists.');
  return s;
}

// ---------- the student's exam list (their class, current term) ----------
async function available(user) {
  const student = await loadStudent(user.id);
  const term = await termService.getCurrentTerm();
  const optional = new Set(await studentModel.enrolledOptionalUids(user.id));

  const out = [];
  for (const t of [TYPES.OBJ, TYPES.THEORY]) {
    const [rows, attempts] = await Promise.all([
      examModel.listConfigsForClass(t, student.class_id, student.class_arm_id, term.id),
      attemptModel.statusesFor(user.id, t.type),
    ]);
    const attemptOf = Object.fromEntries(attempts.map((a) => [a.exam_config_id, a.status]));
    for (const row of rows) {
      if (row.subject_kind === 'optional' && !optional.has(row.subject_uid)) continue;
      const exam = examService.shape(row);
      if (exam.status === 'Draft') continue;                       // not ready — hidden from students
      out.push({
        id: exam.id, title: exam.title, type: exam.type, typeLabel: exam.type === 'OBJ' ? 'Objectives' : 'Theory',
        subject: exam.subject, class: exam.class, status: exam.status,
        duration: exam.duration, instructions: exam.instructions, percentageMark: exam.percentageMark,
        durationMinutes: exam.durationMinutes,
        ...(exam.type === 'OBJ' ? { totalQuestions: exam.questionsToDisplay } : {}),
        date: exam.date, time: exam.time, startsAt: exam.startsAt, attemptStatus: attemptOf[row.exam_config_id] || 'none',
      });
    }
  }
  return out;
}

// ---------- closing an attempt (marking lives in attemptClose.service) ----------
async function autoSubmit(attempt, row) {
  await withTransaction((conn) => finalise(conn, attempt, row));
  throw conflict('Your time for this exam has ended and it was submitted automatically.');
}

async function submit(attemptUid, user) {
  return withTransaction(async (conn) => {
    const attempt = await attemptModel.findByUidForStudent(attemptUid, user.id, conn, { lock: true });
    if (!attempt) throw notFound('Attempt not found');
    if (attempt.status === 'submitted') return { submitted: true, alreadySubmitted: true };

    const row = await examModel.findConfigById(TYPES[attempt.exam_type], attempt.exam_config_id, conn);
    await finalise(conn, attempt, row);

    const student = await loadStudent(user.id);
    await activityService.log({
      type: 'result', activity: `${student.first_name} ${student.last_name} submitted "${row.title}"`,
      description: `${row.subject_name} · ${row.class_name}`, conn,
    });
    return { submitted: true };
  }).then(async (out) => ({ ...out, examMode: await examModeService.getState(user.id) }));
}

// ---------- start / resume ----------
async function attemptPayload(attempt, student) {
  const payload = {
    id: attempt.uid,
    studentId: student.student_id,
    studentName: `${student.first_name} ${student.last_name}`,
    startedAt: attempt.started_at,
    endsAt: attempt.ends_at,
    remainingSeconds: remainingSeconds(attempt),
  };
  if (attempt.exam_type === 'OBJ') {
    const [answers, uids] = await Promise.all([attemptModel.answersOf(attempt.id), attemptModel.questionUidMap(attempt.id, attempt.exam_type)]);
    const uidOf = Object.fromEntries(uids.map((r) => [r.question_id, r.uid]));
    payload.answers = Object.fromEntries(answers.map((a) => [uidOf[a.question_id], a.answer]));
  }
  return payload;
}

async function start(
  rawExamId,
  { studentId },
  user,
  { examSessionFamilyId } = {}
) {
  const student = await loadStudent(user.id);
  if (studentId.toLowerCase() !== student.student_id.toLowerCase()) throw badRequest('That Student ID does not match your account.');

  const { t, row } = await examService.loadRow(rawExamId);
  if (row.class_id !== student.class_id) throw forbidden('This exam is not for your class.');
  if (!(await schoolModel.isSubjectOfferedToArm(row.subject_kind, row.subject_id, student.class_arm_id))) {
    throw forbidden('This subject is not offered in your class arm.');
  }
  if (row.subject_kind === 'optional' && !(await studentModel.enrolledOptionalUids(student.id)).includes(row.subject_uid)) {
    throw forbidden('You are not registered for this subject.');
  }
  // One exam at a time: a student still in exam mode for another exam can't start this one.
  const mode = await examModeService.getState(student.id);
  if (mode.active && mode.examId.toLowerCase() !== rawExamId.toLowerCase()) {
    throw conflict(`You are still in exam mode for "${mode.examTitle}". Finish it first.`);
  }

  let attempt = await attemptModel.find(student.id, t.type, row.exam_config_id);
  
  if (attempt?.status === 'submitted') throw conflict('You have already submitted this exam.');

  if (!attempt) {
    const status = examService.computeStatus(row);
    if (status === 'Draft') throw conflict('This exam is not ready yet.');
    if (status === 'Scheduled') throw conflict(`This exam has not started yet. It opens ${fmtDate(row.date_of_exam)} at ${hhmm(row.time_of_exam)}.`);
    if (status === 'Completed') throw conflict('This exam has ended.');

    try {
      await withTransaction(async (conn) => {
        const now = new Date();
        const attemptId = await attemptModel.insert({
          uid: newUid(), studentId: student.id,examSessionFamilyId, type: t.type, cfgId: row.exam_config_id,
          startedAt: now, endsAt: new Date(now.getTime() + row.duration * 60000),
        }, conn);
        let ids = await examModel.questionIdsOf(t, row.exam_config_id, conn);
if (t.type === 'OBJ') ids = await selectQuestions(row.exam_config_id, row.question_display, conn);// each student gets a random subset
        await attemptModel.insertQuestions(attemptId, ids, conn);
        await activityService.log({
          type: 'exam', activity: `${student.first_name} ${student.last_name} started "${row.title}"`,
          description: `${row.subject_name} · ${row.class_name}`, conn,
        });
      });
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;      // double click → fall through and resume
    }
       attempt = await attemptModel.find(student.id, t.type, row.exam_config_id);
  }
  // Resuming on another computer: the operator session that is now running this
  // exam takes the attempt over. The old computer's token stops working.
  if (examSessionFamilyId && attempt.exam_session_family_id !== examSessionFamilyId) {
    await attemptModel.setExamSessionFamily(attempt.id, examSessionFamilyId);
    await attemptModel.updateHeartbeat(attempt.id);   // keep the 45s sweep from pausing it mid-handover
    attempt = await attemptModel.find(student.id, t.type, row.exam_config_id);
  }
 
// Resume an existing paused attempt without creating a new one.
let expiredWhilePaused = false;

if (attempt.timer_state === 'paused') {

  await withTransaction(async (conn) => {
    // Lock the attempt so two requests cannot resume it simultaneously.
    const fresh = await attemptModel.findByIdForUpdate(attempt.id, conn);

    if (!fresh) throw notFound('Attempt not found');

    if (fresh.status === 'submitted') {
      throw conflict('You have already submitted this exam.');
    }

    if (fresh.timer_state === 'paused') {
      const seconds = Math.max(
        0,
        Number(fresh.remaining_seconds ?? 0)
      );

      if (seconds === 0) {
        await finalise(conn, fresh, row);
        expiredWhilePaused = true;
        return;
      }

      const newEndsAt = new Date(Date.now() + seconds * 1000);

      await attemptModel.resumeTimer(fresh.id, newEndsAt, conn);
    }

    // Retrieve the latest values, including the new ends_at.
    attempt = await attemptModel.findByUidForStudent(
      fresh.uid,
      student.id,
      conn
    );
  });

  if (expiredWhilePaused) {
    throw conflict('Your time for this exam has ended and it was submitted automatically.');
  }
}

  if (timeIsUp(attempt)) await autoSubmit(attempt, row);
  return { attempt: await attemptPayload(attempt, student), examMode: await examModeService.getState(student.id) };
}

// ---------- the paper (never contains correct answers) ----------
async function paper(rawExamId, user) {
  const student = await loadStudent(user.id);
  const { t, row } = await examService.loadRow(rawExamId);
  if (row.class_id !== student.class_id) throw forbidden('This exam is not for your class.');
  if (!(await schoolModel.isSubjectOfferedToArm(row.subject_kind, row.subject_id, student.class_arm_id))) {
    throw forbidden('This subject is not offered in your class arm.');
  }

  const attempt = await attemptModel.find(student.id, t.type, row.exam_config_id);
  if (!attempt) throw forbidden('Please start the exam from the instructions page first.');
  if (attempt.status === 'submitted') throw conflict('You have already submitted this exam.');
  if (timeIsUp(attempt)) await autoSubmit(attempt, row);

  let questions;
  if (t.type === 'OBJ') {
    const rows = await attemptModel.objPaper(attempt.id);
    const byPassage = new Map();
    const standalone = [];
    for (const q of rows) {
      if (q.passage_id) {
        if (!byPassage.has(q.passage_id)) {
          byPassage.set(q.passage_id, {
            uid: q.passage_uid, title: q.passage_title || null, body: q.passage_body || '',
            isCompulsory: !!q.passage_compulsory, position: q.passage_position ?? 0, questions: [],
          });
        }
        byPassage.get(q.passage_id).questions.push(q);
      } else {
        standalone.push(q);
      }
    }
    const passages = [...byPassage.values()].sort((a, b) => a.position - b.position);
    const flat = [];
    for (const p of passages) {
      for (const q of p.questions) {
        flat.push({
          id: q.uid, text: q.question,
          passageUid: p.uid, passageTitle: p.title, passageBody: p.body,
          isTrueFalse: !!q.is_true_false,
          options: q.is_true_false
            ? { A: q.option_a || 'True', B: q.option_b || 'False' }
            : { A: q.option_a, ...(q.option_b && { B: q.option_b }), ...(q.option_c && { C: q.option_c }), ...(q.option_d && { D: q.option_d }) },
        });
      }
    }
    for (const q of standalone) {
      flat.push({
        id: q.uid, text: q.question, passageUid: null,
        isTrueFalse: !!q.is_true_false,
        options: q.is_true_false
          ? { A: q.option_a || 'True', B: q.option_b || 'False' }
          : { A: q.option_a, ...(q.option_b && { B: q.option_b }), ...(q.option_c && { C: q.option_c }), ...(q.option_d && { D: q.option_d }) },
      });
    }
    questions = flat;
  } else {
    questions = (await attemptModel.theoryPaper(attempt.id, row.exam_config_id)).map((q) => ({ id: q.uid, text: q.question }));
  }

  return {
    exam: {
      id: examService.publicId(t.type, row.uid), title: row.title, type: t.type, subject: row.subject_name,
      class: row.class_name, arm: row.arm_name, durationMinutes: row.duration, instructions: row.instructions || '',
      trueOrFalse: !!row.true_or_false, allowFileUpload: false, questions,
    },
    attempt: await attemptPayload(attempt, student),
  };
}
// ---------- save an answer (every click / pause in typing) ----------
async function saveAnswer(attemptUid, { questionId, answer }, user) {
  const attempt = await attemptModel.findByUidForStudent(attemptUid, user.id);
  if (!attempt) throw notFound('Attempt not found');
  if (attempt.status === 'submitted') throw conflict('This exam has already been submitted.');
  if (attempt.exam_type === 'THEORY') throw unprocessable('Theory answers are written in the booklet, not entered in the system.');
  if (timeIsUp(attempt)) throw conflict('Time is up for this exam.');

  const qId = await attemptModel.findQuestionInAttempt('obj_questions', attempt.id, questionId);
  if (!qId) throw notFound('That question is not part of your exam.');

    const value = answer.trim().toUpperCase();
  if (value) {
    const qRow = await attemptModel.findQuestionMeta('obj_questions', qId);
    const allowed = qRow?.is_true_false ? ['A', 'B'] : ['A', 'B', 'C', 'D'];
    if (!allowed.includes(value)) throw unprocessable(`Answer must be ${allowed.join(', ')}`);
  }
  if (!value) await attemptModel.deleteAnswer(attempt.id, qId);
  else await attemptModel.upsertAnswer(attempt.id, qId, value);
  return { saved: true, remainingSeconds: remainingSeconds(attempt) };
}

module.exports = { available, start, paper, saveAnswer, submit,selectQuestions };
