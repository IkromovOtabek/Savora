import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose, { Types } from 'mongoose';
import { changePct, digestPush, digestText, type RestaurantDigest } from '@/lib/restaurant/digest';
import { getDictionary } from '@/lib/i18n/dict';

const d = getDictionary('uz');
const ru = getDictionary('ru');
const stats = (avgMin: number | null, p90Min: number | null, count = 10) => ({
  count, avgMs: avgMin === null ? null : avgMin * 60_000, medianMs: null, p90Ms: p90Min === null ? null : p90Min * 60_000, maxMs: null,
});

function base(over: Partial<RestaurantDigest> = {}): RestaurantDigest {
  return {
    revenue: 18_450_000, orders: 146, avgCheck: 126_370, guests: 0, prevRevenue: 16_470_000,
    channels: [
      { type: 'dine_in', orders: 100, revenue: 12_900_000, share: 70 },
      { type: 'takeaway', orders: 40, revenue: 3_700_000, share: 20 },
      { type: 'qr_self', orders: 6, revenue: 1_850_000, share: 10 },
    ],
    topDishes: [
      { productId: '1', name: 'Osh', qty: 64, revenue: 2_688_000 },
      { productId: '2', name: 'Shashlik <qo\'y>', qty: 120, revenue: 3_840_000 },
      { productId: '3', name: 'Choy', qty: 90, revenue: 720_000 },
      { productId: '4', name: 'Somsa', qty: 50, revenue: 600_000 },
    ],
    prep: stats(12, 19),
    slowest: { name: 'Issiq sex', avgMs: 23 * 60_000 },
    discount: 0,
    voids: { count: 0, amount: 0, lossCount: 0, lossAmount: 0 },
    ...over,
  };
}

describe('changePct', () => {
  it("o'sish, pasayish va teng", () => {
    expect(changePct(112, 100)).toBe('▲ 12%');
    expect(changePct(95, 100)).toBe('▼ 5%');
    expect(changePct(100, 100)).toBe('= 0%');
  });
  it("taqqoslab bo'lmasa — null", () => {
    expect(changePct(100, null)).toBeNull();
    expect(changePct(100, 0)).toBeNull();
  });
});

