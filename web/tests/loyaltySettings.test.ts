/**
 * Sozlamalar → «Sodiqlik» (app/actions/loyaltySettings.ts): tekshiruv chegaralari, darajalar, huquq va saqlash.
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/loyaltySettings.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Types } from 'mongoose';
import { getDictionary } from '@/lib/i18n/dict';
import { tr } from '@/lib/i18n/fmt';
import { DEFAULT_LOYALTY, LOYALTY_LIMITS } from '@/lib/loyalty/calc';

const URI = process.env.MONGO_TEST_URI;
const RUN = Math.random().toString(36).slice(2, 8);
const dbName = `loyaltyset_t_${RUN}`;
const dict = getDictionary('uz');
const k = dict.loyalty.settings;

// Sessiya: tenant modellari va huquqlarni test boshqaradi
const ctl = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  models: null as any,
  user: { id: new Types.ObjectId().toString(), username: 'egasi', role: 'admin', dbName, organizationId: new Types.ObjectId().toString(), tokenVersion: 0 } as Record<string, unknown>,
  denied: new Set<string>(),
};
const ALL_FEATURES = new Proxy({}, { get: () => true });

vi.mock('@/lib/tenantSession', () => ({
  getTenantSession: async () => ({ user: ctl.user, org: { name: 'Test', slug: 'test' }, features: ALL_FEATURES, ...ctl.models }),
  getTenantAdminSession: async () => ({ user: ctl.user, org: { name: 'Test', slug: 'test' }, features: ALL_FEATURES, ...ctl.models }),
}));
vi.mock('@/lib/i18n/server', () => ({
  getI18n: async () => ({ locale: 'uz', d: dict }),
  getDict: async () => dict,
  getLocale: async () => 'uz',
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/permissionGuard', async (orig) => {
  const real = await orig<typeof import('@/lib/permissionGuard')>();
  const { permissionDeniedError } = await import('@/lib/permissions');
  return {
    ...real,
    checkPermission: async (_u: unknown, key: string) => (ctl.denied.has(key) ? permissionDeniedError(key as never) : null),
    userCan: async (_u: unknown, key: string) => !ctl.denied.has(key),
  };
});
vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }));

// Saqlashgacha yetmaydigan (tekshiruvda to'xtaydigan) holatlar uchun soxta model — baza kerak emas
const saved: unknown[] = [];
const fakeShopSettings = {
  findOne: () => ({ lean: async () => null }),
  updateOne: async (...args: unknown[]) => { saved.push(args); return {}; },
};

type Fields = Record<string, string | number | boolean | undefined | { minSpend: unknown; percent: unknown }[]>;
function fd(f: Fields): FormData {
  const out = new FormData();
  out.set('_flags', '1');
  for (const [key, v] of Object.entries(f)) {
    if (v === undefined || v === false) continue;
    if (key === 'tiers') out.set('tiers', JSON.stringify(v));
    else out.set(key, v === true ? '1' : String(v));
  }
  return out;
}
const valid = (over: Fields = {}): Fields => ({
  enabled: true, cashbackPercent: 3, minPurchase: 0, expiryDays: 90, redeemEnabled: true, maxRedeemPercent: 50, tiers: [], ...over,
});

async function save(f: Fields) {
  const { saveLoyaltySettingsAction } = await import('@/app/actions/loyaltySettings');
  return saveLoyaltySettingsAction(null, fd(f));
}

describe('sodiqlik sozlamalari — tekshiruv (bazasiz)', () => {
  beforeEach(() => {
    ctl.models = { ShopSettings: fakeShopSettings };
    ctl.denied = new Set();
    saved.length = 0;
  });

  it('keshbek: 0 va 50 — ha; 50.1, -1, 2.55 — yo\'q', async () => {
    const err = tr(k.cashbackRange, { max: LOYALTY_LIMITS.maxCashback });
    expect(await save(valid({ cashbackPercent: 0 }))).toEqual({ success: k.saved });
    expect(await save(valid({ cashbackPercent: 50 }))).toEqual({ success: k.saved });
    expect(await save(valid({ cashbackPercent: 2.5 }))).toEqual({ success: k.saved });
    expect(await save(valid({ cashbackPercent: 50.1 }))).toEqual({ error: err });
    expect(await save(valid({ cashbackPercent: -1 }))).toEqual({ error: err });
    expect(await save(valid({ cashbackPercent: 2.55 }))).toEqual({ error: err });
    expect(await save(valid({ cashbackPercent: 'abc' }))).toEqual({ error: err });
  });

  it('bonus ulushi 1–90 butun', async () => {
    const err = tr(k.redeemRange, { max: LOYALTY_LIMITS.maxRedeem });
    expect(await save(valid({ maxRedeemPercent: 1 }))).toEqual({ success: k.saved });
    expect(await save(valid({ maxRedeemPercent: 90 }))).toEqual({ success: k.saved });
    expect(await save(valid({ maxRedeemPercent: 0 }))).toEqual({ error: err });
    expect(await save(valid({ maxRedeemPercent: 91 }))).toEqual({ error: err });
    expect(await save(valid({ maxRedeemPercent: 10.5 }))).toEqual({ error: err });
  });

  it('muddat 0–3650 butun, eng kam chek ≥ 0 butun', async () => {
    const err = tr(k.expiryRange, { max: LOYALTY_LIMITS.maxExpiryDays });
    expect(await save(valid({ expiryDays: 0 }))).toEqual({ success: k.saved });
    expect(await save(valid({ expiryDays: 3650 }))).toEqual({ success: k.saved });
    expect(await save(valid({ expiryDays: 3651 }))).toEqual({ error: err });
    expect(await save(valid({ expiryDays: 1.5 }))).toEqual({ error: err });
    expect(await save(valid({ minPurchase: '1 000 000' }))).toEqual({ success: k.saved });
    expect(await save(valid({ minPurchase: -5 }))).toEqual({ error: k.minPurchaseBad });
    expect(await save(valid({ minPurchase: 10.5 }))).toEqual({ error: k.minPurchaseBad });
  });

  it('yoqiq dasturda son maydoni bo\'sh — xato', async () => {
    expect(await save(valid({ cashbackPercent: undefined }))).toEqual({ error: k.badValue });
    // Bonus to'lov o'chiq — foizi ixtiyoriy
    expect(await save(valid({ redeemEnabled: false, maxRedeemPercent: undefined }))).toEqual({ success: k.saved });
  });

  it('darajalar: foiz 0.1–50, summa ≥ 0 butun, ko\'pi bilan 10, takror summa — rad', async () => {
    const pctErr = tr(k.tierPctRange, { max: LOYALTY_LIMITS.maxTierPercent });
    expect(await save(valid({ tiers: [{ minSpend: 0, percent: 0.1 }, { minSpend: 1000, percent: 50 }] }))).toEqual({ success: k.saved });
    expect(await save(valid({ tiers: [{ minSpend: 0, percent: 0 }] }))).toEqual({ error: pctErr });
    expect(await save(valid({ tiers: [{ minSpend: 0, percent: 50.1 }] }))).toEqual({ error: pctErr });
    expect(await save(valid({ tiers: [{ minSpend: -1, percent: 5 }] }))).toEqual({ error: k.tierMinBad });
    expect(await save(valid({ tiers: [{ minSpend: 1.5, percent: 5 }] }))).toEqual({ error: k.tierMinBad });
    expect(await save(valid({ tiers: [{ minSpend: '', percent: 5 }] }))).toEqual({ error: k.badValue });
    expect(await save(valid({ tiers: [{ minSpend: 500, percent: 3 }, { minSpend: 500, percent: 5 }] }))).toEqual({ error: k.tierDup });
    const many = Array.from({ length: LOYALTY_LIMITS.maxTiers + 1 }, (_, i) => ({ minSpend: i * 100, percent: 1 }));
    expect(await save(valid({ tiers: many }))).toEqual({ error: tr(k.tiersMax, { n: LOYALTY_LIMITS.maxTiers }) });
    expect(await save(valid({ tiers: many.slice(0, LOYALTY_LIMITS.maxTiers) }))).toEqual({ success: k.saved });
  });

  it('darajalar summa bo\'yicha tartiblanib saqlanadi', async () => {
    await save(valid({ tiers: [{ minSpend: 5000, percent: 5 }, { minSpend: 1000, percent: 2 }, { minSpend: 3000, percent: 3 }] }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const set = (saved.at(-1) as any)[1].$set;
    expect(set['loyalty.tiers']).toEqual([{ minSpend: 1000, percent: 2 }, { minSpend: 3000, percent: 3 }, { minSpend: 5000, percent: 5 }]);
  });

  it('noto\'g\'ri JSON — xato', async () => {
    const { saveLoyaltySettingsAction } = await import('@/app/actions/loyaltySettings');
    const f = fd(valid());
    f.set('tiers', '{bad');
    expect(await saveLoyaltySettingsAction(null, f)).toEqual({ error: k.badValue });
  });

  it('loyalty.manage huquqi yo\'q — rad, hech narsa saqlanmaydi', async () => {
    ctl.denied = new Set(['loyalty.manage']);
    const r = await save(valid());
    expect(r?.error).toBeTruthy();
    expect(r?.success).toBeUndefined();
    expect(saved).toHaveLength(0);
  });
});

describe.skipIf(!URI)('sodiqlik sozlamalari — saqlash (MongoDB)', () => {
  beforeAll(async () => {
    process.env.MONGO_URI = URI;
    ctl.models = await (await import('@/lib/tenantDb')).getTenantModels(dbName);
  }, 30_000);

  afterAll(async () => {
    if (!ctl.models?.conn) return;
    await ctl.models.conn.dropDatabase().catch(() => {});
  });

  beforeEach(() => { ctl.denied = new Set(); });

  it('sukut: dastur o\'chiq', async () => {
    const { getLoyaltySettings } = await import('@/lib/shopSettings');
    expect(await getLoyaltySettings(ctl.models.ShopSettings)).toEqual(DEFAULT_LOYALTY);
  });

  it('saqlash → getLoyaltySettings bir xil qaytaradi; audit yoziladi', async () => {
    const { getLoyaltySettings } = await import('@/lib/shopSettings');
    const { recordAudit } = await import('@/lib/audit');
    const { revalidatePath } = await import('next/cache');
    const r = await save(valid({ cashbackPercent: 2.5, minPurchase: 10000, expiryDays: 30, maxRedeemPercent: 40, tierStacksWithPromo: true,
      tiers: [{ minSpend: 5000000, percent: 5 }, { minSpend: 1000000, percent: 2 }] }));
    expect(r).toEqual({ success: k.saved });
    expect(await getLoyaltySettings(ctl.models.ShopSettings)).toEqual({
      enabled: true, cashbackPercent: 2.5, minPurchase: 10000, expiryDays: 30, maxRedeemPercent: 40, redeemEnabled: true,
      tiers: [{ minSpend: 1000000, percent: 2 }, { minSpend: 5000000, percent: 5 }], tierStacksWithPromo: true,
    });
    expect(vi.mocked(recordAudit).mock.calls.at(-1)?.[1]).toMatchObject({ action: 'settings.loyalty' });
    const paths = vi.mocked(revalidatePath).mock.calls.map((c) => c[0]);
    expect(paths).toContain('/app/settings');
    expect(paths).toContain('/app/pos');
  });

  it('o\'chirish (forma maydonlari yuborilmaydi) — qolgan qiymatlar saqlanib qoladi', async () => {
    const { getLoyaltySettings } = await import('@/lib/shopSettings');
    const before = await getLoyaltySettings(ctl.models.ShopSettings);
    // O'chiq formada fieldset disabled: faqat _flags va tiers yuboriladi
    expect(await save({ tiers: before.tiers })).toEqual({ success: k.saved });
    expect(await getLoyaltySettings(ctl.models.ShopSettings)).toEqual({ ...before, enabled: false });
    // Qayta yoqish — qiymatlar joyida
    expect(await save(valid({ cashbackPercent: before.cashbackPercent, minPurchase: before.minPurchase, expiryDays: before.expiryDays,
      maxRedeemPercent: before.maxRedeemPercent, tierStacksWithPromo: true, tiers: before.tiers }))).toEqual({ success: k.saved });
    expect(await getLoyaltySettings(ctl.models.ShopSettings)).toEqual(before);
  });

  it('huquqsiz saqlash bazani o\'zgartirmaydi', async () => {
    const { getLoyaltySettings } = await import('@/lib/shopSettings');
    const before = await getLoyaltySettings(ctl.models.ShopSettings);
    ctl.denied = new Set(['loyalty.manage']);
    expect((await save(valid({ cashbackPercent: 10 })))?.error).toBeTruthy();
    expect(await getLoyaltySettings(ctl.models.ShopSettings)).toEqual(before);
  });
});
