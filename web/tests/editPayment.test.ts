/**
 * To'lov summasini tuzatish (lib/sales/editPayment). DB qismi — MONGO_TEST_URI berilsa:
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/editPayment.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import mongoose, { Types } from 'mongoose';

vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }));

import { computePaymentEdit, isDownPayment, paymentDateRange } from '@/lib/sales/editPayment';
import { computeInstallmentPlan } from '@/lib/installment';

const at = new Date('2026-12-24T12:39:00Z');
type S = Parameters<typeof computePaymentEdit>[0];
/** Haqiqiy holat: 6 900 000 / 6 oy, 1 200 000 + 2 000 000 to'langan, 3-oydan 250 000 qolgan */
const nasiya = (over: Partial<S> = {}): S => ({
  paymentType: 'installment', status: 'partial', totalAmount: 6_900_000, paidAmount: 3_200_000, remainingAmount: 3_700_000,
  installmentMonths: 6, payDay: 20, downPayment: 0, createdAt: new Date('2025-12-20T12:38:00Z'),
  customerSnapshot: { fullName: 'Ali', phone: '+998901111111' },
  payments: [
    { amount: 1_200_000, paidAt: at, note: '1–2-oy (2-oy qisman)', months: { from: 1, to: 2, partialLast: true }, balanceAfter: 5_700_000 },
    { amount: 2_000_000, paidAt: at, note: '2–3-oy (3-oy qisman)', months: { from: 2, to: 3, partialLast: true }, balanceAfter: 3_700_000 },
  ],
  ...over,
});
const calcOf = (s: S, i: number, a: number) => {
  const r = computePaymentEdit(s, i, a);
  if (!r.ok) throw new Error(r.error.code);
  return r.calc;
};
const monthLeft = (s: S, c: ReturnType<typeof calcOf>, n: number) =>
  computeInstallmentPlan({ ...s, ...c, installmentAmounts: c.installmentAmounts ?? s.installmentAmounts, downPayment: c.downPayment ?? s.downPayment })!.schedule[n - 1].left;

