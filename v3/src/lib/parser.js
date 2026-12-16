'use strict';
/**
 * Matndan test savollarini ajratib olish — AI'siz, tez va bepul.
 *
 * Ikki xil format tushuniladi:
 *
 *   FORMAT A ("ajratkichli", v1/v2 formati)
 *     ++++
 *     Savol matni?
 *     ====
 *     #To'g'ri javob
 *     ====
 *     Boshqa variant
 *
 *   FORMAT B ("raqamli", odatdagi hujjatlarda eng ko'p uchraydigan)
 *     1. Savol matni?
 *     A) variant
 *     B) to'g'ri javob *
 *     C) variant
 *     D) variant
 *
 * To'g'ri javob belgilari: # * + ✓ ✔ ✅ ☑ (+), **qalin**, yoki
 * alohida qatorda "To'g'ri javob: B" / "Javob: 2" / "Дурыс жауап: A".
 *
 * Belgi topilmasa correct = -1 qaytadi — TAXMIN QILINMAYDI.
 * Bunday savollar admin panelida qo'lda belgilanadi.
 */

const { cleanText } = require('./util');

/* ─────────────────────── umumiy yordamchi ─────────────────────── */

const VARIANT_SPLIT_RE = /\n\s*=\s*=\s*=[\s=]*\n/;
const BLOCK_SPLIT_RE = /^[ \t]*\++[ \t]*$/m;

// "A)" "b." "1)" "(A)" "А)" (kirill) kabi tartib prefikslari
const LABEL_PREFIX_RE = /^\s*(?:\(\s*([A-Ha-hА-Ża-żА-Яа-я\d])\s*\)|([A-Ha-hА-Яа-я\d])\s*[).:\]])\s*/;

// "To'g'ri javob: B", "Javob - 2", "Дурыс жауап: A", "Ответ: В"
const ANSWER_HINT_RE = /^\s*(?:to'?g'?ri\s*javob|javob|answer|jawap|d[uú]rıs\s*jawap|дурыс\s*жауап|туўры\s*жуўап|ответ|правильный\s*ответ)\s*[:：\-–—]?\s*\(?\s*([A-Ha-hА-Яа-я\d])\s*\)?\s*\.?\s*$/i;

// Savol boshlanishi: "1." "12)" "№5" "Savol 3:"
const QUESTION_START_RE = /^\s*(?:№\s*)?(\d{1,3})\s*[.)\]]\s*(.+)$/;
const QUESTION_WORD_RE = /^\s*(?:savol|сорақ|вопрос|question)\s*№?\s*(\d{1,3})\s*[.):\-]?\s*(.*)$/i;

const LATIN_LETTERS = 'ABCDEFGHIJ';
const CYRILLIC_LETTERS = 'АБВГДЕЁЖЗИ';

function letterToIndex(ch) {
  const c = String(ch || '').trim();
  if (!c) return -1;
  if (/^\d+$/.test(c)) return parseInt(c, 10) - 1;
  const upper = c.toUpperCase();
  const latin = LATIN_LETTERS.indexOf(upper);
  if (latin >= 0) return latin;
  return CYRILLIC_LETTERS.indexOf(upper);
}

