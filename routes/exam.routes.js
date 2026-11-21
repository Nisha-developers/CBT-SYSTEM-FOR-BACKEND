const router = require('express').Router();
const c = require('../controllers/exam.controller');
const V = require('../validations/exam.validation');
const { validate } = require('../middleware/validate.middleware');
const {
  asAdmin,   asStudentExamIdentity, asExamOperator, asExamSession, asExamCandidate,asStudent,
} = require('../middleware/auth.middleware');
const { uploadLimiter } = require('../middleware/rateLimit.middleware');
const { uploadSingle,  uploadQuestionImage } = require('../middleware/upload.middleware');


// ---- restricted exam room and candidate attempt ----
router.get('/room/available', asExamOperator, c.roomAvailable);
router.post('/room/open', asExamOperator, validate({ body: V.roomOpen }), c.openRoom);
router.post('/attempts/restore', asStudent, c.restore);
router.get('/room/session', asExamSession, c.roomSession);
router.get('/control', asAdmin, c.control);
router.post('/control/release', asAdmin, validate({ body: V.releaseControl }), c.releaseStudents);
router.put('/attempts/:attemptId/answer', asExamCandidate, validate({ params: V.attemptParams, body: V.answer }), c.saveAnswer);
router.post(
  '/attempts/:attemptId/heartbeat',
  asExamCandidate,
  validate({ params: V.attemptParams }),
  c.heartbeat
);
router.post(
  '/attempts/:attemptId/pause',
  asExamCandidate,
  validate({ params: V.attemptParams }),
  c.pause
);
router.post(
  '/attempts/:attemptId/resume',
  asExamCandidate,
  validate({ params: V.attemptParams }),
  c.resume
);
router.post('/attempts/:attemptId/submit', asExamCandidate, validate({ params: V.attemptParams }), c.submit);
router.post(
  '/:id/start',
  asExamSession,
  validate({ params: V.examParams, body: V.start }),
  c.start
);
router.get('/:id', asExamCandidate, validate({ params: V.examParams }), c.paper);   // the paper: answers never leave the server
// ---- admin ----
const byExam = { params: V.examParams };
router.get('/', asAdmin, validate({ query: V.list }), c.list);
router.post('/', asAdmin, validate({ body: V.create }), c.create);
router.get('/:id/admin', asAdmin, validate(byExam), c.getForAdmin);
router.put('/:id/open', asAdmin, validate({ ...byExam, body: V.open }), c.setOpen);
router.delete('/:id', asAdmin, validate(byExam), c.remove);
router.get('/:id/questions', asAdmin, validate(byExam), c.listQuestions);
router.post('/:id/questions', asAdmin, validate({ ...byExam, body: V.addQuestion }), c.addQuestion);
router.delete('/:id/questions/:questionId', asAdmin, validate({ params: V.questionParams }), c.removeQuestion);
router.post('/:id/questions/import', asAdmin, uploadLimiter, validate(byExam), uploadSingle, c.importPreview);
router.post('/:id/questions/import/confirm', asAdmin, validate({ ...byExam, body: V.confirmImport }), c.importConfirm);
router.post(
  '/:id/questions/images',
  asAdmin,
  uploadLimiter,
  validate({ params: V.examParams }),
  uploadQuestionImage,
  c.uploadImage
);
router.put('/:id/options', asAdmin, validate({ ...byExam, body: V.setOptions }), c.setOptions);
router.post('/:id/passages', asAdmin, validate({ ...byExam, body: V.addPassage }), c.createPassage);
router.put('/:id/passages/:passageUid', asAdmin, validate({ params: V.passageParams, body: V.updatePassage }), c.updatePassage);
router.delete('/:id/passages/:passageUid', asAdmin, validate({ params: V.passageParams }), c.removePassage);
module.exports = router;