describe('computePaymentEdit', () => {
  it("2 000 000 → 1 950 000: 3-oyda 250 000 emas, 300 000 qoladi", () => {
    const s = nasiya();
    const c = calcOf(s, 1, 1_950_000);
    expect(c).toMatchObject({ paidAmount: 3_150_000, remainingAmount: 3_750_000, status: 'partial' });
    expect(monthLeft(s, c, 3)).toBe(300_000);
    expect(c.payments[1]).toMatchObject({ amount: 1_950_000, balanceAfter: 3_750_000, note: '2–3-oy (3-oy qisman)' });
    expect(c.payments[0]).toEqual(s.payments[0]);
  });

  it("birinchi to'lov tuzatilsa — keyingisining oylari, izohi va qoldig'i ham moslanadi", () => {
    const c = calcOf(nasiya(), 0, 1_150_000);
    expect(c.payments[0]).toMatchObject({ note: "1-oy to'lovi", months: { from: 1, to: 1, partialLast: false }, balanceAfter: 5_750_000 });
    expect(c.payments[1]).toMatchObject({ amount: 2_000_000, note: '2–3-oy (3-oy qisman)', balanceAfter: 3_750_000 });
  });

  it("foydalanuvchi izohi o'zgarmaydi", () => {
    const s = nasiya();
    s.payments[1].note = 'akasi berdi';
    expect(calcOf(s, 1, 1_000_000).payments[1].note).toBe('akasi berdi');
  });

  it("boshlang'ich to'lov tuzatilsa — downPayment ham, to'langan oylar joyida", () => {
    const s = nasiya({
      totalAmount: 700_000, installmentMonths: 3, downPayment: 100_000, paidAmount: 300_000, remainingAmount: 400_000,
      payments: [{ amount: 100_000, paidAt: at, note: "Boshlang'ich to'lov" }, { amount: 200_000, paidAt: at, note: "1-oy to'lovi" }],
    });
    const c = calcOf(s, 0, 60_000);
    expect(c).toMatchObject({ downPayment: 60_000, paidAmount: 260_000, remainingAmount: 440_000, installmentAmounts: [200_000, 220_000, 220_000] });
    expect(c.payments[1].note).toBe("1-oy to'lovi");
  });

  it("keyingi oylarga bo'lingan (carry) to'lov: bo'linish izohi saqlanadi", () => {
    const s = nasiya({
      totalAmount: 300_000, installmentMonths: 3, paidAmount: 80_000, remainingAmount: 220_000, installmentAmounts: [80_000, 110_000, 110_000],
      payments: [{ amount: 80_000, paidAt: at, note: "1-oy (qisman) · 20 000 so'm 2–3-oylarga bo'lindi", months: { from: 1, to: 1, partialLast: true }, carry: { amount: 20_000, from: 2, to: 3 } }],
    });
    const c = calcOf(s, 0, 70_000);
    expect(monthLeft(s, c, 1)).toBe(10_000);
    expect(c.payments[0].note).toBe("1-oy (qisman) · 20 000 so'm 2–3-oylarga bo'lindi");
  });

  it("to'liq yopilsa — paid; chegaradan oshsa, noto'g'ri yoki o'zgarishsiz — rad", () => {
    expect(calcOf(nasiya(), 1, 5_700_000)).toMatchObject({ status: 'paid', remainingAmount: 0 });
    expect(computePaymentEdit(nasiya(), 1, 5_700_001)).toEqual({ ok: false, error: { code: 'tooMuch', max: 5_700_000 } });
    for (const bad of [0, -5, 1.5, NaN]) expect(computePaymentEdit(nasiya(), 1, bad)).toEqual({ ok: false, error: { code: 'badAmount' } });
    expect(computePaymentEdit(nasiya(), 1, 2_000_000)).toEqual({ ok: false, error: { code: 'noChanges' } });
  });

  it("sana: qo'shni to'lovlar oralig'ida ko'chadi, soati va summasi o'zgarmaydi; tashqarida — rad", () => {
    const now = new Date(2026, 5, 20, 12);
    const day = (x: number) => new Date(2026, 5, x, 15, 30);
    const s = nasiya({ createdAt: day(1) });
    s.payments[0].paidAt = day(5);
    s.payments[1].paidAt = day(15);
    const r = computePaymentEdit(s, 1, 2_000_000, '2026-06-10', now);
    if (!r.ok) throw new Error(r.error.code);
    expect(r.calc.payments[1]).toEqual({ ...s.payments[1], paidAt: day(10) });
    expect(r.calc).toMatchObject({ paidAmount: 3_200_000, remainingAmount: 3_700_000 });
    // Bugunga ko'chsa — hozirgi vaqtdan oshmaydi
    const today = computePaymentEdit(s, 1, 2_000_000, '2026-06-20', now);
    expect(today.ok && today.calc.payments[1].paidAt).toEqual(now);
    expect(computePaymentEdit(s, 1, 2_000_000, '2026-06-04', now)).toEqual({ ok: false, error: { code: 'badDay', from: '2026-06-05', to: '2026-06-20' } });
    expect(computePaymentEdit(s, 0, 1_200_000, '2026-06-16', now)).toEqual({ ok: false, error: { code: 'badDay', from: '2026-06-01', to: '2026-06-15' } });
    expect(computePaymentEdit(s, 1, 2_000_000, '2026-06-15', now)).toEqual({ ok: false, error: { code: 'noChanges' } });
    expect(computePaymentEdit(s, 1, 2_000_000, '2026-06-31', now).ok).toBe(false);
    // Summa va sana birga
    const both = computePaymentEdit(s, 1, 1_950_000, '2026-06-10', now);
    expect(both.ok && both.calc.payments[1]).toMatchObject({ amount: 1_950_000, paidAt: day(10), balanceAfter: 3_750_000 });
  });

  it("boshlang'ich to'lov: birinchi to'lov sanasi kechroq tanlangan sotuvda erta to'lov — oylik; keyin nasiyaga o'tkazilganda — boshlang'ich", () => {
    const p = { paidAt: new Date(2026, 5, 5), note: "1-oy to'lovi" };
    const later = { paymentType: 'installment' as const, installmentStartAt: new Date(2026, 5, 20), edits: [] };
    expect(isDownPayment(later, p)).toBe(false);
    const conv = { paymentType: 'installment' as const, createdAt: new Date(2026, 5, 1), edits: [{ at: new Date(2026, 5, 10), by: 'a', changes: [{ field: 'paymentType' as const, from: 'debt', to: 'installment' }] }] };
    expect(isDownPayment(conv, { ...p, note: 'x' })).toBe(true);
    expect(isDownPayment(conv, { ...p, paidAt: new Date(2026, 5, 11) })).toBe(false);
    // O'tkazilgan kundan o'tib ketmaydi
    const pays = [{ ...p, note: 'x' }, { ...p, paidAt: new Date(2026, 5, 15) }];
    expect(paymentDateRange({ ...conv, payments: pays }, 0, new Date(2026, 5, 20)).to).toEqual(new Date(2026, 5, 10));
    expect(paymentDateRange({ ...conv, payments: pays }, 1, new Date(2026, 5, 20)).from).toEqual(new Date(2026, 5, 10));
  });

  it('bekor qilingan, bank krediti, restoran — rad; mijozsiz naqdda qarz paydo bo\'lmaydi', () => {
    expect(computePaymentEdit(nasiya({ status: 'cancelled' }), 1, 1)).toEqual({ ok: false, error: { code: 'cancelled' } });
    expect(computePaymentEdit(nasiya({ paymentType: 'bank_credit' }), 1, 1)).toEqual({ ok: false, error: { code: 'notAllowed' } });
    expect(computePaymentEdit(nasiya({ orderId: new Types.ObjectId() }), 1, 1)).toEqual({ ok: false, error: { code: 'notAllowed' } });
    const cash = nasiya({ paymentType: 'cash', status: 'paid', totalAmount: 100, paidAmount: 100, remainingAmount: 0, customerSnapshot: undefined, payments: [{ amount: 100, paidAt: at }] });
    expect(computePaymentEdit(cash, 0, 90)).toEqual({ ok: false, error: { code: 'customerRequired' } });
  });
});