describe('digestText', () => {
  it("asosiy qatorlar, solishtirish, kanallar, top-3 va oshxona", () => {
    const t = digestText('Lazzat & Co', new Date(2026, 11, 6), base(), d);
    expect(t).toContain('Lazzat &amp; Co — 06.12.2026 yakuni');
    expect(t).toMatch(/Tushum: <b>18.450.000 so'm<\/b>/);
    expect(t).toContain("▲ 12% o'tgan haftaning shu kuniga nisbatan");
    expect(t).toContain('Cheklar: 146');
    expect(t).toContain('Zalda 70% · Saboy 20% · QR buyurtma 10%');
    // HTML ekranlanadi, faqat 3 ta taom
    expect(t).toContain('Shashlik &lt;qo\'y&gt; — 120');
    expect(t).not.toContain('Somsa');
    expect(t).toContain("Oshxona: o'rtacha 12 daq, 90% holatda 19 daq · eng sekin: Issiq sex (23 daq)");
  });

  it("bo'sh bo'limlar chiqmaydi", () => {
    const t = digestText('S', new Date(2026, 0, 1), base({
      prevRevenue: null,
      channels: [{ type: 'dine_in', orders: 5, revenue: 100, share: 100 }, { type: 'takeaway', orders: 0, revenue: 0, share: 0 }, { type: 'qr_self', orders: 0, revenue: 0, share: 0 }],
      topDishes: [], prep: stats(null, null, 0), slowest: null,
    }), d);
    expect(t).not.toContain("o'tgan haftaning");
    expect(t).not.toContain('Kanallar');
    expect(t).not.toContain("Ko'p sotilgan");
    expect(t).not.toContain('Oshxona');
    expect(t).not.toContain('Chegirmalar');
    expect(t).not.toContain('Bekor qilingan');
  });

  it('mehmonlar, chegirma va pishgandan keyingi bekor', () => {
    const t = digestText('S', new Date(), base({
      guests: 312, discount: 340_000,
      voids: { count: 4, amount: 186_000, lossCount: 2, lossAmount: 92_000 },
    }), d);
    expect(t).toContain('mehmonlar 312');
    expect(t).toMatch(/Chegirmalar: 340.000 so'm/);
    expect(t).toMatch(/Bekor qilingan: 4 ta · 186.000 so'm \(pishgandan keyin 2 ta · 92.000 so'm\)/);
  });

  it('rus tilida ham', () => {
    const t = digestText('S', new Date(2026, 11, 6), base(), ru);
    expect(t).toContain('итог за 06.12.2026');
    expect(t).toContain('к тому же дню прошлой недели');
  });
});

describe('digestPush', () => {
  it("qisqa: tushum, solishtirish, cheklar; HTML'siz", () => {
    const p = digestPush('Lazzat', base(), d);
    expect(p.title).toBe('Lazzat — kechagi kun');
    expect(p.body.split('\n')).toHaveLength(3);
    expect(p.body).not.toContain('<b>');
    expect(p.body).toContain('Cheklar: 146');
  });
});

/* ───────────────────────────── buildDigest (MongoDB) ───────────────────────────── */
// MONGO_TEST_URI=mongodb://127.0.0.1:27017 npx vitest run tests/restaurantDigest.test.ts


const URI = process.env.MONGO_TEST_URI;

describe.skipIf(!URI)('buildDigest (MongoDB)', () => {
  let conn: mongoose.Connection;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let m: any;
  let mod: typeof import('@/lib/restaurant/digest');
  let features: import('@/lib/features').OrgFeatures;
  const br = new Types.ObjectId();
  const kitchen = new Types.ObjectId();
  const bar = new Types.ObjectId();
  const osh = new Types.ObjectId();
  // «Bugun» — 2026-12-07 09:00; kecha — 06.12; o'tgan hafta shu kuni — 29.11
  const now = new Date(2026, 11, 7, 9);
  const y = (h: number, min = 0) => new Date(2026, 11, 6, h, min);
  const w = (h: number) => new Date(2026, 10, 29, h);

  const order = (over: Record<string, unknown>) => ({
    _id: new Types.ObjectId(), orderNo: `B${Math.random().toString(36).slice(2, 8)}`, branchId: br, type: 'dine_in', source: 'waiter',
    status: 'paid', tableNumber: 1, waiterId: 'u1', waiterName: 'Ali', serviceChargePct: 0, packFee: 0, items: [], payments: [],
    openedBy: 'ali', openedAt: y(12), paidAt: y(13), rev: 1, createdAt: y(12), updatedAt: y(13), ...over,
  });
  const item = (over: Record<string, unknown>) => ({
    _id: new Types.ObjectId(), productId: osh, name: 'Osh', basePrice: 50_000, price: 50_000, qty: 1, modifiers: [],
    stationId: kitchen, stationKind: 'kitchen', status: 'served', stockReserved: true, addedBy: 'ali', addedAt: y(12), ...over,
  });
  const sale = (orderId: Types.ObjectId, total: number, at: Date) => ({
    saleNo: `S${Math.random().toString(36).slice(2, 8)}`, productId: osh, productSnapshot: { name: 'Osh', imei: 'P1', saleQuantity: 1, purchasePrice: 0 },
    branchId: br, paymentType: 'cash', totalAmount: total, paidAmount: total, remainingAmount: 0, status: 'paid', soldBy: 'Ali', orderId, createdAt: at,
  });

  beforeAll(async () => {
    conn = await mongoose.createConnection(`${URI}/savora_rest_digest_${Date.now()}`).asPromise();
    const s = {
      Order: (await import('@/lib/models/tenant/Order')).orderSchema,
      KitchenStation: (await import('@/lib/models/tenant/KitchenStation')).kitchenStationSchema,
      Product: (await import('@/lib/models/tenant/Product')).productSchema,
      Sale: (await import('@/lib/models/tenant/Sale')).saleSchema,
      Branch: (await import('@/lib/models/tenant/Branch')).branchSchema,
      User: (await import('@/lib/models/tenant/User')).userSchema,
    };
    m = Object.fromEntries(Object.entries(s).map(([k, schema]) => [k, conn.model(k, schema as mongoose.Schema)]));
    await Promise.all(Object.values(m).map((M) => (M as mongoose.Model<unknown>).init()));
    mod = await import('@/lib/restaurant/digest');
    const { resolveOrgFeatures } = await import('@/lib/features');
    features = resolveOrgFeatures({ plan: { tier: 'pro', maxFilial: 3, maxUsers: 10 }, businessType: 'restaurant' });

    await m.Branch.collection.insertOne({ _id: br, name: 'Markaz', active: true, createdAt: y(1) });
    await m.KitchenStation.collection.insertMany([
      { _id: kitchen, branchId: br, name: 'Issiq sex', kind: 'kitchen', sort: 0, active: true },
      { _id: bar, branchId: br, name: 'Bar', kind: 'bar', sort: 1, active: true },
    ]);
    await m.Product.collection.insertOne({ _id: osh, name: 'Osh', imei: 'P1', branchId: br });
    const o1 = order({
      guests: 3,
      payments: [{ checkoutId: 'c1', itemIds: [], saleIds: [], subtotal: 100_000, discount: 10_000, serviceCharge: 0, packFee: 0, total: 90_000, parts: [], change: 0, paidAt: y(13), by: 'ali' }],
      items: [
        item({ sentAt: y(12, 5), readyAt: y(12, 25), servedAt: y(12, 27) }),
        item({ name: 'Choy', stationId: bar, stationKind: 'bar', sentAt: y(12, 5), readyAt: y(12, 7), servedAt: y(12, 8) }),
        item({ status: 'voided', sentAt: y(12, 5), readyAt: y(12, 20), voidedAt: y(12, 30), voidedBy: 'admin', voidReason: 'Kuydi', voidStage: 'afterCook' }),
      ],
    });
    const o2 = order({ type: 'takeaway', openedAt: y(19), paidAt: y(19, 20), updatedAt: y(19, 20) });
    const prev = order({ openedAt: w(12), paidAt: w(13), updatedAt: w(13), createdAt: w(12) });
    await m.Order.collection.insertMany([o1, o2, prev]);
    await m.Sale.collection.insertMany([sale(o1._id, 90_000, y(13)), sale(o2._id, 30_000, y(19, 20)), sale(prev._id, 100_000, w(13))]);
  });

  afterAll(async () => {
    await conn?.dropDatabase();
    await conn?.close();
  });

  it("kechagi tushum, o'tgan hafta, chegirma, bekor va eng sekin stansiya", async () => {
    const ctx = mod.systemCtx({ _id: new Types.ObjectId(), dbName: 'test' }, m, features, d);
    const g = await mod.buildDigest(ctx, now);
    expect(g).not.toBeNull();
    expect(g!.revenue).toBe(120_000);
    expect(g!.orders).toBe(2);
    expect(g!.prevRevenue).toBe(100_000);
    expect(g!.discount).toBe(10_000);
    expect(g!.guests).toBe(3);
    expect(g!.voids).toMatchObject({ count: 1, lossCount: 1 });
    expect(g!.slowest).toMatchObject({ name: 'Issiq sex', avgMs: 20 * 60_000 });
    expect(g!.channels.find((c) => c.type === 'takeaway')?.share).toBe(25);
    expect(mod.digestText('Test', new Date(2026, 11, 6), g!, d)).toContain("▲ 20% o'tgan haftaning shu kuniga nisbatan");
  });

  it("kecha buyurtma bo'lmasa — null", async () => {
    const ctx = mod.systemCtx({ _id: new Types.ObjectId(), dbName: 'test' }, m, features, d);
    expect(await mod.buildDigest(ctx, new Date(2026, 11, 20, 9))).toBeNull();
  });
});
