# Instagram Direct — Meta ilovasini sozlash

Savora'ning Instagram integratsiyasi (`lib/instagram/*`) ishlashi uchun **Meta Developers**'da bitta ilova kerak.
Bu ilova Savora platformasiniki: barcha do'konlar o'z Instagram'ini shu bitta ilova orqali ulaydi.

**Kim nima qiladi:**
- 🧑 **Otabek** — Meta akkaunti, ilova yaratish, kompaniya verifikatsiyasi, App Review uchun video.
- 🤖 **Claude** — serverga env qo'yish va deploy (prod'dagi har bir amal ruxsat bilan), maxfiylik sahifasini to'ldirish.

Atamalar:
- **Meta ilovasi (App)** — Meta'da ro'yxatdan o'tgan dastur. Instagram API'dan foydalanish uchun shu ilovaning kalitlari kerak.
- **Webhook** — Instagram'ga yangi xabar kelganda Meta Savora serveriga o'zi yuboradigan so'rov.
- **App Review** — Meta ilovani tekshirib, unga barcha akkauntlar bilan ishlashga ruxsat berishi. Undan oldin ilova faqat
  test akkauntlari bilan ishlaydi.
- **Development / Live rejim** — ilova avval Development (sinov) rejimida, App Review'dan keyin Live (ishchi) rejimga o'tadi.

---

## 0-qadam. Tayyorgarlik (🧑, 10 daqiqa)

1. Savora'ning Instagram sahifasi (`@savora__uz`) **Business** yoki **Creator** turida bo'lsin:
   Instagram → Sozlamalar → Akkaunt turi va vositalar → Professional akkauntga o'tish.
