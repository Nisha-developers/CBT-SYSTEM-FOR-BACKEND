const { z, strict, uid } = require('./common');

const decisions = strict({
  decisions: z.array(strict({
    studentId: uid,
    decision: z.enum(['promote', 'repeat', 'clear']),
  })).min(1).max(1000),
});

const start = strict({ confirm: z.string().trim(), planHash: z.string().trim().min(10).max(64) });
const deleteGraduates = strict({
  confirm: z.string().trim(),
  studentIds: z.array(uid).max(2000).optional(),
});

const classOrder = strict({ classUids: z.array(uid).min(1).max(100) });

const exemption = strict({
  classUid: uid,
  mode: z.enum(['manual', 'use_last_term']).default('manual'),
});
const shuffle = strict({
  classUid: uid,
  armIds: z.array(uid).min(2).max(50),
  reshuffle: z.boolean().optional(),
});

const classParams = strict({ classUid: uid });

module.exports = { decisions, start, deleteGraduates, classOrder, exemption, classParams,shuffle };