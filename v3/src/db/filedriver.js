'use strict';
/**
 * Fayl rejimidagi "mini-MongoDB" — faqat LOKAL ish uchun.
 *
 * Nega kerak: MONGODB_URI'siz ham loyihani ishga tushirib sinash mumkin bo'lsin.
 * Ishlash tamoyili:
 *   - har kolleksiya = xotiradagi massiv + bitta JSON fayl;
 *   - o'zgarishlar xotirada bajariladi (Node bir oqimli — bo'linib ketmaydi);
 *   - diskka yozish debounce bilan, navbat orqali, atomar (tmp → rename).
 * Shu sababli v2'dagidek "har so'rovda butun bazani sinxron yozish" muammosi yo'q.
 */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const WRITE_DEBOUNCE_MS = 250;

/* ─────────────────────── filtr (query) ─────────────────────── */

function deepEqual(a, b) {
  if (a === b) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  }
  return false;
}

function matchesOperator(value, op, expected) {
  switch (op) {
    case '$eq': return deepEqual(value, expected);
    case '$ne': return !deepEqual(value, expected);
    case '$in': return Array.isArray(expected) && expected.some(e => deepEqual(value, e));
    case '$nin': return Array.isArray(expected) && !expected.some(e => deepEqual(value, e));
    case '$gt': return value > expected;
    case '$gte': return value >= expected;
    case '$lt': return value < expected;
    case '$lte': return value <= expected;
    case '$exists': return (value !== undefined) === !!expected;
    case '$regex': {
      const re = expected instanceof RegExp ? expected : new RegExp(expected);
      return typeof value === 'string' && re.test(value);
    }
    default: return false;
  }
}

function getPath(doc, keyPath) {
  if (!keyPath.includes('.')) return doc ? doc[keyPath] : undefined;
  return keyPath.split('.').reduce((o, k) => (o == null ? undefined : o[k]), doc);
}

function setPath(doc, keyPath, value) {
  const parts = keyPath.split('.');
  let cur = doc;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof cur[parts[i]] !== 'object' || cur[parts[i]] === null) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

function isOperatorObject(cond) {
  return cond !== null
    && typeof cond === 'object'
    && !Array.isArray(cond)
    && !(cond instanceof RegExp)
    && Object.keys(cond).some(k => k.startsWith('$'));
}

function matches(doc, filter) {
  if (!filter) return true;
  for (const [key, cond] of Object.entries(filter)) {
    if (key === '$or') {
      if (!cond.some(sub => matches(doc, sub))) return false;
      continue;
    }
    if (key === '$and') {
      if (!cond.every(sub => matches(doc, sub))) return false;
      continue;
    }
    const value = getPath(doc, key);
    if (isOperatorObject(cond)) {
      const opts = cond.$options;
      for (const [op, expected] of Object.entries(cond)) {
        if (op === '$options') continue;
        const exp = (op === '$regex' && typeof expected === 'string' && opts)
          ? new RegExp(expected, opts)
          : expected;
        if (!matchesOperator(value, op, exp)) return false;
      }
    } else if (cond instanceof RegExp) {
      if (typeof value !== 'string' || !cond.test(value)) return false;
    } else if (Array.isArray(value) && !Array.isArray(cond)) {
      // Mongo semantikasi: massiv ichida ham qidiriladi
      if (!value.some(v => deepEqual(v, cond))) return false;
    } else if (!deepEqual(value, cond)) {
      return false;
    }
  }
  return true;
}

function applySort(docs, sort) {
  if (!sort) return docs;
  const keys = Object.entries(sort);
  return docs.slice().sort((a, b) => {
    for (const [k, dir] of keys) {
      const av = getPath(a, k);
      const bv = getPath(b, k);
      if (av === bv) continue;
      if (av === undefined) return 1;
      if (bv === undefined) return -1;
      return (av > bv ? 1 : -1) * (dir < 0 ? -1 : 1);
    }
    return 0;
  });
}

function applyUpdate(doc, update) {
  for (const [op, fields] of Object.entries(update)) {
    if (op === '$set') {
      for (const [k, v] of Object.entries(fields)) setPath(doc, k, v);
    } else if (op === '$unset') {
      for (const k of Object.keys(fields)) {
        const parts = k.split('.');
        const parent = parts.length > 1 ? getPath(doc, parts.slice(0, -1).join('.')) : doc;
        if (parent) delete parent[parts[parts.length - 1]];
      }
    } else if (op === '$inc') {
      for (const [k, v] of Object.entries(fields)) setPath(doc, k, (getPath(doc, k) || 0) + v);
    } else if (op === '$push') {
      for (const [k, v] of Object.entries(fields)) {
        const arr = getPath(doc, k);
        if (Array.isArray(arr)) arr.push(v);
        else setPath(doc, k, [v]);
      }
    } else if (op === '$setOnInsert') {
      // upsert'da yangi hujjat yaratilgandagina qo'llanadi — updateOne'da hal qilinadi
    } else {
      throw new Error(`filedriver: '${op}' operatori qo'llab-quvvatlanmaydi`);
    }
  }
  return doc;
}

function clone(doc) {
  return JSON.parse(JSON.stringify(doc));
}

function project(doc, projection) {
  const keys = Object.keys(projection);
  const including = keys.some(k => projection[k] === 1 && k !== '_id');
  const out = {};
  if (including) {
    for (const k of keys) if (projection[k] === 1) out[k] = getPath(doc, k);
    if (projection._id !== 0) out._id = doc._id;
  } else {
    Object.assign(out, clone(doc));
    for (const k of keys) if (projection[k] === 0) delete out[k];
  }
  return out;
}

