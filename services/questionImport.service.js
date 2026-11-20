const mammoth = require('mammoth');
const env = require('../config/env');
const { badRequest, unprocessable } = require('../utils/errors');
const examService = require('./exam.service');

// ------------------------------------------------------------------
// 1. Extract raw text from the uploaded PDF / Word file
// ------------------------------------------------------------------
// The file's real type must match its extension (don't trust names or MIME types alone).
function assertRealFormat(file) {
  const head = file.buffer.subarray(0, 5).toString('latin1');
  const isPdf = head.startsWith('%PDF');
  const isZip = head.startsWith('PK');
  const name = (file.originalname || '').toLowerCase();
  if ((name.endsWith('.pdf') && !isPdf) || (name.endsWith('.docx') && !isZip)) {
    throw badRequest('That file is not a valid PDF or Word document.');
  }
}

async function extractText(file) {
  assertRealFormat(file);
  const name = (file.originalname || '').toLowerCase();
  if (name.endsWith('.docx')) {
    const out = await mammoth.extractRawText({ buffer: file.buffer });
    return out.value || '';
  }
  if (name.endsWith('.pdf')) {
    const { PDFParse } = require('pdf-parse');
    const parser = new PDFParse({ data: new Uint8Array(file.buffer) });
    try {
      const out = await parser.getText();
      return out.text || '';
    } finally {
      await parser.destroy().catch(() => {});
    }
  }
  throw badRequest('Only PDF and Word (.docx) files are supported.');
}

// ------------------------------------------------------------------
// 2. Rule-based parser (always available, no API key needed)
//    Understands:   1. Question ...        A. option   B) option ...
//                   Answer: C    (or "Ans: C", "Correct answer: C")
//                   plus an optional answer-key block at the end ("1. C  2. B ...")
// ------------------------------------------------------------------
const QUESTION_RE = /^\s*(?:Q(?:uestion)?\.?\s*)?(\d{1,3})\s*[.):\-]\s*(\S.*)$/i;
const OPTION_RE = /^\s*\(?([A-Da-d])\s*[.):\]]\s*(\S.*)$/;
const ANSWER_RE = /^\s*(?:correct\s+)?(?:answer|ans|key)\s*(?:is)?\s*[:\-=]?\s*\(?([A-Da-d])\)?\b/i;
const KEY_HEADER_RE = /^\s*(?:answers?|answer\s*key|marking\s*scheme|key)\s*[:\-]?\s*$/i;

// "A. 3  B. 4  C. 5  D. 6" on one line → separate options
function splitInlineOptions(line) {
  const matches = [...line.matchAll(/(?:^|\s)\(?([A-Da-d])[.)]\s+/g)];
  if (matches.length < 2) return null;
  const parts = [];
  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : line.length;
    parts.push({ key: matches[i][1].toUpperCase(), text: line.slice(start, end).trim() });
  }
  return parts;
}

function parseObjective(text) {
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const questions = [];
  let cur = null;
  let lastOpt = null;
  let keyMode = false;
  const keyMap = {};

  const push = () => { if (cur) questions.push(cur); cur = null; lastOpt = null; };

  for (const line of lines) {
    if (KEY_HEADER_RE.test(line) && questions.length) { push(); keyMode = true; continue; }
    if (keyMode) {
      for (const m of line.matchAll(/(\d{1,3})\s*[.:\-)]?\s*\(?([A-Da-d])\)?(?=\s|,|;|$)/g)) {
        keyMap[Number(m[1])] = m[2].toUpperCase();
      }
      continue;
    }

    const ans = ANSWER_RE.exec(line);
    if (ans && cur) { cur.correctOption = ans[1].toUpperCase(); lastOpt = null; continue; }

    const inline = cur && splitInlineOptions(line);
    if (inline) { inline.forEach((o) => { cur.options[o.key] = o.text; }); lastOpt = inline[inline.length - 1].key; continue; }

    const opt = cur && OPTION_RE.exec(line);
    if (opt) { lastOpt = opt[1].toUpperCase(); cur.options[lastOpt] = opt[2].trim(); continue; }

    const q = QUESTION_RE.exec(line);
    // a numbered line only starts a new question if it is not an answer-key style "3. C"
    if (q && !/^[A-Da-d]$/.test(q[2].trim())) {
      push();
      cur = { number: Number(q[1]), text: q[2].trim(), options: { A: '', B: '', C: '', D: '' }, correctOption: '' };
      continue;
    }

    // continuation line
    if (cur) {
      if (lastOpt) cur.options[lastOpt] = `${cur.options[lastOpt]} ${line}`.trim();
      else cur.text = `${cur.text} ${line}`.trim();
    }
  }
  push();

  return questions.map((q) => ({
    text: q.text,
    options: q.options,
    correctOption: q.correctOption || keyMap[q.number] || '',
  }));
}

function parseTheory(text) {
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const out = [];
  let cur = null;
  for (const line of lines) {
    const q = QUESTION_RE.exec(line);
    if (q) { if (cur) out.push(cur); cur = { text: q[2].trim() }; }
    else if (cur) cur.text = `${cur.text} ${line}`.trim();
  }
  if (cur) out.push(cur);
  return out;
}

