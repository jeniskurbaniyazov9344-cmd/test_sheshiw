const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
require('dotenv').config();

const app = express();
app.set('trust proxy', true);

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '123admin';
const APP_URL = process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || '';
const SELF_PING_INTERVAL_MIN = parseInt(process.env.SELF_PING_INTERVAL_MINUTES, 10) || 10;
const ENABLE_SELF_PING = process.env.ENABLE_SELF_PING !== 'false';
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_ADMIN_CHAT_ID = process.env.TELEGRAM_ADMIN_CHAT_ID || '';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
// Modellar navbati: birinchisi band/limitda bo'lsa, keyingisiga o'tadi.
const GEMINI_MODELS = (process.env.GEMINI_MODELS || 'gemini-3.7-flash,gemini-3.6-flash,gemini-3.5-flash,gemini-3.5-flash-lite')
  .split(',').map(m => m.trim()).filter(Boolean);
const GEMINI_MODEL = GEMINI_MODELS[0];

// Middleware
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: "Notog'ri so'rov formati (JSON)" });
  }
  next(err);
});
app.use(express.static(path.join(__dirname, 'public')));

// File paths
const DATA_DIR = path.join(__dirname, 'data');
const TESTS_FILE = path.join(DATA_DIR, 'datas.json');
const RESULTS_FILE = path.join(DATA_DIR, 'savee.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(BACKUPS_DIR)) fs.mkdirSync(BACKUPS_DIR, { recursive: true });

// Server state for metrics & self-ping
const serverStats = {
  startedAt: new Date().toISOString(),
  pingCount: 0,
  lastPingTime: null,
  lastPingStatus: 'none',
  pingErrors: 0,
  lastError: null
};

// ==================== STORAGE ====================
// MONGODB_URI berilgan bo'lsa — ma'lumot MongoDB'da saqlanadi (Render'da deploy
// qilinganda o'chib ketmaydi). Berilmasa — oddiy fayllarda (lokal ish uchun).
const MONGODB_URI = process.env.MONGODB_URI || '';
const MONGODB_DB = process.env.MONGODB_DB || 'test_platform';
const useMongo = !!MONGODB_URI;

const DOC_KEYS = {
  [TESTS_FILE]: 'tests',
  [RESULTS_FILE]: 'results',
  [SETTINGS_FILE]: 'settings'
};

let mongoCollection = null;
const memoryStore = new Map();

async function initMongo() {
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  await client.connect();
  mongoCollection = client.db(MONGODB_DB).collection('storage');

  for (const [file, key] of Object.entries(DOC_KEYS)) {
    const doc = await mongoCollection.findOne({ _id: key });
    if (doc) {
      memoryStore.set(file, doc.data);
    } else if (fs.existsSync(file)) {
      // Birinchi ishga tushirish: mavjud fayldan bazaga ko'chiramiz
      const seed = JSON.parse(fs.readFileSync(file, 'utf8') || 'null');
      if (seed) {
        memoryStore.set(file, seed);
        await mongoCollection.updateOne({ _id: key }, { $set: { data: seed } }, { upsert: true });
        console.log(`[MongoDB] ${key} fayldan bazaga ko'chirildi`);
      }
    }
  }
  console.log(`[MongoDB] Ulandi — ma'lumot bazada saqlanadi (${MONGODB_DB})`);
}

function persistToMongo(key, data) {
  if (!mongoCollection) return;
  mongoCollection.updateOne({ _id: key }, { $set: { data, updatedAt: new Date() } }, { upsert: true })
    .catch(err => console.error(`[MongoDB yozish xatosi: ${key}]`, err.message));
}

function readJSON(file, defaultVal = []) {
  if (useMongo && DOC_KEYS[file]) {
    const cached = memoryStore.get(file);
    return cached === undefined ? defaultVal : cached;
  }
  try {
    if (!fs.existsSync(file)) return defaultVal;
    const content = fs.readFileSync(file, 'utf8');
    return JSON.parse(content || 'null') ?? defaultVal;
  } catch (err) {
    console.error(`[Error reading ${file}]:`, err.message);
    return defaultVal;
  }
}

function writeJSON(file, data) {
  if (useMongo && DOC_KEYS[file]) {
    memoryStore.set(file, data);
    persistToMongo(DOC_KEYS[file], data);
    return true;
  }
  try {
    const tmpFile = `${file}.tmp.${Date.now()}`;
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpFile, file);
    return true;
  } catch (err) {
    console.error(`[Error writing ${file}]:`, err.message);
    return false;
  }
}

function createAutoBackup() {
  try {
    const backup = {
      timestamp: new Date().toISOString(),
      tests: readJSON(TESTS_FILE, []),
      results: readJSON(RESULTS_FILE, []),
      settings: readJSON(SETTINGS_FILE, {})
    };
    writeJSON(path.join(BACKUPS_DIR, 'backup_latest.json'), backup);
  } catch (err) {
    console.error('[AutoBackup Error]:', err.message);
  }
}

// Default settings
const DEFAULT_SETTINGS = {
  randomQuestions: true,
  randomVariants: true,
  timerSeconds: 60,
  showMemorize: true,
  showAnswers: true,
  antiCopy: true
};

if (!fs.existsSync(SETTINGS_FILE)) {
  writeJSON(SETTINGS_FILE, DEFAULT_SETTINGS);
}
function getSettings() {
  return { ...DEFAULT_SETTINGS, ...readJSON(SETTINGS_FILE, DEFAULT_SETTINGS) };
}

