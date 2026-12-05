// End-to-end API test. Run against a FRESH database:  node test/e2e.js
const BASE = process.env.BASE || 'http://localhost:5000/api';
const crypto = require('crypto');
require('dotenv').config({ path: __dirname + '/../.env', quiet: true });
const jwt = require('jsonwebtoken');
const mysql = require('mysql2/promise');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗ FAIL:', m); } };
let examOperatorToken;
let examAdminToken;
async function call(method, path, { token, body, form, jar, headers: extra } = {}) {
  const headers = { ...(extra || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (jar && jar.rt) headers.Cookie = `cbt_rt=${jar.rt}`;
  let b;
  if (form) b = form; else if (body !== undefined) { headers['Content-Type'] = 'application/json'; b = JSON.stringify(body); }
  const r = await fetch(BASE + path, { method, headers, body: b });
  const setCookies = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (jar) {
    for (const c of setCookies) {
      const m = /^cbt_rt=([^;]*)/.exec(c);
      if (m) jar.rt = m[1] || null;      // empty value = cookie cleared
    }
  }
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, setCookies, ...j };
}
async function openExam(examId, studentId, token = examAdminToken) {
  return call('POST', '/exams/room/open', { token, body: { examId, studentId } });
}
async function startCandidate(examId, studentId, token = examAdminToken) {
  const opened = await openExam(examId, studentId, token);
  if (opened.s !== 200) return opened;
  return call('POST', `/exams/${examId}/start`, {
    token: opened.examAccessToken,
    body: {},
  });
}
(async () => {
  console.log('SETUP');
  let r = await call('GET', '/school/exists'); ok(r.exists === false, 'no school yet');
  const setup = {
    school: { name: 'Test High', phone: '08012345678', email: 'a@test.edu', motto: 'Learn', logo: 'data:image/png;base64,AAAA', description: 'd', headline: 'h', address: 'Abeokuta' },
    classes: ['SS1', 'SS2'], arms: ['A', 'B'],
    classArms: [['SS1','A'],['SS1','B'],['SS2','A'],['SS2','B']].map(([c,a]) => ({ class_name: c, arm_name: a, full_class_name: `${c} ${a}` })),
    subjects: [
      { subject_name: 'Mathematics', classArms: ['SS1 A', 'SS1 B', 'SS2 A', 'SS2 B'] },
      { subject_name: 'English', classArms: ['SS2 A'] },
      { subject_name: 'Literature', classArms: ['SS2 A'] },
    ],
    optionalSubjects: [{ subject_name: 'Music', classArms: ['SS2 A', 'SS2 B'] }],
  };
  r = await call('POST', '/school/setup', { body: setup }); ok(r.s === 201, 'school setup 201 ' + (r.message||''));
  r = await call('POST', '/school/setup', { body: setup }); ok(r.s === 409, 'second setup blocked');
  r = await call('GET', '/school/exists'); ok(r.exists && !r.hasAdmin, 'exists, no admin');

  console.log('AUTH');
  r = await call('POST', '/auth/admin/signup', { body: { fullName: 'Nisha Admin', email: 'N@Test.edu', username: 'nisha', password: 'password123' } });
  ok(r.s === 201 && r.user.role === 'super_admin', 'signup creates super admin'); const A = r.accessToken; examAdminToken = A;
  r = await call('POST', '/auth/admin/signup', { body: { fullName: 'X Y', email: 'x@test.edu', username: 'xyz', password: 'password123' } }); ok(r.s === 403, 'second signup blocked');
  r = await call('POST', '/auth/admin/login', { body: { emailOrUsername: 'nisha', password: 'wrong' } }); ok(r.s === 401, 'bad password 401');
  r = await call('POST', '/auth/admin/login', { body: { emailOrUsername: 'n@test.edu', password: 'password123' } }); ok(r.s === 200 && r.accessToken, 'login by email');
  r = await call('GET', '/students'); ok(r.s === 401, 'students needs auth');

  console.log('SCHOOL');
  r = await call('GET', '/school', { token: A }); ok(r.s === 200 && r.data.classes.length === 2, 'get school');
  const D = r.data; ok(/^[0-9a-f-]{36}$/.test(D.classes[0].id), 'ids are uids');
  ok(D.subjects.find((s) => s.name === 'Mathematics').classArmIds.length === 4, 'subject assignment is configured per class arm');
  const caId = (n) => D.classArms.find((c) => c.fullName === n).id;
  const clsId = (n) => D.classes.find((c) => c.name === n).id;
  const subj = (n) => D.subjects.find((s) => s.name === n).id;
  const opt = D.optionalSubjects[0].id;
  r = await call('PATCH', `/school/classes/${D.classes[0].id}`, { token: A, body: { name: 'SSS1' } }); ok(r.s === 200, 'rename class by uid');
  r = await call('GET', '/school', { token: A }); ok(r.data.classArms.some((c) => c.fullName === 'SSS1 A'), 'full class names resynced');
  r = await call('PATCH', `/school/classes/${D.classes[0].id}`, { token: A, body: { name: 'SS1' } });
  r = await call('PUT', '/school/academic-term', { token: A, body: { session: '2026/2027', term: 'First Term' } }); ok(r.s === 200, 'set current term');
  r = await call('PUT', '/school', { token: A, body: { classes: ['SS3'] } }); ok(r.s === 200, 'add class via PUT');
  r = await call('GET', '/school', { token: A }); const ss3 = r.data.classes.find((c) => c.name === 'SS3');
  r = await call('DELETE', `/school/classes/${ss3.id}`, { token: A }); ok(r.s === 200, 'delete unused class by uid');
  r = await call('DELETE', `/school/classes/${D.classes[1].id}`, { token: A }); ok(r.s === 409, 'cannot delete class in use');
  r = await call('DELETE', `/school/classes/12`, { token: A }); ok(r.s === 422, 'integer id rejected');

  console.log('STUDENTS');
  const mk = (n, id, ca, extra = {}) => call('POST', '/students', { token: A, body: { firstName: n, lastName: 'Okafor', studentId: id, classArmId: ca, gender: 'Female', ...extra } });
  r = await mk('Ada', 'S001', caId('SS2 A'), { optionalSubjectIds: [opt] }); ok(r.s === 201, 'create student'); const ada = r.student;
  r = await mk('Bayo', 'S002', caId('SS2 A')); ok(r.s === 201, 'create 2nd'); const bayo = r.student;
  r = await mk('Dup', 'S001', caId('SS2 A')); ok(r.s === 409, 'duplicate student id blocked');
  r = await mk('Chi', 'S003', caId('SS1 A')); ok(r.s === 201, 'student in other class');
  r = await mk('Bad', 'S004', caId('SS1 A'), { optionalSubjectIds: [opt] }); ok(r.s === 400, 'optional subject not offered in class rejected');
  r = await call('GET', `/students?classArmId=${caId('SS2 A')}`, { token: A }); ok(r.total === 2 && r.students[0].class === 'SS2', 'filter by class arm uid');
  r = await call('PUT', `/students/${bayo.id}`, { token: A, body: { firstName: 'Bayode' } }); ok(r.s === 200 && r.student.firstName === 'Bayode', 'edit student by uid');

  console.log('EXAMS');
  const cfg = { type: 'OBJ', title: 'Maths Obj', classId: clsId('SS2'), subjectId: subj('Mathematics'), totalQuestions: 3, questionsToDisplay: 3, percentageMark: 10, durationMinutes: 30, date: '2026-10-14', time: '08:00', openExam: true };
  r = await call('POST', '/exams', { token: A, body: cfg }); ok(r.s === 201 && r.exam.percentageMark === 10 && !('totalMarks' in r.exam), 'create OBJ exam without total marks'); const obj = r.exam;
  ok(obj.status === 'Draft', 'status Draft until questions uploaded');
  r = await call('POST', '/exams', { token: A, body: cfg }); ok(r.s === 409, 'duplicate exam blocked');
  r = await call('POST', '/exams', { token: A, body: { ...cfg, subjectId: subj('English'), classId: clsId('SS1') } }); ok(r.s === 400, 'subject not in class rejected');
  const fd = new FormData(); fd.append('file', new Blob([require('fs').readFileSync(__dirname + '/questions.docx')]), 'questions.docx');
  r = await call('POST', `/exams/${obj.id}/questions/import`, { token: A, form: fd }); ok(r.s === 200 && r.preview.length === 3 && r.preview[0].correctOption === 'B', 'docx import preview parsed 3 questions');
  const prev = r.preview;
  r = await call('GET', `/exams/${obj.id}/questions`, { token: A }); ok(r.questions.length === 0, 'preview did not save anything');
  r = await call('POST', `/exams/${obj.id}/questions/import/confirm`, { token: A, body: { questions: prev } }); ok(r.s === 201 && r.questions.length === 3, 'confirm saves');
  r = await call('POST', `/exams/${obj.id}/questions`, { token: A, body: { text: 'x', options: { A: '1', B: '2', C: '3', D: '4' }, correctOption: 'A' } }); ok(r.s === 409, 'cannot exceed total question set');
  r = await call('GET', `/exams?type=OBJ`, { token: A }); ok(r.exams[0].status === 'Active' && r.exams[0].uploadedQuestions === 3, 'exam now Active');
  const mismatchedTheory = await call('POST', '/exams', { token: A, body: { type: 'THEORY', title: 'Maths Theory', classId: clsId('SS2'), subjectId: subj('Mathematics'), percentageMark: 40, durationMinutes: 60, date: '2026-10-14', time: '09:00', openExam: true } });
  ok(mismatchedTheory.s === 409, 'theory mark that does not complete the OBJ percentage is rejected');
  const matchingTheory = await call('POST', '/exams', { token: A, body: { type: 'THEORY', title: 'Maths Theory', classId: clsId('SS2'), subjectId: subj('Mathematics'), percentageMark: 90, durationMinutes: 60, date: '2026-10-14', time: '09:00', openExam: true } });
  ok(matchingTheory.s === 201 && matchingTheory.exam.percentageMark === 90 && !('totalMarks' in matchingTheory.exam), 'create THEORY exam using percentage mark only'); const th = matchingTheory;
  ok(matchingTheory.exam.status === 'Draft' && !('totalQuestions' in matchingTheory.exam), 'theory exam needs one question but no configured question total');
  r = await call('POST', `/exams/${th.exam.id}/questions`, { token: A, body: { text: 'Explain Pythagoras' } }); ok(r.s === 201, 'add theory q');
  r = await call('GET', `/exams/${th.exam.id}`, { token: A }); ok(r.exam.status === 'Active', 'theory exam is ready after its first question');
  r = await call('POST', `/exams/${th.exam.id}/questions`, { token: A, body: { text: 'Define a prime number' } }); ok(r.s === 201, 'add theory q2');
  r = await call('POST', `/exams/${th.exam.id}/questions`, { token: A, body: { text: 'Give an example of a prime number' } }); ok(r.s === 201, 'theory questions are not limited by a configured total');
  const music = await call('POST', '/exams', { token: A, body: { type: 'OBJ', title: 'Music', classId: clsId('SS2'), subjectId: opt, subjectKind: 'optional', totalQuestions: 1, questionsToDisplay: 1, percentageMark: 10, durationMinutes: 10, date: '2026-10-14', time: '11:00', openExam: true } });
  ok(music.s === 201, 'exam for optional subject'); 
  await call('POST', `/exams/${music.exam.id}/questions`, { token: A, body: { text: 'q', options: { A: 'a', B: 'b', C: 'c', D: 'd' }, correctOption: 'C' } });
  const armAssignedEnglishObj = await call('POST', '/exams', { token: A, body: {
    type: 'OBJ', title: 'English Obj', classId: clsId('SS2'), subjectId: subj('English'),
    totalQuestions: 1, questionsToDisplay: 1, percentageMark: 10, durationMinutes: 20,
    date: '2026-10-15', time: '08:00', openExam: true,
  } });
  ok(armAssignedEnglishObj.s === 201, 'create one class-wide exam for a subject offered by one arm');
  await call('POST', `/exams/${armAssignedEnglishObj.exam.id}/questions`, { token: A, body: {
    text: 'Choose the correct word', options: { A: 'their', B: 'there', C: 'they', D: 'them' }, correctOption: 'A',
  } });
  const armAssignedEnglishTheory = await call('POST', '/exams', { token: A, body: {
    type: 'THEORY', title: 'English Theory', classId: clsId('SS2'), subjectId: subj('English'),
    percentageMark: 90, durationMinutes: 30, date: '2026-10-15', time: '09:00', openExam: true,
  } });
  ok(armAssignedEnglishTheory.s === 201, 'create matching theory config shared by the class');
  await call('POST', `/exams/${armAssignedEnglishTheory.exam.id}/questions`, { token: A, body: { text: 'Write a short composition.' } });

  console.log('STUDENT TAKES EXAMS');
  r = await call('POST', '/auth/student/login', { body: { admissionNumber: 's001', password: 'OKAFOR' } }); ok(r.s === 200 && r.user.mustChangePassword, 'student login (default pw = last name, any case)'); const AT = r.accessToken;
  r = await call('POST', '/auth/student/login', { body: { admissionNumber: 'S002', password: 'Okafor' } }); const BT = r.accessToken;
  const examOperatorSession = {};
  r = await call('POST', '/auth/exam-login', { body: { emailOrUsername: 'nisha', password: 'password123' }, jar: examOperatorSession });
  ok(r.s === 200 && r.user.role === 'exam_operator', 'restricted exam login creates an exam-only session'); examOperatorToken = r.accessToken;
  r = await call('POST', '/auth/refresh', { jar: examOperatorSession });
  ok(r.s === 200 && r.user.role === 'exam_operator', 'refreshing the restricted session does not restore admin permissions'); examOperatorToken = r.accessToken;
  r = await call('GET', '/exams/available', { token: AT }); ok(r.s === 401, 'student session cannot list or start exams');
  r = await call('POST', '/exams/room/available', { token: A, body: { studentId: 'S001' } });
  ok(r.s === 200, 'dashboard admin can list active exams for the entered student');
  r = await call('GET', '/dashboard/overview', { token: examOperatorToken }); ok(r.s === 403, 'exam-only session cannot access the admin dashboard');
  r = await call('GET', '/exams/control', { token: A }); ok(r.s === 200, 'normal admin can access exam control');
  r = await call('GET', '/exams/control', { token: examOperatorToken }); ok(r.s === 403, 'exam-only session cannot access admin exam control');
  r = await call('POST', '/exams/room/available', { token: A, body: { studentId: 'S001' } });
  ok(r.s === 200 && r.exams.some((exam) => exam.id === obj.id && exam.class === 'SS2' && exam.subject === 'Mathematics' && exam.type === 'OBJ'), 'exam room lists active exams offered to the entered student');
  ok(r.exams.some((exam) => exam.id === music.exam.id), 'student sees their registered optional-subject exam');
  r = await call('POST', '/exams/room/available', { token: A, body: { studentId: 'S002' } });
  ok(r.s === 200 && !r.exams.some((exam) => exam.id === music.exam.id), 'student does not see another student’s optional-subject exam');
  r = await call('POST', '/exams/room/available', { token: A, body: { studentId: 'S999' } }); ok(r.s === 400, 'room rejects an unknown student ID');
  r = await call('POST', '/exams/room/available', { token: examOperatorToken, body: { studentId: 'S001' } }); ok(r.s === 403, 'restricted exam session cannot access the admin exam room');
  r = await call('POST', '/exams/room/available', { token: BT, body: { studentId: 'S001' } }); ok(r.s === 403, 'student login cannot access the admin exam room');
  r = await mk('Dee', 'S004', caId('SS2 B')); ok(r.s === 201, 'create student in another arm of the same class');
  r = await call('POST', '/auth/student/login', { body: { admissionNumber: 'S004', password: 'Okafor' } }); const DT = r.accessToken;
  r = await startCandidate(armAssignedEnglishObj.exam.id, 'S004');
  ok(r.s === 403, 'student cannot start a class exam for a subject not assigned to their arm');
  r = await startCandidate(obj.id, 'S004');
  ok(r.s === 200, 'student in another arm can start the shared class exam');
  const DXT = r.candidateAccessToken;
  r = await call('POST', `/exams/attempts/${r.attempt.id}/submit`, { token: DXT }); ok(r.s === 200, 'other-arm class exam submission succeeds');
  r = await call('GET', '/exams', { token: AT }); ok(r.s === 403, 'student cannot list admin exams');
  r = await startCandidate(obj.id, 'S999'); ok(r.s === 400, 'unknown student ID is rejected');
  r = await startCandidate(music.exam.id, 'S002'); ok(r.s === 403, 'student must be enrolled in an optional subject');
  r = await call('GET', `/exams/${obj.id}`, { token: AT }); ok(r.s === 401, 'student login cannot open the exam paper');
  const objRoom = await openExam(obj.id, 'S001');
  ok(objRoom.s === 200 && objRoom.examMode.active && objRoom.exam.instructions !== undefined, 'opening an exam activates exam mode and returns instructions with a bound access token');
  ok(jwt.decode(objRoom.examAccessToken)?.studentUid, 'exam-session token retains the selected student UID');
  r = await call('POST', `/exams/${th.exam.id}/start`, { token: objRoom.examAccessToken, body: {} });
  ok(r.s === 403, 'an open-exam token cannot start a different exam');
  r = await call('POST', `/exams/${obj.id}/start`, { token: objRoom.examAccessToken, body: {} });
  ok(r.s === 200 && r.attempt.studentId === 'S001' && r.attempt.remainingSeconds > 1700 && r.candidateAccessToken, 'the selected student starts without re-entering their ID and receives an attempt-bound token'); const att = r.attempt; const ATX = r.candidateAccessToken;
  r = await call('POST', `/exams/${obj.id}/start`, { token: objRoom.examAccessToken, body: {} }); ok(r.s === 200 && r.attempt.id === att.id, 'starting again resumes the same attempt');
  r = await call('POST', `/exams/${obj.id}/start`, { token: objRoom.examAccessToken, body: { studentId: 'S002' } }); ok(r.s === 422, 'attempt start rejects a replacement student ID');
  r = await call('GET', `/exams/${obj.id}`, { token: ATX }); ok(r.exam.questions.length === 3 && !JSON.stringify(r).includes('correct'), 'paper has 3 questions and no answers');
  const qs = r.exam.questions;
  const right = { 'What is 2+2?': 'B', 'Capital of France?': 'A', 'Largest planet?': 'B' };
  for (let i = 0; i < qs.length; i++) {
    const ans = i === 2 ? 'C' : right[qs[i].text]; // last one wrong
    r = await call('PUT', `/exams/attempts/${att.id}/answer`, { token: ATX, body: { questionId: qs[i].id, answer: ans } });
  }
  ok(r.s === 200, 'answers saved');
  r = await call('GET', `/exams/${obj.id}`, { token: ATX }); ok(Object.keys(r.attempt.answers).length === 3, 'answers restored after refresh');
  r = await call('PUT', `/exams/attempts/${att.id}/answer`, { token: BT, body: { questionId: qs[0].id, answer: 'A' } }); ok(r.s === 401, 'student login token cannot answer an exam');
  r = await call('POST', `/exams/attempts/${att.id}/submit`, { token: ATX }); ok(r.s === 200, 'submit OBJ');
  r = await call('PUT', `/exams/attempts/${att.id}/answer`, { token: ATX, body: { questionId: qs[0].id, answer: 'A' } }); ok(r.s === 409, 'no edits after submit');
  r = await startCandidate(obj.id, 'S001'); ok(r.s === 409, 'cannot retake');
  r = await startCandidate(th.exam.id, 'S001'); const theoryRoomCandidate = r.candidateAccessToken; const tatt = r.attempt;
  r = await call('GET', `/exams/${th.exam.id}`, { token: theoryRoomCandidate }); const tq = r.exam.questions;
  ok(tq.length === 2 && !('marks' in tq[0]), 'theory exam questions have no per-question marks');
  ok(!('answers' in r.attempt), 'theory attempt does not expose a system answer sheet');
  r = await call('PUT', `/exams/attempts/${tatt.id}/answer`, { token: theoryRoomCandidate, body: { questionId: tq[0].id, answer: 'written in booklet' } });
  ok(r.s === 422, 'system does not accept theory answers');
  r = await call('POST', `/exams/attempts/${tatt.id}/submit`, { token: theoryRoomCandidate }); ok(r.s === 200, 'submit theory without entering answers in the system');
  r = await startCandidate(music.exam.id, 'S001'); const musicRoomCandidate = r.candidateAccessToken; const matt = r.attempt;
  r = await call('GET', `/exams/${music.exam.id}`, { token: musicRoomCandidate });
  await call('PUT', `/exams/attempts/${matt.id}/answer`, { token: musicRoomCandidate, body: { questionId: r.exam.questions[0].id, answer: 'C' } });
  await call('POST', `/exams/attempts/${matt.id}/submit`, { token: musicRoomCandidate });

  console.log('EXAM MODE STATE');
  r = await call('GET', '/exams/mode', { token: BT }); ok(r.s === 401, 'students cannot use the exam-mode endpoint or start exams from their result login');
  r = await startCandidate(obj.id, 'S002');
  ok(r.s === 200 && r.examMode.active && r.examMode.phase === 'in_exam' && r.examMode.examId === obj.id, 'opening and starting from the restricted exam room switches exam mode ON');
  const bAtt = r.attempt;
  const BTX = r.candidateAccessToken;
  ok(r.examMode.phase === 'in_exam' && r.examMode.attemptId === bAtt.id && r.examMode.remainingSeconds > 1700 && r.examMode.examTitle === 'Maths Obj', 'attempt response reports the exam, attempt and time left');
  r = await call('PUT', `/exams/attempts/${att.id}/answer`, { token: BTX, body: { questionId: qs[0].id, answer: 'A' } });
  ok(r.s === 403, 'candidate access token cannot access another student attempt');
  r = await call('POST', `/exams/attempts/${bAtt.id}/submit`, { token: BTX });
  ok(r.s === 200 && r.examMode.active === false && r.examMode.phase === 'off', 'submitting turns exam mode off without waiting for admin release');
  r = await startCandidate(th.exam.id, 'S002');
  ok(r.s === 200 && r.examMode.phase === 'in_exam', 'student can start another exam after submitting without an admin release');
  const btTheoryAttempt = r.attempt; const BTTheoryToken = r.candidateAccessToken;
  r = await call('POST', `/exams/attempts/${btTheoryAttempt.id}/submit`, { token: BTTheoryToken });
  ok(r.s === 200 && r.examMode.active === false, 'submitting the next exam also unlocks the student');

  console.log('RESULTS');
  r = await call('GET', `/results/theory/sheet?examId=${th.exam.id}`, { token: A });   ok(r.students.length === 3 && r.maxScore === 90 && r.students.find((s) => s.studentId === 'S001').status === 'Done', 'theory sheet covers every arm and shows completion status');
  r = await call('GET', `/results/theory/answers?examId=${th.exam.id}&studentId=${ada.id}`, { token: A }); ok(r.s === 404, 'teacher cannot retrieve booklet answers from the system');
  r = await call('POST', '/results/theory', { token: A, body: { examId: th.exam.id, studentId: ada.id, score: 99 } }); ok(r.s === 400, 'score above max rejected');
  r = await call('POST', '/results/theory', { token: A, body: { examId: th.exam.id, studentId: ada.id, score: 30, remarks: 'good' } }); ok(r.s === 200, 'record theory marks');
  r = await call('GET', `/results?classId=${clsId('SS2')}`, { token: A });
  const row = r.results.find((x) => x.id === 'S001');
  ok(row && row.subjects.Mathematics.obj === 6.67 && row.subjects.Mathematics.theory === 30 && row.subjects.Mathematics.total === 36.67, 'OBJ auto-marked (2/3×10=6.67) + theory 30 = 36.67');
  ok(row.subjects.Music && row.subjects.Music.total === 10, 'optional subject result');
  ok(row.position === 1 && r.results.length === 3, 'position computed across the class');
  r = await call('GET', '/results/mine', { token: AT }); ok(r.results.length === 0, 'student sees nothing before release');
  r = await call('PUT', '/results/release', { token: A, body: { classId: clsId('SS2'), release: true } }); ok(r.s === 200, 'release results for the whole class');
  r = await call('GET', '/results/mine', { token: AT }); ok(r.results.length === 2 && r.results.find((x) => x.subject === 'Mathematics').score === 36.67 && r.results[0].maxScore > 0, 'student sees released results');
  r = await call('GET', '/results/mine', { token: DT }); ok(r.s === 200 && r.results.length === 1, 'class-wide release applies to students in every arm');
  r = await call('POST', '/results/review', { token: A, body: { studentId: ada.id, cognitiveRatings: { memory: 5 }, behavioralRatings: { punctuality: 4 }, teacherRemark: 'Great' } }); ok(r.s === 200, 'save review');
  r = await call('GET', `/results/review?studentId=${ada.id}`, { token: A }); ok(r.review.cognitiveRatings.memory === 5, 'read review back');
  r = await call('GET', '/results/mine', { token: AT }); const k = Object.keys(r.remarks)[0]; ok(k && r.remarks[k].teacherRemark === 'Great', 'student sees remarks of released term');
  r = await call('GET', `/results/past?studentId=${ada.id}`, { token: A }); ok(r.sessions.length === 1 && r.sessions[0].terms[0].subjects.Mathematics.total === 50 && r.sessions[0].current, 'past results');
  r = await call('PUT', '/results/release', { token: A, body: { classId: clsId('SS2'), release: false } }); 
  r = await call('GET', '/results/mine', { token: AT }); ok(r.results.length === 0, 'withdrawn results hidden again');

  console.log('PASSWORD');
  r = await call('POST', '/auth/student/change-password', { token: AT, body: { currentPassword: 'wrong', newPassword: 'newpass123' } }); ok(r.s === 400, 'wrong current pw');
  r = await call('POST', '/auth/student/change-password', { token: AT, body: { currentPassword: 'okafor', newPassword: 'newpass123' } }); ok(r.s === 200, 'change pw');
  r = await call('POST', '/auth/student/login', { body: { admissionNumber: 'S001', password: 'newpass123' } }); ok(r.s === 200 && !r.user.mustChangePassword, 'login with new pw');
  r = await call('POST', `/students/${ada.id}/reset-password`, { token: A }); ok(r.s === 200, 'admin resets pw');
  r = await call('POST', '/auth/student/login', { body: { admissionNumber: 'S001', password: 'okafor' } }); ok(r.s === 200, 'default pw works again');

  console.log('DASHBOARD / ACTIVITY / ADMINS');
  r = await call('GET', '/dashboard/overview', { token: A }); ok(r.kpis.totalStudents === 3 && r.kpis.activeExams === 3 && r.kpis.totalSubjects === 3 && r.classPerformance.length >= 1, 'overview numbers');
  r = await call('GET', '/activities?limit=5', { token: A }); ok(r.activities.length === 5 && r.total > 5 && r.hasMore, 'activities paginate');
  r = await call('GET', '/activities?limit=5&offset=5', { token: A }); ok(r.activities.length > 0, 'activities page 2');
  r = await call('POST', '/admins', { token: A, body: { name: 'Jane Smith', email: 'jane@test.edu', role: 'Admin', password: 'password123' } }); ok(r.s === 201 && r.admin.role === 'Admin', 'create admin'); const jane = r.admin;
  r = await call('POST', '/auth/admin/login', { body: { emailOrUsername: 'jane', password: 'password123' } }); const J = r.accessToken; ok(r.s === 200, 'new admin logs in (auto username)');
  r = await call('GET', '/admins', { token: J }); ok(r.s === 403, 'plain admin cannot manage admins');
  r = await call('PUT', `/admins/${jane.id}`, { token: A, body: { status: 'Inactive' } }); ok(r.s === 200 && r.admin.status === 'Inactive', 'deactivate by uid');
  r = await call('POST', '/auth/admin/login', { body: { emailOrUsername: 'jane', password: 'password123' } }); ok(r.s === 403, 'inactive admin blocked');
  const me = (await call('GET', '/admins', { token: A })).admins.find((a) => a.username === 'nisha');
  r = await call('DELETE', `/admins/${me.id}`, { token: A }); ok(r.s === 400, 'cannot delete yourself');
  r = await call('DELETE', `/admins/${jane.id}`, { token: A }); ok(r.s === 200, 'delete admin by uid');

  console.log('SESSIONS & TOKENS');
  const jar = {};
  r = await call('POST', '/auth/admin/login', { body: { emailOrUsername: 'nisha', password: 'password123' }, jar });
  ok(r.s === 200 && r.accessToken && r.user.email === 'n@test.edu', 'login returns access token + profile');
  ok(r.refreshToken === undefined && !JSON.stringify(r).includes('refresh'), 'refresh token is NOT in the response body');
  const sc = r.setCookies.find((c) => c.startsWith('cbt_rt='));
  ok(/HttpOnly/i.test(sc) && /SameSite=Strict/i.test(sc) && /Path=\/api\/auth/i.test(sc), 'refresh cookie is HttpOnly, SameSite=Strict, scoped to /api/auth');
  const rt1 = jar.rt;
  r = await call('POST', '/auth/refresh', { jar, headers: { Origin: 'http://localhost:5173' } });
  ok(r.s === 200 && r.accessToken && r.user.role === 'super_admin' && jar.rt && jar.rt !== rt1, 'refresh issues a new access token and ROTATES the cookie');
  const newAccess = r.accessToken;
  r = await call('GET', '/auth/me', { token: newAccess }); ok(r.s === 200 && r.user.username === 'nisha', 'new access token works');
  r = await call('POST', '/auth/refresh', { jar: { rt: rt1 } });                  // old token, replayed straight away
  ok(r.s === 401, 'replaying a rotated refresh token is refused');
  r = await call('POST', '/auth/refresh', { jar }); ok(r.s === 200, 'duplicate request inside the grace window does not kill the live session');
  console.log('  … waiting 11s to test token-theft detection');
  await new Promise((res) => setTimeout(res, 11000));
  const stolen = { rt: rt1 };
  r = await call('POST', '/auth/refresh', { jar: stolen }); ok(r.s === 401, 'old (stolen) refresh token refused after the grace window');
  r = await call('POST', '/auth/refresh', { jar }); ok(r.s === 401, 'reuse detected → the whole session family is revoked');
  r = await call('POST', '/auth/refresh', { jar: {} }); ok(r.s === 401, 'no cookie → 401');
  r = await call('POST', '/auth/refresh', { jar: { rt: 'garbage.token.value' } }); ok(r.s === 401, 'garbage cookie → 401');

  const forged = jwt.sign({ type: 'admin', role: 'super_admin' }, process.env.REFRESH_TOKEN_SECRET, { subject: 'x', expiresIn: '1m', issuer: 'cbt-api', audience: 'cbt-app' });
  r = await call('GET', '/auth/me', { token: forged }); ok(r.s === 401, 'a refresh-secret token is not accepted as an access token');
  const expired = jwt.sign({ type: 'admin', role: 'admin' }, process.env.ACCESS_TOKEN_SECRET, { subject: 'x', expiresIn: -10, issuer: 'cbt-api', audience: 'cbt-app' });
  r = await call('GET', '/auth/me', { token: expired }); ok(r.s === 401 && r.code === 'TOKEN_EXPIRED', 'expired access token → 401 with code TOKEN_EXPIRED');
  const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url') + '.' + Buffer.from(JSON.stringify({ sub: 'x', type: 'admin' })).toString('base64url') + '.';
  r = await call('GET', '/auth/me', { token: none }); ok(r.s === 401, 'alg:none token rejected');
  r = await call('GET', '/auth/me', { token: A.slice(0, -3) + 'abc' }); ok(r.s === 401, 'tampered signature rejected');

  // logout revokes the session
  const j2 = {};
  r = await call('POST', '/auth/admin/login', { body: { emailOrUsername: 'nisha', password: 'password123' }, jar: j2 });
  const rtBefore = j2.rt;
  r = await call('POST', '/auth/logout', { jar: j2 }); ok(r.s === 200 && j2.rt === null, 'logout clears the cookie');
  r = await call('POST', '/auth/refresh', { jar: { rt: rtBefore } }); ok(r.s === 401, 'a logged-out refresh token no longer works');

  // origin check on cookie endpoints
  r = await call('POST', '/auth/refresh', { jar: { rt: 'x' }, headers: { Origin: 'https://evil.example' } }); ok(r.s === 403, 'refresh from a foreign Origin is blocked (CSRF)');

  // a deactivated admin loses access IMMEDIATELY (not when the token expires)
  r = await call('POST', '/admins', { token: A, body: { name: 'Temp Admin', email: 'temp@test.edu', role: 'Admin', password: 'password123' } });
  const temp = r.admin; const tj = {};
  r = await call('POST', '/auth/admin/login', { body: { emailOrUsername: 'temp', password: 'password123' }, jar: tj }); const T = r.accessToken;
  r = await call('GET', '/students', { token: T }); ok(r.s === 200, 'new admin can use the API');
  await call('PUT', `/admins/${temp.id}`, { token: A, body: { status: 'Inactive' } });
  r = await call('GET', '/students', { token: T }); ok(r.s === 401, 'deactivated admin: existing access token stops working at once');
  r = await call('POST', '/auth/refresh', { jar: tj }); ok(r.s === 401, 'deactivated admin: refresh token is revoked too');
  await call('DELETE', `/admins/${temp.id}`, { token: A });

  // student: changing password signs out OTHER devices but keeps this one
  const s1 = {}; const s2 = {};
  r = await call('POST', '/auth/student/login', { body: { admissionNumber: 'S001', password: 'okafor' }, jar: s1 }); const S1 = r.accessToken;
  await call('POST', '/auth/student/login', { body: { admissionNumber: 'S001', password: 'okafor' }, jar: s2 });
  r = await call('POST', '/auth/student/change-password', { token: S1, body: { currentPassword: 'okafor', newPassword: 'Brand5new' } }); ok(r.s === 200, 'student changes password');
  r = await call('POST', '/auth/refresh', { jar: s2 }); ok(r.s === 401, "the student's other device was signed out");
  r = await call('POST', '/auth/refresh', { jar: s1 }); ok(r.s === 200, 'this device stays signed in');
  r = await call('POST', `/students/${ada.id}/reset-password`, { token: A });

  // brute force: 5 wrong passwords for ONE account lock that account (per IP), others are unaffected
  for (let i = 0; i < 5; i++) await call('POST', '/auth/student/login', { body: { admissionNumber: 'S002', password: 'wrong-' + i } });
  r = await call('POST', '/auth/student/login', { body: { admissionNumber: 'S002', password: 'Okafor' } }); ok(r.s === 429, '6th attempt on the same account is rate-limited (429)');
  r = await call('POST', '/auth/student/login', { body: { admissionNumber: 'S001', password: 'okafor' } }); ok(r.s === 200, 'other students are not locked out by it');

  // hostile / nonsense input
  const bad = async (label, method, path, body, token = A, want = 422) => { r = await call(method, path, { token, body }); ok(r.s === want, `${label} → ${want} (got ${r.s})`); };
  await bad('unknown field rejected', 'POST', '/students', { firstName: 'A', lastName: 'B', studentId: 'X1', classArmId: caId('SS1 A'), isAdmin: true });
  await bad('digits in a name', 'POST', '/students', { firstName: 'Ada123', lastName: 'Okafor', studentId: 'X2', classArmId: caId('SS1 A') });
  await bad('<script> as a name', 'POST', '/students', { firstName: '<script>alert(1)</script>', lastName: 'Okafor', studentId: 'X3', classArmId: caId('SS1 A') });
  await bad('SQL-ish student id', 'POST', '/students', { firstName: 'Ada', lastName: 'Okafor', studentId: "S1'; DROP TABLE students;--", classArmId: caId('SS1 A') });
  await bad('array instead of string', 'POST', '/students', { firstName: ['Ada'], lastName: 'Okafor', studentId: 'X4', classArmId: caId('SS1 A') });
  await bad('object instead of string', 'POST', '/students', { firstName: { $ne: 1 }, lastName: 'Okafor', studentId: 'X5', classArmId: caId('SS1 A') });
  await bad('absurdly long name', 'POST', '/students', { firstName: 'A'.repeat(5000), lastName: 'Okafor', studentId: 'X6', classArmId: caId('SS1 A') });
  await bad('control characters', 'POST', '/students', { firstName: 'Ada\u0000', lastName: 'Okafor', studentId: 'X7', classArmId: caId('SS1 A') });
  await bad('non-uuid id', 'GET', '/students/not-a-uuid', undefined);
  await bad('weak admin password', 'POST', '/admins', { name: 'Weak Admin', email: 'weak@test.edu', role: 'Admin', password: 'abcdefgh' });
  await bad('72+ char password', 'POST', '/admins', { name: 'Long Admin', email: 'long@test.edu', role: 'Admin', password: 'a1' + 'x'.repeat(100) });
  await bad('impossible exam date', 'POST', '/exams', { type: 'OBJ', title: 'T', classId: clsId('SS1'), subjectId: subj('Mathematics'), totalQuestions: 1, questionsToDisplay: 1, percentageMark: 10, durationMinutes: 10, date: '2026-02-31', time: '09:00' });
  await bad('negative marks', 'POST', '/exams', { type: 'OBJ', title: 'T', classId: clsId('SS1'), subjectId: subj('Mathematics'), totalQuestions: 1, questionsToDisplay: 1, percentageMark: -5, durationMinutes: 10, date: '2026-10-20', time: '09:00' });
  await bad('theory total questions removed', 'POST', '/exams', { type: 'THEORY', title: 'T', classId: clsId('SS1'), subjectId: subj('English'), totalQuestions: 1, percentageMark: 90, durationMinutes: 10, date: '2026-10-20', time: '09:00' });
  await bad('display > total', 'POST', '/exams', { type: 'OBJ', title: 'T', classId: clsId('SS1'), subjectId: subj('Mathematics'), totalQuestions: 2, questionsToDisplay: 9, percentageMark: 10, durationMinutes: 10, date: '2026-10-20', time: '09:00' });
  await bad('bad session name', 'PUT', '/school/academic-term', { session: '2026/2030', term: 'First Term' });
  await bad('fake term', 'PUT', '/school/academic-term', { session: '2026/2027', term: 'Fourth Term' });
  await bad('bad logo type', 'PUT', '/school', { school: { logo: 'javascript:alert(1)' } });
  await bad('page size too big', 'GET', '/students?limit=100000', undefined);
  await bad('unknown query key', 'GET', '/students?foo=bar', undefined);
  r = await call('POST', '/auth/admin/login', { body: { emailOrUsername: "' OR '1'='1", password: "' OR '1'='1" } }); ok(r.s === 401, 'SQL-injection login attempt → clean 401');
  r = await call('POST', '/auth/admin/login', { body: { emailOrUsername: 'nisha', password: { $gt: '' } } }); ok(r.s === 422, 'object as password → 422');
  r = await fetch(BASE + '/auth/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad json' }); ok(r.status === 400, 'malformed JSON → 400');
  r = await fetch(BASE + '/students', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${A}` }, body: JSON.stringify({ x: 'y'.repeat(200000) }) }); ok(r.status === 413, 'oversized body → 413');
  r = await fetch(BASE + '/school/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ x: 'y'.repeat(200000) }) }); ok(r.status !== 413, 'school routes accept larger bodies (logo)');

  console.log('CLASH VALIDATION');
  // existing, for SS2 A on 2026-10-14:  Maths OBJ 08:00–08:30 · Maths Theory 09:00–10:00 · Music (optional, Ada takes it) 11:00–11:10
  const literature = { type: 'OBJ', classId: clsId('SS2'), subjectId: subj('Literature'), totalQuestions: 1, questionsToDisplay: 1, percentageMark: 10, durationMinutes: 30, date: '2026-10-14' };
  r = await call('POST', '/exams', { token: A, body: { ...literature, title: 'Literature clash 1', time: '08:15' } });
  ok(r.s === 409 && /clashes with "Maths Obj"/.test(r.message), 'exam overlapping another exam of the same class is rejected, naming the clash');
  r = await call('POST', '/exams', { token: A, body: { ...literature, title: 'Literature clash 2', time: '07:40' } }); ok(r.s === 409, 'overlapping at the START of another exam → 409');
  r = await call('POST', '/exams', { token: A, body: { ...literature, title: 'Literature clash 3', time: '08:00' } }); ok(r.s === 409, 'identical time → 409');
  r = await call('POST', '/exams', { token: A, body: { ...literature, type: 'THEORY', title: 'Literature clash 4', time: '09:30', percentageMark: 90, totalQuestions: undefined, questionsToDisplay: undefined } }); ok(r.s === 409, 'a theory exam cannot overlap an objective one either');
  r = await call('POST', '/exams', { token: A, body: { ...literature, title: 'Literature ok', time: '08:30' } }); ok(r.s === 201, 'back-to-back exams (08:30 right after 08:30) are allowed');
  const literatureObj = r.exam;
  r = await startCandidate(literatureObj.id, 'S004');
  ok(r.s === 409, 'a draft exam cannot be opened from the restricted exam room');
  r = await call('POST', '/exams', { token: A, body: { ...literature, type: 'THEORY', title: 'Literature vs Music', time: '11:05', percentageMark: 90, totalQuestions: undefined, questionsToDisplay: undefined } });
  ok(r.s === 409, 'compulsory exam overlapping an optional exam that a student takes → 409');
  r = await call('POST', '/exams', { token: A, body: { ...literature, type: 'THEORY', title: 'Literature next day', date: '2026-10-15', time: '08:00', percentageMark: 90, totalQuestions: undefined, questionsToDisplay: undefined } }); ok(r.s === 201, 'same time on a different day is fine');
  r = await call('POST', '/exams', { token: A, body: { ...literature, type: 'THEORY', subjectId: subj('Mathematics'), classId: clsId('SS1'), title: 'SS1 Maths Theory', time: '09:00', percentageMark: 80, totalQuestions: undefined, questionsToDisplay: undefined } });
  ok(r.s === 201, 'create theory exam before its matching OBJ exam');
  r = await call('POST', '/exams', { token: A, body: { ...literature, subjectId: subj('Mathematics'), classId: clsId('SS1'), title: 'SS1 Maths mismatch', percentageMark: 10, time: '08:00' } });
  ok(r.s === 409, 'OBJ mark that does not complete the theory percentage is rejected');
  r = await call('POST', '/exams', { token: A, body: { ...literature, subjectId: subj('Mathematics'), classId: clsId('SS1'), title: 'SS1 Maths', percentageMark: 20, time: '08:00' } });
  ok(r.s === 201, 'a different class is never affected (SS1 A at the same time is fine)');

  // optional subjects: a clash only matters if ONE student takes both
  r = await call('PUT', '/school', { token: A, body: { optionalSubjects: [{ subject_name: 'French', classArms: ['SS2 A'] }] } }); ok(r.s === 200, 'add optional subject French for one arm');
  const french = (await call('GET', '/school', { token: A })).data.optionalSubjects.find((o) => o.name === 'French').id;
  r = await call('POST', '/exams', { token: A, body: { ...eng, subjectId: french, subjectKind: 'optional', title: 'French', time: '11:05', durationMinutes: 30 } });
  ok(r.s === 201, 'optional exams may overlap while no student takes both subjects');
  r = await call('PUT', `/students/${bayo.id}`, { token: A, body: { optionalSubjectIds: [french] } }); ok(r.s === 200, 'a student can take just one of the overlapping optionals');
  r = await call('PUT', `/students/${ada.id}`, { token: A, body: { optionalSubjectIds: [opt, french] } });
  ok(r.s === 409 && /cannot take these subjects together/.test(r.message), 'registering a student for two optionals whose exams overlap is rejected');
  r = await call('POST', '/students', { token: A, body: { firstName: 'Dayo', lastName: 'Okafor', studentId: 'S777', classArmId: caId('SS2 A'), optionalSubjectIds: [opt, french] } });
  ok(r.s === 409, 'the same check applies when ADDING a new student');

  console.log('EXAM MODE — TIMEOUT');
  const db = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
  r = await call('POST', '/students', { token: A, body: { firstName: 'Femi', lastName: 'Okafor', studentId: 'S555', classArmId: caId('SS2 A') } }); ok(r.s === 201, 'create a student for the timeout test');
  r = await startCandidate(obj.id, 'S555'); const FCT = r.candidateAccessToken;
  ok(r.s === 200 && r.examMode.phase === 'in_exam', 'Femi starts the exam from the restricted exam room');
  await db.query("UPDATE exam_attempts SET ends_at = UTC_TIMESTAMP() - INTERVAL 1 HOUR WHERE student_id = (SELECT id FROM students WHERE student_id = 'S555')");
  r = await call('GET', `/exams/${obj.id}`, { token: FCT });
  ok(r.s === 409, 'an expired attempt is automatically submitted when its access token is used');
  const [[femiAttempt]] = await db.query("SELECT status FROM exam_attempts WHERE student_id = (SELECT id FROM students WHERE student_id = 'S555')");
  const [[femiResult]] = await db.query("SELECT score FROM results_obj WHERE student_id = (SELECT id FROM students WHERE student_id = 'S555')");
  ok(femiAttempt?.status === 'submitted' && femiResult && Number(femiResult.score) === 0, 'timeout submits and scores the objective attempt as zero');
  await db.end();

  console.log('RESUME AFTER CLOSING THE TAB');
  r = await call('POST', '/students', { token: A, body: { firstName: 'Gina', lastName: 'Okafor', studentId: 'S666', classArmId: caId('SS2 A') } }); ok(r.s === 201, 'create a student for the resume test');
  const gj = {};
  r = await call('POST', '/auth/student/login', { body: { admissionNumber: 'S666', password: 'okafor' }, jar: gj }); let GT = r.accessToken;
  r = await startCandidate(obj.id, 'S666'); const g1 = r.attempt; let GCT = r.candidateAccessToken; ok(r.s === 200 && r.examMode.phase === 'in_exam', 'Gina starts the exam');
  r = await call('GET', `/exams/${obj.id}`, { token: GCT }); const gq = r.exam.questions;
  await call('PUT', `/exams/attempts/${g1.id}/answer`, { token: GCT, body: { questionId: gq[0].id, answer: 'B' } });
  await call('PUT', `/exams/attempts/${g1.id}/answer`, { token: GCT, body: { questionId: gq[1].id, answer: 'A' } });
  await new Promise((res) => setTimeout(res, 2500));                                // she is away from the exam for a moment
  r = await call('POST', '/auth/logout', { jar: gj }); ok(r.s === 200, '…she closes the tab / logs out by mistake');
  r = await call('GET', `/exams/${obj.id}`, { token: GCT }); ok(r.s === 200, 'student result-session logout does not end the separate restricted exam attempt');
  r = await call('POST', '/auth/student/login', { body: { admissionNumber: 'S666', password: 'okafor' } }); GT = r.accessToken; ok(r.s === 200, 'she logs in again');
  const gOpen = await openExam(obj.id, 'S666');
  r = await call('POST', `/exams/${obj.id}/start`, { token: gOpen.examAccessToken, body: {} });
  ok(r.s === 200 && r.attempt.id === g1.id, 'opening the exam again resumes the same attempt (no new one)'); GCT = r.candidateAccessToken;
  ok(r.attempt.answers[gq[0].id] === 'B' && r.attempt.answers[gq[1].id] === 'A', 'her saved answers are still there');
  ok(r.attempt.remainingSeconds < g1.remainingSeconds && r.attempt.remainingSeconds > g1.remainingSeconds - 60, 'the clock kept running while she was away (server time) — not reset, not paused');
  r = await call('GET', `/exams/${obj.id}`, { token: GCT });
  ok(JSON.stringify(r.exam.questions.map((q) => q.id)) === JSON.stringify(gq.map((q) => q.id)), 'she gets the same questions in the same order');
  r = await call('POST', `/exams/attempts/${g1.id}/submit`, { token: GCT }); ok(r.s === 200 && r.examMode.phase === 'off', 'she finishes and submits normally without waiting for admin release');

  console.log('DELETE BY UID + SCHOOL RESET');
  r = await call('DELETE', `/students/${bayo.id}`, { token: A }); ok(r.s === 200, 'delete student by uid');
  r = await call('DELETE', `/exams/${music.exam.id}`, { token: A }); ok(r.s === 409, 'cannot delete exam with attempts');
  r = await call('DELETE', `/school`, { token: J }); ok(r.s === 401 || r.s === 403, 'inactive/other cannot delete school');
  r = await call('DELETE', `/school`, { token: A, body: { confirm: 'nope' } }); ok(r.s === 400, 'needs DELETE confirmation');
  r = await call('DELETE', `/school`, { token: A, body: { confirm: 'DELETE' } }); ok(r.s === 200, 'school deleted');
  r = await call('GET', '/school/exists'); ok(r.exists === false && r.hasAdmin === false, 'system back to original state');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
