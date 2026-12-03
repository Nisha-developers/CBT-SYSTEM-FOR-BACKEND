const crypto = require('crypto');
const promotionModel = require('../models/promotion.model');
const resultModel = require('../models/result.model');
const schoolModel = require('../models/school.model');
const termModel = require('../models/term.model');
const termService = require('./term.service');
const resultService = require('./result.service');
const activityService = require('./activity.service');
const TYPES = require('../constants/examTypes');
const env = require('../config/env');
const {
  PASS_AVERAGE, TERM_NAMES, PROMOTION_START_MONTH, PROMOTION_END_MONTH, PROMOTION_BASIS,
} = require('../constants');
const { withTransaction } = require('../utils/transaction');
const { HttpError, badRequest, notFound } = require('../utils/errors');
const { round1 } = require('../utils/datetime');
const { codePart, nameForCode, shortSession } = require('../utils/studentCode');

const STUDENT_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,48}$/;   // same rule the Students form uses
const pad2 = (n) => String(n).padStart(2, '0');

// ---------- session names and the allowed window ----------
// "2026/2027" -> "2027/2028"; anything that is not two consecutive years is refused.
function nextSessionName(name) {
  const m = /^(\d{4})\/(\d{4})$/.exec(name || '');
  if (!m || Number(m[2]) !== Number(m[1]) + 1) return null;
  return `${Number(m[1]) + 1}/${Number(m[2]) + 1}`;
}
// Today's date in school time, read from the server clock (never from the browser).
function schoolToday(now) {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(env.SCHOOL_TZ_OFFSET || '+01:00');
  const mins = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 60;
  const t = new Date(now.getTime() + mins * 60000);
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
}

// A new session may only start inside its own window (1 Jul .. 31 Oct of the new session's first year).
function windowFor(nextName, now) {
  const year = Number(nextName.slice(0, 4));
  const from = `${year}-${pad2(PROMOTION_START_MONTH)}-01`;
  const lastDay = new Date(Date.UTC(year, PROMOTION_END_MONTH, 0)).getUTCDate();
  const to = `${year}-${pad2(PROMOTION_END_MONTH)}-${pad2(lastDay)}`;
  const today = schoolToday(now);
  return { open: today >= from && today <= to, from, to, today };
}

// The server's clock. A rehearsal copy may pretend it is another day; production ignores that setting.
const clock = () => (!env.isProd && env.PROMOTION_TEST_DATE ? new Date(`${env.PROMOTION_TEST_DATE}T12:00:00Z`) : new Date());

const termOrder = (name) => TERM_NAMES.indexOf(name);

