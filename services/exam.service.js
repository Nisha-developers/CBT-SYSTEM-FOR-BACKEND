const examModel = require('../models/exam.model');
const schoolModel = require('../models/school.model');
const termService = require('./term.service');
const scheduleService = require('./schedule.service');
const activityService = require('./activity.service');
const TYPES = require('../constants/examTypes');
const { newUid } = require('../utils/uid');
const { badRequest, notFound, conflict, unprocessable, forbidden } = require('../utils/errors');
const { withTransaction } = require('../utils/transaction');
const { fmtDate, hhmm, schoolInstant } = require('../utils/datetime');
const V = require('../validations/exam.validation');

// ---------- public exam id: "obj-<uid>" / "theory-<uid>" ----------
const publicId = (type, uid) => `${TYPES[type].slug}-${uid}`;

function parseExamId(raw) {
  const m = /^(obj|theory)-(.+)$/i.exec(String(raw));
  if (!m) throw notFound('Exam not found');
  return { t: TYPES[m[1].toUpperCase()], uid: m[2].toLowerCase() };
}

// ---------- status ----------
const examStart = (row) => schoolInstant(row.date_of_exam, row.time_of_exam);
// Late arrivals may still begin until the scheduled window has ended.
const examWindowEnd = (row) => new Date(examStart(row).getTime() + row.duration * 60000);
const requiredQuestions = (row) => (row.exam_type === 'OBJ' ? row.question_display : 1);

function computeStatus(row, now = new Date()) {
  if (row.uploaded < requiredQuestions(row)) return 'Draft';
  if (row.open_exam) return 'Active';
  if (now < examStart(row)) return 'Scheduled';
  if (now <= examWindowEnd(row)) return 'Active';
  return 'Completed';
}

function shape(row) {
  return {
    id: publicId(row.exam_type, row.uid),
    type: row.exam_type,
    title: row.title,
    subject: row.subject_name,
    subjectId: row.subject_uid,
    subjectKind: row.subject_kind,
    class: row.class_name,
    classId: row.class_uid,
    status: computeStatus(row),
    ...(row.exam_type === 'OBJ' ? {
      totalQuestions: row.total_question_set,
      questionsToDisplay: row.question_display,
    } : {}),
    uploadedQuestions: row.uploaded,
    percentageMark: row.percentage_marks,
    durationMinutes: row.duration,
    duration: `${row.duration} mins`,
    date: fmtDate(row.date_of_exam),
    dateISO: row.date_of_exam,
    time: hhmm(row.time_of_exam),
    createdAt: fmtDate(new Date(row.created_at).toISOString().slice(0, 10)),
    passage: !!row.passage,
    trueOrFalse: !!row.true_or_false,
    openExam: !!row.open_exam,
    instructions: row.instructions || '',
    session: row.session_name,
    term: row.term_name,
    hasAttempts: row.attempts > 0,
    startsAt: examStart(row).toISOString(),
    endsAt: examWindowEnd(row).toISOString(),
  };
}
// services/exam.service.js
async function uploadImage(rawId, file) {
  if (!file?.path) throw badRequest('No image uploaded.');

  // Confirm the exam exists and the actor is allowed to touch it
  await loadRow(rawId);

  return {
    url: file.path,          // Cloudinary secure_url
    publicId: file.filename, // cloudinary public_id, useful if you later want deletion
  };
}

async function loadRow(rawId, conn) {
  const { t, uid } = parseExamId(rawId);
  const row = await examModel.findConfigByUid(t, uid, conn);
  if (!row) throw notFound('Exam not found');
  return { t, row };
}

// ---------- list / get / create ----------
async function list({ type, term }) {
  const types = type ? [TYPES[type]] : [TYPES.OBJ, TYPES.THEORY];
  const termId = term === 'current' ? (await termService.getCurrentTerm()).id : null;
  const rows = (await Promise.all(types.map((t) => examModel.listConfigs(t, termId)))).flat();
  return rows.map(shape);
}

async function listQuestions(rawId) {
  const { t, row } = await loadRow(rawId);
  if (t.type === 'OBJ') {
    return (await examModel.listObjQuestions(row.exam_config_id)).map((q) => ({
      id: q.uid, text: q.question,
      passageUid: q.passage_uid || null,
      isTrueFalse: !!q.is_true_false,
      position: q.position,
      options: { A: q.option_a, B: q.option_b, C: q.option_c, D: q.option_d },
      correctOption: q.correct_option,
    }));
  }
  return (await examModel.listTheoryQuestions(row.exam_config_id)).map((q) => ({ id: q.uid, text: q.question }));
}

async function getForAdmin(rawId, actor) {
  const { t, row } = await loadRow(rawId);
  const base = { ...shape(row), questions: await listQuestions(rawId) };
  if (t.type === 'OBJ') base.passages = await examModel.listPassages(row.exam_config_id);
  return base;
}

