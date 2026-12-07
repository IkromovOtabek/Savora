import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose, { Types } from 'mongoose';
import { FOOD_COST_HIGH_PCT, summarizeFoodCost, type SoldLine } from '@/lib/restaurant/foodCost';
import { summarizeKitchenToday } from '@/lib/restaurant/kitchenStats';
import { getDictionary } from '@/lib/i18n/dict';

const line = (over: Partial<SoldLine>): SoldLine => ({ productId: 'p', name: 'Osh', category: 'Milliy', qty: 10, revenue: 450_000, unitCost: 15_000, ...over });

describe('summarizeFoodCost', () => {
  it('jami va kategoriya foizi, noma\'lum tannarx foizga kirmaydi', () => {
    const f = summarizeFoodCost([
      line({ productId: 'a' }),
      line({ productId: 'b', name: 'Choy', category: 'Ichimlik', qty: 20, revenue: 160_000, unitCost: 1_000 }),
      line({ productId: 'c', name: 'Somsa', category: 'Milliy', unitCost: null, revenue: 90_000 }),
    ]);
    expect(f.revenue).toBe(610_000);
    expect(f.cost).toBe(170_000);
    expect(f.pct).toBe(27.9);
    expect(f.unknownCount).toBe(1);
    expect(f.unknownRevenue).toBe(90_000);
    expect(f.byCategory.map((c) => [c.name, c.pct])).toEqual([['Milliy', 33.3], ['Ichimlik', 12.5]]);
    // noma'lum — oxirida
    expect(f.rows.at(-1)?.name).toBe('Somsa');
  });

  it("zarariga va yuqori tannarx belgilari — yuqorida", () => {
    const f = summarizeFoodCost([
      line({ productId: 'ok', name: 'Osh' }),
      line({ productId: 'high', name: 'Steyk', revenue: 100_000, qty: 1, unitCost: FOOD_COST_HIGH_PCT * 1_000 + 5_000 }),
      line({ productId: 'loss', name: 'Lag\'mon', revenue: 30_000, qty: 1, unitCost: 32_000 }),
    ]);
    expect(f.rows.map((r) => [r.name, r.flag])).toEqual([["Lag'mon", 'loss'], ['Steyk', 'high'], ['Osh', null]]);
  });

  it("bo'sh", () => {
    expect(summarizeFoodCost([])).toMatchObject({ revenue: 0, cost: 0, pct: null, rows: [] });
  });
});

describe('summarizeKitchenToday', () => {
  const min = (n: number) => n * 60_000;
  it('umumiy statistika va eng sekin 3 ta (kamida 2 marta tayyorlangan)', () => {
    const t = summarizeKitchenToday([
      { name: 'Osh', prep: [min(8), min(10)] },
      { name: "Lag'mon", prep: [min(20), min(28)] },
      { name: 'Manti', prep: [min(18), min(16), min(20)] },
      { name: 'Steyk', prep: [min(40)] },
      { name: 'Choy', prep: [min(2), min(2)] },
    ]);
    expect(t.prep.count).toBe(10);
    expect(t.slow.map((x) => x.name)).toEqual(["Lag'mon", 'Manti', 'Osh']);
    expect(t.slow[0].avgMs).toBe(min(24));
  });
});

/* ───────────────────────────── foodCostReport (MONGO_TEST_URI) ───────────────────────────── */

const URI = process.env.MONGO_TEST_URI;

