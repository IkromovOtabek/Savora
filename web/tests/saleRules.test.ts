/**
 * Do'kon sotuv qoidalari (lib/sales/saleRules): yaxlitlash, narxni o'zgartirish, tannarx taqiqi, minus qoldiq,
 * sotuvchi va kechiktirilgan savatchalar. Sof hisob — har doim; baza bilan — MONGO_TEST_URI berilsa:
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/saleRules.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Types } from 'mongoose';
import { getDictionary } from '@/lib/i18n/dict';
import {
  DEFAULT_SALE_RULES, allocateRounding, checkRoundingAdjustment, isBelowCost, roundTotal, saleRulesOf, type SaleRules,
} from '@/lib/sales/saleRules';
import { checkLineRules } from '@/lib/sales/createSales';
import { computePartialReturn } from '@/lib/saleReturn';
import { settlePayment } from '@/lib/payMethods';
import { checkSaleQty } from '@/lib/productQuantity';

const URI = process.env.MONGO_TEST_URI;
const RUN = Math.random().toString(36).slice(2, 8);
const dbName = `salerules_t_${RUN}`;
const dict = getDictionary('uz');
const rules = (o: Partial<SaleRules>): SaleRules => ({ ...DEFAULT_SALE_RULES, ...o });

// ── Sof hisob ─────────────────────────────────────────────────────────────────────────
describe('roundTotal', () => {
  it('sukut (0) — o\'zgarmaydi', () => {
    expect(roundTotal(19_745, DEFAULT_SALE_RULES)).toEqual({ total: 19_745, adjustment: 0 });
  });
  it('pastga: 100 / 500 / 1000', () => {
    expect(roundTotal(19_745, rules({ roundingStep: 100 }))).toEqual({ total: 19_700, adjustment: -45 });
    expect(roundTotal(19_745, rules({ roundingStep: 500 }))).toEqual({ total: 19_500, adjustment: -245 });
    expect(roundTotal(19_745, rules({ roundingStep: 1000 }))).toEqual({ total: 19_000, adjustment: -745 });
  });
  it('eng yaqini: yarmi yuqoriga', () => {
    const r = rules({ roundingStep: 1000, roundingMode: 'nearest' });
    expect(roundTotal(19_745, r)).toEqual({ total: 20_000, adjustment: 255 });
    expect(roundTotal(19_499, r)).toEqual({ total: 19_000, adjustment: -499 });
    expect(roundTotal(19_500, r)).toEqual({ total: 20_000, adjustment: 500 });
  });
  it('allaqachon karrali — farq 0; kichik summa 0 ga tushmaydi', () => {
    expect(roundTotal(20_000, rules({ roundingStep: 1000 }))).toEqual({ total: 20_000, adjustment: 0 });
    expect(roundTotal(700, rules({ roundingStep: 1000 }))).toEqual({ total: 700, adjustment: 0 });
    expect(roundTotal(400, rules({ roundingStep: 1000, roundingMode: 'nearest' }))).toEqual({ total: 400, adjustment: 0 });
  });
});

describe('allocateRounding', () => {
  it('yig\'indi aniq farqqa teng (manfiy va musbat), qator manfiyga tushmaydi', () => {
    for (const [lines, adj] of [[[12_345, 7_400], -245], [[12_345, 7_400], 255], [[1, 1, 19_743], -743], [[333, 333, 334], 1]] as [number[], number][]) {
      const out = allocateRounding(lines, adj);
      expect(out.reduce((s, n) => s + n, 0)).toBe(adj);
      lines.forEach((t, i) => expect(t + out[i]).toBeGreaterThanOrEqual(0));
    }
  });
  it('farq 0 — hammasi 0', () => {
    expect(allocateRounding([100, 200], 0)).toEqual([0, 0]);
  });
});

describe('checkRoundingAdjustment (mobil/oflayn farqini tekshirish)', () => {
  const r = rules({ roundingStep: 500 });
  it('to\'g\'ri farq qabul qilinadi', () => {
    expect(checkRoundingAdjustment(19_500, -245, r)).toBe(-245);
    expect(checkRoundingAdjustment(19_745, 0, DEFAULT_SALE_RULES)).toBe(0);
    expect(checkRoundingAdjustment(19_745, undefined, r)).toBe(0);
  });
  it('soxta / qadamdan katta / noto\'g\'ri natija — null', () => {
    expect(checkRoundingAdjustment(19_000, -745, r)).toBeNull(); // 19 745 → 19 500, 19 000 emas
    expect(checkRoundingAdjustment(19_745, -100, DEFAULT_SALE_RULES)).toBeNull(); // yaxlitlash o'chiq
    expect(checkRoundingAdjustment(19_500, 0.5, r)).toBeNull();
    expect(checkRoundingAdjustment(19_500, -600, r)).toBeNull();
  });
});

describe('yaxlitlangan sotuv: aralash to\'lov, qarz, qaytarish', () => {
  it('aralash to\'lov yaxlitlangan jami bo\'yicha, qaytim to\'g\'ri', () => {
    const { total } = roundTotal(19_745, rules({ roundingStep: 1000, roundingMode: 'nearest' }));
    const s = settlePayment(total, [{ method: 'click', amount: 10_000 }, { method: 'cash', amount: 15_000 }], 'full');
    expect(s.ok && s.paid).toBe(20_000);
    expect(s.ok && s.change).toBe(5_000);
  });
  it('qarz: qoldiq = yaxlitlangan jami − to\'langan', () => {
    const { total } = roundTotal(19_745, rules({ roundingStep: 500 }));
    const s = settlePayment(total, [{ method: 'cash', amount: 5_000 }], 'debt');
    expect(s.ok && s.paid).toBe(5_000);
    expect(total - (s.ok ? s.paid : 0)).toBe(14_500);
  });
  it('qisman qaytarish yaxlitlangan summadan mutanosib (pul — so\'mgacha)', () => {
    // 3 dona × 6 615 = 19 845 → 500 pastga → 19 500 (farq −345 shu qatorda)
    const r = computePartialReturn({ qty: 3, unit: 'dona', totalAmount: 19_500, paidAmount: 19_500, remainingAmount: 0, paymentType: 'cash', status: 'completed' }, 1);
    expect(r.ok && r.calc.amount).toBe(6_500);
    expect(r.ok && r.calc.refundAmount).toBe(6_500);
    expect(r.ok && r.calc.newTotal).toBe(13_000);
  });
});

describe('tannarx taqiqi', () => {
  const product = { name: 'Kabel', purchasePrice: 5_000 } as never;
  it('isBelowCost: manfiy yaxlitlash hisobga olinmaydi, tannarx 0 — tekshirilmaydi', () => {
    expect(isBelowCost({ total: 4_999, purchasePrice: 5_000, qty: 1 })).toBe(true);
    expect(isBelowCost({ total: 5_000, purchasePrice: 5_000, qty: 1 })).toBe(false);
    expect(isBelowCost({ total: 4_800, roundingAdjustment: -300, purchasePrice: 5_000, qty: 1 })).toBe(false);
    expect(isBelowCost({ total: 100, purchasePrice: 0, qty: 1 })).toBe(false);
  });
  it('checkLineRules: o\'chiq — o\'tadi; yoqiq — rad; oflayn (flag) — belgilanadi', () => {
    const lines = [{ product, qty: 1, total: 4_000 }];
    expect(checkLineRules(lines, DEFAULT_SALE_RULES)).toEqual({ ok: true, flags: [undefined] });
    expect(checkLineRules(lines, rules({ forbidBelowCost: true }))).toEqual({ ok: false, error: { code: 'belowCost', name: 'Kabel' } });
    expect(checkLineRules(lines, rules({ forbidBelowCost: true }), true)).toEqual({ ok: true, flags: [['belowCost']] });
  });
});

describe('minus qoldiq (checkSaleQty)', () => {
  const p = { trackQuantity: true, quantity: 2, soldQuantity: 0, unit: 'dona', kind: 'goods' } as never;
  it('o\'chiq — qoldiqdan ko\'p sotilmaydi; yoqiq — sotiladi', () => {
    expect(checkSaleQty(p, 3).ok).toBe(false);
    expect(checkSaleQty(p, 3, { allowNegative: true }).ok).toBe(true);
  });
});

describe('saleRulesOf', () => {
  it('bo\'sh — sukut; noto\'g\'ri qadam — 0', () => {
    expect(saleRulesOf(undefined)).toEqual(DEFAULT_SALE_RULES);
    expect(saleRulesOf({ roundingStep: 300 as never }).roundingStep).toBe(0);
  });
});

// ── Baza bilan (posSaleAction, oflayn sinxron, kechiktirish) ─────────────────────────────
const ctl = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  models: null as any,
  user: { id: new Types.ObjectId().toString(), username: 'egasi', role: 'admin', dbName, organizationId: new Types.ObjectId().toString(), tokenVersion: 0 } as Record<string, unknown>,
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
vi.mock('@/lib/permissionGuard', async (orig) => {
  const real = await orig<typeof import('@/lib/permissionGuard')>();
  return { ...real, checkPermission: async () => null, userCan: async () => true };
});
vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }));
vi.mock('@/lib/telegram', () => ({ sendTelegram: vi.fn(async () => true), sendTelegramTo: vi.fn(async () => true), tgEscape: (v: unknown) => String(v) }));
vi.mock('@/lib/shopNotify', () => ({ notifyNewSale: vi.fn(async () => {}), salePayLabel: (t: string) => t }));
vi.mock('@/lib/onboarding', () => ({ markOnboardingStep: vi.fn(async () => {}) }));

describe.skipIf(!URI)('sotuv qoidalari — baza bilan', () => {
  const branchId = new Types.ObjectId();
  let n = 0;

  beforeAll(async () => {
    process.env.MONGO_URI = URI;
    ctl.models = await (await import('@/lib/tenantDb')).getTenantModels(dbName);
    await ctl.models.Branch.create({ _id: branchId, name: 'Markaz', active: true });
    await ctl.models.User.create({ username: 'sotuvchi', password: 'x'.repeat(60), role: 'user', fullName: 'Dilnoza', tokenVersion: 0, active: true });
    await ctl.models.User.create({ username: 'ketgan', password: 'x'.repeat(60), role: 'user', fullName: 'Eski', tokenVersion: 0, active: false });
  }, 30_000);
  afterAll(async () => {
    if (!ctl.models) return;
    await ctl.models.conn.dropDatabase().catch(() => {});
  });
  beforeEach(async () => {
    ctl.user = { ...ctl.user, username: 'egasi', role: 'admin', branchId: undefined };
    await setRules({});
  });

  async function setRules(o: Partial<SaleRules>) {
    await ctl.models.ShopSettings.updateOne({}, { $set: { sale: { ...DEFAULT_SALE_RULES, ...o } } }, { upsert: true });
  }
  async function product(over: Record<string, unknown> = {}) {
    n += 1;
    return ctl.models.Product.create({
      name: `Tovar ${n}`, imei: `SR${RUN}${n}`.toUpperCase(), branchId, salePrice: 12_345, purchasePrice: 5_000,
      status: 'in_stock', kind: 'goods', trackQuantity: true, quantity: 10, unit: 'dona', ...over,
    });
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function pos(input: Record<string, unknown>): Promise<any> {
    const { posSaleAction } = await import('@/app/actions/pos');
    return posSaleAction({ wholesale: false, discount: { kind: 'amount', value: 0 }, customerName: '', customerPhone: '', note: '', ...input } as never);
  }
  const cash = (amount: number) => ({ mode: 'full', parts: [{ method: 'cash', amount }] });
  const salesOf = (ids: string[]) => ctl.models.Sale.find({ _id: { $in: ids } }).sort({ saleNo: 1 }).lean();

  it('sukut: yaxlitlash yo\'q — xatti-harakat o\'zgarmagan', async () => {
    const a = await product();
    const r = await pos({ lines: [{ productId: String(a._id), qty: 1 }], payment: cash(12_345) });
    expect(r.done.total).toBe(12_345);
    expect(r.done.rounding).toBe(0);
    const [s] = await salesOf(r.done.saleIds);
    expect(s.totalAmount).toBe(12_345);
    expect(s.roundingAdjustment).toBeUndefined();
    expect(s.seller).toBeUndefined();
  });

  it('POS yaxlitlash (500 pastga): jami, qatorlar ulushi, to\'lov — so\'mgacha mos', async () => {
    await setRules({ roundingStep: 500 });
    const a = await product();
    const b = await product({ salePrice: 7_400 });
    const r = await pos({
      lines: [{ productId: String(a._id), qty: 1 }, { productId: String(b._id), qty: 1 }],
      payment: { mode: 'full', parts: [{ method: 'click', amount: 10_000 }, { method: 'cash', amount: 10_000 }] },
    });
    expect(r.done.total).toBe(19_500);
    expect(r.done.rounding).toBe(-245);
    expect(r.done.change).toBe(500);
    const sales = await salesOf(r.done.saleIds);
    const sum = (f: (s: { totalAmount: number; paidAmount: number; roundingAdjustment?: number }) => number) => sales.reduce((t: number, s: never) => t + f(s), 0);
    expect(sum((s) => s.totalAmount)).toBe(19_500);
    expect(sum((s) => s.paidAmount)).toBe(19_500);
    expect(sum((s) => s.roundingAdjustment ?? 0)).toBe(-245);
    // Yaxlitlash chegirma emas: asl narx (listTotal) yozilmaydi — chekda «−X%» chiqmasin
    expect(sales.every((s: { listTotal?: number }) => s.listTotal === undefined)).toBe(true);
  });

  it('POS yaxlitlash (1000 eng yaqini) + qarz: qoldiq yaxlitlangan jamidan', async () => {
    await setRules({ roundingStep: 1000, roundingMode: 'nearest' });
    const a = await product();
    const b = await product({ salePrice: 7_400 });
    const r = await pos({
      lines: [{ productId: String(a._id), qty: 1 }, { productId: String(b._id), qty: 1 }],
      customerName: 'Ali Valiyev', customerPhone: '901234567',
      payment: { mode: 'debt', parts: [{ method: 'cash', amount: 5_000 }] },
    });
    expect(r.done.total).toBe(20_000);
    expect(r.done.debt).toBe(15_000);
    const sales = await salesOf(r.done.saleIds);
    expect(sales.reduce((t: number, s: { remainingAmount: number }) => t + s.remainingAmount, 0)).toBe(15_000);
    expect(sales.reduce((t: number, s: { roundingAdjustment?: number }) => t + (s.roundingAdjustment ?? 0), 0)).toBe(255);
  });

  it('narxni o\'zgartirish o\'chiq — POS narx almashtirish rad etiladi', async () => {
    await setRules({ allowPriceChange: false });
    const a = await product();
    const r = await pos({ lines: [{ productId: String(a._id), qty: 1, price: 15_000 }], payment: cash(15_000) });
    expect(r.error).toBeTruthy();
    expect((await ctl.models.Product.findById(a._id).lean()).soldQuantity ?? 0).toBe(0);
  });

  it('tannarxdan arzon: o\'chiq — sotiladi; yoqiq — rad, ombor o\'zgarmaydi', async () => {
    const a = await product({ purchasePrice: 10_000 });
    const ok = await pos({ lines: [{ productId: String(a._id), qty: 1 }], discount: { kind: 'amount', value: 3_000 }, payment: cash(9_345) });
    expect(ok.done.total).toBe(9_345);
    await setRules({ forbidBelowCost: true });
    const before = (await ctl.models.Product.findById(a._id).lean()).soldQuantity;
    const bad = await pos({ lines: [{ productId: String(a._id), qty: 1 }], discount: { kind: 'amount', value: 3_000 }, payment: cash(9_345) });
    expect(bad.error).toContain(a.name);
    expect((await ctl.models.Product.findById(a._id).lean()).soldQuantity).toBe(before);
  });

  it('minus qoldiq: o\'chiq — rad; yoqiq — sotiladi, qoldig\'i tugagan tovar ham', async () => {
    const a = await product({ quantity: 1 });
    expect((await pos({ lines: [{ productId: String(a._id), qty: 3 }], payment: cash(37_035) })).error).toBeTruthy();
    await setRules({ allowNegativeStock: true });
    const r = await pos({ lines: [{ productId: String(a._id), qty: 3 }], payment: cash(37_035) });
    expect(r.done.total).toBe(37_035);
    let p = await ctl.models.Product.findById(a._id).lean();
    expect(p.soldQuantity).toBe(3);
    expect(p.status).toBe('sold');
    const again = await pos({ lines: [{ productId: String(a._id), qty: 1 }], payment: cash(12_345) });
    expect(again.done).toBeTruthy();
    p = await ctl.models.Product.findById(a._id).lean();
    expect(p.soldQuantity).toBe(4);
  });

  it('minus qoldiq yoqiq bo\'lsa ham yagona dona (IMEI) ikki marta sotilmaydi', async () => {
    await setRules({ allowNegativeStock: true });
    const a = await product({ trackQuantity: false, quantity: 1 });
    expect((await pos({ lines: [{ productId: String(a._id), qty: 1 }], payment: cash(12_345) })).done).toBeTruthy();
    expect((await pos({ lines: [{ productId: String(a._id), qty: 1 }], payment: cash(12_345) })).error).toBeTruthy();
  });

  it('sotuvchi: tanlangan xodim Sale.seller ga, soldBy — kassir; o\'zi — bo\'sh; nofaol/notanish — xato', async () => {
    const a = await product();
    const r = await pos({ lines: [{ productId: String(a._id), qty: 1 }], seller: 'sotuvchi', payment: cash(12_345) });
    const [s] = await salesOf(r.done.saleIds);
    expect(s.seller).toBe('sotuvchi');
    expect(s.soldBy).toBe('egasi');
    const self = await pos({ lines: [{ productId: String(a._id), qty: 1 }], seller: 'egasi', payment: cash(12_345) });
    expect((await salesOf(self.done.saleIds))[0].seller).toBeUndefined();
    expect((await pos({ lines: [{ productId: String(a._id), qty: 1 }], seller: 'ketgan', payment: cash(12_345) })).error).toBeTruthy();
    expect((await pos({ lines: [{ productId: String(a._id), qty: 1 }], seller: 'yoq', payment: cash(12_345) })).error).toBeTruthy();
    // Hisobot: sotuvchi bo'yicha guruhlash (SELLER_EXPR)
    const { SELLER_EXPR } = await import('@/lib/sales/seller');
    const g = await ctl.models.Sale.aggregate([{ $match: { productId: a._id } }, { $group: { _id: SELLER_EXPR, n: { $sum: 1 } } }]);
    expect(Object.fromEntries(g.map((x: { _id: string; n: number }) => [x._id, x.n]))).toEqual({ sotuvchi: 1, egasi: 1 });
  });

  describe('oflayn sinxron', () => {
    const allow = { canDiscount: true, canEditPrice: true };
    const item = (productId: string, over: Record<string, unknown> = {}) => ({
      clientSaleId: `c-${Math.random().toString(36).slice(2, 12)}`, productId, qty: 1, totalAmount: 12_345,
      soldAt: new Date(Date.now() - 3600_000), notes: '', ...over,
    });
    const apply = async (it: ReturnType<typeof item>, r: SaleRules) =>
      (await import('@/lib/posSync')).applyOfflineSale({ Product: ctl.models.Product, Sale: ctl.models.Sale }, ctl.user as never, it, allow, new Date(), r);

    it('tannarxdan arzon — rad etilmaydi (pul olingan), ruleFlags bilan yoziladi', async () => {
      const a = await product({ purchasePrice: 20_000 });
      const r = await apply(item(String(a._id)), rules({ forbidBelowCost: true }));
      expect(r.status).toBe('ok');
      expect(r.flags).toEqual(['belowCost']);
      expect((await ctl.models.Sale.findById(r.saleId).lean()).ruleFlags).toEqual(['belowCost']);
    });

    it('minus qoldiq o\'chiq — conflict (qurilmada qoladi); yoqiq — ok', async () => {
      const a = await product({ quantity: 1 });
      expect((await apply(item(String(a._id), { qty: 2, totalAmount: 24_690 }), DEFAULT_SALE_RULES)).status).toBe('conflict');
      const r = await apply(item(String(a._id), { qty: 2, totalAmount: 24_690 }), rules({ allowNegativeStock: true }));
      expect(r.status).toBe('ok');
      expect((await ctl.models.Product.findById(a._id).lean()).soldQuantity).toBe(2);
    });

    it('yaxlitlash farqi: to\'g\'ri — yoziladi; noto\'g\'ri — 0 (summa baribir yoziladi)', async () => {
      const a = await product();
      const good = await apply(item(String(a._id), { totalAmount: 12_000, roundingAdjustment: -345 }), rules({ roundingStep: 500 }));
      expect((await ctl.models.Sale.findById(good.saleId).lean()).roundingAdjustment).toBe(-345);
      const bad = await apply(item(String(a._id), { totalAmount: 12_000, roundingAdjustment: -999 }), rules({ roundingStep: 500 }));
      const s = await ctl.models.Sale.findById(bad.saleId).lean();
      expect(s.totalAmount).toBe(12_000);
      expect(s.roundingAdjustment).toBeUndefined();
    });
  });

  describe('kechiktirilgan savatchalar', () => {
    it('kechiktirish ombor band qilmaydi; ro\'yxat, tiklash (bir marta), o\'chirish; boshqa kassir ko\'rmaydi', async () => {
      const act = await import('@/app/actions/parkedCarts');
      const a = await product({ quantity: 2 });
      const parked = await act.parkCartAction({
        lines: [{ productId: String(a._id), qty: 2 }], wholesale: false, discountKind: 'percent', discountValue: 5,
        customerName: 'Ali', note: 'keyin keladi', seller: 'sotuvchi', total: 23_456,
      });
      expect(parked.ok).toBe(true);
      if (!parked.ok) return;
      expect((await ctl.models.Product.findById(a._id).lean()).soldQuantity ?? 0).toBe(0);

      const list = await act.listParkedCartsAction();
      expect(list.ok && list.data.map((c) => c.id)).toContain(parked.data.id);

      // Boshqa kassir: ro'yxatda yo'q, tiklay olmaydi
      ctl.user = { ...ctl.user, username: 'sotuvchi', role: 'user', branchId: String(branchId) };
      const other = await act.listParkedCartsAction();
      expect(other.ok && other.data.length).toBe(0);
      expect((await act.restoreParkedCartAction(parked.data.id)).ok).toBe(false);
      ctl.user = { ...ctl.user, username: 'egasi', role: 'admin', branchId: undefined };

      const restored = await act.restoreParkedCartAction(parked.data.id);
      expect(restored.ok && restored.data).toMatchObject({ lines: [{ productId: String(a._id), qty: 2 }], discountValue: 5, customerName: 'Ali', seller: 'sotuvchi' });
      expect((await act.restoreParkedCartAction(parked.data.id)).ok).toBe(false);

      const p2 = await act.parkCartAction({ lines: [{ productId: String(a._id), qty: 1 }], wholesale: true, discountKind: 'amount', discountValue: 0, total: 12_345 });
      if (!p2.ok) throw new Error(p2.error);
      await act.deleteParkedCartAction(p2.data.id);
      const after = await act.listParkedCartsAction();
      expect(after.ok && after.data.length).toBe(0);
    });

    it('bo\'sh savatcha kechiktirilmaydi', async () => {
      const act = await import('@/app/actions/parkedCarts');
      expect((await act.parkCartAction({ lines: [], wholesale: false, discountKind: 'percent', discountValue: 0, total: 0 })).ok).toBe(false);
    });
  });
});
