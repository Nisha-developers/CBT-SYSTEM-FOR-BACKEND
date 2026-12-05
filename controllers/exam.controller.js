const examService = require('../services/exam.service');
const attemptService = require('../services/attempt.service');
const importService = require('../services/questionImport.service');
const examControlService = require('../services/examControl.service');
const examRoomService = require('../services/examRoom.service');
const { ok, created, message } = require('../utils/response');
const heartbeatService = require('../services/attemptHeartbeat.service');

// ---- admin ----
const list = async (req, res) => ok(res, { exams: await examService.list(req.valid.query) });
const create = async (req, res) => created(res, { exam: await examService.create(req.valid.body, req.user) });
const getForAdmin = async (req, res) => ok(res, { exam: await examService.getForAdmin(req.valid.params.id, req.user) });
const setOpen = async (req, res) => ok(res, { exam: await examService.setOpen(req.valid.params.id, req.valid.body.open, req.user) });
const remove = async (req, res) => {
  await examService.remove(req.valid.params.id, req.user);
  return message(res, 'Exam deleted');
};
const listQuestions = async (req, res) => ok(res, { questions: await examService.listQuestions(req.valid.params.id) });
const addQuestion = async (req, res) => created(res, await examService.addQuestions(req.valid.params.id, [req.valid.body], req.user));
const removeQuestion = async (req, res) => {
  await examService.removeQuestion(req.valid.params.id, req.valid.params.questionId);
  return message(res, 'Question removed');
};
const importPreview = async (req, res) => ok(res, await importService.previewImport(req.valid.params.id, req.file));
const importConfirm = async (req, res) => created(res, await examService.addQuestions(req.valid.params.id, req.valid.body.questions, req.user));

// ---- admin: exam control (who is in exam mode, and the OK button) ----
const control = async (req, res) => ok(res, await examControlService.list());
const releaseStudents = async (req, res) => ok(res, await examControlService.release(req.valid.body.attemptIds, req.user));
const roomAvailable = async (req, res) => ok(res, await examRoomService.availableForStudent(req.valid.body.studentId));
const openRoom = async (req, res) => ok(res, await examRoomService.open(
  req.valid.body.examId,
  req.user,
  req.valid.body.studentId
));
const roomSession = async (req, res) => ok(res, await examRoomService.session(req.examSession.examId));

const restore = async (req, res) =>
  ok(res, await examRoomService.restoreStudent(req.user));
const uploadImage = async (req, res) =>
  ok(res, await examService.uploadImage(req.valid.params.id, req.file));
const paper = async (req, res) => ok(res, await attemptService.paper(req.valid.params.id, req.user));
const saveAnswer = async (req, res) => ok(res, await attemptService.saveAnswer(req.valid.params.attemptId, req.valid.body, req.user));
const submit = async (req, res) => ok(res, await attemptService.submit(req.valid.params.attemptId, req.user));
const start = async (req, res) => ok(res, await examRoomService.startStudent({
  examId: req.valid.params.id,
}, req.examSession));
const pause = async (req, res) =>
  ok(res, await heartbeatService.pauseAttempt(req.valid.params.attemptId, req.user));
const heartbeat = async (req, res) =>
  ok(res, await heartbeatService.recordHeartbeat(req.valid.params.attemptId, req.user));
const resume = async (req, res) =>
  ok(res, await examRoomService.resumeCandidate(req.valid.params.attemptId, req.user, req.candidate));
const setOptions    = async (req, res) => ok(res, { exam: await examService.setOptions(req.valid.params.id, req.valid.body, req.user) });
const createPassage = async (req, res) => created(res, await examService.createPassage(req.valid.params.id, req.valid.body, req.user));
const updatePassage = async (req, res) => ok(res, await examService.updatePassage(req.valid.params.id, req.valid.params.passageUid, req.valid.body, req.user));
const removePassage = async (req, res) => { await examService.removePassage(req.valid.params.id, req.valid.params.passageUid, req.user); return message(res, 'Passage removed'); };
module.exports = {
  list, create, getForAdmin, setOpen, remove, listQuestions, addQuestion, removeQuestion, importPreview, importConfirm,
  start, paper, saveAnswer, submit, heartbeat, control, releaseStudents,
  roomAvailable, openRoom, roomSession,uploadImage, restore,pause,resume, setOptions,createPassage,updatePassage,removePassage
};