// A small seeded random generator, so the shuffle you saw can be reproduced exactly when the session starts.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function seededShuffle(list, seed) {
  const a = [...list];
  const rnd = mulberry32(seed);
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- the big picture: everything the Super Admin needs to see, and what blocks the switch ----------
async function computeState({ now = clock() } = {}) {
  const cur = await termService.getCurrentTerm();
  const blockers = [];
  const add = (code, message, details) => blockers.push({ code, message, ...(details ? { details } : {}) });

  const nextName = nextSessionName(cur.session);
  const window = nextName ? windowFor(nextName, now) : null;

  if (cur.term !== 'Third Term') add('NOT_THIRD_TERM', `The current term is ${cur.term}. A new session can only be started from the Third Term.`);
  if (!nextName) add('BAD_SESSION_NAME', `The session "${cur.session}" must look like 2026/2027 before a new session can be started.`);
  if (window && !window.open) {
    add('OUTSIDE_WINDOW', `A new session can only be started between ${window.from} and ${window.to}. Today is ${window.today}.`);
  }
  if (await promotionModel.findBatchFrom(cur.sessionId)) add('ALREADY_PROMOTED', `Session ${cur.session} has already been closed.`);

  const nextSessionId = nextName ? await termModel.findSessionId(nextName) : null;
  if (nextSessionId && (await promotionModel.countEnrolments(nextSessionId)) > 0) {
    add('NEXT_SESSION_EXISTS', `Session ${nextName} already has students in it.`);
  }

  const attempts = await promotionModel.countInProgressAttempts();
  if (attempts > 0) add('EXAMS_IN_PROGRESS', `${attempts} exam attempt(s) are still in progress. Wait until every student has submitted.`);

  const graduatesLeft = await promotionModel.countGraduates();
  if (graduatesLeft > 0) add('GRADUATES_NOT_DELETED', `${graduatesLeft} graduate(s) from an earlier session must be deleted first.`);

  const noRecord = await promotionModel.countActiveWithoutEnrolment(cur.sessionId);
  if (noRecord > 0) add('NO_CLASS_RECORD', `${noRecord} active student(s) have no class record for ${cur.session}.`);

  // classes and their order
  const classes = await promotionModel.listClasses();
  const unordered = classes.filter((c) => c.level_order === null);
  if (unordered.length) add('CLASS_ORDER_MISSING', 'Every class needs its place in the order.', unordered.map((c) => c.class_name));
  const ordered = classes.filter((c) => c.level_order !== null);
  const highest = ordered.length ? Math.max(...ordered.map((c) => c.level_order)) : null;
  const nextClassOf = (c) => ordered.filter((o) => o.level_order > c.level_order).sort((a, b) => a.level_order - b.level_order)[0] || null;

  const [students, exemptionRows, decisionRows, sessionTerms, classArms, school, armRows, shuffleRows] = await Promise.all([
    promotionModel.enrolledActiveStudents(cur.sessionId),
    promotionModel.listExemptions(cur.sessionId),
    promotionModel.listDecisions(cur.sessionId),
    promotionModel.termsOfSession(cur.sessionId),
    promotionModel.listClassArms(),
    schoolModel.findSchool(),
    promotionModel.listArms(),
    promotionModel.listShuffles(cur.sessionId),
  ]);
  const armById = new Map(armRows.map((a) => [a.arm_id, a]));
  const shuffleByClass = new Map(shuffleRows.map((r) => [r.class_id, { armIds: String(r.arm_ids).split(',').map(Number).filter(Boolean), seed: r.seed }]));
  const exempt = new Map(exemptionRows.map((e) => [e.class_id, e.promotion_mode]));
  const decisions = new Map(decisionRows.map((d) => [d.student_id, d.decision]));
  const armKey = (classId, armId) => `${classId}:${armId}`;
  const classArmByKey = new Map(classArms.map((ca) => [armKey(ca.class_id, ca.arm_id), ca.class_arm_id]));
  const thirdTerm = sessionTerms.find((t) => t.name === 'Third Term');
  const termsByOrder = [...sessionTerms].sort((a, b) => termOrder(a.name) - termOrder(b.name));

  const byClass = new Map();
  students.forEach((s) => { if (!byClass.has(s.class_id)) byClass.set(s.class_id, []); byClass.get(s.class_id).push(s); });

  const plan = [];
  const classSummaries = [];
  const missingArms = new Map();
  const released = new Map();   // termId -> Set(classId)
  const releasedSet = async (termId) => {
    if (!released.has(termId)) released.set(termId, new Set(await resultModel.releasedClassIds(termId)));
    return released.get(termId);
  };

  for (const c of classes) {
    const roster = byClass.get(c.class_id) || [];
    const mode = exempt.get(c.class_id) || null;
    const isHighest = c.level_order !== null && c.level_order === highest;
    const target = c.level_order === null ? null : nextClassOf(c);

    // the term whose results must be released for this class
    let requiredTerm = thirdTerm || null;
    if (mode) {
      requiredTerm = null;
      for (const t of [...termsByOrder].reverse()) {
        if (t.name === 'Third Term') continue;
        const cfgs = (await resultModel.examConfigsFor(TYPES.OBJ, c.class_id, t.id)).length
          + (await resultModel.examConfigsFor(TYPES.THEORY, c.class_id, t.id)).length;
        if (cfgs > 0) { requiredTerm = t; break; }
      }
    }
    let releaseOk = true;
    if (roster.length && requiredTerm) releaseOk = (await releasedSet(requiredTerm.id)).has(c.class_id);
    if (roster.length && !releaseOk) {
      add('RESULTS_NOT_RELEASED', `${c.class_name}: ${requiredTerm.name} results have not been released.`, { class: c.class_name, term: requiredTerm.name });
    }

    // each student's average for the session
    const avg = new Map();
    if (roster.length) {
      const perTerm = [];
      for (const t of termsByOrder) {
        const sc = await resultService.termScores(c.class_id, t.id);
        perTerm.push(new Map(sc.students.filter((s) => Object.keys(s.subjects).length > 0).map((s) => [s.dbId, s.average])));
      }
      roster.forEach((s) => {
        const vals = perTerm.map((m) => m.get(s.id)).filter((v) => v !== undefined);
        if (!vals.length) { avg.set(s.id, 0); return; }
        avg.set(s.id, round1(PROMOTION_BASIS === 'last_term' ? vals[vals.length - 1] : vals.reduce((a, b) => a + b, 0) / vals.length));
      });
    }

    for (const s of roster) {
      const average = avg.get(s.id) ?? 0;
      const entry = {
        dbId: s.id, uid: s.uid, code: s.student_id, name: `${s.first_name} ${s.last_name}`, firstName: s.first_name, lastName: s.last_name,
        classId: s.class_id, className: s.class_name, armId: s.arm_id, armName: s.arm_name, classArmId: s.class_arm_id,
        average, needsDecision: false, decision: null, outcome: null, nextClassArmId: null, nextClassName: null,
        destClassId: null, destArmId: null, nextArmName: null, shuffled: false, placement: '',
      };
      if (c.level_order === null) { entry.outcome = 'blocked'; plan.push(entry); continue; }
      if (isHighest) {
        entry.outcome = 'graduated';
      } else {
        const autoPass = !(mode === 'manual') && average >= PASS_AVERAGE;
        if (!autoPass) {
          entry.needsDecision = true;
          entry.decision = decisions.get(s.id) || null;
        }
        const goesUp = autoPass || entry.decision === 'promote';
        const stays = !autoPass && entry.decision === 'repeat';
        if (goesUp) {
          const arm = classArmByKey.get(armKey(target.class_id, s.arm_id));
          entry.outcome = 'promoted'; entry.destClassId = target.class_id; entry.nextClassName = target.class_name;
          entry.destArmId = arm ? s.arm_id : null;   // null: this arm does not exist in the next class (a shuffle can still place the student)
        } else if (stays) {
          entry.outcome = 'repeated'; entry.destClassId = s.class_id; entry.nextClassName = s.class_name; entry.destArmId = s.arm_id;
        } else {
          entry.outcome = 'pending';
        }
      }
      plan.push(entry);
    }

    classSummaries.push({
      _classId: c.class_id, id: c.uid, name: c.class_name, order: c.level_order, students: roster.length,
      nextClass: isHighest ? null : (target ? target.class_name : null), graduating: isHighest,
      thirdTermNotApplicable: !!mode, mode, releaseOk, requiredTerm: requiredTerm ? requiredTerm.name : null,
      promote: 0, repeat: 0, graduate: 0, pending: 0,
    });
  }

  // ----- arm shuffle: students joining a class are spread evenly over the arms the Super Admin chose -----
  const incoming = new Map();   // destination class -> the students who will join it
  plan.forEach((p) => {
    if ((p.outcome === 'promoted' || p.outcome === 'repeated') && p.destClassId) {
      if (!incoming.has(p.destClassId)) incoming.set(p.destClassId, []);
      incoming.get(p.destClassId).push(p);
    }
  });
  const armsOfClass = (classId) => classArms.filter((ca) => ca.class_id === classId).map((ca) => ca.arm_id).sort((a, b) => a - b);
  const keepCounts = new Map();
  for (const [classId, members] of incoming) {
    const kept = new Map();
    members.forEach((p) => { if (p.destArmId) kept.set(p.destArmId, (kept.get(p.destArmId) || 0) + 1); });
    keepCounts.set(classId, kept);
    const cfg = shuffleByClass.get(classId);
    if (!cfg) continue;
    const existing = new Set(armsOfClass(classId));
    const selected = cfg.armIds.filter((a) => existing.has(a)).sort((a, b) => a - b);
    if (selected.length < 2) {
      add('SHUFFLE_INVALID', `The arm shuffle for ${classes.find((x) => x.class_id === classId).class_name} needs at least two arms that still exist.`);
      continue;
    }
    const chosen = new Set(selected);
    const pool = members.filter((p) => p.destArmId === null || chosen.has(p.destArmId)).sort((a, b) => a.dbId - b.dbId);
    seededShuffle(pool, cfg.seed).forEach((p, i) => { p.destArmId = selected[i % selected.length]; p.shuffled = true; });
  }

  // the final class arm of every student who moves up or repeats
  for (const p of plan) {
    if (p.outcome !== 'promoted' && p.outcome !== 'repeated') continue;
    if (p.destArmId === null) {
      const k = `${p.nextClassName}:${p.armName}`;
      missingArms.set(k, (missingArms.get(k) || 0) + 1);
      p.outcome = 'blocked';
      continue;
    }
    p.nextClassArmId = classArmByKey.get(armKey(p.destClassId, p.destArmId));
    p.nextArmName = armById.get(p.destArmId).arm_name;
  }
  plan.forEach((p) => {
    if (p.outcome === 'promoted') p.placement = `Promoted to ${p.nextClassName} ${p.nextArmName}`;
    else if (p.outcome === 'repeated') p.placement = `Repeating ${p.nextClassName} ${p.nextArmName}`;
    else if (p.outcome === 'graduated') p.placement = 'Graduated';
    else if (p.outcome === 'pending') p.placement = 'Needs a decision';
  });
  classSummaries.forEach((cs) => {
    const mine = plan.filter((p) => p.classId === cs._classId);
    cs.promote = mine.filter((p) => p.outcome === 'promoted').length;
    cs.repeat = mine.filter((p) => p.outcome === 'repeated').length;
    cs.graduate = mine.filter((p) => p.outcome === 'graduated').length;
    cs.pending = mine.filter((p) => p.outcome === 'pending').length;
  });

  const pending = plan.filter((p) => p.outcome === 'pending').length;
  if (pending > 0) add('PENDING_DECISIONS', `${pending} student(s) still need a Promote or Repeat decision.`);
  if (missingArms.size) {
    add('MISSING_ARM', 'Some students would move to a class that does not have their arm.',
      [...missingArms.entries()].map(([k, n]) => ({ class: k.split(':')[0], arm: k.split(':')[1], students: n })));
  }

  // what the "Arms" step of the screen shows: for each class that receives students and has two or more arms
  const shuffle = [];
  for (const [classId, members] of incoming) {
    const arms = armsOfClass(classId);
    if (arms.length < 2) continue;
    const cls = classes.find((x) => x.class_id === classId);
    const cfg = shuffleByClass.get(classId);
    const selected = cfg ? cfg.armIds.filter((a) => arms.includes(a)) : [];
    const kept = keepCounts.get(classId) || new Map();
    shuffle.push({
      _order: cls.level_order,
      classId: cls.uid, className: cls.class_name, incoming: members.length,
      enabled: !!cfg && selected.length >= 2,
      selectedArmIds: selected.map((a) => armById.get(a).uid), seed: cfg ? cfg.seed : null,
      unplaced: members.filter((p) => p.destArmId === null).length,
      arms: arms.map((a) => {
        const here = members.filter((p) => p.destArmId === a);
        return { id: armById.get(a).uid, name: armById.get(a).arm_name, keep: kept.get(a) || 0, planned: here.length, students: here.map((p) => p.name).sort() };
      }),
    });
  }
  shuffle.sort((a, b) => (a._order ?? 0) - (b._order ?? 0));
  shuffle.forEach((x) => { delete x._order; });

  // a fingerprint of exactly who goes where, so the screen can prove "this is the plan you looked at"
  const planHash = crypto.createHash('sha1')
    .update(plan.map((p) => `${p.dbId}:${p.outcome}:${p.nextClassArmId || 0}`).sort().join('|')).digest('hex');

  const totals = {
    promote: plan.filter((p) => p.outcome === 'promoted').length,
    repeat: plan.filter((p) => p.outcome === 'repeated').length,
    graduate: plan.filter((p) => p.outcome === 'graduated').length,
    pending,
  };

  return {
    current: cur, nextSession: nextName, nextSessionId, window, school,
    classes: classSummaries.map(({ _classId, ...rest }) => rest), totals, shuffle, planHash,
    blockers, canStart: blockers.length === 0, plan,
  };
}

