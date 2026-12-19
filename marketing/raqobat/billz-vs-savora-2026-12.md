# BILLZ va Savora: taqqoslash va reja (2026-12-19)

Manbalar: BILLZ kabineti (doniyorceo.billz.io, faqat ko'rildi, hech narsa o'zgartirilmadi), billz.io ochiq sahifalari, App Store / Play izohlari, Savora kodi (`web/`, `mobile/`).

## 1. BILLZ'da nima bor (kabinetda ko'rilgani)

| Bo'lim | Ichidagilar |
|---|---|
| Mahsulotlar | Katalog, Import, Inventarizatsiya, Transfer, Qayta baholash, Hisobdan chiqarish |
| Sotuvlar | Yangi sotuv (POS), Barcha sotuvlar |
| Mijozlar | Barcha mijozlar, Guruhlar va teglar, Mijozlar qarzlari |
| Marketing | Aksiyalar, Promokodlar, SMS tarqatish |
| Hisobotlar | Sevimlilar; Do'kon (yig'ma, tranzaksiyalar); Mahsulotlar (10 ta: sotuv, samaradorlik, importlar, yetkazib beruvchi kesimida, qoldiq, **inventarizatsiya natijalari**, buyurtma qaytarish, hisobdan chiqarish, **ABC-tahlil**, transferlar); Sotuvchilar; Mijozlar (yangi/qaytuvchi, o'rtacha chek); Marketing (aksiya samaradorligi) |
| Moliyalashtirish | Rahmat Pul (Multicard): 300 mln gacha, yiliga 32% dan, 12 oy |
| Boshqaruv | Xodimlar (joriy/o'chirilgan/bloklangan), Rollar |
| Sozlamalar | Profil, Kompaniya, Tarif, Sotuvlar (interfeys, chek shablonlari, to'lov turlari, **valyutalar va kurs**, **yaxlitlash**), Mahsulotlar (o'lchov birliklari, ulgurji/erkin narx, salbiy marjinallik, kam/manfiy qoldiq, artikul, bir nechta shtrix-kod, tez qo'shish), Bildirishnomalar, Ilovalar |
| Ilovalar do'koni | BILLZ Pay (QR, Payme GO 0% komissiya), BILLZ Print (termoprinter), BILLZ Loyalty Bot (Telegram'da karta, keshbek), PAX terminal, E-POS virtual kassa (soliqqa chek), BILLZ Desktop (internetsiz kassa), Robohub va easySell (Uzum, Wildberries, Ozon, Yandex Market), Shtrix-M tarozi, Vemcount, Webkassa KZ |
| POS ekrani | Klaviatura tugmalari (/, J, K, L, O), ulgurji narx almashtirgich, sotuvchi tanlash, promokod, chegirma 15/30/50/75%, «Kechiktirish» (otlojka) |
| Dashboard | Sotuv grafigi, do'konlar kesimi, **sotuv targetlari** (maqsad qo'yish) |

Ochiq ma'lumot: TBC Bank 53% ulushini oldi (2025-06), 4000–7000 do'kon, asosiy segment moda/kosmetika. Tariflar: Lite 99k, Start 299k, Advanced 499k, Pro 999k so'm; qo'shimcha lokatsiya ~$15; sinov 7 kun.

## 2. BILLZ'ning Savoradan ustun tomonlari (bizning zaif joylar)

Muhimlik tartibida:

1. **Fiskal chek (E-POS, Rahmat POS orqali).** Savorada soliqqa chek yuborilmaydi, chekda «Fiskal chek emas» deb yozilgan. Do'kon uchun bu qonuniy majburiyat, ko'chishni to'xtatadigan eng katta sabab.
2. **Onlayn to'lov integratsiyasi (Payme GO QR, PAX terminal).** Bizda Click/Payme faqat to'lov turi belgisi, API orqali ulanmagan.
3. **Loyallik:** keshbek, jamg'arma chegirma, mijoz guruhlari va teglari, Telegram'da sodiqlik kartasi. Savorada umuman yo'q.
4. **Marketing:** aksiyalar (1+1=3 va h.k.), promokodlar, aksiya samaradorligi hisoboti.
5. **Haqiqiy inventarizatsiya:** sanab chiqish, qisman inventarizatsiya, farq akti va natijalar hisoboti. Bizda faqat qoldiq ko'rinishi bor.
6. **Analitika:** ABC-tahlil, yangi/qaytuvchi mijozlar, yetkazib beruvchi va import kesimida sotuv, sotuv targetlari.
7. **Uskuna:** termoprinterga to'g'ridan-to'g'ri chop etish, tarozi. Bizda faqat brauzer orqali chop etish.
8. **Internetsiz kassa kompyuterda (BILLZ Desktop).** Bizda offline faqat mobilda.
9. **Marketpleyslar (Uzum, WB, Ozon, Yandex) hamkorlar orqali, 1C, ochiq API.**
10. **Kichik sozlamalar:** valyuta va kurs, yaxlitlash, bir nechta shtrix-kod, salbiy marjinallikni taqiqlash, chek shablonlari.

## 3. Savoraning BILLZ'dan ustun tomonlari

- **Sohalar:** restoran (zal, stollar, oshxona ekrani, bron, food cost), ishlab chiqarish sexi (texkarta, tannarx), telefon do'koni (IMEI, qora ro'yxat). BILLZ asosan moda/chakana uchun.
- **AI direktor:** kunlik tahlil va tavsiyalar. BILLZ'da yo'q.
- **Nasiya va kredit:** bo'lib to'lash, bank krediti kassasi, qarz daftari, eslatmalar.
- **Mobil ilova:** deyarli butun tizim telefonda va internetsiz sotuv bor. BILLZ'ning iOS ilovasi haqida «telefonda sotuv qilib bo'lmaydi, bag ko'p» degan izohlar bor.
- **O'z marketpleysi (Savora Market) va QR-menyu.**
- **Telegram Mini App va Telegram orqali ro'yxatdan o'tish.** BILLZ ilovasida yangi foydalanuvchi ro'yxatdan o'ta olmaydi.
- **Bepul tarif** (BILLZ'da eng arzoni 99k).
- **Ishlab chiqarish/restoran/telefon do'konlari uchun bitta tizim:** BILLZ bunday mijozni yo'qotadi.
- **Kunduzgi, tungi va qora mavzu** (BILLZ izohlarida qorong'i mavzu so'ralgan).

Narxlar bo'yicha holat: 249k (bizda) va 299k (ularda) — biz arzonroqmiz, lekin bizda 1 filial, ularda 3 ta. Pro 499k teng. Eng yuqori tarifda biz qimmatroqmiz: Biznes 1,29 mln, BILLZ Pro 999k.

## 4. Reja

### P0 — 0–4 hafta: ko'chishni to'xtatadigan to'siqlarni olib tashlash
1. **«BILLZ'dan 1 kunda ko'chish».** BILLZ Excel eksportini (mahsulot, variant, qoldiq, mijoz, qarz) to'g'ridan-to'g'ri qabul qiluvchi import shabloni. Mavjud `lib/productImport.ts` ustiga quriladi. Eng arzon va eng ko'p ta'sir qiladigan ish.
2. **Fiskal chek: E-POS yoki Rahmat POS bilan integratsiya** (o'z OFD'imizni qurmaymiz, BILLZ ham hamkor orqali qiladi). Avval hamkor API'si va shartnomasi aniqlanadi — bu sizning qadamingiz.
3. **Haqiqiy inventarizatsiya:** sanoq hujjati (to'liq/qisman), skaner bilan sanash (mobil ham), farq akti, qoldiqni tuzatish, natijalar hisoboti.
4. **POS paritetini tekshirish:** klaviatura tugmalari, «kechiktirish», ulgurji narx almashtirgich, sotuvchi tanlash. Yo'qlari qo'shiladi.
5. **Sinov muddatini bir xil qilish:** saytda 7 kun (`app/page.tsx`), lekin `lib/organizations.ts:154` da standart 30 kun.

### P1 — 1–2 oy: BILLZ bilan tenglashish
6. **Loyallik:** mijoz guruhlari va teglari, bonus/keshbek (muddati bilan), jamg'arma chegirma. Telegram botimiz bor, sodiqlik kartasini Mini App ichida beramiz.
7. **Aksiyalar va promokodlar** + aksiya samaradorligi hisoboti.
8. **Hisobotlar:** ABC-tahlil, yangi/qaytuvchi mijozlar, yetkazib beruvchi va kirim kesimida sotuv, sotuv targetlari dashboardda.
9. **Payme/Click QR to'lov API** (to'lov holati avtomatik tasdiqlanadi).
10. **Printer:** mobilda Bluetooth ESC/POS, webda WebUSB yoki kichik lokal agent; chek shablonlari.
11. **Sozlamalar:** valyuta va kurs, yaxlitlash, bir nechta shtrix-kod, salbiy marjinallik/manfiy qoldiq taqiqlari.

### P2 — 2–4 oy: BILLZ'dan o'zib ketish
12. **Ochiq API va webhooklar** (hamkorlar va onlayn do'konlar uchun).
13. **Uzum Market qoldiq/buyurtma sinxroni** (BILLZ'da faqat uchinchi tomon orqali).
14. **Didox elektron hisob-faktura** — BILLZ'da yo'q, ulgurji va B2B mijozlar uchun kuchli dalil.
15. **1C eksporti, tarozi integratsiyasi.**
16. **Webda internetsiz kassa** (PWA + IndexedDB, mobildagi navbat mantig'i qayta ishlatiladi).

### Marketing va savdo (kod bilan parallel)
- **Narx:** «BILLZ'dan o'tganlarga» taklif: 3 oy −50% yoki bepul ko'chirish xizmati. Boshlang'ich tarifida filial sonini 2–3 ga ko'tarish va Biznes tarifini 999k atrofida qayta ko'rib chiqish.
- **Xabar:** «Restoran, sex, telefon do'koni — bitta tizimda», «AI direktor», «Telefonda to'liq ishlaydi, internetsiz ham». Faqat kodda bor funksiyalarni aytamiz.
- **O'tgan mijozlardan so'rash:** BILLZ'dan nima uchun ketishdi va nimani sog'inishyapti. Ochiq manbalarda aniq sabablar yo'q, bu eng ishonchli ma'lumot bo'ladi.

### Eslatma
- Marketing SMS (BILLZ'dagi «SMS tarqatish») — SMS ishi 2026-10-19 da to'xtatilgan, siz aytmaguningizcha boshlanmaydi.