/** Matn boshi/oxiridagi "to'g'ri javob" belgilarini olib tashlaydi. */
function stripCorrectMarkers(raw) {
  let text = String(raw == null ? '' : raw).trim();
  let marked = false;

  for (let pass = 0; pass < 3; pass++) {
    const before = text;

    // Boshidagi belgi: # * + ✓
    const head = text.match(/^\s*(?:[#*+]+|[✓✔✅☑])\s*/);
    if (head && !/^\*\*/.test(text)) {
      marked = true;
      text = text.slice(head[0].length);
    }

    // Oxiridagi belgi: ✓ (+) * #
    const tail = text.match(/\s*(?:[✓✔✅☑]|\(\s*[+✓]\s*\)|[*#+]+)\s*$/);
    if (tail && !/\*\*\s*$/.test(text)) {
      marked = true;
      text = text.slice(0, text.length - tail[0].length);
    }

    // Markdown qalin: **matn**
    const bold = text.match(/^\s*\*\*([\s\S]+?)\*\*\s*$/);
    if (bold) {
      marked = true;
      text = bold[1];
    }

    text = text.trim();
    if (text === before) break;
  }

  return { text, marked };
}

/** Bitta variant qatorini tozalaydi: belgi + tartib prefiksini olib tashlaydi. */
function normalizeVariant(raw) {
  let text = cleanText(raw, 600);
  let marked = false;
  let label = null;

  // Belgi va prefiks har qanday tartibda kelishi mumkin: "# A) javob", "A) **javob**"
  for (let pass = 0; pass < 3; pass++) {
    const before = text;

    const stripped = stripCorrectMarkers(text);
    if (stripped.marked) marked = true;
    text = stripped.text;

    const labelMatch = text.match(LABEL_PREFIX_RE);
    if (labelMatch) {
      if (label === null) label = labelMatch[1] || labelMatch[2];
      const rest = text.slice(labelMatch[0].length).trim();
      // Prefiksni olib tashlagach matn qolmasa — demak bu prefiks emas edi
      if (rest) text = rest;
    }

    text = text.trim();
    if (text === before) break;
  }

  return { text, marked, label };
}

function buildQuestion(questionText, rawVariants, hintIndex) {
  const question = cleanText(questionText, 1500);
  if (!question) return null;

  const variants = [];
  let correct = -1;

  for (const raw of rawVariants) {
    const v = normalizeVariant(raw);
    if (!v.text) continue;
    if (v.marked && correct === -1) correct = variants.length;
    variants.push(v.text);
  }

  if (correct === -1 && Number.isInteger(hintIndex) && hintIndex >= 0 && hintIndex < variants.length) {
    correct = hintIndex;
  }
  if (variants.length < 2) return null;
  if (variants.length > 10) return null;

  return { question, variants, correct };
}

/* ─────────────────────── FORMAT A: ajratkichli ─────────────────────── */

function parseDelimitedBlock(block) {
  const parts = ('\n' + block + '\n').split(VARIANT_SPLIT_RE).map(p => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;

  const rawVariants = [];
  let hintIndex = -1;

  for (let i = 1; i < parts.length; i++) {
    const hint = parts[i].match(ANSWER_HINT_RE);
    if (hint) { hintIndex = letterToIndex(hint[1]); continue; }
    rawVariants.push(parts[i]);
  }

  return buildQuestion(stripCorrectMarkers(parts[0]).text, rawVariants, hintIndex);
}

function parseDelimited(text) {
  const blocks = text.split(BLOCK_SPLIT_RE).map(b => b.trim()).filter(Boolean);
  const questions = [];
  let skipped = 0;

  for (const block of blocks) {
    if (!VARIANT_SPLIT_RE.test('\n' + block + '\n')) { skipped++; continue; }
    const parsed = parseDelimitedBlock(block);
    if (parsed) questions.push(parsed); else skipped++;
  }
  return { questions, skipped };
}

/* ─────────────────────── FORMAT B: raqamli ─────────────────────── */

/** Qator variant qatoriga o'xshaydimi? ("A) ...", "1. ..." emas — u savol bo'lishi mumkin) */
function looksLikeVariantLine(line) {
  const stripped = stripCorrectMarkers(line).text;
  const m = stripped.match(LABEL_PREFIX_RE);
  if (!m) return false;
  const label = (m[1] || m[2] || '').toUpperCase();
  // Faqat harfli prefiks ishonchli variant belgisi (raqamli savol bilan chalkashadi)
  return /^[A-HА-Я]$/.test(label);
}

function looksLikeQuestionLine(line) {
  return QUESTION_START_RE.test(line) || QUESTION_WORD_RE.test(line);
}

function parseNumbered(text) {
  const lines = text.split('\n').map(l => l.replace(/\s+$/, ''));
  const questions = [];
  let skipped = 0;

  let current = null; // {questionLines:[], variants:[], hintIndex}

  const flush = () => {
    if (!current) return;
    const built = buildQuestion(current.questionLines.join(' '), current.variants, current.hintIndex);
    if (built) questions.push(built); else if (current.questionLines.join('').trim()) skipped++;
    current = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const hint = trimmed.match(ANSWER_HINT_RE);
    if (hint && current) { current.hintIndex = letterToIndex(hint[1]); continue; }

    if (looksLikeVariantLine(trimmed) && current) {
      current.variants.push(trimmed);
      continue;
    }

    const qWord = trimmed.match(QUESTION_WORD_RE);
    const qNum = trimmed.match(QUESTION_START_RE);

    if (qWord || qNum) {
      // Yangi savol boshlandi — oldingisini yakunlaymiz
      flush();
      const body = qWord ? (qWord[2] || '') : qNum[2];
      current = { questionLines: body ? [body] : [], variants: [], hintIndex: -1 };
      continue;
    }

    if (current) {
      // Variantlar boshlangan bo'lsa — bu oldingi variantning davomi
      if (current.variants.length) {
        current.variants[current.variants.length - 1] += ' ' + trimmed;
      } else {
        current.questionLines.push(trimmed);
      }
    }
  }
  flush();

  return { questions, skipped };
}

/* ─────────────────────── umumiy kirish nuqtasi ─────────────────────── */

/**
 * @returns {{questions: Array, skipped: number, format: string}}
 */
function parseTestText(raw) {
  const text = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n');
  if (!text.trim()) return { questions: [], skipped: 0, format: 'none' };

  // 1) Ajratkichli format — eng ishonchli, avval shuni sinaymiz
  if (VARIANT_SPLIT_RE.test(text)) {
    const a = parseDelimited(text);
    if (a.questions.length) return { ...a, format: 'delimited' };
  }

  // 2) Raqamli format
  const b = parseNumbered(text);
  if (b.questions.length) return { ...b, format: 'numbered' };

  return { questions: [], skipped: b.skipped, format: 'none' };
}

/** Natijani qisqacha tavsiflash (Telegram va admin panel uchun) */
function describeQuestions(questions) {
  const byVariants = {};
  let unmarked = 0;
  for (const q of questions) {
    byVariants[q.variants.length] = (byVariants[q.variants.length] || 0) + 1;
    if (q.correct < 0) unmarked++;
  }
  const lines = Object.entries(byVariants)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .map(([vars, num]) => `${num} ta savol — ${vars} variantli`);
  return { byVariants, unmarked, lines };
}

module.exports = {
  parseTestText,
  parseDelimited,
  parseNumbered,
  normalizeVariant,
  stripCorrectMarkers,
  letterToIndex,
  describeQuestions
};