// What the Start New Session screen shows.
async function status(opts) {
  const s = await computeState(opts);
  return {
    currentSession: s.current.session, currentTerm: s.current.term, nextSession: s.nextSession,
    window: s.window, canStart: s.canStart, blockers: s.blockers, totals: s.totals, classes: s.classes,
    shuffle: s.shuffle, planHash: s.planHash, passAverage: PASS_AVERAGE,
  };
}

// ---------- students who did not pass: the Super Admin decides ----------
async function listDecisions(opts) {
  const s = await computeState(opts);
  return {
    session: s.current.session,
    students: s.plan.filter((p) => p.needsDecision).map((p) => ({
      id: p.uid, studentId: p.code, name: p.name, class: p.className, arm: p.armName, average: p.average, decision: p.decision,
    })),
  };
}

async function setDecisions({ decisions }, actor, opts) {
  const s = await computeState(opts);
  const eligible = new Map(s.plan.filter((p) => p.needsDecision).map((p) => [p.uid, p]));
  const unknown = decisions.filter((d) => !eligible.has(d.studentId));
  if (unknown.length) throw badRequest('Some students do not need a decision (they already pass, or are not in the current session).');

  for (const d of decisions) {
    const stu = eligible.get(d.studentId);
    if (d.decision === 'clear') await promotionModel.deleteDecision(s.current.sessionId, stu.dbId);
    else await promotionModel.upsertDecision(s.current.sessionId, stu.dbId, d.decision, actor.id);
  }
  await activityService.log({ adminId: actor.id, type: 'student', activity: `Recorded ${decisions.length} promotion decision(s) for ${s.current.session}` });
  return listDecisions(opts);
}

