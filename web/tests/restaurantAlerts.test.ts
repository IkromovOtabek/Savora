import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose, { Types } from 'mongoose';
import { ALERT_RULES, baselineOf, evaluateSignals, type WindowStats } from '@/lib/restaurant/alerts';
import { priceIncreases, unitPrice } from '@/lib/production/priceAlerts';
import { notifyText } from '@/lib/notifyView';
import { getDictionary } from '@/lib/i18n/dict';
import type { IReceiptLine } from '@/lib/models/tenant/GoodsReceipt';

const d = getDictionary('uz');
const ru = getDictionary('ru');
const ws = (over: Partial<WindowStats> = {}): WindowStats => ({ revenue: 5_000_000, orders: 40, discount: 100_000, voids: 1, voidAmount: 30_000, ...over });
const at = (h: number) => new Date(2026, 11, 7, h, 30);

describe('baselineOf', () => {
  it("savdosiz kunlar hisobga olinmaydi; kunlar yetmasa — null", () => {
    expect(baselineOf([ws(), ws({ orders: 0, revenue: 0 })])).toBeNull();
    const b = baselineOf([ws({ revenue: 4_000_000 }), ws({ revenue: 6_000_000 }), ws({ orders: 0, revenue: 0 })]);
    expect(b?.revenue).toBe(5_000_000);
  });
});

describe('evaluateSignals', () => {
  const usual = ws();
  it("odatdagidek kun — signal yo'q", () => {
    expect(evaluateSignals(ws(), usual, at(15))).toEqual([]);
    expect(evaluateSignals(ws({ discount: 900_000 }), null, at(15))).toEqual([]);
  });
  it('chegirma: 2 barobar va kamida 100 000 ortiq', () => {
    expect(evaluateSignals(ws({ discount: 250_000 }), usual, at(15)).map((s) => s.kind)).toEqual(['discountHigh']);
    // 2 barobar, lekin farq kichik
    expect(evaluateSignals(ws({ discount: 40_000 }), ws({ discount: 15_000 }), at(15))).toEqual([]);
  });
  it('bekor qilish: kamida 3 ta va 2 barobar', () => {
    expect(evaluateSignals(ws({ voids: 2 }), ws({ voids: 0 }), at(15))).toEqual([]);
    const s = evaluateSignals(ws({ voids: 3, voidAmount: 120_000 }), ws({ voids: 1 }), at(15));
    expect(s[0]).toMatchObject({ kind: 'voidsHigh', params: { n: 3, sum: 120_000, usual: 1 } });
    expect(evaluateSignals(ws({ voids: 5 }), ws({ voids: 3 }), at(15))).toEqual([]);
  });
  it(`tushum: ${ALERT_RULES.revenueFromHour}:00 dan keyin va 30% past`, () => {
    expect(evaluateSignals(ws({ revenue: 3_000_000 }), usual, at(11))).toEqual([]);
    const s = evaluateSignals(ws({ revenue: 3_000_000 }), usual, at(15));
    expect(s[0]).toMatchObject({ kind: 'revenueLow', params: { pct: 40, time: '15:30' } });
    // odatdagi tushum juda kichik — shovqin
    expect(evaluateSignals(ws({ revenue: 100_000 }), ws({ revenue: 400_000 }), at(15))).toEqual([]);
  });
});

const line = (code: string, amount: number, baseQty: number, over: Partial<IReceiptLine> = {}): IReceiptLine =>
  ({ productId: new Types.ObjectId(), code, name: code, qty: baseQty, factor: 1, baseQty, baseUnit: 'kg', amount, ...over });

describe('priceIncreases', () => {
  it('asosiy birlik narxi', () => {
    expect(unitPrice({ amount: 170_000, baseQty: 2 })).toBe(85_000);
    expect(unitPrice({ amount: undefined, baseQty: 2 })).toBeNull();
    expect(unitPrice({ amount: 100, baseQty: 0 })).toBeNull();
  });
  it("oxirgi 3 kirim o'rtachasidan ≥10% — eng ko'p oshgani birinchi", () => {
    const history = [
      { lines: [line('GOSHT', 140_000, 2), line('SUT', 12_000, 1)] },
      { lines: [line('GOSHT', 70_000, 1)] },
      { lines: [line('GOSHT', 70_000, 1), line('SUT', 12_000, 1)] },
      // 4-kirim — hisobga olinmaydi
      { lines: [line('GOSHT', 10_000, 1)] },
    ];
    const ups = priceIncreases([line('GOSHT', 170_000, 2), line('SUT', 13_000, 1), line('YANGI', 5_000, 1)], history);
    expect(ups).toEqual([{ code: 'GOSHT', name: 'GOSHT', unit: 'kg', prev: 70_000, price: 85_000, pct: 21 }]);
  });
  it("tarix yo'q yoki arzonlagan — xabar yo'q", () => {
    expect(priceIncreases([line('A', 100, 1)], [])).toEqual([]);
    expect(priceIncreases([line('A', 90, 1)], [{ lines: [line('A', 100, 1)] }])).toEqual([]);
  });
});

