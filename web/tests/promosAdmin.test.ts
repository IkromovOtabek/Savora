/**
 * Aksiyalar admin qismi (server action'lar) va «Aksiya samaradorligi» hisoboti — haqiqiy MongoDB bilan:
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/promosAdmin.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Types } from 'mongoose';
import { getDictionary } from '@/lib/i18n/dict';
import { tr } from '@/lib/i18n/fmt';
import { tashkentDayStart } from '@/lib/period';
import type { PromoInput } from '@/app/actions/promos';

const URI = process.env.MONGO_TEST_URI;
const RUN = Math.random().toString(36).slice(2, 8);
const dbName = `promosadmin_t_${RUN}`;
const dict = getDictionary('uz');
const E = dict.promos.err;

const ctl = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  models: null as any,
  user: { id: new Types.ObjectId().toString(), username: 'egasi', role: 'admin', dbName, organizationId: new Types.ObjectId().toString(), tokenVersion: 0 } as Record<string, unknown>,
  denied: new Set<string>(),
};
const ALL_FEATURES = new Proxy({}, { get: () => true });

vi.mock('@/lib/tenantSession', () => ({
  getTenantSession: async () => ({ user: ctl.user, org: { name: 'Test', slug: 'test' }, features: ALL_FEATURES, ...ctl.models }),
}));
vi.mock('@/lib/i18n/server', () => ({
  getI18n: async () => ({ locale: 'uz', d: dict }),
  getDict: async () => dict,
  getLocale: async () => 'uz',
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/permissionGuard', async () => {
  const { permissionDeniedError } = await import('@/lib/permissions');
  return {
    checkPermission: async (_u: unknown, key: string) => (ctl.denied.has(key) ? permissionDeniedError(key as never) : null),
    userCan: async (_u: unknown, key: string) => !ctl.denied.has(key),
  };
});
vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }));

const DAY = 86_400_000;

describe.skipIf(!URI)('aksiyalar: admin action\'lar va samaradorlik hisoboti (MongoDB)', () => {
  const branchA = new Types.ObjectId();
  const branchB = new Types.ObjectId();
  let productId = '';
  let groupId = '';
  let n = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let A: any;

  beforeAll(async () => {
    process.env.MONGO_URI = URI;
    ctl.models = await (await import('@/lib/tenantDb')).getTenantModels(dbName);
    await ctl.models.Branch.create([{ _id: branchA, name: 'Markaz', active: true }, { _id: branchB, name: 'Chilonzor', active: true }]);
    const p = await ctl.models.Product.create({
      name: 'Kola 1L', imei: `PA${RUN}1`.toUpperCase(), branchId: branchA, salePrice: 12_000, purchasePrice: 8_000,
      status: 'in_stock', kind: 'goods', trackQuantity: true, quantity: 50, unit: 'dona',
    });
    productId = String(p._id);
    const g = await ctl.models.CustomerSegment.create({ kind: 'group', name: 'VIP' });
    groupId = String(g._id);
    await ctl.models.Promo.init(); // unikal kod indeksi
    A = await import('@/app/actions/promos');
  }, 30_000);

  afterAll(async () => {
    if (!ctl.models) return;
    await ctl.models.conn.dropDatabase().catch(() => {});
  });

  beforeEach(() => { ctl.denied = new Set(); });

  const base = (over: Partial<PromoInput> = {}): PromoInput => ({ name: `Aksiya ${++n}`, type: 'percent', value: '10', ...over });
  const errOf = async (input: PromoInput, id?: string) => {
    const r = await A.savePromoAction(input, id);
    return r.ok ? null : r.error;
  };

  /* ───────────── validatsiya ───────────── */

  it('huquqsiz — rad', async () => {
    ctl.denied.add('promo.manage');
    const r = await A.savePromoAction(base());
    expect(r.ok).toBe(false);
    expect(await ctl.models.Promo.countDocuments()).toBe(0);
  });

  it('noto\'g\'ri qiymatlar rad etiladi', async () => {
    expect(await errOf(base({ name: '  ' }))).toBe(E.nameRequired);
    expect(await errOf(base({ type: 'xyz' as never }))).toBe(E.badType);
    expect(await errOf(base({ value: '0' }))).toBe(E.badPercent);
    expect(await errOf(base({ value: '101' }))).toBe(E.badPercent);
    expect(await errOf(base({ value: '12.5' }))).toBe(E.badPercent);
    expect(await errOf(base({ type: 'amount', value: '0' }))).toBe(E.badAmount);
    expect(await errOf(base({ type: 'nm', n: '0', m: '1' }))).toBe(E.badNm);
    expect(await errOf(base({ type: 'nm', n: '2', m: '' }))).toBe(E.badNm);
    expect(await errOf(base({ type: 'bundle', bundle: [], bundlePrice: '1000' }))).toBe(E.bundleEmpty);
    expect(await errOf(base({ type: 'bundle', bundle: [{ productId, qty: '0' }], bundlePrice: '1000' }))).toBe(E.badBundleQty);
    expect(await errOf(base({ type: 'bundle', bundle: [{ productId, qty: '2' }], bundlePrice: '' }))).toBe(E.badBundlePrice);
    expect(await errOf(base({ type: 'bundle', bundle: [{ productId: new Types.ObjectId().toString(), qty: '1' }], bundlePrice: '5' }))).toBe(E.badProduct);
    expect(await errOf(base({ type: 'check', valueKind: null, value: '5', threshold: '100000' }))).toBe(E.badValueKind);
    expect(await errOf(base({ type: 'check', valueKind: 'percent', value: '150', threshold: '100000' }))).toBe(E.badPercent);
    expect(await errOf(base({ type: 'check', valueKind: 'amount', value: '0', threshold: '100000' }))).toBe(E.badAmount);
    expect(await errOf(base({ type: 'check', valueKind: 'amount', value: '5000', threshold: '-1' }))).toBe(E.badThreshold);
    expect(await errOf(base({ code: 'ab' }))).toBe(E.badCode);
    expect(await errOf(base({ code: 'YANGI YIL!' }))).toBe(E.badCode);
    expect(await errOf(base({ maxUses: '0' }))).toBe(E.badMaxUses);
    expect(await errOf(base({ perCustomerLimit: '-2' }))).toBe(E.badPerCustomer);
    expect(await errOf(base({ priority: '1001' }))).toBe(E.badPriority);
    expect(await errOf(base({ start: '2026-02-30' }))).toBe(E.badDate);
    expect(await errOf(base({ start: '2026-12-10', end: '2026-12-09' }))).toBe(E.endBeforeStart);
    expect(await errOf(base({ weekdays: [0, 3] }))).toBe(E.badWeekdays);
    expect(await errOf(base({ timeFrom: '10:00', timeTo: '' }))).toBe(E.badTime);
    expect(await errOf(base({ timeFrom: '25:00', timeTo: '26:00' }))).toBe(E.badTime);
    expect(await errOf(base({ timeFrom: '10:00', timeTo: '10:00' }))).toBe(E.badTime);
    expect(await errOf(base({ branchIds: [new Types.ObjectId().toString()] }))).toBe(E.badBranch);
    expect(await errOf(base({ branchIds: ['nope'] }))).toBe(E.badBranch);
    expect(await errOf(base({ customerGroupIds: [new Types.ObjectId().toString()] }))).toBe(E.badGroup);
    expect(await errOf(base({ productIds: [new Types.ObjectId().toString()] }))).toBe(E.badProduct);
    expect(await ctl.models.Promo.countDocuments()).toBe(0);
  });

  it('promokod: katta harfga, unikal (do\'stona xato), o\'zini tahrirlashda band emas', async () => {
    const r1 = await A.savePromoAction(base({ code: ' yangiyil25 ' }));
    expect(r1.ok).toBe(true);
    const doc = await ctl.models.Promo.findById(r1.data.id).lean();
    expect(doc.code).toBe('YANGIYIL25');
    expect(await errOf(base({ code: 'YangiYil25' }))).toBe(tr(E.codeTaken, { code: 'YANGIYIL25' }));
    // O'zini qayta saqlash — kod band deb hisoblanmaydi
    expect(await errOf(base({ name: 'Yangi yil', code: 'YANGIYIL25' }), r1.data.id)).toBeNull();
  });

  it('sanalar Toshkent kuni chegaralarida: start — 00:00 UTC+5, tugash kuni ham kiradi', async () => {
    const r = await A.savePromoAction(base({ start: '2026-12-20', end: '2026-12-31', weekdays: [6, 7, 6], timeFrom: '22:00', timeTo: '02:00' }));
    expect(r.ok).toBe(true);
    const doc = await ctl.models.Promo.findById(r.data.id).lean();
    expect(doc.startAt.toISOString()).toBe('2026-12-19T19:00:00.000Z');
    expect(doc.endAt.toISOString()).toBe('2026-12-31T19:00:00.000Z');
    expect(doc.startAt.getTime()).toBe(tashkentDayStart('2026-12-20').getTime());
    expect(doc.weekdays).toEqual([6, 7]);
    expect([doc.minuteFrom, doc.minuteTo]).toEqual([22 * 60, 2 * 60]);
    // Bir kunlik aksiya: start = end
    const one = await A.savePromoAction(base({ start: '2027-01-01', end: '2027-01-01' }));
    const d1 = await ctl.models.Promo.findById(one.data.id).lean();
    expect(d1.endAt.getTime() - d1.startAt.getTime()).toBe(DAY);
    // Hamma 7 kun — cheklov yo'q
    const all = await A.savePromoAction(base({ weekdays: [1, 2, 3, 4, 5, 6, 7] }));
    expect((await ctl.models.Promo.findById(all.data.id).lean()).weekdays).toBeUndefined();
  });

  it('tahrirlashda tur o\'zgarsa eski maydonlar tozalanadi; to\'g\'ri maydonlar saqlanadi', async () => {
    const r = await A.savePromoAction(base({ productIds: [productId], branchIds: [String(branchA)], customerGroupIds: [groupId], maxUses: '5', perCustomerLimit: '1', minCheck: '50 000' }));
    expect(r.ok).toBe(true);
    let doc = await ctl.models.Promo.findById(r.data.id).lean();
    expect(doc.productIds.map(String)).toEqual([productId]);
    expect(doc.minCheck).toBe(50_000);
    expect(doc.maxUses).toBe(5);
    const u = await A.savePromoAction({ name: 'Chek 5%', type: 'check', valueKind: 'percent', value: '5', threshold: '200 000' }, r.data.id);
    expect(u.ok).toBe(true);
    doc = await ctl.models.Promo.findById(r.data.id).lean();
    expect(doc.type).toBe('check');
    expect(doc.threshold).toBe(200_000);
    expect(doc.productIds).toBeUndefined();
    expect(doc.branchIds).toBeUndefined();
    expect(doc.maxUses).toBeUndefined();
    const b = await A.savePromoAction(base({ type: 'bundle', bundle: [{ productId, qty: '2' }, { productId, qty: '1' }], bundlePrice: '30000' }));
    expect(b.ok).toBe(true);
    const bd = await ctl.models.Promo.findById(b.data.id).lean();
    expect(bd.bundle.map((x: { qty: number }) => x.qty)).toEqual([3]);
  });

  it('o\'chirish: ishlatilmagan — butunlay, ishlatilgan — arxiv; toggle', async () => {
    const r1 = await A.savePromoAction(base());
    const d1 = await A.deletePromoAction(r1.data.id);
    expect(d1.ok && d1.data.removed).toBe(true);
    expect(await ctl.models.Promo.exists({ _id: r1.data.id })).toBeNull();

    const r2 = await A.savePromoAction(base());
    await ctl.models.Promo.updateOne({ _id: r2.data.id }, { $set: { usedCount: 1 } });
    const d2 = await A.deletePromoAction(r2.data.id);
    expect(d2.ok && d2.data.removed).toBe(false);
    expect((await ctl.models.Promo.findById(r2.data.id).lean()).active).toBe(false);

    const t = await A.togglePromoAction(r2.data.id, true);
    expect(t.ok).toBe(true);
    expect((await ctl.models.Promo.findById(r2.data.id).lean()).active).toBe(true);
    const list = await A.listPromosAction('active');
    expect(list.ok && list.data.some((p: { id: string }) => p.id === r2.data.id)).toBe(true);
  });

  /* ───────────── hisobot ───────────── */

  it('samaradorlik: ikki aksiya, bekor qilingan chiqariladi, o\'rtacha chek butun chekdan, oldingi davr bilan', async () => {
    const { promoEffectivenessReport } = await import('@/lib/promos/report');
    const P1 = new Types.ObjectId();
    const P2 = new Types.ObjectId();
    await ctl.models.Promo.collection.insertMany([
      { _id: P1, name: 'Ichimlik 10%', type: 'percent', value: 10, active: true, priority: 0 },
      { _id: P2, name: 'Chek 5%', type: 'check', valueKind: 'percent', value: 5, threshold: 0, active: false, priority: 0 },
    ]);
    const from = tashkentDayStart('2026-11-01');
    const to = tashkentDayStart('2026-11-11'); // 10 kun; oldingi davr 2026-10-22 … 2026-10-31
    const at = (day: string, h = 12) => new Date(tashkentDayStart(day).getTime() + h * 3_600_000);
    let k = 0;
    const line = (o: Record<string, unknown>) => ({
      saleNo: `S${RUN}${++k}`, productId: new Types.ObjectId(), productSnapshot: { name: 'x', imei: 'x' }, branchId: branchA,
      paymentType: 'cash', paidAmount: o.totalAmount, remainingAmount: 0, status: 'paid', soldBy: 'egasi', ...o,
    });
    const pr = (id: Types.ObjectId, amount: number) => ({ promoId: id, name: id.equals(P1) ? 'Ichimlik 10%' : 'Chek 5%', amount });
    await ctl.models.Sale.collection.insertMany([
      // Chek C1: P1 qatori 9 000 + oddiy qator 20 000; P2 ikkalasida (chek aksiyasi)
      line({ checkoutId: `C1${RUN}`, createdAt: at('2026-11-02'), totalAmount: 9_000, promos: [pr(P1, 1_000), pr(P2, 500)] }),
      line({ checkoutId: `C1${RUN}`, createdAt: at('2026-11-02'), totalAmount: 20_000, promos: [pr(P2, 1_000)] }),
      // Chek C2: faqat P1, ikki qator + aksiyasiz qator 5 000
      line({ checkoutId: `C2${RUN}`, createdAt: at('2026-11-05'), totalAmount: 18_000, promos: [pr(P1, 2_000)] }),
      line({ checkoutId: `C2${RUN}`, createdAt: at('2026-11-05'), totalAmount: 4_500, promos: [pr(P1, 500)] }),
      line({ checkoutId: `C2${RUN}`, createdAt: at('2026-11-05'), totalAmount: 5_000 }),
      // C2 dagi bekor qilingan qator — chek summasiga ham kirmaydi
      line({ checkoutId: `C2${RUN}`, createdAt: at('2026-11-05'), totalAmount: 7_000, status: 'cancelled' }),
      // Bekor qilingan chek C3 (P1) — kirmaydi
      line({ checkoutId: `C3${RUN}`, createdAt: at('2026-11-06'), totalAmount: 90_000, status: 'cancelled', promos: [pr(P1, 10_000)] }),
      // checkoutId'siz qator (eski) — alohida chek
      line({ createdAt: at('2026-11-07'), totalAmount: 27_000, promos: [pr(P1, 3_000)] }),
      // Boshqa filial (filtr testi uchun)
      line({ checkoutId: `C4${RUN}`, branchId: branchB, createdAt: at('2026-11-08'), totalAmount: 45_000, promos: [pr(P1, 5_000)] }),
      // Davr chegarasi: 11-noyabr 00:00 (Toshkent) — kirmaydi
      line({ checkoutId: `C5${RUN}`, createdAt: to, totalAmount: 99_000, promos: [pr(P1, 9_000)] }),
      // Oldingi davr: P1 bitta chek 36 000 (chegirma 4 000)
      line({ checkoutId: `C6${RUN}`, createdAt: at('2026-10-25'), totalAmount: 36_000, promos: [pr(P1, 4_000)] }),
    ]);

    const rep = await promoEffectivenessReport(ctl.models, { from, to });
    expect(rep.prevFrom?.toISOString()).toBe(tashkentDayStart('2026-10-22').toISOString());
    const r1 = rep.rows.find((r) => r.promoId === String(P1))!;
    const r2 = rep.rows.find((r) => r.promoId === String(P2))!;
    // P1: qatorlar 9 000 + 18 000 + 4 500 + 27 000 + 45 000 = 103 500; chegirma 1 000+2 000+500+3 000+5 000
    expect(r1.cur.revenue).toBe(103_500);
    expect(r1.cur.discount).toBe(11_500);
    expect(r1.cur.checks).toBe(4); // C1, C2, qator, C4
    // To'liq cheklar: C1 29 000, C2 27 500, qator 27 000, C4 45 000 → 128 500 / 4
    expect(r1.cur.checkRevenue).toBe(128_500);
    expect(r1.cur.avgCheck).toBe(Math.round(128_500 / 4));
    expect(r1.prev).toMatchObject({ revenue: 36_000, discount: 4_000, checks: 1, avgCheck: 36_000 });
    expect(r1.change?.revenue).toBe(Math.round(((103_500 - 36_000) / 36_000) * 1000) / 10);
    // P2: C1 ikkala qatori 29 000; chegirma 1 500; 1 chek; oldingi davrda yo'q → foiz null
    expect(r2.cur).toMatchObject({ revenue: 29_000, discount: 1_500, checks: 1, avgCheck: 29_000 });
    expect(r2.active).toBe(false);
    expect(r2.change?.revenue).toBeNull();
    // Jami — takrorsiz: P1 va P2 qatorlari birlashmasi
    expect(rep.total.cur.revenue).toBe(9_000 + 20_000 + 18_000 + 4_500 + 27_000 + 45_000);
    expect(rep.total.cur.discount).toBe(13_000);
    expect(rep.total.cur.checks).toBe(4);
    expect(rep.total.cur.avgCheck).toBe(Math.round(128_500 / 4));
    expect(rep.rows[0].promoId).toBe(String(P1)); // tushum bo'yicha tartib

    // Filial filtri
    const repB = await promoEffectivenessReport(ctl.models, { from, to, branchId: String(branchB) });
    expect(repB.rows).toHaveLength(1);
    expect(repB.rows[0].cur).toMatchObject({ revenue: 45_000, checks: 1, avgCheck: 45_000 });

    // Taqqoslashsiz
    const repNo = await promoEffectivenessReport(ctl.models, { from, to, compare: false });
    expect(repNo.prevFrom).toBeNull();
    expect(repNo.rows.every((r) => r.prev === null && r.change === null)).toBe(true);

    // Aksiya o'chirilsa ham (hujjat yo'q) — sotuvdagi nom nusxasi bilan qoladi
    await ctl.models.Promo.deleteOne({ _id: P2 });
    const rep2 = await promoEffectivenessReport(ctl.models, { from, to });
    expect(rep2.rows.find((r) => r.promoId === String(P2))?.name).toBe('Chek 5%');
  });
});