// ==================== ADMIN AUTH ====================
const ADMIN_TOKENS = new Map(); // token -> expiresAt
const TOKEN_TTL_MS = 6 * 60 * 60 * 1000; // 6 soat

function requireAdmin(req, res, next) {
  const token = req.headers['x-admin-token'] || req.query.token;
  if (token && ADMIN_TOKENS.has(token)) {
    const exp = ADMIN_TOKENS.get(token);
    if (Date.now() < exp) {
      ADMIN_TOKENS.set(token, Date.now() + TOKEN_TTL_MS);
      return next();
    }
    ADMIN_TOKENS.delete(token);
  }
  return res.status(401).json({ error: 'Ruxsat etilmagan (Unauthorized)' });
}

// Brute-force himoyasi
const loginAttempts = new Map(); // ip -> {count, lockUntil}
function loginIsLocked(ip) {
  const rec = loginAttempts.get(ip);
  return !!(rec && rec.lockUntil && Date.now() < rec.lockUntil);
}
function recordLoginFailure(ip) {
  const rec = loginAttempts.get(ip) || { count: 0, lockUntil: 0 };
  rec.count++;
  if (rec.count >= 5) {
    rec.lockUntil = Date.now() + 15 * 60 * 1000;
    rec.count = 0;
  }
  loginAttempts.set(ip, rec);
}
function recordLoginSuccess(ip) {
  loginAttempts.delete(ip);
}

setInterval(() => {
  const now = Date.now();
  for (const [token, exp] of ADMIN_TOKENS) if (now > exp) ADMIN_TOKENS.delete(token);
  for (const [ip, rec] of loginAttempts) if (rec.lockUntil && now > rec.lockUntil) loginAttempts.delete(ip);
}, 10 * 60 * 1000);

app.post('/api/admin/login', (req, res) => {
  const ip = req.ip || 'unknown';
  if (loginIsLocked(ip)) {
    return res.status(429).json({ error: "Juda ko'p urinish. 15 daqiqadan so'ng qayta urining." });
  }
  const { password } = req.body || {};
  if (password !== ADMIN_PASSWORD) {
    recordLoginFailure(ip);
    return res.status(401).json({ error: "Parol noto'g'ri" });
  }
  recordLoginSuccess(ip);
  const token = crypto.randomBytes(24).toString('hex');
  ADMIN_TOKENS.set(token, Date.now() + TOKEN_TTL_MS);
  res.json({ success: true, token });
});

// ==================== TEST SESSIONS (server-side grading) ====================
// Javob kaliti (correct index) foydalanuvchi brauzeriga hech qachon test
// tugamaguncha yuborilmaydi — shu orqali savollar bazasi "ochilib" ketmaydi.
const testSessions = new Map();
const SESSION_TTL_MS = 3 * 60 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [id, s] of testSessions) if (now - s.startedAt > SESSION_TTL_MS) testSessions.delete(id);
}, 30 * 60 * 1000);

function shuffle(arr) {
  const b = [...arr];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

function sanitizeName(name) {
  return String(name || '').trim().slice(0, 80);
}

// ==================== MATNDAN SAVOL AJRATIB OLISH (AI-siz) ====================
// v1 formati: ++++ savol ajratkichi, ==== variant ajratkichi, # to'g'ri javob.
// Qo'shimcha: **qalin**, A)/B)/1. kabi prefikslar, "Javob: B" ko'rinishidagi ko'rsatmalar.

const VARIANT_SPLIT_RE = /\n\s*=\s*=\s*=[\s=]*\n/;
const LABEL_PREFIX_RE = /^\s*(?:\(?[A-HA-Ja-jА-Яа-я]\)|[A-HA-Ja-jА-Яа-я][).:]|\d+[).:])\s*/;
const ANSWER_HINT_RE = /^\s*(?:to'?g'?ri\s*javob|javob|answer|jawap|дурыс\s*жауап|ответ)\s*[:：-]?\s*([A-Ha-h\d])\s*$/i;