// ---------- classes: order and "third term not applicable" ----------
async function listClasses(opts) {
  const s = await computeState(opts);
  return { session: s.current.session, classes: s.classes };
}

async function setClassOrder({ classUids }, actor) {
  const classes = await promotionModel.listClasses();
  const byUid = new Map(classes.map((c) => [c.uid, c]));
  if (new Set(classUids).size !== classUids.length) throw badRequest('A class appears twice in the order.');
  if (classUids.length !== classes.length || classUids.some((u) => !byUid.has(u))) {
    throw badRequest('The order must list every class exactly once.');
  }
  await withTransaction((conn) => promotionModel.setClassOrder(classUids.map((u) => byUid.get(u).class_id), conn));
  await activityService.log({ adminId: actor.id, type: 'school', activity: 'Updated the class order' });
  return { classes: classUids.map((u, i) => ({ id: u, name: byUid.get(u).class_name, order: i + 1 })) };
}

async function findClass(uid) {
  const c = (await promotionModel.listClasses()).find((x) => x.uid === uid);
  if (!c) throw notFound('Class not found');
  return c;
}

async function setExemption({ classUid, mode }, actor) {
  const [cur, c] = [await termService.getCurrentTerm(), await findClass(classUid)];
  await promotionModel.upsertExemption(cur.sessionId, c.class_id, mode, actor.id);
  await activityService.log({ adminId: actor.id, type: 'school', activity: `Marked ${c.class_name} as "Third Term not applicable" for ${cur.session}` });
  return { classId: classUid, mode };
}

