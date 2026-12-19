/**
 * Telegram sodiqlik kartasi (lib/loyaltyCard.ts, app/api/tg/card) — sof funksiyalar va haqiqiy MongoDB oqimi:
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/loyaltyCard.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'crypto';

const RUN = Math.random().toString(36).slice(2, 8);
// db.ts MASTER_DB_NAME ni modul yuklanganda o'qiydi — importlardan OLDIN (asosiy master bazaga tegmasin)
vi.hoisted(() => {
  const run = Math.random().toString(36).slice(2, 8);
  process.env.MASTER_DB_NAME = `lctest_master_${run}`;
  if (process.env.MONGO_TEST_URI) process.env.MONGO_URI = process.env.MONGO_TEST_URI;
  process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token:123';
  process.env.TELEGRAM_BOT_USERNAME = '@savora_test_bot';
});

vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }));

import {
  parseLoyaltyStartParam, isOwnContact, loyaltyBotLink, uzContactPhone, maskPhone,
} from '@/lib/loyaltyCard';

const URI = process.env.MONGO_TEST_URI;
const ORG_HEX = '0123456789abcdef01234567';

describe('start parametri va kontakt egasi', () => {
  it('faqat lc_ + 24 hex', () => {
    expect(parseLoyaltyStartParam(`lc_${ORG_HEX}`)).toBe(ORG_HEX);
    expect(parseLoyaltyStartParam(`lc_${ORG_HEX.toUpperCase()}`)).toBe(ORG_HEX);
    expect(parseLoyaltyStartParam(`lc_${ORG_HEX}0`)).toBeNull();
    expect(parseLoyaltyStartParam(`lc_${ORG_HEX.slice(1)}`)).toBeNull();
    expect(parseLoyaltyStartParam(`lc_${ORG_HEX.slice(1)}g`)).toBeNull();
    expect(parseLoyaltyStartParam(ORG_HEX)).toBeNull();
    expect(parseLoyaltyStartParam(`su_${ORG_HEX}`)).toBeNull();
    expect(parseLoyaltyStartParam(`lc_${ORG_HEX}&x=1`)).toBeNull();
    expect(parseLoyaltyStartParam('lc_')).toBeNull();
    expect(parseLoyaltyStartParam(undefined)).toBeNull();
    expect(parseLoyaltyStartParam({})).toBeNull();
  });

  it('kontakt faqat yuboruvchining o\'zi bo\'lsa', () => {
    expect(isOwnContact(111, { user_id: 111, phone_number: '998901234567' })).toBe(true);
    expect(isOwnContact('111', { user_id: 111 })).toBe(true);
    expect(isOwnContact(111, { user_id: 222 })).toBe(false);
    expect(isOwnContact(111, { phone_number: '998901234567' })).toBe(false); // user_id yo'q — Telegram'da yo'q kontakt
    expect(isOwnContact(111, null)).toBe(false);
    expect(isOwnContact(undefined, { user_id: 111 })).toBe(false);
    expect(isOwnContact('', { user_id: '' })).toBe(false);
  });

  it('havola, telefon va niqob', () => {
    expect(loyaltyBotLink(ORG_HEX)).toBe(`https://t.me/savora_test_bot?start=lc_${ORG_HEX}`);
    expect(loyaltyBotLink('yomon')).toBeNull();
    const prev = process.env.TELEGRAM_BOT_USERNAME;
    delete process.env.TELEGRAM_BOT_USERNAME;
    expect(loyaltyBotLink(ORG_HEX)).toBeNull();
    process.env.TELEGRAM_BOT_USERNAME = prev;

    expect(uzContactPhone('998901234567')).toBe('+998 90 123 45 67');
    expect(uzContactPhone('+998901234567')).toBe('+998 90 123 45 67');
    expect(uzContactPhone('+79161234567')).toBeNull();
    expect(uzContactPhone('')).toBeNull();
    expect(maskPhone('+998 90 123 45 67')).toBe('+998 90 *** ** 67');
  });
});

/** Telegram Mini App initData — rasmiy algoritm bilan imzolangan (lib/telegramAuth.validateInitData) */
function buildInitData(botToken: string, user: Record<string, unknown>, authDate = Math.floor(Date.now() / 1000)): string {
  const fields: Record<string, string> = { auth_date: String(authDate), query_id: 'AAE-test', user: JSON.stringify(user) };
  const dcs = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secret).update(dcs).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}