function stripCorrectMarkers(raw) {
  let text = String(raw).trim();
  let marked = false;
  // Boshidagi # yoki * belgisi
  const hashMatch = text.match(/^\s*[#*+]+\s*/);
  if (hashMatch) { marked = true; text = text.slice(hashMatch[0].length); }
  // Oxiridagi belgilar: ✓ ✅ (+) *
  const tailMatch = text.match(/\s*(?:[✓✔✅☑]|\(\s*\+\s*\)|\*+)\s*$/);
  if (tailMatch) { marked = true; text = text.slice(0, text.length - tailMatch[0].length); }
  // Markdown qalin: **matn**
  const boldMatch = text.match(/^\s*\*\*([\s\S]+?)\*\*\s*$/);
  if (boldMatch) { marked = true; text = boldMatch[1]; }
  return { text: text.trim(), marked };
}

function normalizeVariant(raw) {
  let text = String(raw).replace(/\s+/g, ' ').trim();
  let marked = false;

  // Belgi va A)/1. prefiksi har qanday tartibda kelishi mumkin ("# A) javob", "A) **javob**"),
  // shuning uchun ikkalasini navbatma-navbat tozalaymiz.
  for (let i = 0; i < 3; i++) {
    const stripped = stripCorrectMarkers(text);
    if (stripped.marked) marked = true;
    const withoutLabel = stripped.text.replace(LABEL_PREFIX_RE, '').trim();
    const next = withoutLabel || stripped.text;
    if (next === text) break;
    text = next;
  }
  return { text: text.trim(), marked };
}

function letterToIndex(ch) {
  const c = String(ch).trim();
  if (/^\d$/.test(c)) return parseInt(c, 10) - 1;
  const upper = c.toUpperCase();
  const latin = 'ABCDEFGH'.indexOf(upper);
  if (latin >= 0) return latin;
  const cyr = 'АБВГДЕЁЖ'.indexOf(upper);
  return cyr;
}

function parseQuestionBlock(block) {
  const parts = ('\n' + block + '\n').split(VARIANT_SPLIT_RE).map(p => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;

  const questionText = stripCorrectMarkers(parts[0]).text.replace(/\s+/g, ' ').trim();
  if (!questionText) return null;

  const variants = [];
  let correct = -1;
  let hintIndex = -1;

  for (let i = 1; i < parts.length; i++) {
    const hint = parts[i].match(ANSWER_HINT_RE);
    if (hint) { hintIndex = letterToIndex(hint[1]); continue; }
    const v = normalizeVariant(parts[i]);
    if (!v.text) continue;
    if (v.marked && correct === -1) correct = variants.length;
    variants.push(v.text);
  }

  if (correct === -1 && hintIndex >= 0 && hintIndex < variants.length) correct = hintIndex;
  if (variants.length < 2) return null;
  return { question: questionText, variants, correct };
}

function parseTestText(raw) {
  const text = String(raw).replace(/\r\n/g, '\n');
  const blocks = text.split(/^\s*\++\s*$/m).map(b => b.trim()).filter(Boolean);
  const questions = [];
  let skipped = 0;
  for (const block of blocks) {
    if (!VARIANT_SPLIT_RE.test('\n' + block + '\n')) { skipped++; continue; }
    const parsed = parseQuestionBlock(block);
    if (parsed) questions.push(parsed); else skipped++;
  }
  return { questions, skipped };
}

// ==================== PUBLIC API ====================
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    time: new Date().toISOString(),
    uptimeSec: Math.round(process.uptime())
  });
});

app.get('/api/meta', (req, res) => {
  const tests = readJSON(TESTS_FILE, []);
  const results = readJSON(RESULTS_FILE, []);
  const settings = getSettings();
  res.json({
    questionsCount: tests.length,
    resultsCount: results.length,
    timerSeconds: settings.timerSeconds,
    antiCopy: settings.antiCopy
  });
});

app.post('/api/test/start', (req, res) => {
  const name = sanitizeName(req.body && req.body.name);
  let count = parseInt(req.body && req.body.count, 10);
  if (!name) return res.status(400).json({ error: 'Ism kiritilmagan' });

  const tests = readJSON(TESTS_FILE, []);
  if (!tests.length) return res.status(400).json({ error: "Testlar hali kiritilmagan" });

  const settings = getSettings();
  if (!Number.isFinite(count) || count <= 0) count = tests.length;
  count = Math.min(count, tests.length);

  let pool = settings.randomQuestions ? shuffle(tests) : [...tests];
  pool = pool.slice(0, count);

  const sessionQuestions = pool.map(q => {
    if (!settings.randomVariants) return { question: q.question, variants: [...q.variants], correct: q.correct };
    const vs = q.variants.map((text, i) => ({ text, isCorrect: i === q.correct }));
    const sh = shuffle(vs);
    return { question: q.question, variants: sh.map(v => v.text), correct: sh.findIndex(v => v.isCorrect) };
  });

  const sessionId = crypto.randomUUID();
  testSessions.set(sessionId, {
    name,
    questions: sessionQuestions,
    startedAt: Date.now()
  });

  res.json({
    sessionId,
    name,
    timerSeconds: settings.timerSeconds,
    showAnswers: !!settings.showAnswers,
    showMemorize: !!settings.showMemorize,
    questions: sessionQuestions.map(q => ({ question: q.question, variants: q.variants }))
  });
});

app.post('/api/test/answer', (req, res) => {
  const { sessionId, index, variantIndex } = req.body || {};
  const session = testSessions.get(sessionId);
  if (!session) return res.status(404).json({ error: 'Sessiya topilmadi yoki muddati tugagan' });
  const q = session.questions[index];
  if (!q) return res.status(400).json({ error: "Noto'g'ri savol raqami" });
  res.json({ correct: variantIndex === q.correct, correctIndex: q.correct });
});

app.post('/api/test/finish', async (req, res) => {
  const { sessionId, answers } = req.body || {};
  const session = testSessions.get(sessionId);
  if (!session) return res.status(404).json({ error: "Sessiya topilmadi yoki muddati tugagan. Qaytadan boshlang." });

  const ansArr = Array.isArray(answers) ? answers : [];
  let correct = 0;
  session.questions.forEach((q, i) => { if (ansArr[i] === q.correct) correct++; });
  const total = session.questions.length;
  const pct = total ? Math.round((correct / total) * 100) : 0;
  const elapsedSec = Math.max(0, Math.round((Date.now() - session.startedAt) / 1000));
  const mins = Math.floor(elapsedSec / 60), secs = elapsedSec % 60;
  const timeStr = mins > 0 ? `${mins} daqiqa ${secs} soniya` : `${secs} soniya`;

  const result = {
    name: session.name,
    correct,
    total,
    pct,
    time: timeStr,
    date: new Date().toLocaleString('uz-UZ'),
    timestamp: Date.now()
  };

  const results = readJSON(RESULTS_FILE, []);
  results.push(result);
  writeJSON(RESULTS_FILE, results);
  createAutoBackup();

  const settings = getSettings();
  const memorize = settings.showMemorize
    ? session.questions.map((q, i) => ({ question: q.question, variants: q.variants, correct: q.correct, userAnswer: ansArr[i] }))
    : null;

  testSessions.delete(sessionId);
  res.json({ success: true, result, memorize });

  notifyTelegramResult(result).catch(err => console.error('[Telegram notify error]', err.message));
});