async function removeExemption({ classUid }, actor) {
  const [cur, c] = [await termService.getCurrentTerm(), await findClass(classUid)];
  await promotionModel.deleteExemption(cur.sessionId, c.class_id);
  await activityService.log({ adminId: actor.id, type: 'school', activity: `Removed "Third Term not applicable" from ${c.class_name} for ${cur.session}` });
  return { classId: classUid, removed: true };
}

// ---------- arm shuffle ----------
// Choose which arms of a class the incoming students are spread over. Needs two or more arms of that class.
async function setShuffle({ classUid, armIds, reshuffle }, actor, opts) {
  const cur = await termService.getCurrentTerm();
  const cls = await findClass(classUid);
  const arms = await promotionModel.listArms();
  const picked = [...new Set(armIds)].map((u) => arms.find((a) => a.uid === u));
  if (picked.some((a) => !a)) throw badRequest('One of those arms does not exist.');
  if (picked.length < 2) throw badRequest('Choose at least two arms to shuffle between.');
  const inClass = new Set((await promotionModel.listClassArms()).filter((ca) => ca.class_id === cls.class_id).map((ca) => ca.arm_id));
  const missing = picked.filter((a) => !inClass.has(a.arm_id));
  if (missing.length) throw badRequest(`${cls.class_name} has no arm ${missing.map((a) => a.arm_name).join(', ')}.`);

  const existing = (await promotionModel.listShuffles(cur.sessionId)).find((x) => x.class_id === cls.class_id);
  const seed = existing && !reshuffle ? existing.seed : crypto.randomInt(1, 2147483647);
  await promotionModel.upsertShuffle(cur.sessionId, cls.class_id, picked.map((a) => a.arm_id).sort((a, b) => a - b).join(','), seed, actor.id);
  await activityService.log({ adminId: actor.id, type: 'school', activity: `Set the arm shuffle for ${cls.class_name}: ${picked.map((a) => a.arm_name).join(', ')}` });
  return status(opts);
}

