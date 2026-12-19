# Savora REST API v1

Savora ochiq API orqali internet-do'kon, 1C, Uzum bilan sinxronlash dasturi, Telegram do'kon yoki boshqa tizimni do'koningizga ulaysiz: mahsulot, qoldiq, mijoz va sotuvlarni o'qiysiz, onlayn buyurtma yuborasiz va webhook orqali hodisalar haqida darhol xabar olasiz.

- Asosiy manzil: `https://savora.uz/api/v1`
- Format: JSON (UTF-8), sanalar — ISO 8601 (UTC), summalar — so'm (butun son)
- Hujjat versiyasi: 2026-12

## Kalit olish

1. Do'kon egasi sifatida kiring: **Do'kon sozlamalari → API va webhooklar**.
2. Kalitga nom bering, kerakli ruxsatlarni (scope) belgilang va **Kalit yaratish** ni bosing.
3. Kalit (`sav_...`) faqat bir marta ko'rsatiladi — darhol xavfsiz joyga saqlang. Bazada kalitning o'zi emas, faqat xeshi saqlanadi.
4. Kerak bo'lmasa — **Bekor qilish**. Bekor qilingan kalit darhol ishlamay qoladi.

Kalitni brauzer kodiga, mobil ilovaga yoki ochiq repozitoriyga qo'ymang — faqat serveringizda saqlang.

## Autentifikatsiya

Har so'rovda sarlavha:

```
Authorization: Bearer sav_XXXXXXXXXX_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
```

Kalit qaysi do'konga tegishli bo'lsa, so'rov faqat o'sha do'kon ma'lumotlari bilan ishlaydi — boshqa do'kon ma'lumotiga hech qanday parametr bilan kirib bo'lmaydi.

Ulanishni tekshirish:

```
curl https://savora.uz/api/v1/me \
  -H "Authorization: Bearer $SAVORA_KEY"
```

## Ruxsatlar (scope)