// ==================== ADMIN API ====================
app.get('/api/admin/tests', requireAdmin, (req, res) => {
  res.json(readJSON(TESTS_FILE, []));
});

app.post('/api/admin/tests', requireAdmin, (req, res) => {
  const { questions, mode } = req.body || {};
  if (!Array.isArray(questions) || !questions.length) {
    return res.status(400).json({ error: "Savollar yuborilmagan" });
  }
  const valid = questions.every(q => q && typeof q.question === 'string' && Array.isArray(q.variants) && q.variants.length >= 2 && Number.isInteger(q.correct) && q.correct >= 0 && q.correct < q.variants.length);
  if (!valid) return res.status(400).json({ error: "Savollar formati noto'g'ri" });

  let all;
  if (mode === 'replace') {
    all = questions;
  } else {
    all = readJSON(TESTS_FILE, []).concat(questions);
  }
  writeJSON(TESTS_FILE, all);
  createAutoBackup();
  res.json({ success: true, total: all.length });
});

app.delete('/api/admin/tests', requireAdmin, (req, res) => {
  writeJSON(TESTS_FILE, []);
  createAutoBackup();
  res.json({ success: true });
});

app.get('/api/admin/results', requireAdmin, (req, res) => {
  res.json(readJSON(RESULTS_FILE, []));
});

app.delete('/api/admin/results', requireAdmin, (req, res) => {
  writeJSON(RESULTS_FILE, []);
  createAutoBackup();
  res.json({ success: true });
});

app.get('/api/admin/settings', requireAdmin, (req, res) => {
  res.json(getSettings());
});

app.post('/api/admin/settings', requireAdmin, (req, res) => {
  const incoming = req.body || {};
  const merged = { ...getSettings(), ...incoming };
  writeJSON(SETTINGS_FILE, merged);
  res.json({ success: true, settings: merged });
});

app.get('/api/admin/status', requireAdmin, (req, res) => {
  res.json({
    server: serverStats,
    selfPing: { enabled: ENABLE_SELF_PING, intervalMin: SELF_PING_INTERVAL_MIN, appUrl: APP_URL || null },
    telegram: { configured: !!(TELEGRAM_BOT_TOKEN && TELEGRAM_ADMIN_CHAT_ID) },
    gemini: { configured: !!GEMINI_API_KEY, model: GEMINI_MODEL }
  });
});

app.post('/api/admin/ai-generate', requireAdmin, async (req, res) => {
  try {
    const { text, count } = req.body || {};
    if (!text || !String(text).trim()) return res.status(400).json({ error: "Matn kiritilmagan" });
    if (!GEMINI_API_KEY) return res.status(400).json({ error: "GEMINI_API_KEY sozlanmagan (.env fayliga qo'shing)" });
    const n = Math.min(Math.max(parseInt(count, 10) || 10, 1), 30);
    const trimmed = String(text).trim().slice(0, 12000);
    const questions = await generateQuestionsWithGemini(trimmed, n);
    if (!questions.length) return res.status(422).json({ error: "AI savol yarata olmadi. Matnni to'liqroq kiriting." });
    res.json({ success: true, questions });
  } catch (err) {
    console.error('[AI Generate Error]:', err.message);
    res.status(500).json({ error: err.message || 'Server xatosi' });
  }
});

// Tayyor (allaqachon yozilgan) savol-variant matnini tahlil qilib, tuzilmaga soladi.
// Yangi savol o'ylab topmaydi — faqat matndagi mavjud savol/variant/belgilarni aniqlaydi.
app.post('/api/admin/import', requireAdmin, async (req, res) => {
  try {
    const { text } = req.body || {};
    if (!text || !String(text).trim()) return res.status(400).json({ error: "Matn kiritilmagan" });
    const trimmed = String(text).trim().slice(0, 40000);

    const local = parseTestText(trimmed);
    if (local.questions.length) {
      return res.json({
        success: true,
        source: 'parser',
        questions: local.questions,
        skipped: local.skipped
      });
    }

    if (!GEMINI_API_KEY) {
      return res.status(422).json({ error: "Matndan savol ajratib bo'lmadi. Formatni tekshiring (++++ va ==== ajratkichlari) yoki GEMINI_API_KEY sozlang." });
    }
    const questions = await importQuestionsWithGemini(trimmed.slice(0, 20000));
    if (!questions.length) return res.status(422).json({ error: "Savol topilmadi. Matn formatini tekshiring." });
    res.json({ success: true, source: 'ai', questions, skipped: 0 });
  } catch (err) {
    console.error('[Import Error]:', err.message);
    res.status(500).json({ error: err.message || 'Server xatosi' });
  }
});

