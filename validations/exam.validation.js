const { z, strict, uid, line, paragraph, isoDate, clock } = require('./common');
const { UID_RE } = require('../utils/uid');

const examId = z.string().refine((v) => /^(obj|theory)-/.test(v) && UID_RE.test(v.replace(/^(obj|theory)-/, '')), 'Invalid exam id');
const releaseControl = strict({ attemptIds: z.array(uid).min(1, 'Pick at least one student').max(200) });
const create = strict({
  type: z.enum(['OBJ', 'THEORY']),
  title: line('Exam title', 150),
  classId: uid,
  subjectId: uid,
  subjectKind: z.enum(['compulsory', 'optional']).default('compulsory'),
  totalQuestions: z.coerce.number().int().min(1).max(500).optional(),
  questionsToDisplay: z.coerce.number().int().min(1).max(500).optional(),
  percentageMark: z.coerce.number().min(10).max(90),
  passage: z.boolean().default(false),
  trueOrFalse: z.boolean().default(false),
  openExam: z.boolean().default(false),
  durationMinutes: z.coerce.number().int().min(1).max(300),
  date: isoDate,
  time: clock,
  instructions: paragraph('Instructions', 3000).optional().default(''),
}).superRefine((d, ctx) => {
  if (d.type === 'OBJ') {
    if (!d.totalQuestions) ctx.addIssue({ code: 'custom', path: ['totalQuestions'], message: 'Total questions is required for objective exams' });
    if (!d.questionsToDisplay) ctx.addIssue({ code: 'custom', path: ['questionsToDisplay'], message: 'Questions to display is required' });
    else if (d.questionsToDisplay > d.totalQuestions) ctx.addIssue({ code: 'custom', path: ['questionsToDisplay'], message: 'Cannot be more than total questions' });
  } else {
    if (d.totalQuestions !== undefined) ctx.addIssue({ code: 'custom', path: ['totalQuestions'], message: 'Theory exams do not use a total question count' });
    if (d.questionsToDisplay !== undefined || d.passage || d.trueOrFalse) {
      ctx.addIssue({ code: 'custom', message: 'Theory exams do not use passages, true/false or questions-to-display' });
    }
  }
  if (Math.abs(d.percentageMark * 100 - Math.round(d.percentageMark * 100)) > 1e-7) {
    ctx.addIssue({ code: 'custom', path: ['percentageMark'], message: 'Marks can have at most 2 decimal places' });
  }
  const year = Number(d.date.slice(0, 4));
  const thisYear = new Date().getUTCFullYear();
  if (year < thisYear - 1 || year > thisYear + 2) ctx.addIssue({ code: 'custom', path: ['date'], message: 'Exam date is out of range' });
});

const list = strict({
  type: z.enum(['OBJ', 'THEORY']).optional(),
  term: z.enum(['current', 'all']).default('current'),
});

// Rich HTML field: accepts images, bold, lists, etc. Only blocks raw control chars.
// DOMPurify still sanitizes on the client render; sanitize server-side later if you want extra safety.
const htmlField = (label, max = 20000) =>
  z
    .string()
    .max(max, `${label} is too long (max ${max} characters)`)
    .regex(/^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]*$/, 'Invalid characters')
    .refine(
      (v) => {
        // Reject if HTML has no visible text AND no image
        const s = String(v || '');
        if (/<img\b/i.test(s)) return true;
        const text = s.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
        return text.length > 0;
      },
      { message: `${label} cannot be empty` }
    );




const objQuestion = strict({
  text: htmlField('Question', 20000),
  isTrueFalse: z.boolean().optional(),
  options: strict({
    A: htmlField('Option A', 20000).default(''),
    B: htmlField('Option B', 20000).default(''),
    C: htmlField('Option C', 20000).default(''),
    D: htmlField('Option D', 20000).default(''),
  }),
  correctOption: z.string().trim().toUpperCase().pipe(z.enum(['A', 'B', 'C', 'D'], 'Correct option must be A, B, C or D')),
});
const theoryQuestion = strict({ text: htmlField('Question', 20000) });

// Either kind of question: the service picks the right schema once it knows the exam type.
const addQuestion = z.record(z.string(), z.unknown());
const confirmImport = strict({ questions: z.array(z.record(z.string(), z.unknown())).min(1, 'No questions to save').max(500) });

const open = strict({ open: z.boolean() });
const examParams = strict({ id: examId });
const questionParams = strict({ id: examId, questionId: uid });
const attemptParams = strict({ attemptId: uid });
const answer = strict({ questionId: uid, answer: z.string().max(20000).regex(/^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]*$/, 'Invalid characters') });
const studentId = z.string().trim().min(1, 'Please enter your Student ID').max(50);
const roomStudent = strict({ studentId });
const start = strict({});
const roomOpen = strict({ examId, studentId });
const setOptions = strict({
  passage: z.boolean().optional(),
  trueOrFalse: z.boolean().optional(),
}).refine((v) => v.passage !== undefined || v.trueOrFalse !== undefined, { message: 'Provide passage and/or trueOrFalse' });

const addPassage = strict({
  title: z.string().max(255).optional(),
  body: htmlField('Passage', 20000),
  isCompulsory: z.boolean().optional(),
  position: z.coerce.number().int().min(0).optional(),
});
const updatePassage = strict({
  title: z.string().max(255).optional(),
  body: htmlField('Passage', 20000).optional(),
  isCompulsory: z.boolean().optional(),
  position: z.coerce.number().int().min(0).optional(),
});
const passageParams = strict({ id: examId, passageUid: uid });
module.exports = {
  examId, create, list, objQuestion, theoryQuestion, addQuestion, confirmImport, open,
  examParams, questionParams, attemptParams, answer, start, releaseControl, roomStudent, roomOpen, setOptions, addPassage, updatePassage, passageParams
};