async function removeShuffle({ classUid }, actor, opts) {
  const cur = await termService.getCurrentTerm();
  const cls = await findClass(classUid);
  await promotionModel.deleteShuffle(cur.sessionId, cls.class_id);
  await activityService.log({ adminId: actor.id, type: 'school', activity: `Removed the arm shuffle for ${cls.class_name}` });
  return status(opts);
}

// ---------- start the new session (cannot be undone) ----------
async function startNewSession({ confirm, planHash }, actor, opts = {}) {
  if (confirm !== 'PROMOTE') throw badRequest('Type PROMOTE to confirm.');
  if (!planHash) throw badRequest('Review the session plan again before starting.');
  let s = await computeState(opts);
  if (!s.canStart) throw new HttpError(409, `A new session cannot be started yet: ${s.blockers[0].message}`, s.blockers);
  if (planHash !== s.planHash) {
    throw new HttpError(409, 'The plan changed since you reviewed it. Please look at the Start New Session tab again.');
  }

  const prefix = codePart(s.school?.name, 3);
  const short = shortSession(s.nextSession);

  // new Student IDs: PREFIX/CLASS/ARM/2027-28/001, counted per class + arm, in alphabetical order
  const movers = s.plan.filter((p) => p.outcome === 'promoted' || p.outcome === 'repeated');
  const groups = new Map();
  movers.forEach((p) => { if (!groups.has(p.nextClassArmId)) groups.set(p.nextClassArmId, []); groups.get(p.nextClassArmId).push(p); });

  try {
    return await withTransaction(async (conn) => {
      await promotionModel.lockPromotionState(s.current.sessionId, conn);

      // Recheck everything while the promotion state is locked. This prevents a
      // plan becoming stale between the review and the irreversible write.
      s = await computeState(opts);
      if (!s.canStart) {
        throw new HttpError(409, `A new session cannot be started yet: ${s.blockers[0].message}`, s.blockers);
      }
      if (planHash !== s.planHash) {
        throw new HttpError(409, 'The plan changed since you reviewed it. Please look at the Start New Session tab again.');
      }

      const nextTermId = await termService.ensureTermId(s.nextSession, 'First Term', conn);
      const nextSessionId = await termModel.findSessionId(s.nextSession, conn);
      const batchId = await promotionModel.insertBatch(s.current.sessionId, nextSessionId, actor.id, conn);
      const taken = await promotionModel.allStudentCodes(conn);

      const newCodes = new Map();
      for (const members of groups.values()) {
        members.sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName) || a.dbId - b.dbId);
        const first = members[0];
        const toClass = nameForCode(first.nextClassName);
        const arm = nameForCode(first.nextArmName);
        let serial = 0;
        for (const m of members) {
          let code;
          do { serial += 1; code = `${prefix}/${toClass}/${arm}/${short}/${String(serial).padStart(3, '0')}`; }
          while (taken.has(code.toLowerCase()));
          if (!STUDENT_CODE_RE.test(code)) throw badRequest(`The new Student ID "${code}" has characters that are not allowed. Rename the class or arm.`);
          taken.add(code.toLowerCase());
          newCodes.set(m.dbId, code);
        }
      }

      let promoted = 0; let repeated = 0; let graduated = 0;
      for (const p of s.plan) {
        const snap = {
          studentCode: p.code, fullName: p.name, oldClass: p.className, oldArm: p.armName,
          newClass: null, newArm: null, newCode: null, outcome: p.outcome, average: p.average,
        };
        if (p.outcome === 'graduated') {
          await promotionModel.markGraduated(p.dbId, conn);
          graduated += 1;
        } else {
          const code = newCodes.get(p.dbId);
          await promotionModel.moveStudent(p.dbId, p.nextClassArmId, code, conn);
          await promotionModel.insertIdHistory(p.dbId, p.code, code, nextSessionId, conn);
          await promotionModel.insertEnrolment(p.dbId, nextSessionId, p.nextClassArmId, conn);
          // optional-subject registrations belong to a class and arm, so they are cleared when either changes
          if (p.outcome === 'promoted' || p.nextClassArmId !== p.classArmId) await promotionModel.clearOptional(p.dbId, conn);
          if (p.outcome === 'promoted') promoted += 1; else repeated += 1;
          snap.newClass = p.nextClassName; snap.newArm = p.nextArmName; snap.newCode = code;
        }
        await promotionModel.insertSnapshot(batchId, snap, conn);
      }

      await promotionModel.finishBatch(batchId, { promoted, repeated, graduated }, conn);
      await termModel.setCurrent(nextTermId, conn);
      await activityService.log({
        adminId: actor.id, type: 'school', conn,
        activity: `Started session ${s.nextSession}: ${promoted} promoted, ${repeated} repeating, ${graduated} graduated`,
      });
      return { batchId, fromSession: s.current.session, toSession: s.nextSession, promoted, repeated, graduated };
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'This session has already been closed.');
    throw err;
  }
}