// ==================== GEMINI AI ====================
const QUESTIONS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    questions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          question: { type: 'STRING' },
          variants: { type: 'ARRAY', items: { type: 'STRING' } },
          correct: { type: 'INTEGER' }
        },
        required: ['question', 'variants', 'correct']
      }
    }
  },
  required: ['questions']
};

// Gemini sarflov hisobi (kunlik, serverda saqlanadi)
const USAGE_FILE = path.join(DATA_DIR, 'gemini_usage.json');
function todayKey() { return new Date().toISOString().slice(0, 10); }
function readUsage() {
  const usage = readJSON(USAGE_FILE, {});
  return (usage && usage.date === todayKey()) ? usage : { date: todayKey(), models: {}, errors: 0, tokens: 0 };
}
function recordUsage(model, ok, tokens = 0) {
  const usage = readUsage();
  usage.models[model] = (usage.models[model] || 0) + 1;
  if (!ok) usage.errors++;
  usage.tokens += tokens;
  writeJSON(USAGE_FILE, usage);
}

function isQuotaOrOverloadError(status, message) {
  if (status === 429 || status === 503 || status === 500) return true;
  const m = String(message || '').toLowerCase();
  return m.includes('quota') || m.includes('overload') || m.includes('rate limit') || m.includes('exhausted');
}

async function callGemini(parts, { allowUnmarked = false } = {}) {
  let lastError = null;

  for (const model of GEMINI_MODELS) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: { responseMimeType: 'application/json', responseSchema: QUESTIONS_SCHEMA }
        })
      });
      const data = await response.json();

      if (!response.ok) {
        const message = (data && data.error && data.error.message) || `Gemini xatosi (${response.status})`;
        recordUsage(model, false);
        if (isQuotaOrOverloadError(response.status, message)) {
          console.warn(`[Gemini] ${model} band/limitda, keyingisiga o'tilmoqda: ${message}`);
          lastError = new Error(message);
          continue;
        }
        throw new Error(message);
      }

      const text = data && data.candidates && data.candidates[0] && data.candidates[0].content
        && data.candidates[0].content.parts && data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text;
      const tokens = (data && data.usageMetadata && data.usageMetadata.totalTokenCount) || 0;
      recordUsage(model, true, tokens);
      if (!text) throw new Error("Gemini bo'sh javob qaytardi");

      let parsed;
      try { parsed = JSON.parse(text); } catch { throw new Error("Gemini javobini o'qib bo'lmadi"); }

      const minCorrect = allowUnmarked ? -1 : 0;
      return (parsed.questions || []).filter(q =>
        q && typeof q.question === 'string' && q.question.trim()
        && Array.isArray(q.variants) && q.variants.length >= 2 && q.variants.length <= 8
        && Number.isInteger(q.correct) && q.correct >= minCorrect && q.correct < q.variants.length
      ).map(q => ({ question: q.question.trim(), variants: q.variants.map(v => String(v).trim()), correct: q.correct }));

    } catch (err) {
      lastError = err;
      if (!isQuotaOrOverloadError(0, err.message)) throw err;
    }
  }

  throw new Error(lastError ? `Barcha modellar band: ${lastError.message}` : 'Gemini javob bermadi');
}

async function generateQuestionsWithGemini(rawText, count) {
  const prompt = `Sen tajribali o'qituvchisan. Quyidagi matn asosida aynan ${count} ta test savoli tuz. `
    + `Har bir savolda 4 ta variant bo'lsin va faqat bitta to'g'ri javob bo'lsin. `
    + `Savol va javoblarni matnning o'zi yozilgan tilida yoz (masalan qoraqalpoqcha yoki o'zbekcha bo'lsa shu tilda qoldir). `
    + `Faqat matnda mavjud faktlarga tayan, o'ylab topma.\n\nMATN:\n"""\n${rawText}\n"""`;
  return callGemini([{ text: prompt }]);
}

const IMPORT_PROMPT = `Quyidagi hujjatda ALLAQACHON YOZILGAN test savollari bor. `
  + `Sening vazifang — YANGI SAVOL O'YLAB TOPISH EMAS, balki mavjud savollarni va ularning variantlarini AYNAN o'zidek ajratib olish.\n\n`
  + `Qoidalar:\n`
  + `1. Savol matnini va variantlarni o'zgartirmasdan, aynan hujjatdagidek yoz (tilini ham o'zgartirma).\n`
  + `2. Har bir savolda variantlar soni hujjatda nechta bo'lsa, shuncha bo'lsin — 2 ta, 3 ta, 4 ta yoki boshqa. O'zingdan variant qo'shma va olib tashlama.\n`
  + `3. To'g'ri javobni quyidagi belgilardan aniqla: # belgisi, yulduzcha (*), qalin (bold) yozuv, belgi (✓/✅), yoki "To'g'ri javob: B" kabi ko'rsatma.\n`
  + `4. Variant matnidan A) B) 1. kabi tartib prefikslarini va # kabi belgilarni olib tashla — faqat toza matn qolsin.\n`
  + `5. correct — to'g'ri variantning 0 dan boshlanadigan tartib raqami.\n`
  + `6. Agar biror savolda to'g'ri javob umuman belgilanmagan bo'lsa, o'sha savolda correct qiymatini -1 qilib qo'y. TAXMIN QILMA.\n`;

async function importQuestionsWithGemini(rawText) {
  return callGemini([{ text: IMPORT_PROMPT + `\nHUJJAT MATNI:\n"""\n${rawText}\n"""` }], { allowUnmarked: true });
}

