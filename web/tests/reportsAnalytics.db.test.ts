/**
 * Tahliliy hisobotlar — haqiqiy MongoDB bilan (lib/reports/queries.ts + app/actions/salesTargets.ts):
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/reportsAnalytics.db.test.ts
 *
 * Bitta qo'lda hisoblangan to'plam: bekor qilingan sotuv, qisman qaytarish, bitta chekda ikki qator, mijozsiz sotuv,
 * o'chirilgan mahsulot, ikki filial, davrdan oldingi xarid, ikki kirim akti — har hisobot natijasi aniq raqam bilan.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Types } from 'mongoose';
import { getDictionary } from '@/lib/i18n/dict';
import { tashkentDayStart } from '@/lib/period';

const URI = process.env.MONGO_TEST_URI;
const RUN = Math.random().toString(36).slice(2, 8);
const dbName = `reports_t_${RUN}`;
const dict = getDictionary('uz');

const ctl = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  models: null as any,
  user: { id: new Types.ObjectId().toString(), username: 'egasi', role: 'admin', dbName, organizationId: new Types.ObjectId().toString(), tokenVersion: 0 } as Record<string, unknown>,
  denied: new Set<string>(),
};

vi.mock('@/lib/tenantSession', () => ({
  getTenantSession: async () => ({ user: ctl.user, org: { name: 'Test', slug: 'test' }, features: new Proxy({}, { get: () => true }), ...ctl.models }),
}));
vi.mock('@/lib/i18n/server', () => ({ getI18n: async () => ({ locale: 'uz', d: dict }), getDict: async () => dict, getLocale: async () => 'uz' }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }));
vi.mock('@/lib/permissionGuard', async (orig) => {
  const real = await orig<typeof import('@/lib/permissionGuard')>();
  const { permissionDeniedError } = await import('@/lib/permissions');
  return { ...real, checkPermission: async (_u: unknown, key: string) => (ctl.denied.has(key) ? permissionDeniedError(key as never) : null) };
});

const at = (day: string, hour = 10) => new Date(tashkentDayStart(day).getTime() + hour * 3600_000);
const START = tashkentDayStart('2026-12-01');
const END = tashkentDayStart('2027-01-01');

describe.skipIf(!URI)('tahliliy hisobotlar (MongoDB)', () => {
  const b1 = new Types.ObjectId();
  const b2 = new Types.ObjectId();
  const s1 = new Types.ObjectId();
  const s2 = new Types.ObjectId();
  const pA = new Types.ObjectId();
  const pB = new Types.ObjectId();
  const pC = new Types.ObjectId();
  const pD = new Types.ObjectId();
  const c1 = new Types.ObjectId();
  const c2 = new Types.ObjectId();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let q: any;

  beforeAll(async () => {
    process.env.MONGO_URI = URI;
    ctl.models = await (await import('@/lib/tenantDb')).getTenantModels(dbName);
    q = await import('@/lib/reports/queries');
    const m = ctl.models;
    await m.Branch.collection.insertMany([{ _id: b1, name: 'Markaz', active: true, createdAt: at('2026-01-01') }, { _id: b2, name: 'Chilonzor', active: true, createdAt: at('2026-01-02') }]);
    await m.Supplier.collection.insertMany([{ _id: s1, name: 'Alfa', createdBy: 'egasi', deletedAt: null }, { _id: s2, name: 'Beta', createdBy: 'egasi', deletedAt: new Date() }]);
    const prod = (_id: Types.ObjectId, name: string, branchId: Types.ObjectId, supplierId?: Types.ObjectId, deleted = false) =>
      ({ _id, name, imei: `R${RUN}${name}`.toUpperCase(), branchId, purchasePrice: 1, salePrice: 1, status: 'in_stock', ...(supplierId ? { supplierId } : {}), deletedAt: deleted ? new Date() : null });
    await m.Product.collection.insertMany([prod(pA, 'Aaa', b1, s1), prod(pB, 'Bbb', b1, s2), prod(pC, 'Ccc', b2), prod(pD, 'Ddd', b1, s1, true)]);
    await m.Customer.collection.insertMany([{ _id: c1, fullName: 'Karim', phone: '+998901111111' }, { _id: c2, fullName: 'Lola', phone: '+998902222222' }]);

    let n = 0;
    const sale = (o: Record<string, unknown>) => {
      n += 1;
      const { name, qty = 1, cost = 0, unit = 'dona', ...rest } = o as { name: string; qty?: number; cost?: number; unit?: string };
      return {
        saleNo: `S${RUN}${n}`, productSnapshot: { name, imei: `I${n}`, purchasePrice: cost, saleQuantity: qty, unit },
        paymentType: 'cash', paidAmount: 0, remainingAmount: 0, status: 'paid', payments: [], soldBy: 'ali', ...rest,
      };
    };
    await m.Sale.collection.insertMany([
      // 1–2: bitta chek (K1), Karim, b1
      sale({ productId: pA, name: 'Aaa', qty: 2, cost: 60_000, totalAmount: 200_000, branchId: b1, customerId: c1, checkoutId: 'K1', createdAt: at('2026-12-03') }),
      sale({ productId: pB, name: 'Bbb', qty: 1, cost: 30_000, totalAmount: 50_000, branchId: b1, customerId: c1, checkoutId: 'K1', createdAt: at('2026-12-03') }),
      // 3: 2 dan 1 tasi qaytarilgan — sotuvda qty 1, summa 100 000 (computePartialReturn natijasi)
      sale({ productId: pA, name: 'Aaa', qty: 1, cost: 60_000, totalAmount: 100_000, branchId: b1, customerId: c2, soldBy: 'vali', createdAt: at('2026-12-10'),
        returns: [{ qty: 1, amount: 100_000, debtReduced: 0, refundAmount: 100_000, returnedAt: at('2026-12-11'), by: 'vali' }] }),
      // 4: mijozsiz, b2
      sale({ productId: pC, name: 'Ccc', qty: 3, cost: 20_000, totalAmount: 90_000, branchId: b2, createdAt: at('2026-12-12') }),
      // 5: o'chirilgan mahsulot, Lola, chek K2
      sale({ productId: pD, name: 'Ddd', qty: 1, cost: 10_000, totalAmount: 40_000, branchId: b1, customerId: c2, checkoutId: 'K2', soldBy: 'vali', createdAt: at('2026-12-15') }),
      // 6: bekor qilingan — hech qayerga kirmaydi
      sale({ productId: pA, name: 'Aaa', qty: 5, cost: 60_000, totalAmount: 500_000, branchId: b1, customerId: c2, status: 'cancelled', createdAt: at('2026-12-16') }),
      // 7: Karimning davrdan oldingi xaridi (qaytgan mijoz)
      sale({ productId: pB, name: 'Bbb', qty: 1, cost: 5_000, totalAmount: 10_000, branchId: b1, customerId: c1, createdAt: at('2026-11-20') }),
      // 8: Lolaning oldingi xaridi bekor qilingan — u baribir yangi
      sale({ productId: pB, name: 'Bbb', qty: 1, cost: 5_000, totalAmount: 10_000, branchId: b1, customerId: c2, status: 'cancelled', createdAt: at('2026-10-01') }),
    ]);
    const line = (productId: Types.ObjectId, name: string, baseQty: number, amount: number) =>
      ({ _id: new Types.ObjectId(), productId, code: name.toUpperCase(), name, qty: baseQty, factor: 1, baseQty, baseUnit: 'dona', price: amount / baseQty, amount });
    await m.GoodsReceipt.collection.insertMany([
      { docNo: `K-${RUN}-1`, status: 'posted', supplierId: s1, supplierName: 'Alfa', branchId: b1, lines: [line(pA, 'Aaa', 5, 250_000), line(pB, 'Bbb', 1, 30_000)],
        total: 280_000, paidNow: 0, createdBy: 'egasi', rev: 1, createdAt: at('2026-12-02', 8), postedAt: at('2026-12-02', 9) },
      { docNo: `K-${RUN}-2`, status: 'posted', branchId: b1, lines: [line(pA, 'Aaa', 1, 50_000)],
        total: 50_000, paidNow: 0, createdBy: 'egasi', rev: 1, createdAt: at('2026-12-11', 8), postedAt: at('2026-12-11', 9) },
      { docNo: `K-${RUN}-3`, status: 'draft', branchId: b1, lines: [line(pA, 'Aaa', 9, 90_000)], total: 90_000, paidNow: 0, createdBy: 'egasi', rev: 0, createdAt: at('2026-12-05') },
      { docNo: `K-${RUN}-4`, status: 'posted', branchId: b2, lines: [line(pC, 'Ccc', 10, 200_000)],
        total: 200_000, paidNow: 0, createdBy: 'egasi', rev: 1, createdAt: at('2026-12-01', 8), postedAt: at('2026-12-01', 9) },
    ]);
    await m.User.collection.insertMany([
      { username: 'ali', role: 'user', branchId: b1, active: true, passwordHash: 'x' },
      { username: 'vali', role: 'user', branchId: b1, active: true, passwordHash: 'x' },
      { username: 'gani', role: 'user', branchId: b2, active: true, passwordHash: 'x' },
    ]);
    await m.SalesTarget.syncIndexes();
  }, 30_000);

  afterAll(async () => {
    if (ctl.models) await ctl.models.conn.dropDatabase().catch(() => {});
  });

  const admin = { role: 'admin', branchId: undefined };
  const scopeAll = () => q.reportScope(admin, undefined, [String(b1), String(b2)]).match;

  it('ABC tushum bo\'yicha: bekor qilingan kirmaydi, qaytarish ayirilgan', async () => {
    const r = await q.loadAbc(ctl.models.Sale, scopeAll(), START, END, 'revenue');
    expect(r.rows.map((x: { name: string; revenue: number; share: number; cls: string }) => [x.name, x.revenue, x.share, x.cls])).toEqual([
      ['Aaa', 300_000, 62.5, 'A'], ['Ccc', 90_000, 18.75, 'A'], ['Bbb', 50_000, 10.42, 'B'], ['Ddd', 40_000, 8.33, 'B'],
    ]);
    expect(r.totals.revenue).toBe(480_000);
    expect(r.rows[0].qty).toBe(3);
    expect(r.rows[0].cost).toBe(180_000);
    // 31 kunlik davr → 4 to'liq hafta; Aaa oynada faqat 10-dekabr (1 dona) → Z
    expect(r.weeks).toBe(4);
    expect(r.rows[0].xyz).toEqual({ cv: 173.21, cls: 'Z' });
  });

  it('ABC foyda bo\'yicha va Mahsulotlar hisoboti bilan bir xil tushum', async () => {
    const r = await q.loadAbc(ctl.models.Sale, scopeAll(), START, END, 'profit');
    expect(r.rows.map((x: { name: string; profit: number }) => [x.name, x.profit])).toEqual([['Aaa', 120_000], ['Ccc', 30_000], ['Ddd', 30_000], ['Bbb', 20_000]]);
    const agg = await ctl.models.Sale.aggregate([
      { $match: { createdAt: { $gte: START, $lt: END }, status: { $ne: 'cancelled' } } },
      { $group: { _id: null, revenue: { $sum: '$totalAmount' } } },
    ]);
    expect(r.totals.revenue).toBe(agg[0].revenue);
  });

  it('filial doirasi: filial login faqat o\'z filiali; egasi ?b= bilan', async () => {
    const own = q.reportScope({ role: 'user', branchId: String(b2) }, String(b1), []).match;
    const r = await q.loadAbc(ctl.models.Sale, own, START, END, 'revenue');
    expect(r.rows.map((x: { name: string }) => x.name)).toEqual(['Ccc']);
    const sel = q.reportScope(admin, String(b1), [String(b1), String(b2)]);
    expect(sel.branchSel).toBe(String(b1));
    const r1 = await q.loadAbc(ctl.models.Sale, sel.match, START, END, 'revenue');
    expect(r1.totals.revenue).toBe(390_000);
    // ro'yxatda yo'q filial id'si — e'tiborsiz (hammasi)
    expect(q.reportScope(admin, String(new Types.ObjectId()), [String(b1)]).branchSel).toBe('');
    // filialsiz «user» — hech narsa
    const none = await q.loadAbc(ctl.models.Sale, q.reportScope({ role: 'user' }, undefined, []).match, START, END, 'revenue');
    expect(none.rows).toEqual([]);
  });

  it('mijozlar: chek bo\'yicha, yangi/qaytgan', async () => {
    const r = await q.loadCustomers(ctl.models.Sale, ctl.models.Customer, scopeAll(), START, END);
    expect(r.rows.map((x: { customerId: string; checks: number; spent: number; isNew: boolean; avgCheck: number }) => [x.customerId, x.checks, x.spent, x.isNew, x.avgCheck])).toEqual([
      [String(c1), 1, 250_000, false, 250_000],
      [String(c2), 2, 140_000, true, 70_000],
    ]);
    expect(r.all).toEqual({ customers: 2, checks: 3, spent: 390_000, avgCheck: 130_000 });
    expect(r.fresh.customers).toBe(1);
    expect(r.names.get(String(c2))).toEqual({ name: 'Lola', phone: '+998902222222' });
    const b2Only = await q.loadCustomers(ctl.models.Sale, ctl.models.Customer, q.reportScope({ role: 'user', branchId: String(b2) }, undefined, []).match, START, END);
    expect(b2Only.rows).toEqual([]);
  });

  it('yetkazib beruvchilar: o\'chirilgan mahsulot va o\'chirilgan yetkazib beruvchi ham, yo\'qlari alohida', async () => {
    const r = await q.loadSuppliers(ctl.models.Sale, ctl.models.Product, ctl.models.Supplier, scopeAll(), START, END);
    expect(r.rows.map((x: { name: string; supplierId: string | null; revenue: number; profit: number; count: number; products: number; share: number }) =>
      [x.supplierId ? x.name : null, x.revenue, x.profit, x.count, x.products, x.share])).toEqual([
      ['Alfa', 340_000, 150_000, 3, 2, 70.8],
      [null, 90_000, 30_000, 1, 1, 18.8],
      ['Beta', 50_000, 20_000, 1, 1, 10.4],
    ]);
    expect(r.totals.revenue).toBe(480_000);
    expect(r.rows[0].qty).toEqual({ dona: 4 });
  });

  it('kirimlar: akt sanasidan keyingi sotuv, kirimdan oshmaydi, qoralama kirmaydi', async () => {
    const rows = await q.loadReceiptSellThrough(ctl.models.GoodsReceipt, ctl.models.Sale, q.reportScope(admin, String(b1), [String(b1), String(b2)]).match, START, END, { now: at('2026-12-20') });
    expect(rows.map((x: { docNo: string; pct: number; value: number; soldValue: number }) => [x.docNo, x.value, x.soldValue, x.pct])).toEqual([
      [`K-${RUN}-2`, 50_000, 0, 0],
      [`K-${RUN}-1`, 280_000, 180_000, 64.3],
    ]);
    const k1 = rows[1];
    expect(k1.lines.map((l: { name: string; received: number; sold: number; left: number }) => [l.name, l.received, l.sold, l.left])).toEqual([['Aaa', 5, 3, 2], ['Bbb', 1, 1, 0]]);
    const all = await q.loadReceiptSellThrough(ctl.models.GoodsReceipt, ctl.models.Sale, scopeAll(), START, END, { now: at('2026-12-20') });
    expect(all.find((x: { docNo: string }) => x.docNo === `K-${RUN}-4`)).toMatchObject({ pct: 30 });
  });

  it('targetlar: saqlash (upsert), filial cheklovi, fakt va prognoz', async () => {
    const { saveSalesTargetAction } = await import('@/app/actions/salesTargets');
    const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
    ctl.user = { ...ctl.user, role: 'admin', branchId: undefined, username: 'egasi' };
    expect(await saveSalesTargetAction(null, fd({ month: '2026-12', branchId: '', seller: '', amount: '900 000' }))).toEqual({ success: dict.analytics.targets.saved });
    // xuddi shu doira — yangilanadi, ikkinchi yozuv paydo bo'lmaydi
    await saveSalesTargetAction(null, fd({ month: '2026-12', branchId: '', seller: '', amount: '1000000' }));
    expect(await ctl.models.SalesTarget.countDocuments({ month: '2026-12', branchId: null, seller: null })).toBe(1);
    expect((await saveSalesTargetAction(null, fd({ month: '2026-12', amount: '0' })))?.error).toBe(dict.analytics.targets.badAmount);
    expect((await saveSalesTargetAction(null, fd({ month: '2026-13', amount: '5' })))?.error).toBe(dict.analytics.targets.badMonth);

    // Filial login: boshqa filialga / boshqa filial xodimiga — yo'q; o'z filiali sotuvchisiga — bor (filial avtomatik)
    ctl.user = { ...ctl.user, role: 'user', branchId: String(b1), username: 'ali' };
    expect((await saveSalesTargetAction(null, fd({ month: '2026-12', branchId: String(b2), amount: '5' })))?.error).toBe(dict.analytics.targets.ownBranchOnly);
    expect((await saveSalesTargetAction(null, fd({ month: '2026-12', seller: 'gani', amount: '5' })))?.error).toBe(dict.analytics.targets.ownBranchOnly);
    expect(await saveSalesTargetAction(null, fd({ month: '2026-12', seller: 'ali', amount: '500000' }))).toEqual({ success: dict.analytics.targets.saved });
    ctl.denied = new Set(['targets.manage']);
    expect((await saveSalesTargetAction(null, fd({ month: '2026-12', amount: '5' })))?.error).toBeTruthy();
    ctl.denied = new Set();

    const now = at('2026-12-16', 12); // 16-kun
    const adminViews = await q.loadTargetViews(ctl.models.SalesTarget, ctl.models.Sale, { role: 'admin', username: 'egasi' }, '2026-12', 'page', now);
    expect(adminViews.map((v: { branchId: string | null; seller: string | null; progress: { fact: number; forecast: number; pct: number | null } }) =>
      [v.branchId, v.seller, v.progress.fact, v.progress.forecast, v.progress.pct])).toEqual([
      [null, null, 480_000, 930_000, 48],
      [String(b1), 'ali', 250_000, 484_375, 50],
    ]);
    // Filial login vidjeti: o'z filiali + o'z targeti; do'kon umumiy targeti ko'rinmaydi
    const aliViews = await q.loadTargetViews(ctl.models.SalesTarget, ctl.models.Sale, { role: 'user', branchId: String(b1), username: 'ali' }, '2026-12', 'widget', now);
    expect(aliViews.map((v: { seller: string | null }) => v.seller)).toEqual(['ali']);
    const ganiViews = await q.loadTargetViews(ctl.models.SalesTarget, ctl.models.Sale, { role: 'user', branchId: String(b2), username: 'gani' }, '2026-12', 'widget', now);
    expect(ganiViews).toEqual([]);
  });
});
