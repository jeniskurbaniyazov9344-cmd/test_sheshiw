/* Parser testlari — npm paketlarisiz ishlaydi. */
const { parseTestText, describeQuestions } = require('../src/lib/parser.js');

let failed = 0;
function show(label, text, expect) {
  const r = parseTestText(text);
  const got = {
    format: r.format,
    n: r.questions.length,
    correct: r.questions.map(q => q.correct).join(','),
    vars: r.questions.map(q => q.variants.length).join(',')
  };
  const ok = Object.entries(expect).every(([k, v]) => String(got[k]) === String(v));
  if (!ok) failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label} → ${JSON.stringify(got)}${ok ? '' : '  kutilgan: ' + JSON.stringify(expect)}`);
  if (!ok || process.env.VERBOSE) {
    r.questions.forEach(q => console.log('      ', JSON.stringify(q)));
  }
}

/* ── FORMAT A: ajratkichli ── */
show('A: klassik ++++ / ====', `
++++
Audit sozi qaysi tilden alinǵan?
====
#Latin tilinen
====
Ingliz tilinen
====
Arab tilinen
++++
Auditor degeni ne?
====
Tekseriwshi
====
#Tıńlawshı
`, { format: 'delimited', n: 2, correct: '0,1', vars: '3,2' });

show('A: qalin va ✓ belgilari', `
++++
Poytaxt qaysi shahar?
====
A) Samarqand
====
B) **Toshkent**
====
C) Buxoro
++++
2+2=?
====
3
====
4 ✓
`, { format: 'delimited', n: 2, correct: '1,1', vars: '3,2' });

show('A: "Javob: B" ko\'rsatmasi', `
++++
Yer nechanchi sayyora?
====
Birinchi
====
Uchinchi
====
Beshinchi
====
Javob: B
`, { format: 'delimited', n: 1, correct: '1', vars: '3' });

show('A: belgisiz savol → correct -1', `
++++
Belgilanmagan savol?
====
Variant bir
====
Variant ikki
`, { format: 'delimited', n: 1, correct: '-1', vars: '2' });

/* ── FORMAT B: raqamli ── */
show('B: raqam + harf, yulduzcha belgisi', `
1. O'zbekiston poytaxti qaysi shahar?
A) Samarqand
B) Toshkent *
C) Buxoro
D) Xiva

2. Eng katta okean qaysi?
A) Atlantika
B) Hind
C) Tinch *
D) Shimoliy muz
`, { format: 'numbered', n: 2, correct: '1,2', vars: '4,4' });

show('B: # belgisi va turli variant soni', `
1) Audit soʻzi qaysi tildan olingan?
A. #Lotin
B. Ingliz
C. Arab

2) Auditor kim?
A. Tekshiruvchi
B. #Tinglovchi
`, { format: 'numbered', n: 2, correct: '0,1', vars: '3,2' });

show('B: kirill harflar va "Ответ:"', `
1. Какая планета третья от Солнца?
А) Венера
Б) Земля
В) Марс
Ответ: Б

2. Сколько будет 5*5?
А) 20
Б) 25
В) 30
Ответ: Б
`, { format: 'numbered', n: 2, correct: '1,1', vars: '3,3' });

show('B: uzun savol matni bir necha qatorda', `
1. Auditorlik faoliyati toʻgʻrisidagi qonun
   qaysi yili qabul qilingan va u nimani
   tartibga soladi?
A) 1992
B) 2000 *
C) 2021
`, { format: 'numbered', n: 1, correct: '1', vars: '3' });

show('B: "Savol 1:" koʻrinishi', `
Savol 1: Ikki karra ikki nechchi?
A) 3
B) 4 ✓
Savol 2: Osmon rangi?
A) Yashil
B) Koʻk ✓
`, { format: 'numbered', n: 2, correct: '1,1', vars: '2,2' });

/* ── chekka holatlar ── */
show('bo\'sh matn', '', { format: 'none', n: 0 });
show('savolsiz matn', 'Bu shunchaki oddiy matn.\nHech qanday test yoʻq.', { format: 'none', n: 0 });

const r = parseTestText('1. A?\nA) bir *\nB) ikki\n2. B?\nA) uch\nB) tort');
const d = describeQuestions(r.questions);
console.log(`${d.unmarked === 1 ? 'OK  ' : 'FAIL'} describeQuestions → belgilanmagan: ${d.unmarked}, ${d.lines.join(' | ')}`);
if (d.unmarked !== 1) failed++;

console.log(failed ? `\n❌ ${failed} ta test yiqildi` : '\n✅ Barcha parser testlari oʻtdi');
process.exit(failed ? 1 : 0);
