/**
 * Sotuvni o'tgan kun bilan kiritish (lib/sales/saleDay) — faqat telefon do'kon egasi, barcha sotuv yo'llari.
 * Baza qismi: MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/saleDay.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Types } from 'mongoose';
import { getDictionary } from '@/lib/i18n/dict';
import { canBackdateSale, resolveSaleDay } from '@/lib/sales/saleDay';
import { localDateKey } from '@/lib/gs1';

const URI = process.env.MONGO_TEST_URI;
const RUN = Math.random().toString(36).slice(2, 8);
const dbName = `saleday_t_${RUN}`;
const dict = getDictionary('uz');
const ctl = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  models: null as any,
  user: { id: new Types.ObjectId().toString(), username: 'egasi', role: 'admin', dbName, organizationId: new Types.ObjectId().toString(), tokenVersion: 0 } as Record<string, unknown>,
  org: { _id: new Types.ObjectId(), name: 'Test', slug: 'test', businessType: 'phone_shop' } as Record<string, unknown>,
};
const ALL = new Proxy({}, { get: () => true });

vi.mock('@/lib/tenantSession', () => ({ getTenantSession: async () => ({ user: ctl.user, org: ctl.org, features: ALL, ...ctl.models }) }));
vi.mock('@/lib/masterDb', () => ({ getMasterModels: async () => ({ Organization: { findById: () => ({ lean: async () => ctl.org }) } }) }));
vi.mock('@/lib/i18n/server', () => ({ getI18n: async () => ({ locale: 'uz', d: dict }), getDict: async () => dict, getLocale: async () => 'uz' }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', () => ({ redirect: () => { throw new Error('NEXT_REDIRECT'); }, notFound: () => { throw new Error('NOT_FOUND'); } }));
vi.mock('@/lib/permissionGuard', async (orig) => ({
  ...(await orig<typeof import('@/lib/permissionGuard')>()),
  checkPermission: async () => null, userCan: async () => true, mobilePermissionDenied: async () => null,
}));
vi.mock('@/lib/mobileAuth', () => ({ authenticateMobile: async () => ctl.user }));
vi.mock('@/lib/mobileOrg', () => ({ getMobileFeatures: async () => ALL }));
vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }));
vi.mock('@/lib/telegram', () => ({ sendTelegram: vi.fn(async () => true), sendTelegramTo: vi.fn(async () => true), tgEscape: (v: unknown) => String(v) }));
vi.mock('@/lib/shopNotify', () => ({ notifyNewSale: vi.fn(async () => {}), salePayLabel: (t: string) => t }));
vi.mock('@/lib/onboarding', () => ({ markOnboardingStep: vi.fn(async () => {}) }));

const dayKey = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return localDateKey(d); };

describe('sotuv sanasi qoidasi', () => {
  const now = new Date(2026, 11, 22, 15, 30);
  it('faqat telefon do\'kon egasi', () => {
    expect(canBackdateSale({ role: 'admin' }, { businessType: 'phone_shop' })).toBe(true);
    expect(canBackdateSale({ role: 'user' }, { businessType: 'phone_shop' })).toBe(false);
    expect(canBackdateSale({ role: 'admin' }, { businessType: 'grocery' })).toBe(false);
  });
  it('bo\'sh va bugun — hozir; o\'tgan kun — o\'sha kun, hozirgi soat', () => {
    expect(resolveSaleDay('', true, now)).toEqual({ ok: true });
    expect(resolveSaleDay(undefined, false, now)).toEqual({ ok: true });
    expect(resolveSaleDay('2026-12-22', false, now)).toEqual({ ok: true });
    expect(resolveSaleDay('2026-11-30', true, now)).toEqual({ ok: true, at: new Date(2026, 10, 30, 15, 30) });
  });
  it('huquqsiz, kelajak va noto\'g\'ri sana — rad', () => {
    expect(resolveSaleDay('2026-12-21', false, now)).toEqual({ ok: false, error: 'denied' });
    expect(resolveSaleDay('2026-12-23', true, now)).toEqual({ ok: false, error: 'future' });
    for (const v of ['2026-02-30', '0026-12-01', '21.12.2026', 5]) expect(resolveSaleDay(v, true, now)).toEqual({ ok: false, error: 'bad' });
  });
});

describe.skipIf(!URI)('o\'tgan kun bilan sotuv — barcha yo\'llar (MongoDB)', () => {
  const branchId = new Types.ObjectId();
  const day = dayKey(-40);
  let n = 0;
  beforeAll(async () => {
    process.env.MONGO_URI = URI;
    ctl.models = await (await import('@/lib/tenantDb')).getTenantModels(dbName);
    await ctl.models.Branch.create({ _id: branchId, name: 'Markaz', active: true });
  }, 30_000);
  afterAll(async () => { await ctl.models?.conn.dropDatabase().catch(() => {}); });
  beforeEach(() => { ctl.user = { ...ctl.user, role: 'admin' }; });

  const product = async () => {
    n += 1;
    return ctl.models.Product.create({ name: `Tel ${n}`, imei: `SD${RUN}${n}`.toUpperCase(), branchId, salePrice: 1_000_000, purchasePrice: 700_000, status: 'in_stock', kind: 'goods', trackQuantity: false, quantity: 1 });
  };
  const saleOf = (id: unknown) => ctl.models.Sale.findOne({ productId: id }).lean();
  const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
  const cust = { customerName: 'Ali Valiyev', customerPhone: '901234567' };

  type Way = (id: string, saleDay: string) => Promise<string | undefined>;
  const ways: Record<string, Way> = {
    'web «Yangi sotuv»': async (id, saleDay) => {
      const { createSaleAction } = await import('@/app/actions/sales');
      try { return (await createSaleAction(null, fd({ productId: id, paymentType: 'cash', totalAmount: '1000000', saleDay })))?.error; }
      catch (e) { if ((e as Error).message === 'NEXT_REDIRECT') return undefined; throw e; }
    },
    'tez sotuv': async (id, saleDay) => (await (await import('@/app/actions/sales')).quickSaleBatchAction([{ productId: id, qty: 1 }], saleDay))?.error,
    '«Sotildi»': async (id, saleDay) => (await (await import('@/app/actions/products')).quickMarkSoldAction(null, fd({ productId: id, qty: '1', saleDay })))?.error,
    'kassa': async (id, saleDay) => (await (await import('@/app/actions/pos')).posSaleAction({
      lines: [{ productId: id, qty: 1 }], wholesale: false, discount: { kind: 'percent', value: 0 }, saleDay,
      payment: { mode: 'full', parts: [{ method: 'cash', amount: 1_000_000 }] },
    }))?.error,
    'mobil': async (id, saleDay) => {
      const { POST } = await import('@/app/api/mobile/sales/route');
      const r = await POST(new Request('http://x/api/mobile/sales', { method: 'POST', body: JSON.stringify({ productId: id, paymentType: 'cash', totalAmount: 1_000_000, saleDay }) }));
      return r.status === 201 ? undefined : (await r.json()).error;
    },
  };

  for (const [name, sell] of Object.entries(ways)) {
    it(`${name}: sotuv, to'lov va ombor o'sha kunga tushadi; xodimga rad`, async () => {
      const p = await product();
      expect(await sell(String(p._id), day)).toBeUndefined();
      const s = await saleOf(p._id);
      expect(localDateKey(s.createdAt)).toBe(day);
      expect(localDateKey(s.payments[0].paidAt)).toBe(day);
      expect(localDateKey((await ctl.models.Product.findById(p._id).lean()).soldAt)).toBe(day);

      ctl.user = { ...ctl.user, role: 'user' };
      const q = await product();
      expect(await sell(String(q._id), day)).toBe(dict.sales.saleDay.denied);
      expect(await saleOf(q._id)).toBeNull();
      expect((await ctl.models.Product.findById(q._id).lean()).status).toBe('in_stock');
    });
  }

  it('nasiya: jadval va muddat sotuv kunidan', async () => {
    const { createSaleAction } = await import('@/app/actions/sales');
    const p = await product();
    const first = dayKey(-10);
    await createSaleAction(null, fd({ productId: String(p._id), paymentType: 'installment', totalAmount: '1000000', paidAmount: '100000', installmentMonths: '3', firstPayAt: first, saleDay: day, ...cust })).catch((e) => { if (e.message !== 'NEXT_REDIRECT') throw e; });
    const s = await saleOf(p._id);
    expect(localDateKey(s.createdAt)).toBe(day);
    const { installmentDueDate } = await import('@/lib/installment');
    expect(localDateKey(installmentDueDate(s.installmentStartAt, 1, s.payDay))).toBe(first);
  });
});