| Scope | Nima beradi |
|---|---|
| `products:read` | Mahsulotlar va filiallar ro'yxati |
| `stock:read` | Filiallar bo'yicha qoldiq |
| `customers:read` | Mijozlar ro'yxati |
| `customers:write` | Mijoz qo'shish |
| `sales:read` | Sotuvlar (to'lovlar va qaytarishlar bilan) |
| `orders:write` | Onlayn buyurtma yuborish va holatini ko'rish |

Ruxsat yetmasa — `403 insufficient_scope`.

## Limitlar

- Har kalit uchun daqiqasiga so'rov limiti (standart 120, sozlamada 600 gacha).
- Javob sarlavhalari: `X-RateLimit-Limit`, `X-RateLimit-Remaining`.
- Limit oshsa — `429 rate_limited` va `Retry-After` (soniya).
- Onlayn buyurtmalar — kalit bo'yicha soatiga 600 tagacha.

## Xatolar

Barcha xatolar bir xil ko'rinishda:

```
{
  "error": {
    "code": "invalid_request",
    "message": "So'rov parametrlari noto'g'ri",
    "details": [{ "path": "updatedSince", "message": "updatedSince: ISO 8601 sana kerak" }]
  }
}
```

| HTTP | code | Ma'nosi |
|---|---|---|
| 400 | `invalid_request` | Parametr yoki JSON noto'g'ri |
| 401 | `unauthorized` | Kalit yo'q, noto'g'ri yoki bekor qilingan |
| 402 | `org_expired` | Obuna muddati tugagan — faqat o'qish (GET) ishlaydi |
| 403 | `insufficient_scope` | Kalitda kerakli ruxsat yo'q |
| 403 | `org_suspended` | Do'kon to'xtatilgan |
| 404 | `not_found` | Topilmadi |
| 422 | `unprocessable` | Biznes qoidasi: tovar sotuvda emas, omborda yetarli emas, narx o'zgargan |
| 429 | `rate_limited` | Limit oshdi |
| 500 | `internal` | Server xatosi — keyinroq qayta urinib ko'ring |

## Sahifalash (kursor)

Ro'yxatlar `limit` (1–200, standart 50) va `cursor` bilan sahifalanadi. Javobda `nextCursor` bo'lsa — keyingi sahifa uchun shu qiymatni `cursor` ga bering; `null` — oxirgi sahifa. Tartib — o'zgarish vaqti (sotuvlarda yaratilgan vaqt) bo'yicha o'sish, shuning uchun sinxronlash paytida yangi yozuvlar qo'shilsa ham sahifalar siljimaydi.

Inkremental sinxronlash: oxirgi muvaffaqiyatli sinxron vaqtini saqlang va keyingi safar `updatedSince=<vaqt>` bilan so'rang.

```
curl "https://savora.uz/api/v1/products?limit=100&updatedSince=2026-12-01T00:00:00Z" \
  -H "Authorization: Bearer $SAVORA_KEY"
```

## Mahsulotlar

`GET /api/v1/products` — scope `products:read`

| Parametr | Izoh |
|---|---|
| `limit`, `cursor` | Sahifalash |
| `updatedSince` | Shu vaqtdan keyin o'zgarganlar |
| `branchId` | Faqat shu filial |
| `barcode` | Barkod yoki IMEI bo'yicha |
| `itemCode` | Filialdan mustaqil tovar kodi bo'yicha |
| `includeDeleted` | `1` — o'chirilganlar ham (`deleted: true`), sinxron uchun |

Savora'da har mahsulot yozuvi bitta filialga tegishli. Bir xil tovar bir necha filialda bo'lsa — har biri alohida yozuv, umumiy `itemCode` bilan. Variantlar (rang, o'lcham) — `variant.groupId` umumiy, `variant.name` — tur nomi.

```
{
  "data": [
    {
      "id": "6763f0c2a1b2c3d4e5f60718",
      "itemCode": "CHY-001",
      "name": "Choynak",
      "kind": "goods",
      "variant": { "groupId": "g-choynak", "name": "1 litr" },
      "attributes": { "brand": null, "model": null, "color": "oq", "size": null },
      "barcodes": ["4780000000017"],
      "category": { "id": "6763f0c2a1b2c3d4e5f60001", "name": "Idishlar" },
      "unit": "dona",
      "prices": { "sale": 50000, "old": 60000, "wholesale": null, "currency": "UZS" },
      "branchId": "6763f0c2a1b2c3d4e5f60100",
      "stock": { "trackQuantity": true, "available": 12, "status": "in_stock" },
      "ikpu": null,
      "marked": false,
      "photoUrl": null,
      "listingId": "6763f0c2a1b2c3d4e5f60999",
      "deleted": false,
      "createdAt": "2026-12-01T08:00:00.000Z",
      "updatedAt": "2026-12-18T10:15:00.000Z"
    }
  ],
  "nextCursor": "MTczNDUxNjkwMDAwMC42NzYzZjBjMmExYjJjM2Q0ZTVmNjA3MTg"
}
```

`listingId` — tovar Savora Market'da onlayn sotuvda bo'lsa uning kartochkasi (onlayn buyurtma uchun); aks holda `null`. Kelish narxi API orqali berilmaydi.

`GET /api/v1/branches` — filiallar (`id`, `name`, `address`, `phone`, `active`, `isMain`). Scope: `products:read`, `stock:read` yoki `sales:read`.

## Qoldiq

`GET /api/v1/stock` — scope `stock:read`

Parametrlar: `limit`, `cursor`, `updatedSince`, `branchId`, `productId`, `itemCode`. Faqat ombordagi tovarlar (xizmat va to'plamning o'z qoldig'i yo'q).

```
curl "https://savora.uz/api/v1/stock?branchId=6763f0c2a1b2c3d4e5f60100" \
  -H "Authorization: Bearer $SAVORA_KEY"
```

```
{
  "data": [
    {
      "productId": "6763f0c2a1b2c3d4e5f60718",
      "itemCode": "CHY-001",
      "name": "Choynak",
      "branchId": "6763f0c2a1b2c3d4e5f60100",
      "unit": "dona",
      "trackQuantity": true,
      "available": 12,
      "status": "in_stock",
      "updatedAt": "2026-12-18T10:15:00.000Z"
    }
  ],
  "nextCursor": null
}
```

`available` — sotish mumkin bo'lgan miqdor (kg, metr kabi birlikda kasr bo'lishi mumkin). Yagona tovar (masalan IMEI'li telefon) uchun `trackQuantity: false` va `available` 1 yoki 0.

## Mijozlar

`GET /api/v1/customers` — scope `customers:read`. Parametrlar: `limit`, `cursor`, `updatedSince`, `phone` (oxirgi 9 raqam bo'yicha qidiradi).

`POST /api/v1/customers` — scope `customers:write`

```
curl -X POST https://savora.uz/api/v1/customers \
  -H "Authorization: Bearer $SAVORA_KEY" \
  -H "Content-Type: application/json" \
  -d '{"fullName":"Alisher Karimov","phone":"+998901234567","address":"Toshkent, Chilonzor"}'
```

Shu telefon raqamli mijoz allaqachon bo'lsa — yangisi yaratilmaydi: `200` va mavjud mijoz (`"created": false`). Yangi bo'lsa — `201` (`"created": true`).

## Sotuvlar

`GET /api/v1/sales` — scope `sales:read`

| Parametr | Izoh |
|---|---|
| `from`, `to` | Davr (ISO 8601). Standart — oxirgi 30 kun; ko'pi bilan 92 kun |
| `branchId` | Filial |
| `status` | `paid`, `partial` (qarz qolgan), `cancelled` |
| `limit`, `cursor` | Sahifalash |

Savora'da har sotuv hujjatida bitta tovar qatori (`items`). Bir xarid (bir chek) qatorlari umumiy `checkoutId` bilan bog'lanadi.

```
{
  "data": [
    {
      "id": "6763f1aaa1b2c3d4e5f60aaa",
      "saleNo": "S20261218-0042",
      "checkoutId": "q3Zt9wXk2LmA",
      "createdAt": "2026-12-18T10:15:00.000Z",
      "branchId": "6763f0c2a1b2c3d4e5f60100",
      "status": "paid",
      "returnStatus": "none",
      "paymentType": "cash",
      "items": [{ "productId": "6763f0c2a1b2c3d4e5f60718", "name": "Choynak", "qty": 2, "unit": "dona", "ikpu": null, "total": 100000 }],
      "totalAmount": 100000,
      "paidAmount": 100000,
      "remainingAmount": 0,
      "discount": 0,
      "currency": "UZS",
      "customer": null,
      "payments": [{ "amount": 100000, "method": "cash", "paidAt": "2026-12-18T10:15:00.000Z" }],
      "returns": [],
      "cancelledAt": null,
      "soldBy": "kassir1"
    }
  ],
  "nextCursor": null,
  "period": { "from": "2026-11-18T10:15:00.000Z", "to": "2026-12-18T10:15:00.000Z" }
}
```

- `paymentType`: `cash` (naqd/karta), `debt` (qarz), `installment` (nasiya), `bank_credit` (bank krediti).
- `returnStatus`: `none`, `partial` (qisman qaytarilgan — `returns` da tafsilot), `cancelled` (sotuv bekor qilingan).
- Qisman qaytarishda `items[0].qty` va `totalAmount` qaytarilgandan keyingi qiymat.

## Onlayn buyurtma

`POST /api/v1/orders` — scope `orders:write`

Buyurtma do'konning **Onlayn buyurtmalar** ro'yxatiga «yangi» holatida tushadi. Sotuv va pul faqat do'kon buyurtmani yakunlaganda yoziladi (to'lov topshirishda). Narx va qoldiq jonli tekshiriladi. Tovar Savora Market'da onlayn sotuvda bo'lishi kerak (`listingId` bor).

```
curl -X POST https://savora.uz/api/v1/orders \
  -H "Authorization: Bearer $SAVORA_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "clientId": "shop-order-100245",
    "customer": { "name": "Alisher Karimov", "phone": "+998901234567" },
    "delivery": "delivery",
    "address": "Toshkent, Chilonzor 9-kvartal, 12-uy",
    "note": "Soat 18:00 dan keyin",
    "items": [
      { "productId": "6763f0c2a1b2c3d4e5f60718", "qty": 2, "price": 50000 }
    ]
  }'
```

| Maydon | Izoh |
|---|---|
| `clientId` | Ixtiyoriy, 8–64 belgi. Sizdagi buyurtma raqami: tarmoq uzilib qayta yuborsangiz ikkinchi buyurtma ochilmaydi |
| `customer.name`, `customer.phone` | Xaridor |
| `delivery` | `pickup` (olib ketadi) yoki `delivery` (yetkazib berish — `address` majburiy) |
| `items[]` | 1–50 qator: `productId` yoki `listingId` (bittasi), `qty`, ixtiyoriy `price` |

`price` berilsa va joriy narxdan farq qilsa — `422` (`reason: priceChanged`, `details.price` — joriy narx). Javob `201`:

```
{ "data": { "id": "6763f2bba1b2c3d4e5f60bbb", "orderNo": "E20261218-0007", "status": "new", "total": 100000, "currency": "UZS" } }
```

`422` sabablari (`details.reason`): `unavailable` (onlayn sotuvda emas), `notEnough` (`details.available`), `priceChanged`, `badQty` (dona tovar — butun son).

`GET /api/v1/orders/{id}` — buyurtma holati: `new` → `accepted` → `completed` yoki `rejected` / `cancelled`. Yakunlanganda `saleNos` — do'konda yozilgan sotuvlar.

## Webhooklar

Hodisa yuz berganda Savora siz ko'rsatgan **https** manzilga `POST` yuboradi. Sozlash: **Do'kon sozlamalari → API va webhooklar → Webhook qo'shish**. Imzo siri (`whsec_...`) faqat bir marta ko'rsatiladi.

| Hodisa | Qachon |
|---|---|
| `sale.created` | Yangi sotuv: kassa, POS, mobil ilova, oflayn sinxron (restoran cheki va onlayn buyurtma yakuni hozircha kirmaydi — ular uchun `GET /api/v1/sales`) |
| `sale.returned` | Qisman qaytarish (`type: partial`) yoki sotuvni bekor qilish (`type: cancel`) |
| `product.updated` | Mahsulot kartochkasi o'zgardi (narx, nom, qoldiq va h.k.) |
| `stock.changed` | Mahsulot qoldig'i o'zgardi |
| `order.created` | Yangi onlayn buyurtma (Savora Market yoki API) |

So'rov tanasi:

```
{
  "id": "evt_5f2b9c0e8a7d6c5b4a3f2e1d",
  "event": "sale.created",
  "createdAt": "2026-12-18T10:15:01.000Z",
  "shopId": "6763f0c2a1b2c3d4e5f60001",
  "data": {
    "checkoutId": "q3Zt9wXk2LmA",
    "source": "pos",
    "paymentType": "cash",
    "methods": ["cash"],
    "branchId": "6763f0c2a1b2c3d4e5f60100",
    "total": 100000,
    "remaining": 0,
    "currency": "UZS",
    "items": [{ "saleId": "6763f1aaa1b2c3d4e5f60aaa", "saleNo": "S20261218-0042", "productId": "6763f0c2a1b2c3d4e5f60718", "itemCode": "CHY-001", "name": "Choynak", "qty": 2, "unit": "dona", "total": 100000, "discount": 0 }]
  }
}
```

Sarlavhalar:

- `X-Savora-Event` — hodisa nomi (`ping` — sozlamadagi sinov)
- `X-Savora-Event-Id` — hodisa id (takrorni aniqlash uchun)
- `X-Savora-Delivery` — yetkazish id
- `X-Savora-Signature` — `t=<unix soniya>,v1=<hex HMAC-SHA256>`

### Imzoni tekshirish

Imzo: `HMAC-SHA256(secret, "<t>.<so'rov tanasi>")` (hex). Tanani o'zgartirmasdan (xom holda) o'qing; `t` 5 daqiqadan eski bo'lsa rad eting.

```
// Node.js (Express)
const crypto = require('crypto');
app.post('/savora/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const header = req.get('X-Savora-Signature') || '';
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  const expected = crypto.createHmac('sha256', process.env.SAVORA_WEBHOOK_SECRET)
    .update(parts.t + '.' + req.body.toString('utf8')).digest('hex');
  const fresh = Math.abs(Date.now() / 1000 - Number(parts.t)) < 300;
  const ok = fresh && parts.v1 && parts.v1.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts.v1));
  if (!ok) return res.status(400).end();
  const event = JSON.parse(req.body);
  // event.id bo'yicha takrorni tekshiring, keyin navbatga qo'ying
  res.status(200).end();
});
```

```
# PHP
$body = file_get_contents('php://input');
parse_str(str_replace(',', '&', $_SERVER['HTTP_X_SAVORA_SIGNATURE'] ?? ''), $p);
$expected = hash_hmac('sha256', $p['t'] . '.' . $body, getenv('SAVORA_WEBHOOK_SECRET'));
if (abs(time() - (int)$p['t']) > 300 || !hash_equals($expected, $p['v1'] ?? '')) { http_response_code(400); exit; }
```

### Yetkazish va qayta urinish

- Javob `2xx` bo'lsa — yetkazildi. Boshqa holat, 10 soniyadan ortiq kutish yoki ulanish xatosi — qayta urinish: 1 daq, 5 daq, 15 daq, 1 soat, 3 soat, 6 soat, 12 soat (jami 8 urinish).
- Redirect (3xx) kuzatilmaydi — yakuniy manzilni kiriting.
- Bir hodisa bir necha marta kelishi mumkin — `id` bo'yicha takrorni o'tkazib yuboring. Tartib kafolatlanmaydi — `createdAt` ga qarang.
- Ketma-ket 10 ta hodisa yetkazilmasa manzil avtomatik o'chiriladi; sozlamada qayta yoqing.
- Hodisalar sotuvni to'xtatmaydi: avval navbatga yoziladi, keyin (odatda bir daqiqa ichida) yuboriladi.
- `product.updated` va `stock.changed` qisqa vaqtdagi o'zgarishlar yig'ilib (bir necha soniya) bitta hodisa bo'lib keladi.
- Yetkazishlar jurnali (30 kun) sozlamalar sahifasida.

### Xavfsizlik

- Faqat `https://` manzil. Lokal va xususiy tarmoq manzillari (localhost, 10.x, 192.168.x, 127.x va h.k.) qabul qilinmaydi.
- Sir va kalitlarni kodga yozmang — muhit o'zgaruvchisida saqlang. Sir oshkor bo'lsa — **Yangi sir**.
