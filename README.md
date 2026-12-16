# Test Platformasi v2

Node.js + Express asosidagi test yechish platformasi. Render.com kabi bepul
serverlarda ishlashga moslashtirilgan: o'zini-o'zi "uyg'otib turadi" (self-ping),
savollar bazasi brauzerga hech qachon to'liq (javob kaliti bilan) yuborilmaydi,
Telegram orqali natijalar haqida xabar keladi va Gemini AI yordamida matndan
avtomatik test yaratish mumkin.

## Nima o'zgardi (v1 → v2)

- **Xavfsizlik**: eski versiyada (`api.php`) barcha savollar to'g'ri javoblari
  bilan birga ochiqdan-ochiq `getTests` orqali qaytardi — DevTools ochib
  hamma javoblarni ko'rish mumkin edi. v2'da test **sessiya** asosida
  ishlaydi: server savollarni yuboradi, lekin `correct` maydonini hech qachon
  jo'natmaydi. Tekshirish va ball hisoblash **serverda** bo'ladi, javob kaliti
  faqat test tugagandan keyin (agar "Yodlash" yoqilgan bo'lsa) qaytariladi.
- **Self-ping**: Render Free tarifida server 15 daqiqa harakatsiz qolsa
  "uxlab qoladi". Server har 10 daqiqada o'zini so'raydi — sozlash shart emas,
  `APP_URL` avtomatik Render'dan olinadi.
- **Telegram bot**: har bir test tugaganda admin(lar)ga xabar keladi — kim,
  nechta savoldan nechtasini to'g'ri yechdi, qachon. `/stats` va `/latest`
  buyruqlari orqali istalgan vaqt statistikani so'rash mumkin.
- **Gemini AI** ikki rejimda:
  - *Yangi yaratish* — mavzu matnini (ma'ruza, kitob bo'limi) berasiz, AI shu
    matn asosida yangi savollar tuzadi.
  - *Tayyor testni joylash* — allaqachon yozilgan savol+variantlarni berasiz,
    tizim ularni o'qib tuzilmaga soladi. Avval AI-siz parser urinadi (tez va
    aniq), tanimasa AI yordamga chaqiriladi. To'g'ri javob `#`, `*`, **qalin**,
    ✓ yoki "Javob: B" ko'rinishida belgilangan bo'lishi mumkin. Har bir savolda
    variantlar soni har xil (2, 3, 4...) bo'lishi mumkin — tizim o'zi aniqlaydi.
    To'g'ri javobi belgilanmagan savollar ⚠️ bilan ajratiladi va taxmin
    qilinmaydi — ularni qo'lda tanlaysiz.
  - Modellar navbati: `gemini-3.7-flash` → `3.6-flash` → `3.5-flash` →
    `3.5-flash-lite`. Biri band yoki limitda bo'lsa, avtomatik keyingisiga
    o'tadi.
- **3 xil dizayn**: Dark, Light, Neon — o'ng yuqori burchakdagi tugma orqali
  almashtiriladi, tanlov brauzerda saqlanadi.

## Lokalda ishga tushirish

```bash
cd v2
npm install
cp .env.example .env
# .env faylini oching va kerakli qiymatlarni kiriting
npm start
```

Brauzerda: `http://localhost:3000`

## `.env` sozlamalari

