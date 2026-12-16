'use strict';
/**
 * Ma'lumot bazasi qatlami.
 *
 * MONGODB_URI bo'lsa — haqiqiy MongoDB kolleksiyalari (ishlab chiqarish uchun).
 * Bo'lmasa — fayl drayveri (faqat lokal sinov uchun).
 * Ikkalasi ham bir xil interfeysga ega, shuning uchun qolgan kod farqni sezmaydi.
 *
 * v2'dan farqi: har bir yozuv ALOHIDA hujjat. v2'da butun savollar massivi va
 * butun natijalar massivi bitta hujjatga sig'dirilardi — bu 16MB chegarasiga
 * olib borardi va har bir test tugaganda butun baza qaytadan yozilardi.
 */
const path = require('path');
const config = require('../config');
const { FileStore } = require('./filedriver');
const log = require('../lib/logger');

const COLLECTIONS = ['subjects', 'questions', 'results', 'sessions', 'settings', 'meta', 'usage'];

let store = null;
let mongoClient = null;

/* ─────────────────────── Mongo o'rami ─────────────────────── */

class MongoStore {
  constructor(db, client) {
    this.db = db;
    this.client = client;
    this.kind = 'mongo';
    this._cols = new Map();
  }

  collection(name) {
    if (!this._cols.has(name)) this._cols.set(name, this.db.collection(name));
    return this._cols.get(name);
  }

  async ping() {
    await this.db.command({ ping: 1 });
    return true;
  }

  async close() {
    if (this.client) await this.client.close();
  }
}

/**
 * Mongo drayverining find() kursor qaytarishi bilan fayl drayverining massiv
 * qaytarishini moslashtiramiz — chaqiruvchi kod hamma joyda `await find(...)`
 * yozib, massiv olsin.
 */
function wrapMongoCollection(col) {
  const origFind = col.find.bind(col);
  col.find = function find(filter = {}, opts = {}) {
    const { sort, skip, limit, projection } = opts;
    let cursor = origFind(filter, projection ? { projection } : undefined);
    if (sort) cursor = cursor.sort(sort);
    if (skip) cursor = cursor.skip(skip);
    if (limit) cursor = cursor.limit(limit);
    return cursor.toArray();
  };
  return col;
}

/* ─────────────────────── ulanish ─────────────────────── */

async function connect() {
  if (store) return store;

  if (config.mongoUri) {
    const { MongoClient } = require('mongodb');
    // Atlas M0 bepul tarifda uланиш soni cheklangan — pool'ni kichik ushlaymiz.
    mongoClient = new MongoClient(config.mongoUri, {
      serverSelectionTimeoutMS: 15000,
      connectTimeoutMS: 15000,
      socketTimeoutMS: 45000,
      maxPoolSize: 10,
      minPoolSize: 1,
      retryWrites: true,
      retryReads: true
    });
    await mongoClient.connect();
    const db = mongoClient.db(config.mongoDb);
    await db.command({ ping: 1 });
    const s = new MongoStore(db, mongoClient);
    for (const name of COLLECTIONS) wrapMongoCollection(s.collection(name));
    store = s;
    log.info(`Baza: MongoDB (${config.mongoDb})`);
  } else {
    store = new FileStore(config.dataDir);
    log.warn(`Baza: fayl rejimi (${path.relative(config.root, config.dataDir)}/) — faqat lokal ish uchun`);
  }

  await ensureIndexes();
  return store;
}

async function ensureIndexes() {
  if (store.kind !== 'mongo') return;
  try {
    await Promise.all([
      store.collection('questions').createIndex({ subjectId: 1, createdAt: -1 }),
      store.collection('questions').createIndex({ subjectId: 1, norm: 1 }),
      store.collection('results').createIndex({ subjectId: 1, finishedAt: -1 }),
      store.collection('results').createIndex({ finishedAt: -1 }),
      store.collection('subjects').createIndex({ order: 1 }),
      // Sessiyalar muddati tugagach Mongo o'zi o'chiradi
      store.collection('sessions').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
    ]);
    log.info('Indekslar tayyor');
  } catch (err) {
    log.error('Indeks yaratishda xato:', err.message);
  }
}

function db() {
  if (!store) throw new Error('Baza hali ulanmagan — avval connect() chaqiring');
  return store;
}

function col(name) {
  return db().collection(name);
}

async function close() {
  if (store) {
    await store.close();
    store = null;
    mongoClient = null;
  }
}

module.exports = { connect, db, col, close, COLLECTIONS };