describe('notifyText — yangi turlar', () => {
  it('uz va ru matnlari', () => {
    expect(notifyText(d, 'discountHigh', { sum: 340_000, usual: 100_000, branch: 'Markaz' }).body).toMatch(/Bugun 340.000 so'm chegirma berildi — odatda shu vaqtgacha 100.000 so'm · Markaz/);
    expect(notifyText(d, 'revenueLow', { pct: 40, sum: 3_000_000, usual: 5_000_000, time: '15:30' }).title).toBe('Tushum odatdagidan 40% past');
    expect(notifyText(d, 'kitchenSlow', { n: 4, minutes: 20 }).body).toBe('4 ta taom 20 daqiqadan beri tayyor emas');
    const p = notifyText(d, 'priceUp', { product: "Mol go'shti", pct: 21, prev: 70_000, price: 85_000, unit: 'kg', more: 2, doc: 'K20261207-0001' });
    expect(p.title).toBe("Narx oshdi: Mol go'shti +21%");
    expect(p.body).toMatch(/K20261207-0001: avval 70.000 so'm\/kg, endi 85.000 so'm\/kg · yana 2 ta mahsulot qimmatladi/);
    expect(notifyText(ru, 'voidsHigh', { n: 5, sum: 200_000, usual: 1 }).title).toBe('Отмен стало больше');
  });
});

/* ───────────────────────────── DB (MONGO_TEST_URI) ───────────────────────────── */

const URI = process.env.MONGO_TEST_URI;

describe.skipIf(!URI)('windowStats va lateItems (MongoDB)', () => {
  let conn: mongoose.Connection;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let m: any;
  let mod: typeof import('@/lib/restaurant/alerts');
  const br = new Types.ObjectId();
  const now = new Date(2026, 11, 7, 15);
  const t = (h: number, min = 0) => new Date(2026, 11, 7, h, min);
  const item = (over: Record<string, unknown>) => ({
    _id: new Types.ObjectId(), productId: new Types.ObjectId(), name: 'Osh', basePrice: 50_000, price: 50_000, qty: 1, modifiers: [],
    status: 'served', stockReserved: true, addedBy: 'ali', addedAt: t(12), ...over,
  });
  const order = (over: Record<string, unknown>) => ({
    _id: new Types.ObjectId(), orderNo: `B${Math.random().toString(36).slice(2, 8)}`, branchId: br, type: 'dine_in', source: 'waiter',
    status: 'paid', serviceChargePct: 0, packFee: 0, items: [], payments: [], openedBy: 'ali', openedAt: t(12), paidAt: t(13), rev: 1,
    createdAt: t(12), updatedAt: t(13), ...over,
  });
  const pay = (total: number, discount: number, paidAt: Date) => ({ checkoutId: 'c', itemIds: [], saleIds: [], subtotal: total + discount, discount, serviceCharge: 0, packFee: 0, total, parts: [], change: 0, paidAt, by: 'ali' });

  beforeAll(async () => {
    conn = await mongoose.createConnection(`${URI}/savora_rest_alerts_${Date.now()}`).asPromise();
    m = { Order: conn.model('Order', (await import('@/lib/models/tenant/Order')).orderSchema) };
    await m.Order.init();
    mod = await import('@/lib/restaurant/alerts');
    await m.Order.collection.insertMany([
      order({ payments: [pay(90_000, 10_000, t(13))], items: [item({ status: 'voided', sentAt: t(12, 5), voidedAt: t(12, 20), voidStage: 'afterCook', qty: 2 })] }),
      // bo'lib to'langan, ochiq: bitta qism bugun
      order({ status: 'open', paidAt: undefined, updatedAt: t(14), payments: [pay(40_000, 0, t(14))], items: [
        item({ status: 'cooking', sentAt: t(14, 20) }), item({ status: 'sent', sentAt: t(14, 30) }), item({ status: 'sent', sentAt: t(14, 50) }),
        // yuborilmay bekor qilingan — hisoblanmaydi
        item({ status: 'voided', voidedAt: t(14), voidStage: 'unsent' }),
      ] }),
      // kecha — kirmaydi
      order({ openedAt: new Date(2026, 11, 6, 12), updatedAt: new Date(2026, 11, 6, 13), payments: [pay(500_000, 0, new Date(2026, 11, 6, 13))] }),
    ]);
  });

  afterAll(async () => {
    await conn?.dropDatabase();
    await conn?.close();
  });

  it('bugungi to\'lovlar, chegirma va yuborilgandan keyingi bekorlar', async () => {
    const start = new Date(2026, 11, 7);
    expect(await mod.windowStats(m, br, start, now)).toEqual({ revenue: 130_000, orders: 2, discount: 10_000, voids: 1, voidAmount: 100_000 });
  });

  it('kechikkan taomlar (20 daqiqadan uzoq)', async () => {
    expect(await mod.lateItems(m, br, now, 20)).toBe(2);
    expect(await mod.lateItems(m, br, now, 5)).toBe(3);
  });
});
