/**
 * Kassa sodiqlik amallari (app/actions/posLoyalty.ts) va posSaleAction bilan mosligi — haqiqiy MongoDB bilan:
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/posLoyalty.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Types } from 'mongoose';
import { getDictionary } from '@/lib/i18n/dict';

const URI = process.env.MONGO_TEST_URI;
const RUN = Math.random().toString(36).slice(2, 8);
const dbName = `posloyalty_t_${RUN}`;
const dict = getDictionary('uz');

// Sessiya va muhit: haqiqiy tenant modellari, foydalanuvchi va huquqlar test boshqaradi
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
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => { throw Object.assign(new Error('NEXT_REDIRECT'), { url }); },
  notFound: () => { throw new Error('NOT_FOUND'); },
}));
vi.mock('@/lib/permissionGuard', async (orig) => {
  const real = await orig<typeof import('@/lib/permissionGuard')>();
  const { permissionDeniedError } = await import('@/lib/permissions');
  return {
    ...real,
    checkPermission: async (_u: unknown, key: string) => (ctl.denied.has(key) ? permissionDeniedError(key as never) : null),
    userCan: async (_u: unknown, key: string) => !ctl.denied.has(key),
    mobilePermissionDenied: async () => null,
  };
});
vi.mock('@/lib/mobileAuth', () => ({ authenticateMobile: async () => ctl.user }));
vi.mock('@/lib/mobileOrg', () => ({ getMobileFeatures: async () => ALL_FEATURES, kirimChiqimDenied: async () => null }));
vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }));
vi.mock('@/lib/telegram', () => ({ sendTelegram: vi.fn(async () => true), sendTelegramTo: vi.fn(async () => true), tgEscape: (v: unknown) => String(v) }));
vi.mock('@/lib/shopNotify', () => ({ notifyNewSale: vi.fn(async () => {}), salePayLabel: (t: string) => t }));
vi.mock('@/lib/onboarding', () => ({ markOnboardingStep: vi.fn(async () => {}) }));


describe.skipIf(!URI)('kassa: aksiya, mijoz darajasi, bonus — oldindan ko\'rish = sotuv (MongoDB)', () => {
  const branchId = new Types.ObjectId();
  const CARD = 'LC0000000001';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let A: any, B: any, C: any, customer: any;

  beforeAll(async () => {
    process.env.MONGO_URI = URI;
    ctl.models = await (await import('@/lib/tenantDb')).getTenantModels(dbName);
    await ctl.models.Branch.create({ _id: branchId, name: 'Markaz', active: true });
    // Keshbek 0 — balans o'zgarishi faqat bonus sarfidan; daraja 5% (har qanday mijozga), aksiyali qatorga qo'shilmaydi
    await ctl.models.ShopSettings.create({
      key: 'main',
      loyalty: { enabled: true, cashbackPercent: 0, maxRedeemPercent: 50, redeemEnabled: true, expiryDays: 0, tiers: [{ minSpend: 0, percent: 5 }], tierStacksWithPromo: false },
    });
    const mk = (name: string, salePrice: number) => ctl.models.Product.create({
      name, imei: `PL${RUN}${name}`.toUpperCase(), branchId, salePrice, purchasePrice: Math.round(salePrice / 2),
      status: 'in_stock', kind: 'goods', trackQuantity: true, quantity: 50, unit: 'dona',
    });
    A = await mk('A', 200_000);
    B = await mk('B', 100_000);
    C = await mk('C', 50_000);
    await ctl.models.Promo.create({ name: 'A −10%', type: 'percent', value: 10, productIds: [A._id], active: true, priority: 0 });
    customer = await ctl.models.Customer.create({ fullName: 'Ali Valiyev', phone: '998901234567', bonusBalance: 100_000, cardNo: CARD });
  }, 30_000);

  afterAll(async () => {
    if (!ctl.models) return;
    await ctl.models.conn.dropDatabase().catch(() => {});
  });

  beforeEach(() => {
    ctl.user = { ...ctl.user, role: 'admin', branchId: undefined };
    ctl.denied = new Set();
  });

  const base = { wholesale: false, discount: { kind: 'amount' as const, value: 0 } };

  it('karta kodi bo\'yicha mijoz topiladi (sodiqlik holati bilan)', async () => {
    const { posCustomerLookupAction } = await import('@/app/actions/posLoyalty');
    const r = await posCustomerLookupAction(CARD.toLowerCase());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.loyalty).toBe(true);
    expect(r.customer).toMatchObject({ id: String(customer._id), name: 'Ali Valiyev', loyalty: true, balance: 100_000, tierPercent: 5, cardNo: CARD });
    const none = await posCustomerLookupAction('LC9999999999');
    expect(none.ok && none.customer).toBe(null);
    const byName = await posCustomerLookupAction('vali');
    expect(byName.ok && byName.hits.map((h) => h.id)).toEqual([String(customer._id)]);
  });

  it('mijozsiz, aksiyasiz qator — server narxi avvalgi hisob bilan bir xil', async () => {
    const { posPricePreviewAction } = await import('@/app/actions/posLoyalty');
    const r = await posPricePreviewAction({ ...base, discount: { kind: 'percent', value: 10 }, lines: [{ productId: String(C._id), qty: 2 }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.customer).toBe(null);
    expect(r.pricing).toMatchObject({ subtotal: 100_000, promoTotal: 0, tierTotal: 0, manualTotal: 10_000, bonusUsed: 0, total: 90_000 });
  });

  it('noto\'g\'ri promokod — oldindan ko\'rishda ham, sotuvda ham xato', async () => {
    const { posPricePreviewAction } = await import('@/app/actions/posLoyalty');
    const { posSaleAction } = await import('@/app/actions/pos');
    const lines = [{ productId: String(C._id), qty: 1 }];
    const r = await posPricePreviewAction({ ...base, lines, promoCode: 'NOPE' });
    expect(r).toEqual({ ok: false, error: dict.loyalty.errors.codeNotFound });
    const s = await posSaleAction({ ...base, lines, promoCode: 'NOPE', payment: { mode: 'full', parts: [{ method: 'cash', amount: 50_000 }] } });
    expect(s).toEqual({ error: dict.loyalty.errors.codeNotFound });
    expect(await ctl.models.Sale.countDocuments({ productId: C._id })).toBe(0);
  });

  it('aksiya + daraja + bonus: oldindan ko\'rish = sotuv; bonus pul emas (to\'lovlarda yo\'q), balans va ledger', async () => {
    const { posPricePreviewAction } = await import('@/app/actions/posLoyalty');
    const { posSaleAction } = await import('@/app/actions/pos');
    const lines = [{ productId: String(A._id), qty: 1 }, { productId: String(B._id), qty: 2 }];
    const bonus = 20_000;
    const pv = await posPricePreviewAction({ ...base, lines, customerId: String(customer._id), bonus });
    expect(pv.ok).toBe(true);
    if (!pv.ok) return;
    // A: 200 000 − 10% aksiya = 180 000; B: 200 000 − 5% daraja = 190 000; bonus 20 000 → 350 000
    expect(pv.pricing).toMatchObject({ subtotal: 400_000, promoTotal: 20_000, tierTotal: 10_000, tierPercent: 5, bonusUsed: bonus, total: 350_000 });
    expect(pv.pricing.bonusMax).toBe(100_000);
    expect(pv.pricing.lines[0].promos.map((p) => p.name)).toEqual(['A −10%']);
    expect(pv.customer).toMatchObject({ id: String(customer._id), balance: 100_000, tierPercent: 5 });

    const s = await posSaleAction({
      ...base, lines, customerId: String(customer._id), bonus,
      payment: { mode: 'full', parts: [{ method: 'cash', amount: pv.pricing.total }] },
    });
    expect(s?.error).toBeUndefined();
    expect(s?.done).toMatchObject({ total: pv.pricing.total, promoTotal: 20_000, bonusUsed: bonus, change: 0, debt: 0 });

    const sales = await ctl.models.Sale.find({ productId: { $in: [A._id, B._id] } }).sort({ createdAt: 1 }).lean();
    expect(sales).toHaveLength(2);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const byProduct = (id: unknown) => sales.find((x: any) => String(x.productId) === String(id));
    expect(byProduct(A._id).totalAmount).toBe(pv.pricing.lines[0].total);
    expect(byProduct(B._id).totalAmount).toBe(pv.pricing.lines[1].total);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sum = (f: (x: any) => number) => sales.reduce((acc: number, x: any) => acc + f(x), 0);
    const payments = sum((x) => (x.payments ?? []).reduce((a: number, p: { amount: number }) => a + p.amount, 0));
    expect(payments).toBe(350_000);
    expect(sum((x) => x.paidAmount)).toBe(350_000);
    expect(sum((x) => x.totalAmount)).toBe(350_000);
    expect(sum((x) => x.bonusRedeemed ?? 0)).toBe(bonus);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(sales.every((x: any) => String(x.customerId) === String(customer._id))).toBe(true);

    const after = await ctl.models.Customer.findById(customer._id).lean();
    expect(after.bonusBalance).toBe(100_000 - bonus);
    const redeem = await ctl.models.LoyaltyEntry.find({ customerId: customer._id, kind: 'redeem' }).lean();
    expect(redeem.reduce((a: number, e: { amount: number }) => a + e.amount, 0)).toBe(-bonus);
  });

  it('bonus chegaradan ko\'p — xato, balans o\'zgarmaydi', async () => {
    const { posPricePreviewAction } = await import('@/app/actions/posLoyalty');
    const before = (await ctl.models.Customer.findById(customer._id).lean()).bonusBalance;
    const r = await posPricePreviewAction({ ...base, lines: [{ productId: String(C._id), qty: 1 }], customerId: String(customer._id), bonus: 40_000 });
    expect(r).toEqual({ ok: false, error: dict.loyalty.errors.bonusTooBig });
    expect((await ctl.models.Customer.findById(customer._id).lean()).bonusBalance).toBe(before);
  });
});
