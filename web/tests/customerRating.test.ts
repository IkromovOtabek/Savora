import { describe, expect, it } from 'vitest';
import { rateCustomer, type RatingSale } from '@/lib/customerRating';

const now = new Date(2026, 11, 19, 12);
const d = (y: number, m: number, day: number) => new Date(y, m, day, 12);

/** 3 oylik nasiya: 3 000 000, oyiga 1 000 000, birinchi to'lov 2026-10-10 */
function nasiya(payments: { amount: number; paidAt: Date }[]): RatingSale {
  const paid = payments.reduce((a, p) => a + p.amount, 0);
  return {
    paymentType: 'installment', status: paid >= 3_000_000 ? 'paid' : 'partial',
    totalAmount: 3_000_000, paidAmount: paid, remainingAmount: 3_000_000 - paid,
    installmentMonths: 3, downPayment: 0, payDay: 10, createdAt: d(2026, 8, 10),
    payments: payments.map((p) => ({ ...p, note: '' })),
  } as unknown as RatingSale;
}

describe('rateCustomer', () => {
  it("qarz/nasiya yo'q — baholanmaydi, faktlar hisoblanadi", () => {
    const r = rateCustomer([{ paymentType: 'cash', status: 'paid', totalAmount: 500, paidAmount: 500, remainingAmount: 0 } as RatingSale], now);
    expect(r).toMatchObject({ grade: 'none', bought: 500, paid: 500, debt: 0 });
  });

  it("o'z vaqtida to'lagan — Yaxshi", () => {
    const r = rateCustomer([nasiya([
      { amount: 1_000_000, paidAt: d(2026, 9, 9) },
      { amount: 1_000_000, paidAt: d(2026, 10, 10) },
      { amount: 1_000_000, paidAt: d(2026, 11, 8) },
    ])], now);
    expect(r).toMatchObject({ grade: 'good', lateNow: 0, lateCount: 0, debt: 0 });
  });

  it("qisman to'lov: oy yopilmagan — hozirgi kechikish (kun) O'rta", () => {
    // 1-oy 10-okt to'liq, 2-oy (10-noy) 800 000 — 200 000 yopilmagan; 3-oy 10-dek muddati o'tgan
    const r = rateCustomer([nasiya([
      { amount: 1_000_000, paidAt: d(2026, 9, 10) },
      { amount: 800_000, paidAt: d(2026, 10, 10) },
    ])], d(2026, 10, 25));
    expect(r.grade).toBe('mid');
    expect(r.lateNow).toBe(14); // muddat 10-noy 23:59 → 25-noy tushgacha 14 to'liq kun
    expect(r.debt).toBe(1_200_000);
  });

  it("30+ kun to'lamagan — Yomon", () => {
    const r = rateCustomer([nasiya([{ amount: 1_000_000, paidAt: d(2026, 9, 10) }])], now);
    expect(r.grade).toBe('bad');
    expect(r.lateNow).toBeGreaterThan(30);
  });

  it("ilgari kechikib yopgan (2 marta) — O'rta, kechikishlar sanaladi", () => {
    const r = rateCustomer([nasiya([
      { amount: 1_000_000, paidAt: d(2026, 9, 20) },
      { amount: 1_000_000, paidAt: d(2026, 10, 22) },
      { amount: 1_000_000, paidAt: d(2026, 11, 10) },
    ])], now);
    expect(r).toMatchObject({ grade: 'mid', lateCount: 2, maxLate: 11, lateNow: 0 });
  });

  it("qarz: muddati o'tgan qoldiq", () => {
    const r = rateCustomer([{ paymentType: 'debt', status: 'partial', totalAmount: 1000, paidAmount: 0, remainingAmount: 1000, dueDate: d(2026, 11, 1), payments: [] } as unknown as RatingSale], now);
    expect(r).toMatchObject({ grade: 'mid', lateNow: 18, debt: 1000 });
  });

  it("kunlik nasiya: ketma-ket kechikkan kunlar — bitta kechikish", () => {
    // 10 kun × 100 000, 5 kun to'lamay, keyin hammasini yopgan
    const s = (unit?: 'day') => ({
      paymentType: 'installment', status: 'paid', totalAmount: 1_000_000, paidAmount: 1_000_000, remainingAmount: 0,
      installmentMonths: 10, installmentUnit: unit, downPayment: 0, createdAt: d(2026, 10, 1),
      payments: [{ amount: 1_000_000, paidAt: d(2026, 10, 25), note: '' }],
    }) as unknown as RatingSale;
    expect(rateCustomer([s('day')], now)).toMatchObject({ lateCount: 1, maxLate: 22 });
  });
});
