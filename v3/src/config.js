'use strict';
/**
 * Barcha sozlamalar shu yerda o'qiladi va tekshiriladi.
 * Boshqa modullar process.env'ga to'g'ridan-to'g'ri murojaat qilmasin.
 */
const path = require('path');

function bool(v, def = false) {
  if (v === undefined || v === '') return def;
  return String(v).toLowerCase() === 'true' || v === '1';
}

function int(v, def) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
}

function list(v) {
  return String(v || '').split(',').map(s => s.trim()).filter(Boolean);
}

/** "6-23" → {from:6, to:23}; bo'sh bo'lsa null (cheklovsiz) */
function parseHourRange(v) {
  const m = String(v || '').match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
  if (!m) return null;
  const from = Math.min(23, Math.max(0, parseInt(m[1], 10)));
  const to = Math.min(23, Math.max(0, parseInt(m[2], 10)));
  return { from, to };
}

const ROOT = path.join(__dirname, '..');

const config = {
  root: ROOT,
  dataDir: path.join(ROOT, 'data'),
  publicDir: path.join(ROOT, 'public'),

  port: int(process.env.PORT, 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production' || !!process.env.RENDER,

  adminPassword: process.env.ADMIN_PASSWORD || '',
  // Admin sessiya muddati
  tokenTtlMs: 8 * 60 * 60 * 1000,

  mongoUri: process.env.MONGODB_URI || '',
  mongoDb: process.env.MONGODB_DB || 'test_platform_v3',
  migrateFromV2: bool(process.env.MIGRATE_FROM_V2, true),

  appUrl: (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, ''),
  selfPing: {
    enabled: bool(process.env.ENABLE_SELF_PING, true),
    intervalMin: Math.max(5, int(process.env.SELF_PING_INTERVAL_MINUTES, 12)),
    activeHours: parseHourRange(process.env.SELF_PING_ACTIVE_HOURS)
  },

  telegram: {
    token: process.env.TELEGRAM_BOT_TOKEN || '',
    adminChatIds: list(process.env.TELEGRAM_ADMIN_CHAT_ID)
  },

  gemini: {
    apiKey: process.env.GEMINI_API_KEY || '',
    models: list(process.env.GEMINI_MODELS).length
      ? list(process.env.GEMINI_MODELS)
      : ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-flash-lite']
  },

  render: {
    apiKey: process.env.RENDER_API_KEY || '',
    serviceId: process.env.RENDER_SERVICE_ID || process.env.RENDER_SERVICE_ID || ''
  },

  allowedOrigins: list(process.env.ALLOWED_ORIGINS),

  limits: {
    // Bitta IP — daqiqasiga necha marta test boshlashi mumkin
    startPerMin: int(process.env.RATE_LIMIT_START_PER_MIN, 10),
    // Javob saqlash — tez-tez bo'ladi, shuning uchun keng
    answerPerMin: 400,
    // Login urinishlari
    loginPerFifteenMin: 5,
    // Sessiya umri (test tugatilmasa ham shuncha vaqtdan keyin o'chadi)
    sessionTtlMs: 6 * 60 * 60 * 1000,
    // Bir vaqtda ochiq bo'lishi mumkin bo'lgan maksimal sessiya
    maxActiveSessions: 300,
    // So'rov tanasi hajmi
    bodyLimit: '4mb',
    // Import/AI matn uzunligi
    aiTextChars: 14000,
    importTextChars: 60000,
    telegramFileBytes: 15 * 1024 * 1024
  }
};

/** Ishga tushishdan oldingi ogohlantirishlar — xato bo'lsa ro'yxat qaytaradi */
config.validate = function validate() {
  const errors = [];
  const warnings = [];

  if (!config.adminPassword) {
    errors.push('ADMIN_PASSWORD sozlanmagan — .env fayliga yozing.');
  } else if (config.isProduction && config.adminPassword.length < 8) {
    errors.push('ADMIN_PASSWORD juda qisqa (kamida 8 belgi).');
  } else if (/^(123admin|admin|123456|parol|password)$/i.test(config.adminPassword)) {
    errors.push('ADMIN_PASSWORD juda oddiy — o\'zgartiring.');
  }

  if (!config.mongoUri) {
    (config.isProduction ? errors : warnings).push(
      config.isProduction
        ? 'MONGODB_URI sozlanmagan! Render Free diski vaqtinchalik — har deploy\'da barcha savol va natijalar o\'chib ketadi.'
        : 'MONGODB_URI yo\'q — fayl rejimida ishlayapti (lokal ish uchun normal).'
    );
  }

  if (config.selfPing.enabled && !config.appUrl) {
    warnings.push('Self-ping yoqilgan, lekin APP_URL aniqlanmadi — ping yuborilmaydi.');
  }
  if (config.telegram.token && !config.telegram.adminChatIds.length) {
    warnings.push('TELEGRAM_BOT_TOKEN bor, lekin TELEGRAM_ADMIN_CHAT_ID yo\'q — bot xabar yubora olmaydi.');
  }
  if (config.render.apiKey && !config.render.serviceId) {
    warnings.push('RENDER_API_KEY bor, lekin RENDER_SERVICE_ID yo\'q — avtomatik aniqlashga urinib ko\'riladi.');
  }

  return { errors, warnings };
};

module.exports = config;