2. Sinov uchun **ikkinchi Instagram akkaunt** kerak (shaxsiy bo'lishi mumkin). U «mijoz» rolida Direct'ga yozadi.
3. **Meta Business portfolio** (business.facebook.com): kompaniya nomi, manzil, telefon, sayt (`https://savora.uz`).

## 1-qadam. Ilova yaratish (🧑, 10 daqiqa)

1. https://developers.facebook.com → **My Apps** → **Create App**.
2. Nom: `Savora`. Kontakt email — sizniki.
3. **Use case** tanlash: **«Manage messaging & content on Instagram»**.
4. Business portfolio'ni tanlang (0-qadamdagi).
5. Yaratilgach: **App settings → Basic**:
   - **Privacy Policy URL:** `https://savora.uz/privacy`
   - **Terms of Service URL:** `https://savora.uz/terms`
   - **User data deletion:** «Data deletion instructions URL» → `https://savora.uz/privacy#ochirish` (2-qadamdagi bo'lim bo'yicha — 🤖 qo'shib beradi)
   - **App icon** (1024×1024) — Savora logotipi.
   - **Category:** Business and pages.
   - Saqlash.

## 2-qadam. Instagram API sozlamasi (🧑, 15 daqiqa)

**Use cases → Customize → «API setup with Instagram login»** sahifasi:

1. **Instagram app ID** va **Instagram app secret** shu yerda ko'rinadi. ⚠️ Ular «App settings → Basic»dagi Meta App ID'dan
   **farq qiladi**. Bizga aynan **Instagram** app ID/secret kerak.
2. **Business login settings** → **OAuth redirect URIs**:
   ```
   https://savora.uz/api/instagram/oauth
   ```
3. **Permissions** ro'yxatida quyidagi uchtasi bo'lsin:
   - `instagram_business_basic`
   - `instagram_business_manage_messages`
   - `instagram_business_manage_comments`

Ikkala qiymatni (Instagram app ID va secret) **chatga yozmang**. Ularni serverdagi env'ga o'zingiz kiritasiz (3-qadam) yoki xavfsiz
yo'l bilan berasiz.

## 3-qadam. Serverga kalitlar va deploy (🤖 + 🧑)

Prod `.env` ga uchta qiymat yoziladi (o'zingiz yangi tasodifiy token yarating: `openssl rand -hex 24`):

```
INSTAGRAM_APP_ID=<Instagram app ID>
INSTAGRAM_APP_SECRET=<Instagram app secret>
INSTAGRAM_WEBHOOK_VERIFY_TOKEN=<o'zingiz yaratgan tasodifiy satr>
```

Keyin web deploy qilinadi. Webhook manzili Meta tekshiruvidan o'tishi uchun kod serverda **ishlab turgan** bo'lishi kerak.
Prod'dagi har bir amalni 🤖 oldin aytib, ruxsat so'raydi.

## 4-qadam. Webhook ulash (🧑, 5 daqiqa, deploydan keyin)

Yana **«API setup with Instagram login» → Configure webhooks**:

- **Callback URL:** `https://savora.uz/api/instagram/webhook`
- **Verify token:** 3-qadamdagi `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` qiymatining o'zi.
- **Verify and save** → yashil belgi chiqishi kerak. Chiqmasa: deploy bo'lmagan yoki token mos emas.
- **Webhook fields:** `messages` va `comments` ni **Subscribe** qiling.

> Agar keyinroq xabarlar kelsa-yu, serverda «Webhook: ruxsatsiz» chiqsa: imzo Meta ilovaning asosiy secret'i bilan kelyapti.
> Unda `App settings → Basic → App secret` qiymatini `META_APP_SECRET` env'iga qo'shamiz.

## 5-qadam. Test akkauntlarni qo'shish (🧑, 5 daqiqa)

Development rejimida ilova **faqat ilovada roli bor** akkauntlar bilan ishlaydi:

1. **App roles → Roles → Add People → Instagram Tester** → `@savora__uz` va ikkinchi (mijoz) akkaunt.
2. Har bir akkaunt taklifni qabul qiladi: Instagram (brauzerda) → Sozlamalar → **Ilovalar va saytlar** (Apps and websites) →
   **Tester invites** → Accept.

## 6-qadam. Jonli sinov (🧑 + 🤖, 10 daqiqa)

1. Savora'ga do'kon egasi sifatida kiring → **E-commerce → Instagram** → **Instagram'ni ulash** → `@savora__uz` bilan ruxsat bering.
2. **AI sotuvchi**ni yoqing. Kerak bo'lsa «Izohdagi narxi?» ni ham yoqing.
3. «Onlayn do'kon» sahifasida kamida bir nechta tovar e-commerce'da ko'rinib turganini tekshiring. AI faqat shu tovarlarni biladi.
4. Ikkinchi akkauntdan `@savora__uz` ga yozing: «Salom, iPhone bormi?» — 3–5 soniyada javob kelishi kerak.
5. Buyurtmagacha olib boring (ism, telefon, olib ketish). Buyurtma **Onlayn buyurtmalar**ga tushadi.
6. Muammo bo'lsa 🤖 server loglarini ko'radi (`instagram.*` yozuvlari).

## 7-qadam. App Review — barcha do'konlar uchun ochish (🧑, 2–4 hafta)

1. **Business verification:** App settings → Basic → «Verify business» (guvohnoma va STIR hujjatlari). Bir necha kun oladi.
2. **App Review → Permissions and features** → uchta ruxsat uchun **Advanced Access** so'rang:
   `instagram_business_basic`, `instagram_business_manage_messages`, `instagram_business_manage_comments`.
3. Har bir ruxsat uchun **izoh** (inglizcha) va **ekran yozuvi (screencast)**:
   - *basic:* «Business owner connects their Instagram professional account to Savora to see their profile and inbox.»
     Video: kirish → Instagram'ni ulash → ruxsat oynasi → ulangan akkaunt ko'rinadi.
   - *manage_messages:* «Customer messages arrive in the shop's Savora inbox; the shop (or its automated sales assistant,
     which the owner turns on) replies within the 24-hour window.» Video: ikkinchi akkauntdan xabar → Savora'da ko'rinadi →
     AI javobi → xodim qo'lda javob beradi.
   - *manage_comments:* «When a customer asks the price in a comment, the shop replies privately in Direct.» Video: izohga
     «narxi?» → Direct'da javob.
4. Videoda: ingliz tilidagi UI talab qilinmaydi, lekin har qadamda nima bo'layotganini inglizcha subtitr bilan yozish tavsiya etiladi.
5. Tasdiqlangach: ilovani **Live** rejimga o'tkazing (yuqoridagi App Mode tugmasi).

Rad etilsa — sababini 🤖 ga yuboring, birga tuzatamiz.

---

## Marketing eslatmasi

App Review o'tmaguncha Instagram funksiyasini mijozlarga **va'da qilmaymiz**. Live rejimdan keyin taqdimot va landingga
qo'shiladi.