// ------------------------------------------------------------------
// 3. Optional AI refinement (set ANTHROPIC_API_KEY). Always falls back
//    to the rule-based parser, and the teacher reviews everything anyway.
// ------------------------------------------------------------------
// ------------------------------------------------------------------
// 3. AI extraction (OpenRouter → free DeepSeek models).
//    Set OPENROUTER_API_KEY. Always falls back to the rule-based parser,
//    and the teacher reviews everything before it is saved.
// ------------------------------------------------------------------
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

function buildPrompt(text, type, trueOrFalse) {
  if (type === 'OBJ') {
    return `You extract multiple-choice exam questions from a document.
Return ONLY a JSON array (no prose, no code fences) in exactly this shape:
[{"text": "...", "options": {"A": "...", "B": "...", "C": "...", "D": "..."}, "correctOption": "A"}]
Rules:
- One entry per numbered question, in document order. Keep the original wording; do not rewrite or fix it.
- ${trueOrFalse ? 'These are True/False questions: use options A (True) and B (False) only, leave C and D empty.' : 'Use options A to D exactly as written in the document.'}
- correctOption is the single letter A-D. Take it from "Answer:" lines under a question, or from an answer key / marking scheme (for example "1. C  2. B") anywhere in the document.
- If the correct answer is not stated anywhere, use "" for correctOption. Never guess.
- Ignore headings, instructions, page numbers and the answer key itself (they are not questions).

DOCUMENT:
${text}`;
  }
  return `You extract theory (essay-style) exam questions from a document.
Return ONLY a JSON array (no prose, no code fences) in exactly this shape:
[{"text": "..."}]
Rules:
- One entry per MAIN numbered question (1, 2, 3 ...), in document order.
- A main question can have child parts, for example (a), (b), (c) or i, ii, iii, up to about 8 parts.
  Keep ALL of its child parts inside the SAME entry's "text": the main question first, then each part on its own line (use \\n), exactly as written.
- Never turn a child part into its own entry.
- Keep the original wording and any marks shown, e.g. "(5 marks)". Do not answer the questions.
- Ignore headings, general instructions and page numbers.

DOCUMENT:
${text}`;
}

// Models sometimes wrap JSON in <think> blocks or code fences, or get cut off mid-answer.
function parseModelJson(content) {
  const raw = String(content || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?/gi, '')
    .trim();
  const start = raw.indexOf('[');
  if (start === -1) return null;
  const body = raw.slice(start);

  try {
    return JSON.parse(body.slice(0, body.lastIndexOf(']') + 1));
  } catch { /* maybe truncated — keep going */ }

  // Truncated output: drop the unfinished last item and close the array.
  const re = /\}\s*,\s*\{/g;
  let last = -1;
  let m;
  while ((m = re.exec(body))) last = m.index;
  if (last === -1) return null;
  try {
    return JSON.parse(`${body.slice(0, last + 1)}]`);
  } catch {
    return null;
  }
}

async function callOpenRouter(model, prompt) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  try {
    const res = await fetch(OPENROUTER_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': env.APP_URL,
        'X-Title': 'CBT System',
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 12000,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) throw new Error(`OpenRouter ${model} failed (${res.status})`);
    const data = await res.json();
    return data.choices?.[0]?.message?.content || '';
  } finally {
    clearTimeout(timer);
  }
}

async function aiExtract(text, type, trueOrFalse) {
  if (!env.OPENROUTER_API_KEY) return null;
  const prompt = buildPrompt(text.slice(0, 60000), type, trueOrFalse);

  for (const model of env.OPENROUTER_MODELS) {
    try {
      const arr = parseModelJson(await callOpenRouter(model, prompt));
      const valid = Array.isArray(arr)
        ? arr.filter((q) => q && typeof q === 'object' && String(q.text || '').trim())
        : [];
      if (valid.length) return valid;
      console.warn(`AI extraction: ${model} returned nothing usable, trying next model.`);
    } catch (err) {
      console.warn(`AI extraction: ${err.message}`);
    }
  }
  return null; // → rule-based parser takes over
}

// ------------------------------------------------------------------
// PUBLIC: preview only — nothing is saved until the teacher confirms.
// ------------------------------------------------------------------
async function previewImport(rawExamId, file) {
  if (!file) throw badRequest('Please choose a PDF or Word file to upload.');
  const { t, row } = await examService.loadRow(rawExamId);

  const text = (await extractText(file)).trim();
  if (!text) throw unprocessable('Could not read any text from that file. Is it a scanned image?');

  let questions = await aiExtract(text, t.type, !!row.true_or_false);
  let method = 'ai';
  if (!questions || !questions.length) {
    questions = t.type === 'OBJ' ? parseObjective(text) : parseTheory(text);
    method = 'rules';
  }
  if (!questions.length) {
    throw unprocessable('No questions were found. Number them like "1. Question text" with options "A. ..." underneath.');
  }

  const cleaned = questions.map((q) => {
    if (t.type === 'THEORY') return { text: String(q.text || '').trim() };
    const o = q.options || {};
    return {
      text: String(q.text || '').trim(),
      options: { A: o.A || '', B: o.B || '', C: o.C || '', D: o.D || '' },
      correctOption: String(q.correctOption || '').toUpperCase().slice(0, 1),
    };
  }).filter((q) => q.text);

  const room = row.total_question_set - row.uploaded;
  return {
    preview: cleaned,
    method,
    room,
    warning: cleaned.length > room
      ? `Found ${cleaned.length} questions but this exam only has room for ${room} more. Remove the extras before confirming.`
      : null,
  };
}

module.exports = { previewImport, parseObjective, parseTheory };