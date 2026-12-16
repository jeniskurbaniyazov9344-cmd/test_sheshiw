/* Fayl drayverini tekshirish — npm paketlarisiz ishlaydi. */
const { FileStore } = require('../src/db/filedriver.js');
const os = require('os');
const p = require('path');
const fs = require('fs');

let failed = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}: ${JSON.stringify(actual)}${ok ? '' : ' (kutilgan: ' + JSON.stringify(expected) + ')'}`);
}

(async () => {
  const dir = p.join(os.tmpdir(), 'v3test_' + Date.now());
  const s = new FileStore(dir);
  const c = s.collection('q');

  await c.insertMany([
    { _id: '1', n: 5, t: 'salom dunyo', sub: 'a', tags: ['x', 'y'] },
    { _id: '2', n: 3, t: 'xayr', sub: 'b', tags: [] },
    { _id: '3', n: 9, t: 'salom yana', sub: 'a', tags: ['y'] }
  ]);

  check('count sub=a', await c.countDocuments({ sub: 'a' }), 2);
  check('sort n desc', (await c.find({}, { sort: { n: -1 } })).map(d => d.n), [9, 5, 3]);
  check('regex i', (await c.find({ t: { $regex: 'SALOM', $options: 'i' } })).map(d => d._id), ['1', '3']);
  check('gte', (await c.find({ n: { $gte: 5 } })).map(d => d._id), ['1', '3']);
  check('$in', (await c.find({ _id: { $in: ['1', '3'] } })).length, 2);
  check('massiv ichida', (await c.find({ tags: 'y' })).map(d => d._id), ['1', '3']);
  check('$or', (await c.find({ $or: [{ n: 9 }, { sub: 'b' }] })).length, 2);
  check('skip+limit', (await c.find({}, { sort: { n: 1 }, skip: 1, limit: 1 })).map(d => d._id), ['1']);

  await c.updateOne({ _id: '2' }, { $inc: { n: 10 }, $set: { 'stats.shown': 1 } });
  const d2 = await c.findOne({ _id: '2' });
  check('$inc', d2.n, 13);
  check('$set nested', d2.stats, { shown: 1 });

  check('projection include', await c.findOne({ _id: '1' }, { projection: { t: 1 } }), { t: 'salom dunyo', _id: '1' });
  check('projection exclude', Object.keys(await c.findOne({ _id: '1' }, { projection: { t: 0, tags: 0 } })).sort(), ['_id', 'n', 'sub']);

  await c.updateOne({ _id: 'yangi' }, { $set: { n: 1 } }, { upsert: true });
  check('upsert', (await c.findOne({ _id: 'yangi' })).n, 1);

  await c.deleteOne({ _id: '1' });
  check('deleteOne', await c.countDocuments({}), 3);

  // Klonlash: qaytgan hujjatni o'zgartirish bazaga ta'sir qilmasligi kerak
  const got = await c.findOne({ _id: '3' });
  got.n = 999;
  check('klonlangan', (await c.findOne({ _id: '3' })).n, 9);

  await s.close();
  const raw = JSON.parse(fs.readFileSync(p.join(dir, 'q.json'), 'utf8'));
  check('diskka yozildi', raw.length, 3);

  // Qayta o'qish
  const s2 = new FileStore(dir);
  check('qayta yuklandi', await s2.collection('q').countDocuments({}), 3);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failed ? `\n❌ ${failed} ta test yiqildi` : '\n✅ Barcha testlar o\'tdi');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