describe.skipIf(!URI)('sodiqlik kartasi oqimi (MongoDB)', () => {
  const tenantDb = `lctest_t_${RUN}`;
  const offDb = `lctest_off_${RUN}`;
  let master: Awaited<ReturnType<typeof import('@/lib/masterDb').getMasterModels>>;
  let tenant: Awaited<ReturnType<typeof import('@/lib/tenantDb').getTenantModels>>;
  let off: Awaited<ReturnType<typeof import('@/lib/tenantDb').getTenantModels>>;
  let lc: typeof import('@/lib/loyaltyCard');
  let orgId = '';
  let offOrgId = '';

  beforeAll(async () => {
    master = await (await import('@/lib/masterDb')).getMasterModels();
    const { getTenantModels } = await import('@/lib/tenantDb');
    tenant = await getTenantModels(tenantDb);
    off = await getTenantModels(offDb);
    lc = await import('@/lib/loyaltyCard');
    const exp = new Date(Date.now() + 30 * 86400_000);
    const org = await master.Organization.create({ name: 'Rami <Shop>', slug: `lc-${RUN}`, dbName: tenantDb, expiresAt: exp });
    const offOrg = await master.Organization.create({ name: 'Off', slug: `lcoff-${RUN}`, dbName: offDb, expiresAt: exp });
    orgId = String(org._id);
    offOrgId = String(offOrg._id);
    await tenant.ShopSettings.create({
      key: 'main',
      loyalty: { enabled: true, cashbackPercent: 3, tiers: [{ minSpend: 1_000_000, percent: 5 }, { minSpend: 5_000_000, percent: 10 }] },
    });
    await off.ShopSettings.create({ key: 'main', loyalty: { enabled: false } });
  }, 30_000);

  afterAll(async () => {
    if (!master) return;
    await tenant?.conn.dropDatabase();
    await off?.conn.dropDatabase();
    await master.conn.dropDatabase();
  });

  it('noma\'lum do\'kon va o\'chirilgan dastur — muloyim javob, yozuv yo\'q', async () => {
    const unknown = await lc.botStartLoyalty(`lc_${ORG_HEX}`, '500', '500');
    expect(unknown.askContact).toBeFalsy();
    expect(unknown.text).toMatch(/topilmadi/);
    const disabled = await lc.botStartLoyalty(`lc_${offOrgId}`, '500', '500');
    expect(disabled.askContact).toBeFalsy();
    expect(disabled.text).toMatch(/yoqilmagan/);
    const bad = await lc.botStartLoyalty('lc_xyz', '500', '500');
    expect(bad.askContact).toBeFalsy();
    expect(await master.TgLoyaltyLink.countDocuments({ telegramUserId: '500' })).toBe(0);
    // Kutilayotgan bog'lanish yo'q — kontakt ro'yxatdan o'tish oqimiga qoladi
    expect(await lc.botLoyaltyContact('500', '500', { user_id: 500, phone_number: '998900000000' })).toBeNull();
  });

  it('yangi mijoz: havola → begona raqam rad → o\'z raqami → mijoz + karta yaratiladi', async () => {
    const start = await lc.botStartLoyalty(`lc_${orgId}`, '777', '777');
    expect(start.askContact).toBe(true);
    expect(start.text).toContain('Rami &lt;Shop&gt;'); // HTML ekranlangan
    const pending = await master.TgLoyaltyLink.findOne({ telegramUserId: '777' }).lean();
    expect(pending?.status).toBe('pending');
    expect(pending?.expiresAt).toBeInstanceOf(Date);

    const foreign = await lc.botLoyaltyContact('777', '777', { user_id: 999, phone_number: '998901112200' });
    expect(foreign?.askContact).toBe(true);
    expect(await tenant.Customer.countDocuments({})).toBe(0);

    const ok = await lc.botLoyaltyContact('777', '777', { user_id: 777, phone_number: '998935554433', first_name: 'Dilnoza', last_name: 'Aliyeva' });
    expect(ok?.restoreMenu).toBe(true);
    expect(ok?.card?.url).toMatch(/\/tg\/card$/);
    const c = await tenant.Customer.findOne({ phone: '+998 93 555 44 33' }).lean();
    expect(c?.fullName).toBe('Dilnoza Aliyeva');
    expect(c?.cardNo).toMatch(/^LC\d{10}$/);
    const link = await master.TgLoyaltyLink.findOne({ telegramUserId: '777' }).lean();
    expect(link?.status).toBe('linked');
    expect(String(link?.customerId)).toBe(String(c?._id));
    expect(link?.expiresAt).toBeUndefined();

    // Qayta /start — raqam so'ralmaydi, darhol karta tugmasi; mijoz takrorlanmaydi
    const again = await lc.botStartLoyalty(`lc_${orgId}`, '777', '777');
    expect(again.askContact).toBeFalsy();
    expect(again.card).toBeTruthy();
    expect(await tenant.Customer.countDocuments({})).toBe(1);
    // Bog'langandan keyingi kontakt — sodiqlik oqimi aralashmaydi
    expect(await lc.botLoyaltyContact('777', '777', { user_id: 777, phone_number: '998935554433' })).toBeNull();
  });

  it('mavjud mijoz (eski formatdagi raqam) topiladi, karta raqami saqlanadi', async () => {
    const existing = await tenant.Customer.create({ fullName: 'Bobur Eski', phone: '+998901234567', cardNo: 'LC0000000042' });
    await lc.botStartLoyalty(`lc_${orgId}`, '888', '888');
    const ok = await lc.botLoyaltyContact('888', '888', { user_id: 888, phone_number: '+998 90 123 45 67', first_name: 'Boshqa' });
    expect(ok?.card).toBeTruthy();
    const link = await master.TgLoyaltyLink.findOne({ telegramUserId: '888' }).lean();
    expect(String(link?.customerId)).toBe(String(existing._id));
    const after = await tenant.Customer.findById(existing._id).lean();
    expect(after?.cardNo).toBe('LC0000000042');
    expect(after?.fullName).toBe('Bobur Eski');
    expect(await tenant.Customer.countDocuments({ phone: /1234567|123 45 67/ })).toBe(1);
  });

  it('API: tasdiqlangan initData → balans, daraja, QR; soxta initData — 401; o\'chirilgan dastur — yashiriladi', async () => {
    const { POST } = await import('@/app/api/tg/card/route');
    const cust = await tenant.Customer.findOne({ phone: '+998 93 555 44 33' }).lean();
    await tenant.Customer.updateOne({ _id: cust!._id }, { $set: { bonusBalance: 12_500 } });
    // Umrbod xarid 1.2 mln (5% daraja), keyingisi 5 mln dan — 3.8 mln qoldi
    await tenant.Sale.collection.insertOne({ customerId: cust!._id, status: 'completed', totalAmount: 1_200_000, createdAt: new Date() });
    // O'chirilgan dasturli do'konga ham bog'langan yozuv bo'lsa — javobda bo'lmaydi
    const offCust = await off.Customer.create({ fullName: 'X', phone: '+998 93 555 44 33', cardNo: 'LC1111111111' });
    await master.TgLoyaltyLink.create({ telegramUserId: '777', orgId: offOrgId, customerId: offCust._id, status: 'linked' });

    const call = (initData: string) => POST(new Request('http://t/api/tg/card', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.9.${RUN.length}.1` },
      body: JSON.stringify({ initData }),
    }));

    const res = await call(buildInitData('test-bot-token:123', { id: 777, first_name: 'Dilnoza' }));
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.ok).toBe(true);
    expect(j.cards).toHaveLength(1);
    const card = j.cards[0];
    expect(card).toMatchObject({
      orgId, shopName: 'Rami <Shop>', customerName: 'Dilnoza Aliyeva', phoneMasked: '+998 93 *** ** 33',
      balance: 12_500, tierPercent: 5, cashbackPercent: 3, tier: { minSpend: 1_000_000, percent: 5 },
      nextTier: { minSpend: 5_000_000, percent: 10, amountLeft: 3_800_000 },
    });
    expect(card.cardNo).toBe(cust!.cardNo);
    expect(card.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    // To'liq telefon chiqmaydi
    expect(JSON.stringify(j)).not.toContain('555 44 33');

    expect((await call(buildInitData('boshqa-token', { id: 777 }))).status).toBe(401);
    expect((await call(buildInitData('test-bot-token:123', { id: 777 }, Math.floor(Date.now() / 1000) - 3 * 86400))).status).toBe(401);
    expect((await call('')).status).toBe(400);

    // Bog'lanmagan Telegram foydalanuvchisi — bo'sh ro'yxat
    const none = await (await call(buildInitData('test-bot-token:123', { id: 4242 }))).json();
    expect(none).toEqual({ ok: true, cards: [] });
  });
});