async function importQuestionsFromFile(base64Data, mimeType) {
  return callGemini([
    { text: IMPORT_PROMPT },
    { inline_data: { mime_type: mimeType, data: base64Data } }
  ], { allowUnmarked: true });
}

// ==================== TELEGRAM BOT ====================
async function sendTelegramMessage(text) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_ADMIN_CHAT_ID) return;
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: TELEGRAM_ADMIN_CHAT_ID, text, parse_mode: 'HTML' })
    });
  } catch (err) {
    console.error('[Telegram sendMessage error]:', err.message);
  }
}

async function notifyTelegramResult(result) {
  const emoji = result.pct >= 90 ? '🏆' : result.pct >= 70 ? '✅' : result.pct >= 50 ? '⚠️' : '❌';
  const text = `${emoji} <b>Yangi test natijasi</b>\n`
    + `👤 Ism: <b>${escapeHtml(result.name)}</b>\n`
    + `📊 Natija: <b>${result.correct}/${result.total}</b> (${result.pct}%)\n`
    + `⏱ Vaqt: ${escapeHtml(result.time)}\n`
    + `🕐 Sana: ${escapeHtml(result.date)}`;
  await sendTelegramMessage(text);
}

function escapeHtml(str) {
  return String(str).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

const BOT_MENU = [
  { command: 'stats', description: 'Umumiy statistika' },
  { command: 'latest', description: "So'nggi natijalar" },
  { command: 'parol', description: 'Admin parolini eslatish' },
  { command: 'limit', description: 'AI sarflov hisoboti' },
  { command: 'sayt', description: 'Sayt manzili' },
  { command: 'tozalash', description: 'Barcha testlarni o\'chirish' },
  { command: 'help', description: 'Yordam' }
];

async function registerBotMenu() {
  if (!TELEGRAM_BOT_TOKEN) return;
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setMyCommands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ commands: BOT_MENU })
    });
  } catch (err) {
    console.error('[Telegram setMyCommands error]:', err.message);
  }
}

function variantBreakdown(questions) {
  const counts = {};
  questions.forEach(q => { counts[q.variants.length] = (counts[q.variants.length] || 0) + 1; });
  return Object.entries(counts)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .map(([vars, num]) => `${num} ta savol — ${vars} variantli`);
}

let tgOffset = 0;
let pendingClearConfirm = false;

async function pollTelegramUpdates() {
  if (!TELEGRAM_BOT_TOKEN) return;
  try {
    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getUpdates?timeout=25&offset=${tgOffset}`);
    const data = await res.json();
    if (data.ok) {
      for (const upd of data.result) {
        tgOffset = upd.update_id + 1;
        const msg = upd.message;
        if (!msg) continue;
        const chatId = String(msg.chat.id);
        if (!TELEGRAM_ADMIN_CHAT_ID || chatId !== String(TELEGRAM_ADMIN_CHAT_ID)) continue;
        if (msg.document) await handleTelegramDocument(msg.document);
        else if (msg.text) await handleTelegramCommand(msg.text.trim());
      }
    }
  } catch (err) {
    console.error('[Telegram poll error]:', err.message);
  } finally {
    if (TELEGRAM_BOT_TOKEN) setTimeout(pollTelegramUpdates, 2000);
  }
}

const SUPPORTED_DOC_TYPES = {
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/msword': 'doc'
};
const MAX_DOC_BYTES = 15 * 1024 * 1024;

async function handleTelegramDocument(doc) {
  const name = doc.file_name || 'hujjat';
  const ext = (name.split('.').pop() || '').toLowerCase();
  const kind = SUPPORTED_DOC_TYPES[doc.mime_type] || (['pdf', 'txt', 'docx', 'doc'].includes(ext) ? ext : null);

  if (!kind) {
    await sendTelegramMessage(`❌ Bu fayl turi qo'llab-quvvatlanmaydi.\n\nQabul qilinadi: PDF, Word (.docx), matn (.txt)`);
    return;
  }
  if (doc.file_size && doc.file_size > MAX_DOC_BYTES) {
    await sendTelegramMessage(`❌ Fayl juda katta (${Math.round(doc.file_size / 1024 / 1024)} MB). Chegara: 15 MB.`);
    return;
  }
  if (!GEMINI_API_KEY && kind !== 'txt') {
    await sendTelegramMessage("❌ GEMINI_API_KEY sozlanmagan — PDF/Word fayllarni o'qish uchun u kerak.");
    return;
  }

  await sendTelegramMessage(`📥 <b>${escapeHtml(name)}</b> qabul qilindi. O'qilmoqda, biroz kuting...`);

  try {
    const infoRes = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getFile?file_id=${doc.file_id}`);
    const info = await infoRes.json();
    if (!info.ok) throw new Error('Faylni yuklab bo\'lmadi');

    const fileRes = await fetch(`https://api.telegram.org/file/bot${TELEGRAM_BOT_TOKEN}/${info.result.file_path}`);
    const buffer = Buffer.from(await fileRes.arrayBuffer());

    let questions = [];
    if (kind === 'txt') {
      const text = buffer.toString('utf8');
      const local = parseTestText(text);
      questions = local.questions.length ? local.questions
        : (GEMINI_API_KEY ? await importQuestionsWithGemini(text.slice(0, 20000)) : []);
    } else if (kind === 'pdf') {
      questions = await importQuestionsFromFile(buffer.toString('base64'), 'application/pdf');
    } else {
      const text = extractDocxText(buffer);
      if (!text) throw new Error("Word faylini o'qib bo'lmadi. .docx formatida saqlab qayta yuboring.");
      const local = parseTestText(text);
      questions = local.questions.length ? local.questions : await importQuestionsWithGemini(text.slice(0, 20000));
    }

    if (!questions.length) {
      await sendTelegramMessage("❌ Faylda test savollari topilmadi.");
      return;
    }

    const ready = questions.filter(q => q.correct >= 0);
    const unmarked = questions.filter(q => q.correct < 0);

    if (ready.length) {
      const all = readJSON(TESTS_FILE, []).concat(ready);
      writeJSON(TESTS_FILE, all);
      createAutoBackup();

      let text = `✅ <b>${ready.length} ta savol saqlandi!</b>\n\n`;
      text += `📊 <b>Tahlil:</b>\n` + variantBreakdown(ready).map(l => `• ${l}`).join('\n');
      if (unmarked.length) {
        text += `\n\n⚠️ <b>${unmarked.length} ta savolda to'g'ri javob belgilanmagan</b> — ular saqlanmadi.`
          + `\nSaytdagi admin panel orqali qo'lda qo'shing.`;
      }
      text += `\n\n📚 Bazada jami: <b>${all.length}</b> ta savol`;
      await sendTelegramMessage(text);
    } else {
      await sendTelegramMessage(`⚠️ ${questions.length} ta savol topildi, lekin hech birida to'g'ri javob belgilanmagan.\n\n`
        + `To'g'ri javob oldiga <code>#</code> belgisini qo'ying yoki qalin (bold) qilib yozing.`);
    }
  } catch (err) {
    console.error('[Telegram document error]:', err.message);
    await sendTelegramMessage(`❌ Xatolik: ${escapeHtml(err.message)}`);
  }
}