/* ─────────────────────── kolleksiya ─────────────────────── */

class FileCollection {
  constructor(name, dir) {
    this.name = name;
    this.file = path.join(dir, `${name}.json`);
    this.docs = [];
    this._dirty = false;
    this._timer = null;
    this._writing = null;
    this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.file)) {
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8') || '[]');
        this.docs = Array.isArray(parsed) ? parsed : [];
      }
    } catch (err) {
      console.error(`[filedriver] ${this.name} o'qilmadi:`, err.message);
      this.docs = [];
    }
  }

  _schedule() {
    this._dirty = true;
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.flush().catch(() => {});
    }, WRITE_DEBOUNCE_MS);
    if (this._timer.unref) this._timer.unref();
  }

  /** Diskka yozish — navbat bilan, atomar (tmp faylga yozib, keyin rename). */
  async flush() {
    if (!this._dirty) return;
    if (this._writing) {
      await this._writing;
      return this.flush();
    }
    this._dirty = false;
    const snapshot = JSON.stringify(this.docs, null, 2);
    const tmp = `${this.file}.tmp.${process.pid}`;
    this._writing = (async () => {
      try {
        await fsp.writeFile(tmp, snapshot, 'utf8');
        await fsp.rename(tmp, this.file);
      } catch (err) {
        console.error(`[filedriver] ${this.name} yozilmadi:`, err.message);
        this._dirty = true;
      }
    })();
    try {
      await this._writing;
    } finally {
      this._writing = null;
    }
  }

  async find(filter = {}, { sort, skip = 0, limit = 0, projection } = {}) {
    let out = this.docs.filter(d => matches(d, filter));
    out = applySort(out, sort);
    if (skip) out = out.slice(skip);
    if (limit) out = out.slice(0, limit);
    return out.map(d => (projection ? project(d, projection) : clone(d)));
  }

  async findOne(filter = {}, opts = {}) {
    const [doc] = await this.find(filter, { ...opts, limit: 1 });
    return doc || null;
  }

  async countDocuments(filter = {}) {
    if (!filter || !Object.keys(filter).length) return this.docs.length;
    return this.docs.reduce((n, d) => n + (matches(d, filter) ? 1 : 0), 0);
  }

  async insertOne(doc) {
    this.docs.push(clone(doc));
    this._schedule();
    return { acknowledged: true, insertedId: doc._id };
  }

  async insertMany(docs) {
    for (const d of docs) this.docs.push(clone(d));
    this._schedule();
    return { acknowledged: true, insertedCount: docs.length };
  }

  async updateOne(filter, update, { upsert = false } = {}) {
    const idx = this.docs.findIndex(d => matches(d, filter));
    if (idx === -1) {
      if (!upsert) return { matchedCount: 0, modifiedCount: 0 };
      const base = {};
      for (const [k, v] of Object.entries(filter)) {
        if (!isOperatorObject(v) && !k.startsWith('$')) base[k] = v;
      }
      if (update.$setOnInsert) Object.assign(base, update.$setOnInsert);
      applyUpdate(base, update);
      this.docs.push(base);
      this._schedule();
      return { matchedCount: 0, modifiedCount: 0, upsertedId: base._id };
    }
    applyUpdate(this.docs[idx], update);
    this._schedule();
    return { matchedCount: 1, modifiedCount: 1 };
  }

  async updateMany(filter, update) {
    let n = 0;
    for (const doc of this.docs) {
      if (matches(doc, filter)) { applyUpdate(doc, update); n++; }
    }
    if (n) this._schedule();
    return { matchedCount: n, modifiedCount: n };
  }

  async deleteOne(filter) {
    const idx = this.docs.findIndex(d => matches(d, filter));
    if (idx === -1) return { deletedCount: 0 };
    this.docs.splice(idx, 1);
    this._schedule();
    return { deletedCount: 1 };
  }

  async deleteMany(filter = {}) {
    const before = this.docs.length;
    this.docs = Object.keys(filter).length ? this.docs.filter(d => !matches(d, filter)) : [];
    const deleted = before - this.docs.length;
    if (deleted) this._schedule();
    return { deletedCount: deleted };
  }

  /** Mongo bulkWrite'ining qisqartirilgan varianti. */
  async bulkWrite(ops) {
    for (const op of ops) {
      if (op.updateOne) {
        await this.updateOne(op.updateOne.filter, op.updateOne.update, { upsert: op.updateOne.upsert });
      } else if (op.insertOne) {
        await this.insertOne(op.insertOne.document);
      } else if (op.deleteOne) {
        await this.deleteOne(op.deleteOne.filter);
      }
    }
    return { ok: 1 };
  }

  async createIndex() { return 'noop'; } // fayl rejimida indeks kerak emas
}

class FileStore {
  constructor(dir) {
    this.dir = dir;
    this.kind = 'file';
    this._cols = new Map();
    fs.mkdirSync(dir, { recursive: true });
  }

  collection(name) {
    if (!this._cols.has(name)) this._cols.set(name, new FileCollection(name, this.dir));
    return this._cols.get(name);
  }

  async ping() { return true; }

  async close() {
    await Promise.all([...this._cols.values()].map(c => c.flush()));
  }
}

module.exports = { FileStore, FileCollection, matches, applyUpdate };