| O'zgaruvchi | Izoh |
|---|---|
| `ADMIN_PASSWORD` | Admin panel paroli — **albatta o'zgartiring** |
| `APP_URL` | Ilova manzili (Render'da avtomatik) |
| `ENABLE_SELF_PING` / `SELF_PING_INTERVAL_MINUTES` | Uyg'otib turish sozlamalari |
| `TELEGRAM_BOT_TOKEN` | @BotFather'dan olinadi |
| `TELEGRAM_ADMIN_CHAT_ID` | Xabar boradigan chat ID |
| `GEMINI_API_KEY` | AI test generatori uchun |

## Render.com'ga joylashtirish (bepul)

1. Bu loyihani (yoki `v2` papkasini) GitHub'ga yuklang.
2. [render.com](https://render.com) → **New +** → **Web Service** → repo'ni tanlang.
3. Sozlamalar:
   - **Root Directory**: `v2` (agar butun repo yuklangan bo'lsa)
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Instance Type**: Free
4. **Environment** bo'limida `.env.example`'dagi barcha o'zgaruvchilarni qo'shing
   (`APP_URL`ni bo'sh qoldirsangiz ham bo'ladi — Render o'zi `RENDER_EXTERNAL_URL`
   beradi).
5. Deploy qiling. Birinchi ochilish sekinroq bo'lishi mumkin (server "uyg'onmoqda"),
   keyin self-ping ishga tushib, uxlab qolishning oldini oladi.

> **Muhim — MongoDB ulang**: Render Free tarifida disk vaqtinchalik (ephemeral).
> Har safar yangi versiya deploy qilinganda `data/` papkasi boshlang'ich holatga
> qaytadi — ya'ni **kiritilgan testlar va natijalar o'chib ketadi**.
> Buning oldini olish uchun `MONGODB_URI` ni sozlang (pastga qarang).

## MongoDB Atlas (bepul) ulash

1. [mongodb.com/cloud/atlas/register](https://www.mongodb.com/cloud/atlas/register)
   da ro'yxatdan o'ting.
2. **Create cluster** → **M0 (FREE)** tarifni tanlang.
3. Foydalanuvchi nomi va parol yarating (yozib qo'ying).
4. **Network Access** → **Add IP Address** → **Allow access from anywhere**
   (`0.0.0.0/0`) — Render serverlari turli IP'lardan ulanadi.
5. **Database** → **Connect** → **Drivers** → ulanish manzilini nusxalang:
   `mongodb+srv://user:PAROL@cluster0.xxxxx.mongodb.net/`
6. `<password>` o'rniga haqiqiy parolni qo'yib, `MONGODB_URI` ga yozing
   (Render'da: Environment bo'limiga qo'shing).

Birinchi ishga tushganda mavjud `data/*.json` fayllaridagi ma'lumot avtomatik
bazaga ko'chiriladi. Shundan keyin barcha o'zgarishlar bazaga yoziladi va
deploy qilinganda ham saqlanib qoladi.

## Telegram botni sozlash

1. Telegram'da [@BotFather](https://t.me/BotFather) ga `/newbot` yozing, nom
   bering — sizga token beriladi (`TELEGRAM_BOT_TOKEN`).
2. O'z chat ID'ingizni bilish uchun [@userinfobot](https://t.me/userinfobot)ga
   `/start` yozing — u sizga ID raqamingizni yuboradi (`TELEGRAM_ADMIN_CHAT_ID`).
3. Ikkala qiymatni `.env` (yoki Render Environment) ga kiriting va serverni
   qayta ishga tushiring.
4. Botga birinchi marta `/start` yozing (Telegram bir tomonlama xabar
   yubormaydi, avval siz botga yozishingiz kerak).

### Bot imkoniyatlari

**📄 Fayl yuklash** — botga PDF, Word (.docx) yoki .txt fayl tashlasangiz,
ichidagi test savollari o'qilib saytga qo'shiladi. Javobida hisobot keladi:
nechta savol saqlandi, ulardan nechtasi 4 variantli, nechtasi 3 yoki 2
variantli, to'g'ri javobi belgilanmaganlari nechta.

**Buyruqlar** (menyudan ham tanlash mumkin):

| Buyruq | Vazifasi |
|---|---|
| `/stats` | Savollar soni, topshirganlar, o'rtacha natija, variantlar taqsimoti |
| `/latest` | So'nggi 5 ta natija |
| `/parol` | Admin parolini eslatish (parol esdan chiqsa) |
| `/limit` | AI sarflov hisoboti: bugun nechta so'rov, qaysi modelga, tokenlar |
| `/sayt` | Sayt manzili |
| `/tozalash` | Barcha testlarni o'chirish (tasdiqlash so'raladi, zaxira saqlanadi) |

Har bir test tugaganda xabar avtomatik keladi.

## Gemini AI kalitini olish

1. [aistudio.google.com/apikey](https://aistudio.google.com/apikey) ga kiring
   (bepul, Google akkaunt bilan).
2. **Create API key** tugmasini bosing, kalitni nusxalang.
3. `.env` fayliga `GEMINI_API_KEY=...` qilib qo'ying.
4. Admin panel → **Testlar** → **🤖 AI bilan test yaratish** bo'limida matn
   joylashtirib sinab ko'ring.

Bepul tarifda kunlik/daqiqalik so'rov chegarasi bor — agar xatolik chiqsa,
biroz kutib qayta urinib ko'ring.

## Papka tuzilishi

```
v2/
  server.js          — Express server, barcha API
  public/index.html  — frontend (SPA, 3 dizayn)
  data/
    datas.json       — savollar bazasi (correct javob bilan — faqat serverda)
    savee.json       — test natijalari
    settings.json     — tizim sozlamalari
    backups/         — avtomatik zaxira nusxalari
  .env.example        — kerakli o'zgaruvchilar namunasi
```
