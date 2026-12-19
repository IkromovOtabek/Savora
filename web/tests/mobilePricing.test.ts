/**
 * Mobil server narxlash (aksiya, bonus) — haqiqiy MongoDB bilan:
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/mobilePricing.test.ts
 *
 * POST /api/mobile/pos/price, POST /api/mobile/sales (`pricing` rejimi va eski body), GET /api/mobile/customers/loyalty.
 * Buxgalteriya: bonus to'lov usuli emas — Σ payments = pul, Sale.totalAmount = pul, bonusRedeemed qatorda.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Types } from 'mongoose';
import { getDictionary } from '@/lib/i18n/dict';

const URI = process.env.MONGO_TEST_URI;
const RUN = Math.random().toString(36).slice(2, 8);
const dbName = `mobpricing_t_${RUN}`;
const dict = getDictionary('uz');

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

describe.skipIf(!URI)('mobil narxlash — aksiya va bonus (MongoDB)', () => {
  const branchId = new Types.ObjectId();
  let n = 0;

  beforeAll(async () => {
    process.env.MONGO_URI = URI;
    ctl.models = await (await import('@/lib/tenantDb')).getTenantModels(dbName);
    await ctl.models.Branch.create({ _id: branchId, name: 'Markaz', active: true });
    const { saveShopSettingsPart } = await import('@/lib/shopSettings');
    await saveShopSettingsPart(ctl.models.ShopSettings, 'loyalty', { enabled: true, cashbackPercent: 0, redeemEnabled: true, maxRedeemPercent: 50, expiryDays: 0 }, 'egasi');
  }, 30_000);

  afterAll(async () => {
    if (!ctl.models) return;
    await ctl.models.conn.dropDatabase().catch(() => {});
  });

  beforeEach(() => {
    ctl.user = { ...ctl.user, role: 'admin', branchId: undefined };
    ctl.denied = new Set();
  });

  async function product(over: Record<string, unknown> = {}) {
    n += 1;
    return ctl.models.Product.create({
      name: `Tovar ${n}`, imei: `MP${RUN}${n}`.toUpperCase(), branchId, salePrice: 1_000_000, purchasePrice: 700_000,
      status: 'in_stock', kind: 'goods', trackQuantity: true, quantity: 10, unit: 'dona', ...over,
    });
  }
  /** Tovarga 10% aksiya */
  async function promo10(productId: unknown) {
    return ctl.models.Promo.create({ name: `Aksiya ${n}`, type: 'percent', value: 10, active: true, priority: 0, productIds: [productId] });
  }
  /** Bonus balansli mijoz (ledger + balans — lib/loyalty/ops.postEntry) */
  async function customerWithBonus(amount: number) {
    n += 1;
    const c = await ctl.models.Customer.create({ fullName: `Mijoz ${n}`, phone: `99890${String(1000000 + n).slice(-7)}` });
    const { postEntry } = await import('@/lib/loyalty/ops');
    await postEntry(ctl.models, { customerId: c._id, kind: 'adjust', amount, by: 'egasi', note: 'test' });
    return c;
  }

  async function price(body: Record<string, unknown>) {
    const { POST } = await import('@/app/api/mobile/pos/price/route');
    const res = await POST(new Request('http://x/api/mobile/pos/price', { method: 'POST', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  }
  async function sell(body: Record<string, unknown>) {
    const { POST } = await import('@/app/api/mobile/sales/route');
    const res = await POST(new Request('http://x/api/mobile/sales', { method: 'POST', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  }
  const salesOf = (productId: unknown) => ctl.models.Sale.find({ productId }).sort({ createdAt: 1 }).lean();
  const paidSum = (s: { payments?: { amount: number }[] }) => (s.payments ?? []).reduce((a, p) => a + p.amount, 0);

  it('price: foizli aksiya — qator va jami', async () => {
    const p = await product();
    await promo10(p._id);
    const r = await price({ items: [{ productId: String(p._id), qty: 2 }] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ subtotal: 2_000_000, promoTotal: 200_000, total: 1_800_000, bonusUsed: 0, customer: null });
    expect(r.body.lines).toEqual([expect.objectContaining({ productId: String(p._id), listTotal: 2_000_000, total: 1_800_000, promoDiscount: 200_000, bonus: 0 })]);
    expect(r.body.lines[0].promos).toEqual([{ name: expect.stringMatching(/^Aksiya/), amount: 200_000 }]);
  });

  it('price: mijoz bilan — balans va bonus chegarasi; mijozsiz bonus — rad', async () => {
    const p = await product();
    await promo10(p._id);
    const c = await customerWithBonus(50_000);
    const r = await price({ items: [{ productId: String(p._id), qty: 1 }], customerId: String(c._id), bonus: 30_000 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ total: 870_000, bonusUsed: 30_000, bonusMax: 50_000 });
    expect(r.body.customer).toMatchObject({ id: String(c._id), name: c.fullName, balance: 50_000 });
    const noCust = await price({ items: [{ productId: String(p._id), qty: 1 }], bonus: 1000 });
    expect(noCust).toMatchObject({ status: 400, body: { code: 'bonusNeedsCustomer' } });
  });

  it('sotuv (pricing): aksiya + bonus — pul to\'lovlarda, bonus balansdan va ledgerda', async () => {
    const p = await product();
    await promo10(p._id);
    const c = await customerWithBonus(50_000);
    const r = await sell({
      productId: String(p._id), saleQty: 2, paymentType: 'cash', totalAmount: 1_770_000, payMethod: 'uzcard',
      customerId: String(c._id), pricing: { v: 1, customerId: String(c._id), bonus: 30_000 },
    });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ totalAmount: 1_770_000, remainingAmount: 0, promoTotal: 200_000, bonusUsed: 30_000 });
    const [s] = await salesOf(p._id);
    expect(s).toMatchObject({ totalAmount: 1_770_000, paidAmount: 1_770_000, remainingAmount: 0, bonusRedeemed: 30_000, promoDiscount: 200_000 });
    expect(paidSum(s)).toBe(1_770_000);
    expect(s.payments.every((x: { method?: string }) => x.method === 'uzcard')).toBe(true);
    const cust = await ctl.models.Customer.findById(c._id).lean();
    expect(cust.bonusBalance).toBe(20_000);
    const redeem = await ctl.models.LoyaltyEntry.find({ customerId: c._id, kind: 'redeem' }).lean();
    expect(redeem.map((e: { amount: number; saleId: unknown }) => ({ amount: e.amount, saleId: String(e.saleId) }))).toEqual([{ amount: -30_000, saleId: String(s._id) }]);
    const stock = await ctl.models.Product.findById(p._id).lean();
    expect(stock.soldQuantity).toBe(2);
  });

  it('sotuv (pricing, savat): ikki tovar — qator jamilari narxlashdan, Σ to\'lov = pul', async () => {
    const a = await product();
    const b = await product({ salePrice: 500_000, purchasePrice: 300_000 });
    await promo10(a._id);
    const c = await customerWithBonus(100_000);
    const pr = await price({ items: [{ productId: String(a._id), qty: 1 }, { productId: String(b._id), qty: 1 }], customerId: String(c._id), bonus: 14_000 });
    expect(pr.body).toMatchObject({ subtotal: 1_500_000, promoTotal: 100_000, total: 1_386_000 });
    const r = await sell({
      items: [{ productId: String(a._id), qty: 1 }, { productId: String(b._id), qty: 1 }], paymentType: 'cash', totalAmount: pr.body.total,
      customerId: String(c._id), pricing: { v: 1, bonus: 14_000 },
    });
    expect([r.status, r.body.error]).toEqual([201, undefined]);
    const [sa] = await salesOf(a._id);
    const [sb] = await salesOf(b._id);
    expect(sa.totalAmount + sb.totalAmount).toBe(1_386_000);
    expect((sa.bonusRedeemed ?? 0) + (sb.bonusRedeemed ?? 0)).toBe(14_000);
    expect(paidSum(sa) + paidSum(sb)).toBe(1_386_000);
    expect(sa.checkoutId).toBe(sb.checkoutId);
    expect((await ctl.models.Customer.findById(c._id).lean()).bonusBalance).toBe(86_000);
  });

  it('sotuv (pricing): jami mos emas — 409 priceChanged, sotuv va bonus o\'zgarmaydi', async () => {
    const p = await product();
    await promo10(p._id);
    const c = await customerWithBonus(50_000);
    const r = await sell({
      productId: String(p._id), paymentType: 'cash', totalAmount: 1_000_000,
      customerId: String(c._id), pricing: { v: 1, bonus: 10_000 },
    });
    expect([r.status, r.body.error]).toEqual([409, expect.anything()]);
    expect(r.body).toMatchObject({ code: 'priceChanged', total: 890_000 });
    expect(await salesOf(p._id)).toHaveLength(0);
    expect((await ctl.models.Customer.findById(c._id).lean()).bonusBalance).toBe(50_000);
  });

  it('sotuv (pricing): boshqa mijozning bonusi — rad', async () => {
    const p = await product();
    const a = await customerWithBonus(50_000);
    const b = await customerWithBonus(50_000);
    const r = await sell({ productId: String(p._id), paymentType: 'cash', totalAmount: 990_000, customerId: String(a._id), pricing: { v: 1, customerId: String(b._id), bonus: 10_000 } });
    expect(r).toMatchObject({ status: 400, body: { code: 'badPricing' } });
  });

  it('eski body (pricing yo\'q): aksiya qo\'llanmaydi — avvalgidek', async () => {
    const p = await product();
    await promo10(p._id);
    const r = await sell({ productId: String(p._id), paymentType: 'cash', totalAmount: 1_000_000, payMethod: 'cash' });
    expect(r.status).toBe(201);
    expect(r.body.promoTotal).toBeUndefined();
    expect(r.body.bonusUsed).toBeUndefined();
    const [s] = await salesOf(p._id);
    expect(s).toMatchObject({ totalAmount: 1_000_000, paidAmount: 1_000_000 });
    expect(s.promoDiscount).toBeUndefined();
    expect(s.bonusRedeemed).toBeUndefined();
  });

  it('karta bo\'yicha mijoz: LC kod, id va telefon; topilmasa — 404', async () => {
    const { GET } = await import('@/app/api/mobile/customers/loyalty/route');
    const get = async (code: string) => {
      const res = await GET(new Request(`http://x/api/mobile/customers/loyalty?code=${encodeURIComponent(code)}`));
      return { status: res.status, body: await res.json() };
    };
    const c = await customerWithBonus(12_000);
    await ctl.models.Customer.updateOne({ _id: c._id }, { $set: { cardNo: `LC${String(Date.now()).slice(-10)}` } });
    const card = (await ctl.models.Customer.findById(c._id).lean()).cardNo as string;
    const byCard = await get(card.toLowerCase());
    expect(byCard.status).toBe(200);
    expect(byCard.body).toMatchObject({ customer: { id: String(c._id), name: c.fullName, cardNo: card }, loyalty: { enabled: true, balance: 12_000 } });
    expect((await get(String(c._id))).body.customer.id).toBe(String(c._id));
    expect((await get(c.phone)).body.customer.id).toBe(String(c._id));
    expect(await get('LC0000000000')).toMatchObject({ status: 404, body: { code: 'notFound' } });
  });
});