const URI = process.env.MONGO_TEST_URI;
describe.skipIf(!URI)('editSalePayment (MongoDB)', () => {
  let conn: mongoose.Connection;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let m: any;
  let editSalePayment: typeof import('@/lib/sales/editPayment').editSalePayment;
  const branchId = new Types.ObjectId();
  const admin = { id: 'a', username: 'egasi', role: 'admin' as const, tokenVersion: 1, dbName: 'test' };
  const other = { id: 'b', username: 'kassir', role: 'user' as const, tokenVersion: 1, dbName: 'test', branchId: String(new Types.ObjectId()) };

  beforeAll(async () => {
    conn = await mongoose.createConnection(`${URI}/savora_payedit_test_${Date.now()}`).asPromise();
    m = { Sale: conn.model('Sale', (await import('@/lib/models/tenant/Sale')).saleSchema) };
    await m.Sale.init();
    editSalePayment = (await import('@/lib/sales/editPayment')).editSalePayment;
  });
  afterAll(async () => { await conn?.dropDatabase(); await conn?.close(); });

  let n = 0;
  const create = () => m.Sale.create({
    ...nasiya(), saleNo: `P-${++n}`, productId: new Types.ObjectId(), productSnapshot: { name: 'Telefon', imei: `I${n}` }, branchId, soldBy: 'ali',
  });

  it("yozadi: summa, qoldiq, tarix; sana va _id o'zgarmaydi", async () => {
    const s = await create();
    const pid = String(s.payments[1]._id);
    expect(await editSalePayment(m, admin, { saleId: String(s._id), paymentId: pid, amount: 1_950_000 })).toMatchObject({ ok: true, remainingAmount: 3_750_000 });
    const after = await m.Sale.findById(s._id).lean();
    expect(after).toMatchObject({ paidAmount: 3_150_000, remainingAmount: 3_750_000, status: 'partial' });
    expect(String(after.payments[1]._id)).toBe(pid);
    expect(after.payments[1].paidAt).toEqual(at);
    expect(after.edits[0]).toMatchObject({ by: 'egasi', changes: [{ field: 'payment', from: '2000000', to: '1950000' }] });
  });

  it("boshqa filial — topilmadi; parallel ikki tuzatishdan bittasi o'tadi", async () => {
    const s = await create();
    const input = { saleId: String(s._id), paymentId: String(s.payments[1]._id) };
    expect(await editSalePayment(m, other, { ...input, amount: 1 })).toEqual({ ok: false, error: { code: 'notFound' } });
    const rs = await Promise.all([1_900_000, 1_800_000].map((amount) => editSalePayment(m, admin, { ...input, amount })));
    const after = await m.Sale.findById(s._id).lean();
    expect(after.payments[0].amount + after.payments[1].amount).toBe(after.paidAmount);
    expect(after.paidAmount + after.remainingAmount).toBe(6_900_000);
    expect(after.edits).toHaveLength(rs.filter((r) => r.ok).length);
  });
});