async function create(input, actor) {
  const t = TYPES[input.type];
  const schoolClass = await examModel.findClassByUid(input.classId);
  if (!schoolClass) throw badRequest('That class does not exist.');
  const subjectId = await examModel.findSubjectIdByUid(input.subjectKind, input.subjectId);
  if (!subjectId) throw badRequest('That subject does not exist.');
  if (actor?.role !== 'super_admin' && input?.openExam === true)throw forbidden('This action is restricted.');
  if (!(await schoolModel.isSubjectOffered(input.subjectKind, subjectId, schoolClass.class_id))) {
    throw badRequest(`That subject is not offered in ${schoolClass.class_name}.`);
  }

  // two exams must never overlap for the same students
  await scheduleService.assertNoClashForNewExam({
    classId: schoolClass.class_id, subjectKind: input.subjectKind, subjectId,
    date: input.date, time: input.time, durationMinutes: input.durationMinutes,
  });

  const term = await termService.getCurrentTerm();
  const uid = newUid();

  try {
    await withTransaction(async (conn) => {
      await examModel.lockClass(schoolClass.class_id, conn);
      const pairedMark = await examModel.findPairedExamMark(input.type, {
        subjectKind: input.subjectKind,
        subjectId,
        classId: schoolClass.class_id,
        termId: term.id,
      }, conn);
      const configuredMark = input.percentageMark;
      if (pairedMark !== null
        && Math.round(Number(pairedMark) * 100) + Math.round(configuredMark * 100) !== 10000) {
        throw conflict('The objective and theory marks for this subject and class must add up to 100%.');
      }
      await examModel.insertConfig(t, {
        uid, ...input, instructions: input.instructions || null,
        subjectId, classId: schoolClass.class_id, termId: term.id, createdBy: actor.id,
      }, conn);
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw conflict(`A ${input.type === 'OBJ' ? 'objective' : 'theory'} exam for this subject and class already exists this term.`);
    throw err;
  }

  const row = await examModel.findConfigByUid(t, uid);
  await activityService.log({
    adminId: actor.id, type: 'exam',
    activity: `Created ${input.type === 'OBJ' ? 'an objective' : 'a theory'} exam "${input.title}"`,
    description: `${row.subject_name} · ${schoolClass.class_name}`,
  });
  return shape(row);
}

async function setOpen(rawId, open, actor) {
  const { t, row } = await loadRow(rawId);
  await examModel.setOpen(t, row.exam_config_id, open);
  await activityService.log({
    adminId: actor.id, type: 'exam', activity: `${open ? 'Opened' : 'Closed'} exam "${row.title}"`,
    description: `${row.subject_name} · ${row.class_name}`,
  });
  return shape((await loadRow(rawId)).row);
}

async function remove(rawId, actor) {
  const { t, row } = await loadRow(rawId);
  if (row.attempts > 0) throw conflict('Students have already started this exam, so it cannot be deleted.');
  await withTransaction(async (conn) => {
    // question-bank rows belong to the exam they were created for
    const questionIds = await examModel.questionIdsOf(t, row.exam_config_id, conn);
    await examModel.removeConfig(t, row.exam_config_id, conn);
    await examModel.removeQuestions(t, questionIds, conn);
  });
  await activityService.log({ adminId: actor.id, type: 'exam', activity: `Deleted exam "${row.title}"` });
}

// ---------- questions ----------

// Validate one raw question for this exam, rejecting nonsense before anything is stored.
function checkQuestion(raw, t, row) {
  const isTF = raw.isTrueFalse ?? !!row.true_or_false;
  const parsed = t.type === 'THEORY'
    ? V.theoryQuestion.safeParse({ text: raw.text ?? raw.question })
    : V.objQuestion.safeParse({
        text: raw.text ?? raw.question,
        isTrueFalse: isTF,
        options: raw.options || {},
        correctOption: raw.correctOption ?? raw.correct ?? '',
      });
  if (!parsed.success) throw unprocessable(parsed.error.issues[0].message);
  const q = parsed.data;
  if (t.type === 'OBJ') {
    const needed = q.isTrueFalse ? ['A', 'B'] : ['A', 'B', 'C', 'D'];
    for (const k of needed) if (!q.options[k]) throw unprocessable(`Option ${k} is required`);
    if (!needed.includes(q.correctOption)) throw unprocessable(`Correct option must be one of ${needed.join(', ')}`);
  }
  return q;
}

async function addQuestions(rawId, list, actor) {
  const { t, row } = await loadRow(rawId);
  if (row.attempts > 0) throw conflict('Students have already started this exam, so its questions are locked.');
  if (!list.length) throw unprocessable('No questions supplied');
  const room = t.type === 'OBJ' ? row.total_question_set - row.uploaded : Infinity;
  if (list.length > room) {
    throw conflict(room > 0
      ? `This exam only has room for ${room} more question${room === 1 ? '' : 's'} (total set: ${row.total_question_set}).`
      : `All ${row.total_question_set} questions have already been added.`);
  }
  const questions = list.map((raw) => checkQuestion(raw, t, row));

  await withTransaction(async (conn) => {
    const common = { subjectKind: row.subject_kind, subjectId: row.subject_id, classId: row.class_id };
    const passageIdByUid = {};
    for (const raw of list) {
      if (!raw.passageUid) continue;
      if (passageIdByUid[raw.passageUid] === undefined) {
        const p = await examModel.findPassageByUid(row.exam_config_id, raw.passageUid, conn);
        if (!p) throw unprocessable(`Passage ${raw.passageUid} not found in this exam.`);
        passageIdByUid[raw.passageUid] = p.id;
      }
    }
    let pos = row.uploaded;
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const passageId = list[i].passageUid ? passageIdByUid[list[i].passageUid] : null;
      if (t.type === 'OBJ') {
        const id = await examModel.insertObjQuestion({ uid: newUid(), ...q, passageId, position: pos++, ...common }, conn);
        await examModel.linkObjQuestion(row.exam_config_id, id, conn);
      } else {
        const id = await examModel.insertTheoryQuestion({ uid: newUid(), text: q.text, ...common }, conn);
        await examModel.linkTheoryQuestion(row.exam_config_id, id, conn);
      }
    }
    await activityService.log({
      adminId: actor.id, type: 'exam',
      activity: `Added ${questions.length} question${questions.length === 1 ? '' : 's'} to "${row.title}"`,
      description: `${row.subject_name} · ${row.class_name}`, conn,
    });
  });
  return { questions: await listQuestions(rawId), ...(t.type === 'OBJ' ? { total: row.total_question_set } : {}) };
}

async function removeQuestion(rawId, questionUid) {
  const { t, row } = await loadRow(rawId);
  if (row.attempts > 0) throw conflict('Students have already started this exam, so its questions are locked.');
  const questionId = await examModel.findQuestionInExam(t, row.exam_config_id, questionUid);
  if (!questionId) throw notFound('Question not found in this exam');
  await examModel.removeQuestion(t, questionId);
}
async function createPassage(rawId, input, actor) {
  const { t, row } = await loadRow(rawId);
  if (t.type !== 'OBJ') throw badRequest('Passages only apply to objective exams.');
  if (!row.passage) throw badRequest('Turn on passage mode in the exam config first.');
  if (row.attempts > 0) throw conflict('Questions are locked once students start.');
  const uid = newUid();
  const id = await examModel.insertPassage({
    uid, examConfigId: row.exam_config_id,
    title: input.title, body: input.body,
    isCompulsory: input.isCompulsory !== false,
    position: input.position ?? 0,
  });
  return { passage: (await examModel.listPassages(row.exam_config_id)).find(p => p.id === id) };
}

async function updatePassage(rawId, passageUid, input, actor) {
  const { t, row } = await loadRow(rawId);
  if (t.type !== 'OBJ') throw badRequest('Passages only apply to objective exams.');
  if (row.attempts > 0) throw conflict('Questions are locked once students start.');
  const p = await examModel.findPassageByUid(row.exam_config_id, passageUid);
  if (!p) throw notFound('Passage not found');
  await examModel.updatePassage(p.id, input);
  return { passage: (await examModel.listPassages(row.exam_config_id)).find(x => x.id === p.id) };
}

async function removePassage(rawId, passageUid, actor) {
  const { t, row } = await loadRow(rawId);
  if (t.type !== 'OBJ') throw badRequest('Passages only apply to objective exams.');
  if (row.attempts > 0) throw conflict('Questions are locked once students start.');
  const p = await examModel.findPassageByUid(row.exam_config_id, passageUid);
  if (!p) throw notFound('Passage not found');
  if (await examModel.passageHasQuestions(p.id)) throw conflict('Remove the questions under this passage first.');
  await examModel.removePassage(p.id);
}

async function setOptions(rawId, { passage, trueOrFalse }, actor) {
  const { t, row } = await loadRow(rawId);
  if (t.type !== 'OBJ') throw badRequest('Options only apply to objective exams.');
  if (row.attempts > 0) throw conflict('Modes cannot be changed once students have started.');
  await withTransaction(async (conn) => {
    if (typeof passage === 'boolean')     await examModel.setPassageMode(row.exam_config_id, passage, conn);
    if (typeof trueOrFalse === 'boolean') await examModel.setTrueFalseMode(row.exam_config_id, trueOrFalse, conn);
  });
  return shape((await loadRow(rawId)).row);
}

module.exports = {
  publicId, parseExamId, loadRow, shape, computeStatus, examStart, examWindowEnd, list, getForAdmin, create,
  setOpen, remove, listQuestions, addQuestions, removeQuestion,uploadImage, createPassage, setOptions, updatePassage, removePassage
};
