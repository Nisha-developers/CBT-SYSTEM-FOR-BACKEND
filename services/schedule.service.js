const examModel = require('../models/exam.model');
const studentModel = require('../models/student.model');
const { schoolInstant, fmtDate, hhmm } = require('../utils/datetime');
const { conflict } = require('../utils/errors');

// ---------- time windows ----------
const MIN = 60000;
const windowOf = ({ date, time, duration }) => {
  const start = schoolInstant(date, time);
  return { start, end: new Date(start.getTime() + duration * MIN) };
};
// Back-to-back exams (one ends exactly when the next starts) do NOT clash.
const overlaps = (a, b) => a.start < b.end && b.start < a.end;

const dayShift = (iso, days) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const describe = (e) => {
  const endMinutes = Number(String(e.time_of_exam).slice(0, 2)) * 60 + Number(String(e.time_of_exam).slice(3, 5)) + e.duration;
  const end = `${String(Math.floor(endMinutes / 60) % 24).padStart(2, '0')}:${String(endMinutes % 60).padStart(2, '0')}`;
  return `"${e.title}" (${e.subject_name}, ${e.exam_type === 'OBJ' ? 'objective' : 'theory'}) on ${fmtDate(e.date_of_exam)}, ${hhmm(e.time_of_exam)}–${end}`;
};

// Could one student in a shared class arm be registered for both exams?
async function shareStudents(classId, a, b) {
  return (await studentModel.countStudentsTakingExamPair(classId, a, b)) > 0;
}

// ---------- 1. creating an exam ----------
async function assertNoClashForNewExam({ classId, subjectKind, subjectId, date, time, durationMinutes }) {
  const mine = windowOf({ date, time, duration: durationMinutes });
  const nearby = await examModel.listScheduleForClass(classId, { dateFrom: dayShift(date, -1), dateTo: dayShift(date, 1) });
  const candidate = { subject_kind: subjectKind, subject_id: subjectId };

  for (const other of nearby) {
    if (!overlaps(mine, windowOf({ date: other.date_of_exam, time: other.time_of_exam, duration: other.duration }))) continue;
    if (await shareStudents(classId, candidate, other)) {
      throw conflict(`This exam clashes with ${describe(other)}. Students in an arm offering both subjects would have to sit at the same time — choose a different date or time.`);
    }
  }
}

// ---------- 2. registering a student for optional subjects ----------
// Their own timetable (compulsory exams + the optional ones they chose) must have no overlap.
async function assertStudentTimetableClear({ classId, classArmId, termId, optionalSubjectIds, studentName }) {
  if (!optionalSubjectIds.length) return;
  const rows = await examModel.listScheduleForClass(classId, {
    dateFrom: '1970-01-01', dateTo: '2999-12-31', termId, classArmId,
  });
  const theirs = rows
    .filter((e) => e.subject_kind === 'compulsory' || optionalSubjectIds.includes(e.subject_id))
    .map((e) => ({ ...e, w: windowOf({ date: e.date_of_exam, time: e.time_of_exam, duration: e.duration }) }));

  for (let i = 0; i < theirs.length; i += 1) {
    for (let j = i + 1; j < theirs.length; j += 1) {
      if (overlaps(theirs[i].w, theirs[j].w)) {
        throw conflict(`${studentName} cannot take these subjects together: ${describe(theirs[i])} clashes with ${describe(theirs[j])}.`);
      }
    }
  }
}

module.exports = { windowOf, overlaps, assertNoClashForNewExam, assertStudentTimetableClear };