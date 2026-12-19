/** Sodiqlik hayot sikli (keshbek, qarz, qaytarish, bekor qilish) — MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/loyaltyLifecycle.test.ts */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Types } from 'mongoose';
import { getDictionary } from '@/lib/i18n/dict';

const URI = process.env.MONGO_TEST_URI;
const RUN = Math.random().toString(36).slice(2, 8);
const dbName = `loyaltylife_t_${RUN}`;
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

const sumAmt = (xs: { amount: number }[]) => xs.reduce((a, x) => a + x.amount, 0);

describe.skipIf(!URI)('sodiqlik hayot sikli: keshbek, qarz, qaytarish, bekor qilish (MongoDB)', () => {
  const branchId = new Types.ObjectId();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let P: any, cust: any;

  beforeAll(async () => {
    process.env.MONGO_URI = URI;
    ctl.models = await (await import('@/lib/tenantDb')).getTenantModels(dbName);
    await ctl.models.Branch.create({ _id: branchId, name: 'Markaz', active: true });
    await ctl.models.ShopSettings.create({
      key: 'main',
      loyalty: { enabled: true, cashbackPercent: 2, maxRedeemPercent: 50, redeemEnabled: true, expiryDays: 0, tiers: [], tierStacksWithPromo: false },
    });
    P = await ctl.models.Product.create({
      name: 'Tovar', imei: `LL${RUN}`.toUpperCase(), branchId, salePrice: 50_000, purchasePrice: 20_000,
      status: 'in_stock', kind: 'goods', trackQuantity: true, quantity: 100, unit: 'dona',
    });
    cust = await ctl.models.Customer.create({ fullName: 'Vali Aliyev', phone: '998907654321', bonusBalance: 0 });
  }, 30_000);

  afterAll(async () => {
    if (ctl.models) await ctl.models.conn.dropDatabase().catch(() => {});
  });

  const sell = async (qty: number, payment: Record<string, unknown>, bonus = 0) => {
    const { posSaleAction } = await import('@/app/actions/pos');
    const r = await posSaleAction({
      wholesale: false, discount: { kind: 'amount', value: 0 }, lines: [{ productId: String(P._id), qty }],
      customerId: String(cust._id), bonus, payment: payment as never,
    });
    expect(r?.error).toBeUndefined();
    return ctl.models.Sale.findOne({ productId: P._id }).sort({ _id: -1 }).lean();
  };
  /** Balans = ledger yig'indisi (invariant) */
  const balanceOk = async () => {
    const c = await ctl.models.Customer.findById(cust._id).lean();
    const entries = await ctl.models.LoyaltyEntry.find({ customerId: cust._id }).lean();
    expect(c.bonusBalance ?? 0).toBe(sumAmt(entries));
    return c.bonusBalance ?? 0;
  };

  it('to\'liq naqd sotuv: 2% keshbek to\'langan puldan', async () => {
    const s = await sell(2, { mode: 'full', parts: [{ method: 'cash', amount: 100_000 }] });
    expect(s.loyaltyRate).toBe(2);
    expect(s.loyaltyAccrued).toBe(2000);
    expect(await balanceOk()).toBe(2000);
  });

  it('qarz sotuv: faqat to\'langan qismdan, qolgani to\'langanda', async () => {
    const { addSalePayment } = await import('@/lib/sales/addPayment');
    const s = await sell(2, { mode: 'debt', parts: [{ method: 'cash', amount: 30_000 }], dueDate: '2027-01-30' });
    expect(s.paidAmount).toBe(30_000);
    expect(s.loyaltyAccrued).toBe(600);
    expect(await balanceOk()).toBe(2600);
    const r = await addSalePayment(ctl.models, ctl.user as never, { saleId: String(s._id), amount: 70_000, method: 'cash', source: 'web' });
    expect(r.ok).toBe(true);
    const after = await ctl.models.Sale.findById(s._id).lean();
    expect(after.remainingAmount).toBe(0);
    expect(after.loyaltyAccrued).toBe(2000);
    expect(await balanceOk()).toBe(4000);
  });

  it('bonus bilan sotuv va qisman qaytarish: sarflangan bonus mutanosib qaytadi, keshbek kamayadi', async () => {
    const { returnSaleItems } = await import('@/lib/sales/undoSale');
    // 3 × 50 000 = 150 000, bonus 3 000 → pul 147 000; keshbek 2% × 147 000 = 2 940
    const s = await sell(3, { mode: 'full', parts: [{ method: 'cash', amount: 147_000 }] }, 3000);
    expect(s.totalAmount).toBe(147_000);
    expect(s.bonusRedeemed).toBe(3000);
    expect(s.payments.reduce((a: number, p: { amount: number }) => a + p.amount, 0)).toBe(147_000);
    expect(s.payments.every((p: { method?: string }) => p.method === 'cash')).toBe(true);
    expect(s.loyaltyAccrued).toBe(2940);
    expect(await balanceOk()).toBe(4000 - 3000 + 2940);

    const r = await returnSaleItems(ctl.models, ctl.user as never, { saleId: String(s._id), qty: 1, reason: 'test' });
    expect(r.ok).toBe(true);
    const after = await ctl.models.Sale.findById(s._id).lean();
    expect(after.bonusRedeemed).toBe(2000);
    expect(after.returns.at(-1).bonusRefund).toBe(1000);
    // Keshbek = 2% × qolgan to'langan pul (target modeli)
    expect(after.loyaltyAccrued).toBe(Math.floor(after.paidAmount * 0.02));
    const bal = await balanceOk();
    expect(bal).toBe(4000 - 3000 + 1000 + after.loyaltyAccrued);
  });

  it('bekor qilish: keshbek to\'liq qaytariladi, sarflangan bonus mijozga qaytadi', async () => {
    const { cancelSale } = await import('@/lib/sales/undoSale');
    const before = await balanceOk();
    const s = await sell(2, { mode: 'full', parts: [{ method: 'cash', amount: 97_000 }] }, 3000);
    expect(s.loyaltyAccrued).toBe(1940);
    expect(await balanceOk()).toBe(before - 3000 + 1940);
    const r = await cancelSale(ctl.models, ctl.user as never, String(s._id));
    expect(r.ok).toBe(true);
    const after = await ctl.models.Sale.findById(s._id).lean();
    expect(after.loyaltyAccrued ?? 0).toBe(0);
    expect(await balanceOk()).toBe(before);
    // Takroriy bekor qilish — balans o'zgarmaydi
    await cancelSale(ctl.models, ctl.user as never, String(s._id));
    expect(await balanceOk()).toBe(before);
  });

  it('dastur o\'chiq — yangi sotuvga keshbek yo\'q, eski balans saqlanadi', async () => {
    const before = await balanceOk();
    await ctl.models.ShopSettings.updateOne({ key: 'main' }, { $set: { 'loyalty.enabled': false } });
    const s = await sell(1, { mode: 'full', parts: [{ method: 'cash', amount: 50_000 }] });
    expect(s.loyaltyAccrued ?? 0).toBe(0);
    expect(s.bonusRedeemed ?? 0).toBe(0);
    expect(await balanceOk()).toBe(before);
  });
});
