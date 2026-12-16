'use strict';
const crypto = require('crypto');

/* ─────────────────────── ID ─────────────────────── */

function newId() {
  return crypto.randomUUID();
}

/** Qisqa, o'qishga qulay kod (test kodi uchun): masalan "K7QM2X" */
function shortCode(len = 6) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 0/O va 1/I chiqarib tashlangan
  let out = '';
  const bytes = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

/* ─────────────────────── HTML xavfsizligi ─────────────────────── */

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * MUHIM: foydalanuvchi kiritgan har qanday matn (ism, savol, variant) mijozga
 * yoki Telegram'ga chiqarilishidan oldin shu yerdan o'tishi kerak.
 * v2'da talaba ismi admin panelida innerHTML orqali chiqarilardi — bu esa
 * ism o'rniga <img onerror=...> yozib admin tokenini o'g'irlash imkonini berardi.
 */
function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, c => HTML_ESCAPES[c]);
}

const CONTROL_CHARS_RE = new RegExp('[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]', 'g');

/** Ko'rinmas va boshqaruv belgilarini olib tashlash */
function stripControlChars(str) {
  return String(str == null ? '' : str).replace(CONTROL_CHARS_RE, '');
}

/* ─────────────────────── matn ─────────────────────── */

function cleanText(raw, maxLen = 2000) {
  return stripControlChars(raw).replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function sanitizeName(raw) {
  return cleanText(raw, 60)
    .replace(/<[^>]*>/g, ' ')   // <b>, <img ...> kabi teglarni butunlay olib tashlash
    .replace(/[<>]/g, '')       // yopilmagan qavslar
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Savolni taqqoslash uchun normal shakl — dublikat aniqlashda ishlatiladi.
 * Harf registri, tinish belgilari va ortiqcha bo'shliqlar hisobga olinmaydi.
 */
function normalizeForCompare(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[.,;:!?«»"'()\[\]{}\-–—_`*#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ─────────────────────── massiv ─────────────────────── */

/** Fisher–Yates — kriptografik tasodifiylik bilan (taxmin qilib bo'lmaydi) */
function shuffle(arr) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Massivdan n ta tasodifiy element — butun massivni aralashtirmasdan */
function sampleN(arr, n) {
  if (n >= arr.length) return shuffle(arr);
  const out = [...arr];
  for (let i = 0; i < n; i++) {
    const j = crypto.randomInt(i, out.length);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.slice(0, n);
}

/* ─────────────────────── vaqt ─────────────────────── */

function formatDuration(totalSec) {
  const sec = Math.max(0, Math.round(totalSec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m === 0) return `${s} soniya`;
  if (s === 0) return `${m} daqiqa`;
  return `${m} daqiqa ${s} soniya`;
}

function formatDateTime(iso) {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ─────────────────────── boshqa ─────────────────────── */

/** Parolni vaqt hujumidan himoyalangan holda solishtirish */
function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) {
    // Uzunlik farq qilsa ham bir xil vaqt sarflansin
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[ʻʼ'’`]/g, '')
    .replace(/[^a-z0-9Ѐ-ӿ]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'fan';
}

function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

module.exports = {
  newId, shortCode,
  escapeHtml, stripControlChars,
  cleanText, sanitizeName, normalizeForCompare,
  shuffle, sampleN,
  formatDuration, formatDateTime,
  safeEqual, slugify, clampInt
};