// .docx — bu ichida word/document.xml joylashgan ZIP arxiv.
// Tashqi kutubxonasiz, ZIP markaziy katalogini o'qib, zlib bilan ochamiz.
function findDocxEntry(buffer) {
  // End of Central Directory (EOCD) — oxiridan qidiriladi
  const MAX_COMMENT = 0xffff;
  const start = Math.max(0, buffer.length - MAX_COMMENT - 22);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= start; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;

  const entryCount = buffer.readUInt16LE(eocd + 10);
  let pos = buffer.readUInt32LE(eocd + 16);

  for (let i = 0; i < entryCount && pos < buffer.length - 46; i++) {
    if (buffer.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(pos + 10);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLen).replace(/\\/g, '/');

    if (name === 'word/document.xml') {
      const localNameLen = buffer.readUInt16LE(localOffset + 26);
      const localExtraLen = buffer.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      return { method, data: buffer.subarray(dataStart, dataStart + compressedSize) };
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function extractDocxText(buffer) {
  try {
    const entry = findDocxEntry(buffer);
    if (!entry) return '';
    const zlib = require('zlib');
    const xml = (entry.method === 0 ? entry.data : zlib.inflateRawSync(entry.data)).toString('utf8');
    return xml
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<w:br\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch (err) {
    console.error('[docx parse error]:', err.message);
    return '';
  }
}

async function handleTelegramCommand(text) {
  const cmd = text.toLowerCase();

  if (pendingClearConfirm) {
    pendingClearConfirm = false;
    if (cmd === 'ha' || cmd === 'ha!' || cmd === '/tozalash_tasdiq') {
      const count = readJSON(TESTS_FILE, []).length;
      createAutoBackup();
      writeJSON(TESTS_FILE, []);
      await sendTelegramMessage(`🗑 <b>${count} ta savol o'chirildi.</b>\n\nZaxira nusxa saqlab qo'yildi.`);
    } else {
      await sendTelegramMessage("Bekor qilindi — hech narsa o'chirilmadi.");
    }
    return;
  }

  if (cmd.startsWith('/stats')) {
    const tests = readJSON(TESTS_FILE, []);
    const results = readJSON(RESULTS_FILE, []);
    const avg = results.length ? Math.round(results.reduce((s, r) => s + r.pct, 0) / results.length) : 0;
    let msg = `📊 <b>Statistika</b>\n📝 Savollar: ${tests.length}\n👥 Topshirganlar: ${results.length}\n📈 O'rtacha natija: ${avg}%`;
    if (tests.length) msg += `\n\n<b>Variantlar bo'yicha:</b>\n` + variantBreakdown(tests).map(l => `• ${l}`).join('\n');
    await sendTelegramMessage(msg);

  } else if (cmd.startsWith('/latest')) {
    const results = readJSON(RESULTS_FILE, []).slice(-5).reverse();
    if (!results.length) { await sendTelegramMessage("Hali natijalar yo'q"); return; }
    const lines = results.map(r => `👤 ${escapeHtml(r.name)} — ${r.correct}/${r.total} (${r.pct}%) — ${escapeHtml(r.date)}`);
    await sendTelegramMessage("🕐 <b>So'nggi 5 ta natija:</b>\n" + lines.join('\n'));

  } else if (cmd.startsWith('/parol')) {
    await sendTelegramMessage(`🔑 <b>Admin parol:</b> <code>${escapeHtml(ADMIN_PASSWORD)}</code>\n\n`
      + `⚠️ Bu xabarni o'qib bo'lgach o'chirib tashlang.`);

  } else if (cmd.startsWith('/limit')) {
    const usage = readUsage();
    const used = Object.entries(usage.models);
    const total = used.reduce((s, [, n]) => s + n, 0);
    let msg = `✨ <b>AI sarflov hisoboti</b>\n📅 Sana: ${usage.date}\n\n`;
    if (total) {
      msg += `<b>So'rovlar (bugun): ${total} ta</b>\n`;
      msg += used.map(([m, n]) => `• ${escapeHtml(m)} — ${n} ta`).join('\n');
      if (usage.tokens) msg += `\n\n🔤 Tokenlar: ~${usage.tokens.toLocaleString('en-US')}`;
      if (usage.errors) msg += `\n⚠️ Xatolar: ${usage.errors} ta`;
    } else {
      msg += "Bugun AI ishlatilmadi.";
    }
    msg += `\n\n<b>Modellar navbati:</b>\n` + GEMINI_MODELS.map((m, i) => `${i + 1}. ${escapeHtml(m)}`).join('\n');
    msg += `\n\n<i>Birinchi model limitga yetsa, keyingisiga avtomatik o'tadi.</i>`;
    await sendTelegramMessage(msg);

  } else if (cmd.startsWith('/sayt')) {
    await sendTelegramMessage(`🌐 <b>Sayt:</b> ${APP_URL || 'manzil sozlanmagan'}`);

  } else if (cmd.startsWith('/tozalash')) {
    const count = readJSON(TESTS_FILE, []).length;
    if (!count) { await sendTelegramMessage("Bazada savol yo'q."); return; }
    pendingClearConfirm = true;
    await sendTelegramMessage(`⚠️ <b>${count} ta savol o'chiriladi!</b>\n\nTasdiqlash uchun <b>ha</b> deb yozing.\nBekor qilish uchun boshqa narsa yozing.`);

  } else if (cmd.startsWith('/start') || cmd.startsWith('/help')) {
    await sendTelegramMessage(
      "👋 <b>Test Platformasi boti</b>\n\n"
      + "📄 <b>Fayl yuklash:</b> PDF, Word (.docx) yoki .txt faylni shu yerga tashlang — "
      + "ichidagi test savollari avtomatik saytga qo'shiladi.\n\n"
      + "<b>Buyruqlar:</b>\n"
      + "/stats — statistika\n"
      + "/latest — so'nggi natijalar\n"
      + "/parol — admin parolini eslatish\n"
      + "/limit — AI sarflov hisoboti\n"
      + "/sayt — sayt manzili\n"
      + "/tozalash — barcha testlarni o'chirish"
    );
  }
}

if (TELEGRAM_BOT_TOKEN) { registerBotMenu(); pollTelegramUpdates(); }

// ==================== SELF-PING (Render keepalive) ====================
async function selfPing() {
  if (!APP_URL) return;
  try {
    const base = APP_URL.replace(/\/$/, '');
    const res = await fetch(`${base}/api/health`);
    serverStats.pingCount++;
    serverStats.lastPingTime = new Date().toISOString();
    serverStats.lastPingStatus = res.ok ? 'ok' : `fail_${res.status}`;
  } catch (err) {
    serverStats.pingErrors++;
    serverStats.lastError = err.message;
    serverStats.lastPingStatus = 'error';
  }
}

if (ENABLE_SELF_PING) {
  setInterval(selfPing, SELF_PING_INTERVAL_MIN * 60 * 1000);
  console.log(`[Self-Ping] Yoqilgan, har ${SELF_PING_INTERVAL_MIN} daqiqada ${APP_URL || '(APP_URL sozlanmagan)'}`);
} else {
  console.log('[Self-Ping] O\'chirilgan');
}

// Baza bo'sh bo'lsa, seed/ papkasidagi tayyor savollarni avtomatik yuklaydi.
function seedDefaultTests() {
  try {
    if (readJSON(TESTS_FILE, []).length) return;
    const seedFile = path.join(__dirname, 'seed', 'dmed_181_test.txt');
    if (!fs.existsSync(seedFile)) return;
    const { questions } = parseTestText(fs.readFileSync(seedFile, 'utf8'));
    if (!questions.length) return;
    writeJSON(TESTS_FILE, questions);
    console.log(`[Seed] ${questions.length} ta tayyor savol yuklandi`);
  } catch (err) {
    console.error('[Seed xatosi]:', err.message);
  }
}

async function start() {
  if (useMongo) {
    try {
      await initMongo();
    } catch (err) {
      console.error('[MongoDB ulanish xatosi]:', err.message);
      console.error('⚠️ Ma\'lumot fayllarda saqlanadi — deploy qilinganda o\'chib ketishi mumkin!');
    }
  } else {
    console.log('[Storage] Fayl rejimi (MONGODB_URI sozlanmagan)');
  }

  seedDefaultTests();

  app.listen(PORT, () => {
    console.log(`🚀 Server ${PORT}-portda ishga tushdi`);
    console.log(`💾 Saqlash: ${mongoCollection ? 'MongoDB' : 'fayllar'}`);
    console.log(`🤖 Telegram bot: ${TELEGRAM_BOT_TOKEN ? 'ulangan' : 'sozlanmagan'}`);
    console.log(`✨ Gemini AI: ${GEMINI_API_KEY ? 'ulangan' : 'sozlanmagan'}`);
  });
}

start();