describe.skipIf(!URI)('foodCostReport (MongoDB)', () => {
  let conn: mongoose.Connection;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let m: any;
  let mod: typeof import('@/lib/restaurant/foodCost');
  let features: import('@/lib/features').OrgFeatures;
  const d = getDictionary('uz');
  const br = new Types.ObjectId();
  const go = new Types.ObjectId();
  const guruch = new Types.ObjectId();
  const osh = new Types.ObjectId();
  const cola = new Types.ObjectId();
  const at = new Date(2026, 11, 6, 13);
  const range = { from: new Date(2026, 11, 6), to: new Date(2026, 11, 7) };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ctx = (perms: string[]): any => ({
    user: { id: 'x', username: 'egasi', role: 'admin', tokenVersion: 0, dbName: 'test', organizationId: 'org' },
    orgId: 'a'.repeat(24), orgSlug: 'x', m, perms: new Set(perms), features, d,
  });
  const sale = (productId: Types.ObjectId, total: number, qty: number, over: Record<string, unknown> = {}) => ({
    saleNo: `S${Math.random().toString(36).slice(2, 8)}`, productId, productSnapshot: { name: 'x', imei: 'P', saleQuantity: qty, purchasePrice: 0 },
    branchId: br, paymentType: 'cash', totalAmount: total, paidAmount: total, remainingAmount: 0, status: 'paid', soldBy: 'Ali',
    orderId: new Types.ObjectId(), createdAt: at, ...over,
  });

  beforeAll(async () => {
    conn = await mongoose.createConnection(`${URI}/savora_rest_foodcost_${Date.now()}`).asPromise();
    const s = {
      Product: (await import('@/lib/models/tenant/Product')).productSchema,
      Sale: (await import('@/lib/models/tenant/Sale')).saleSchema,
      Branch: (await import('@/lib/models/tenant/Branch')).branchSchema,
    };
    m = Object.fromEntries(Object.entries(s).map(([k, schema]) => [k, conn.model(k, schema as mongoose.Schema)]));
    await Promise.all(Object.values(m).map((M) => (M as mongoose.Model<unknown>).init()));
    mod = await import('@/lib/restaurant/foodCost');
    const { resolveOrgFeatures } = await import('@/lib/features');
    features = resolveOrgFeatures({ plan: { tier: 'pro', maxFilial: 3, maxUsers: 10 }, businessType: 'restaurant' });
    await m.Branch.collection.insertOne({ _id: br, name: 'Markaz', active: true, createdAt: at });
    await m.Product.collection.insertMany([
      { _id: go, name: "Mol go'shti", imei: 'G', branchId: br, purchasePrice: 100_000, unit: 'kg' },
      { _id: guruch, name: 'Guruch', imei: 'R', branchId: br, purchasePrice: 20_000, unit: 'kg' },
      // Osh: 0,15 kg go'sht + 0,2 kg guruch = 15 000 + 4 000 = 19 000
      { _id: osh, name: 'Osh', imei: 'O', branchId: br, kind: 'bundle', category: 'Milliy', salePrice: 45_000, bundleItems: [{ productId: go, qty: 0.15 }, { productId: guruch, qty: 0.2 }] },
      { _id: cola, name: 'Cola', imei: 'C', branchId: br, category: 'Ichimlik', purchasePrice: 6_000, salePrice: 10_000 },
    ]);
    await m.Sale.collection.insertMany([
      sale(osh, 90_000, 2),
      sale(cola, 30_000, 3),
      // xizmat haqi, bekor qilingan, restoran bo'lmagan sotuv va boshqa kun — kirmaydi
      sale(new Types.ObjectId(), 12_000, 1, { productSnapshot: { name: 'Xizmat', imei: 'XIZMAT', saleQuantity: 1 } }),
      sale(osh, 45_000, 1, { status: 'cancelled' }),
      sale(osh, 45_000, 1, { orderId: undefined }),
      sale(osh, 45_000, 1, { createdAt: new Date(2026, 11, 5, 13) }),
    ]);
  });

  afterAll(async () => {
    await conn?.dropDatabase();
    await conn?.close();
  });

  it("huquq: tannarxni ko'rish shart", async () => {
    expect(await mod.foodCostReport(ctx(['reports.view']), range)).toMatchObject({ ok: false, code: 'noPermission' });
  });

  it('texkarta va kelish narxi bo\'yicha', async () => {
    const r = await mod.foodCostReport(ctx(['reports.view', 'product.viewCost']), range);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.revenue).toBe(120_000);
    expect(r.data.cost).toBe(38_000 + 18_000);
    const oshRow = r.data.rows.find((x) => x.name === 'Osh');
    expect(oshRow).toMatchObject({ qty: 2, unitCost: 19_000, cost: 38_000, pct: 42.2, flag: 'high' });
    expect(r.data.rows.find((x) => x.name === 'Cola')).toMatchObject({ qty: 3, unitCost: 6_000, pct: 60, flag: 'high' });
  });
});
