# Restoran/kafe yo'nalishi — «AI operatsion direktor» rejasi (2026-12)

Manba: restory-ai.com — sitemap'dagi barcha sahifalar (bosh, /iiko, /syrve, /1c, /fitbase; ru/kk/uz/en),
App Store sahifasi. 2026-12-07 da o'qildi.

## 1. Restory AI kim

- **Raqobatchi, bevosita bizning bozorda**: saytning to'liq o'zbekcha versiyasi bor, misollar so'mda
  («Kechagi savdo 159 800 000 so'm»). Ilova uz/ru/kk/ky/tr/en tilida, so'm va dirhamda hisoblaydi.
- Qozog'iston kelib chiqishi (WhatsApp +7 708…). Yo'nalishlar: restoran (iiko/Syrve), chakana (1C), fitnes (Fitbase), stomatologiya (MACDENT).
- «400+ biznes, 5 mamlakat» deb da'vo qiladi, lekin mijozlar sharhlari hali «tez orada yuklanadi», App Store'da baho yo'q.
  Ilova versiyasi 1.0.2 (2026-11-23), Android hali `stage` domenida → **mahsulot yosh**.
- Narx yopiq — filiallar soniga qarab, sotuv WhatsApp/Telegram orqali. Ilova ichida xarid yo'q.
- Kassa/ERP emas — iiko, 1C va boshqalarni **faqat o'qiydi**. Ulanish «1 kunda».

## 2. Barcha funksiyalari (sahifalar bo'yicha yig'ildi)

**AI analitik (chat)**
- Matn yoki ovoz orqali savol → raqam bilan javob. «Ikkinchi agent har bir javobni tekshiradi», «qanday hisoblangani ko'rinadi».
- Suhbat kontekstini eslaydi, «tahlilni davom ettirish» tugmalari (filial/taom/yetkazib beruvchi bo'yicha chuqurlashish).
- Misol savollar: «Qaysi taomlarni zarariga sotyapmiz?», «Qaysi ofitsant eng yaxshi qo'shimcha sotadi?»,
  «Bu hafta qancha mahsulot hisobdan chiqarildi va nega?», «Zal qaysi soatlarda bo'sh?», «Yomg'ir yetkazib berishga qanday ta'sir qildi?».

**Hisobotlar**
- Ertalabki (ega — barcha filiallar), kechki smena xulosasi (menejer — reja, bekor qilishlar, chegirmalar, soatlik yuk),
  haftalik (oshpaz — tannarx, qimmatlagan masalliqlar), marketolog (sharhlar, aksiya ta'siri).
- Storis kabi varaqlanadi, PDF'ga eksport, kompaniya logotipi bilan. Jadval va oluvchilar har kimga alohida.

**Signallar (Pulse lentasi)**
- «Bugungi chegirmalar odatdagidan 2 barobar», «14:00 gacha tushum o'rtacha jumadan 24% past», «Salat tannarxi 31,2% — me'yordan yuqori».
- Har kimga o'z sohasi bo'yicha; tunda jim rejim; turlari bo'yicha sozlanadi.

**Dashboard konstruktori**
- Bir jumla bilan dashboard: AI bir nechta variant taklif qiladi, so'z bilan tahrirlanadi.
- Birinchi kirishda AI «nima ish qilasiz?» deb so'raydi va rolga mos dashboard taklif qiladi.
- 20+ tayyor vidjet: kun pulsi, soatlik tushum, stansiya bo'yicha tushum, stop-list, top-10 taom,
  kanallar (zal/yetkazish/agregator), tannarx kategoriya bo'yicha, masalliq narxi o'sishi, sharhlar.
- Telefon bosh ekrani vidjetlari (iOS/Android), Live Activity (qulf ekranida jarayon), **ommaviy vidjet havolasi** (hamkor yoki ekran uchun).

**Ishchi o'rnida (frontline)**
- **Oshxona monitori**: 10 soniya harakatsizlikdan keyin vidjet ko'rsatadi — o'rtacha tayyorlanish vaqti, kechikkan buyurtmalar,
  me'yordan uzoq tayyorlanayotgan taomlar (stansiya bo'yicha).
- **Kassada «Smena ligasi»**: ofitsantlar reytingi va smena maqsadi — qo'shimcha sotish uchun musobaqa.

**Manbalar**: iiko/Syrve, iiko Cloud/iikoCard (yetkazish, stop-list, bron, bonuslar), 1C, Google Sheets (reja, ish haqi),
2GIS/Yandex sharhlari, Instagram (raqobatchilar ham), Meta reklama, ob-havo, Excel/CSV/PDF chatga yuborish, PostgreSQL.

**Xavfsizlik**: faqat o'qish, kalitlar shifrlangan, kompaniyalar ajratilgan, rol bo'yicha kirish,
ism/tovar nomlari AI'ga x1/x2 yorliq bilan yuboriladi.

**Sotuv/joriy etish**: demo → ulanish → jamoani taklif qilish. Bir hafta ichida bepul o'qitish, 24/7 yordam, Telegram orqali kirish.

## 3. Biz bilan solishtirish

| Imkoniyat | Restory | Savora hozir | Izoh |
|---|---|---|---|
| Kassa, stollar, oshxona, ombor | yo'q (iiko kerak) | **bor** | bizning asosiy ustunligimiz |
| Ma'lumot manbai | integratsiya, kechikish bilan | o'z bazamiz, real vaqt | |
| AI hisobot | bor, ko'p rolli | `lib/ai` — umumiy, restoranga xos emas | kengaytirish kerak |
| Ertalabki/kechki avtomatik hisobot | bor | yo'q | |
| Og'ish signallari | bor | yo'q (faqat kam qoldiq) | |
| Tannarx (food cost) | bor | `Recipe` bor, hisobot yo'q | |
| Masalliq narxi o'sishi | bor | `GoodsReceipt` bor, signal yo'q | |
| Tayyorlanish vaqti | bor | `Order.readyAt/servedAt` bor, hisobot yo'q | |
| Chegirma/bekor qilish nazorati | bor | `Order.discount/cancelReason` bor, signal yo'q | |
| Ofitsant reytingi | bor | `Order.waiterId` bor, ekran yo'q | |
| Kanallar (zal/yetkazish) | bor | `Order.source` bor | |
| AI chat | bor | yo'q | |
| Sharhlar, Instagram, ob-havo | bor | yo'q | keyinga |
| Bosh ekran vidjeti, PDF | bor | yo'q | keyinga |
| Narx | yopiq, qimmat (tarmoqlar uchun) | ochiq, 7 kun bepul | kichik va o'rta kafe — bizniki |

**Xulosa:** Restory tarmoq restoranlarga (iiko ishlatadigan) qaratilgan. Bizning segment — iiko'si yo'q, kassasi ham,
tahlili ham kerak bo'lgan kichik va o'rta kafe/restoranlar. Ularga «kassa + AI direktor bitta ilovada» taklif qilamiz.
Restory ishlatadigan ma'lumotning deyarli hammasi bizning bazada allaqachon yig'ilmoqda — qoladi faqat ko'rsatish va signal.

## 4. Reja — bosqichlar (yangilangan)

### 1-bosqich (1–2 hafta): Ertalabki va kechki hisobot
- `lib/ai/snapshot.ts` ga restoran bo'limi: tushum va o'tgan haftaning shu kuni bilan solishtirish, cheklar soni, o'rtacha chek,
  kanal (`source`) va stansiya ulushi, top-5 taom, chegirmalar, bekor qilishlar (sababi bilan), o'rtacha tayyorlanish vaqti.
- Ertalab 08:00 da egaga (barcha filiallar), smena yopilganda menejerga (o'z filiali) — Telegram + ilova push.
- Prod cron qatori kerak (deploy paytida).

### 2-bosqich (2 hafta): Og'ish signallari (qoidalar asosida, AI xarajatisiz)
- Chegirma > 2× o'rtacha; bekor qilishlar ko'paygan; soatlik tushum shu kunning o'rtachasidan >20% past;
  tayyorlanish vaqti me'yordan oshgan; stop-listdagi taom ko'p so'ralmoqda.
- **Kirimda narx signali**: `GoodsReceipt` dagi narx oxirgi 3 kirim o'rtachasidan >10% yuqori bo'lsa — qabul paytida, to'lovdan oldin.
- Jim soatlar va signal turlarini sozlash.

### 3-bosqich (2–3 hafta): Tannarx va oshxona
- `Recipe` × sotuv × oxirgi kirim narxi → har kungi food cost (taom/kategoriya bo'yicha), «zarariga sotilayotgan taomlar» ro'yxati.
- **Oshxona ekranida** (KDS) bo'sh paytda vidjet: o'rtacha tayyorlanish vaqti, kechikkanlar, me'yordan uzoq taomlar.
  Buning uchun mahsulotga «me'yoriy tayyorlanish vaqti» maydoni kerak bo'ladi.

### 4-bosqich (2 hafta): «Smena ligasi»
- Ofitsant kabineti (`/app/tables/me`) va kassir oynasida: smena maqsadi, ofitsantlar reytingi (tushum, o'rtacha chek).
- Restory'da bu faqat iiko'da ishlaydi, bizda esa o'z kassamizda — namoyishda ko'rsatish uchun kuchli funksiya.

### 5-bosqich (3–4 hafta): AI chat
- AI raqamni o'zi o'ylab topmaydi: tayyor hisoblash funksiyalarini chaqiradi (tool use), javobda manba va hisoblash usuli ko'rsatiladi.
- Rol bo'yicha cheklov (xodim faqat o'z filiali). Ism/tovar nomlarini yorliq bilan almashtirish.
- Kunlik limit yoki faqat yuqori tarifda (AI xarajati).

### 6-bosqich (keyin)
- Rol bo'yicha dashboard shablonlari (ega, menejer, oshpaz); PDF hisobot; telefon bosh ekrani vidjeti.
- Sharhlar (Google Maps, Yandex), ob-havo, Instagram — talab bo'lsa.

## 5. Sotuv va marketing
- Pozitsiya: **«Restoraningiz uchun kassa + AI direktor — bitta ilovada, iiko'siz»**.
- Restory'dan olinadigan usullar: «o'z ma'lumotingizda sinab ko'ring» CTA, sahifada chat-ssenariylar («bu chatlarni taniysizmi?»),
  «oldin → endi» bloklari, rolga qarab foyda (ega/menejer/oshpaz/moliya), «tahlilchi o'rnini bosmaydi» FAQ.
- Namoyishda dom24 demosida: ertalabki Telegram hisobot, chegirma signali, smena ligasi.
- Halol da'vo qoidasi: har bir bosqich kodda paydo bo'lmaguncha saytda yoki taqdimotda va'da qilinmaydi.

## 6. Muhokama uchun ochiq savollar
1. Tartib: avval hisobot (tez natija) yoki avval tannarx (ko'proq tejash, lekin texkartalar to'ldirilgan bo'lishi kerak)?
2. AI direktor hamma tariflarga kiradimi yoki «Restoran Pro» kabi alohida tarifmi?
3. Hisobot va signallar qayerga boradi: Telegram, ilova push yoki ikkalasiga ham?
4. Pilot: dom24 demosi yoki haqiqiy restoran?

## 7. Holat (2026-12-07)

| Bosqich | Holat | Kod |
|---|---|---|
| 1. Ertalabki hisobot (08:00, kechagi kun, o'tgan hafta bilan) | ✅ | `lib/restaurant/digest.ts`, cron `restaurant-digest` |
| 2. Og'ish signallari + kirimda narx signali | ✅ | `lib/restaurant/alerts.ts` (cron `restaurant-alerts`, 15 daq), `lib/production/priceAlerts.ts` |
| 3. Food cost (hisobotlar → «Tannarx») + KDS'da bugungi tezlik | ✅ | `lib/restaurant/foodCost.ts`, `lib/restaurant/kitchenStats.ts` |
| 4. Smena ligasi (kunlik maqsad + reyting, ofitsant kabineti) | ✅ | `lib/restaurant/league.ts`, sozlama `restaurant.dailyGoal` |
| 5. AI chat (tool use, nomlar yorliqda, «qanday hisoblandi») | ✅ | `lib/ai/chat.ts`, `POST /api/restaurant/ai-chat` |
| 6. Rol dashboardlari, PDF, bosh ekran vidjeti, sharhlar | ⏳ keyin | — |

Sozlamalar: «Bildirishnomalar» → «Restoran: ertalabki hisobot» va «Restoran: og'ish signallari» (sukut — yoqiq, faqat `tables` moduli bor do'konlarga).
Deploy paytida: `deploy/crontab.example` dagi ikki yangi qator (08:00 `restaurant-digest`, har 15 daq `restaurant-alerts`) prod crontab'ga qo'shilsin.
Hali yo'q: mobil ilovada liga/food cost/AI chat ekrani (web'da bor), sharh va ob-havo manbalari.