// "Promoted to SS1 B", "Repeating SS1 A", "Graduated"
function placementText(r) {
  const where = [r.new_class_name, r.new_arm_name].filter(Boolean).join(' ');
  if (r.outcome === 'promoted') return `Promoted to ${where}`;
  if (r.outcome === 'repeated') return `Repeating ${where}`;
  return 'Graduated';
}

// old ID -> new ID list, to print and hand out after a promotion
async function idChanges() {
  const batch = await promotionModel.latestBatch();
  if (!batch) return { batch: null, students: [] };
  const rows = await promotionModel.snapshotOfBatch(batch.id);
  return {
    batch: { fromSession: batch.from_session, toSession: batch.to_session, performedAt: batch.performed_at },
    students: rows.map((r) => ({
      name: r.full_name, oldId: r.student_code, newId: r.new_student_code, fromClass: r.old_class_name, fromArm: r.old_arm_name,
      toClass: r.new_class_name, toArm: r.new_arm_name, outcome: r.outcome, average: r.average === null ? null : Number(r.average),
      result: placementText(r),
    })),
  };
}

// ---------- graduates ----------
async function listGraduates() {
  const rows = await promotionModel.listGraduates();
  return {
    graduates: rows.map((g) => ({
      id: g.uid, studentId: g.student_id, name: `${g.first_name} ${g.last_name}`, class: g.class_name, arm: g.arm_name, graduatedAt: g.graduated_at,
    })),
  };
}

async function deleteGraduates({ confirm, studentIds }, actor) {
  if (confirm !== 'DELETE') throw badRequest('Type DELETE to confirm.');
  const count = await withTransaction((conn) => promotionModel.deleteGraduates(studentIds, conn));
  await activityService.log({ adminId: actor.id, type: 'student', activity: `Deleted ${count} graduate record(s) and their results` });
  return { deleted: count };
}

const csvCell = (v) => {
  const t = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

// One CSV with every graduate's results (every session and term), for the school's own records.
async function graduatesCsv() {
  const grads = await promotionModel.listGraduates();
  const wanted = new Map();   // "classId:termId" -> Set(dbId)
  for (const g of grads) {
    const seen = new Set();
    for (const p of await resultModel.historyPairs(g.id)) {
      const key = `${p.class_id}:${p.term_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!wanted.has(key)) wanted.set(key, new Set());
      wanted.get(key).add(g.id);
    }
  }
  const subjectNames = new Set();
  const lines = [];
  for (const [key, ids] of wanted) {
    const [classId, termId] = key.split(':').map(Number);
    const info = await resultModel.termAndClassName(termId, classId);
    const sc = await resultService.termScores(classId, termId);
    for (const stu of sc.students.filter((x) => ids.has(x.dbId))) {
      Object.keys(stu.subjects).forEach((n) => subjectNames.add(n));
      lines.push({ stu, info, total: sc.totalStudents });
    }
  }
  const subjects = [...subjectNames].sort();
  lines.sort((a, b) => a.stu.name.localeCompare(b.stu.name) || a.info.session.localeCompare(b.info.session) || termOrder(a.info.term) - termOrder(b.info.term));
  const header = ['Student ID', 'Name', 'Session', 'Term', 'Class', 'Average', 'Position', 'Out of', 'Status', ...subjects];
  const rows = lines.map(({ stu, info, total }) => [
    stu.studentId, stu.name, info.session, info.term, info.class_name, stu.average, stu.position, total, stu.status,
    ...subjects.map((n) => (stu.subjects[n] ? stu.subjects[n].total : '')),
  ]);
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

module.exports = {
  nextSessionName, shortSession, windowFor, status, listDecisions, setDecisions, listClasses, setClassOrder,
  setExemption, removeExemption, setShuffle, removeShuffle, startNewSession, idChanges, listGraduates, deleteGraduates, graduatesCsv,
};