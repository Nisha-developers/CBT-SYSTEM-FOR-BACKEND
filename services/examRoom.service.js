const studentModel = require('../models/student.model');
const examService = require('./exam.service');
const attemptService = require('./attempt.service');
const attemptModel = require('../models/attempt.model');
const refreshTokenModel = require('../models/refreshToken.model');
const examModeService = require('./examMode.service');
const heartbeatService = require('./attemptHeartbeat.service');

const { signAccessToken } = require('../utils/jwt');
const { badRequest, conflict, forbidden } = require('../utils/errors');
const { ANSWER_GRACE_MS } = require('../constants');

const EXAM_SESSION_TTL = '30m';

async function findRoomStudent(rawStudentId) {
  const studentId = String(rawStudentId || '').trim();
  const student = await studentModel.findForLogin(studentId);
  if (!student && (await studentModel.hasOldStudentId(studentId))) {
    throw badRequest('This Student ID has changed because a new session has started. Ask your school for your new Student ID.');
  }
  if (!student) throw badRequest('That Student ID is invalid or is not eligible for this exam.');
  if (student.status === 'graduated') throw badRequest('Graduated students cannot sit examinations.');
  if (student.status !== 'active') throw badRequest('This student is not currently eligible for examinations.');
  return student;
}

async function availableForStudent(studentId) {
  const student = await findRoomStudent(studentId);
  const exams = await attemptService.available({ id: student.id });
  return {
    student: {
      studentId: student.student_id,
      name: `${student.first_name} ${student.last_name}`,
    },
    exams: exams.filter((exam) => exam.status === 'Active'),
  };
}

async function open(rawExamId, operator, studentId) {
  const { t, row } = await examService.loadRow(rawExamId);
  if (examService.computeStatus(row) !== 'Active') {
    throw conflict('This exam is not currently open.');
  }

  const student = await findRoomStudent(studentId);
  const eligibleExams = await attemptService.available({ id: student.id });
  const eligibleExam = eligibleExams.find((exam) => exam.id === rawExamId);
  if (!eligibleExam) throw forbidden('This exam is not available to this student.');
  if (eligibleExam.status !== 'Active') throw conflict('This exam is not currently open for this student.');

  const exam = examService.shape(row);
  const examAccessToken = signAccessToken({
    sub: operator.uid,
    type: 'exam_session',
    role: 'exam_operator',
    fid: operator.familyId,
    examId: exam.id,
    studentUid: student.uid,
    expiresIn: EXAM_SESSION_TTL,
  });
  return {
    exam,
    examAccessToken,
    examMode: { active: true, phase: 'in_exam', examId: exam.id },
  };
}

async function session(examId) {
  const { row } = await examService.loadRow(examId);
  if (examService.computeStatus(row) !== 'Active') {
    throw conflict('This exam is no longer open.');
  }
  return { exam: examService.shape(row) };
}
async function startStudent({ examId }, examSession) {
  const student = await studentModel.findByUid(examSession.studentUid);
  if (!student) throw badRequest('That student is no longer available for this exam.');
  if (student.status !== 'active') throw badRequest('This student is not currently eligible for examinations.');

  // The signed exam-session token binds the student after their ID is verified.
  const result = await attemptService.start(
    examId,
    { studentId: student.student_id },
    { id: student.id },
    { examSessionFamilyId: examSession.fid }
  );

  const expiresIn = Math.max(
    1,
    Math.ceil((new Date(result.attempt.endsAt).getTime() + ANSWER_GRACE_MS - Date.now()) / 1000),
  );
  const candidateAccessToken = signAccessToken({
    sub: student.uid,
    type: 'exam_candidate',
    role: 'student',
    fid: examSession.fid,
    examId,
    attemptId: result.attempt.id,
    expiresIn: `${expiresIn}s`,
  });
  return { ...result, candidateAccessToken };
}

async function restoreStudent(user) {
  const student = await studentModel.findById(user.id);

  if (!student) {
    throw badRequest('Your student account could not be found.');
  }

  if (!user.familyId) {
    throw conflict('Your student login session is invalid. Please log in again.');
  }

  // Confirm that the student's normal login session is active.
  if (!(await refreshTokenModel.isFamilyActive(user.familyId))) {
    throw conflict('Your student login session is no longer active.');
  }

  const mode = await examModeService.getState(student.id);

  if (!mode.active) {
    throw conflict('You do not have an unfinished examination to restore.');
  }

  let attempt = await attemptModel.findInProgressForStudent(student.id);

  if (!attempt) {
    throw conflict('Your examination attempt could not be found.');
  }

  // Verify the administrator's exam session.
  if (
    !attempt.exam_session_family_id ||
    !(await refreshTokenModel.isFamilyActive(attempt.exam_session_family_id))
  ) {
    throw conflict(
      'The examination session is no longer valid. Please contact the examination administrator.'
    );
  }

  // Bind older attempts to the student's login family only if not already bound.
  if (!attempt.student_session_family_id) {
    await attemptModel.setStudentSessionFamilyIfMissing(
      attempt.id,
      user.familyId
    );

    attempt = await attemptModel.findInProgressForStudent(student.id);
  }

  // Never silently transfer an attempt to another login family.
  if (
    !attempt ||
    attempt.student_session_family_id !== user.familyId
  ) {
    throw conflict(
      'This examination belongs to another student login session.'
    );
  }

  const result = await attemptService.start(
    mode.examId,
    { studentId: student.student_id },
    { id: student.id },
    {
      examSessionFamilyId: attempt.exam_session_family_id,
      studentSessionFamilyId: user.familyId,
    }
  );

  const expiresIn = Math.max(
    1,
    Math.ceil(
      (new Date(result.attempt.endsAt).getTime() + ANSWER_GRACE_MS - Date.now()) / 1000
    )
  );

  const candidateAccessToken = signAccessToken({
    sub: student.uid,
    type: 'exam_candidate',
    role: 'student',
    fid: attempt.exam_session_family_id,
    studentFid: user.familyId,
    examId: mode.examId,
    attemptId: result.attempt.id,
    expiresIn: `${expiresIn}s`,
  });

  return { ...result, candidateAccessToken };
}
// After a pause (network drop > 45s) the deadline moves, so issue a token that matches it.
async function resumeCandidate(attemptUid, user, candidate) {
  const out = await heartbeatService.resumeAttempt(attemptUid, user);
  if (!out.resumed) return out;

  const expiresIn = Math.max(
    1,
    Math.ceil((new Date(out.endsAt).getTime() + ANSWER_GRACE_MS - Date.now()) / 1000),
  );
  const candidateAccessToken = signAccessToken({
    sub: candidate.sub,
    type: 'exam_candidate',
    role: 'student',
    fid: candidate.fid,
    examId: candidate.examId,
    attemptId: candidate.attemptId,
    expiresIn: `${expiresIn}s`,
  });
  return { resumed: true, remainingSeconds: out.remainingSeconds, candidateAccessToken };
}
module.exports = { availableForStudent, open, session, startStudent, restoreStudent, resumeCandidate };
