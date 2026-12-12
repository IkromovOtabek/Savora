/**
 * Sotuv turini almashtirish hisobi (lib/saleEdit computeTypeChange, saleKindOf) — sof funksiya.
 */
import { describe, it, expect } from 'vitest';
import { computeTypeChange, saleKindOf } from '@/lib/saleEdit';

const sale = (paid: number, total = 1_000_000) => ({ totalAmount: total, paidAmount: paid, status: 'partial' });

describe('computeTypeChange', () => {
  it("qarz → naqd: qolgani hozir to'lanadi, sotuv to'langan", () => {
    const r = computeTypeChange(sale(300_000), { kind: 'cash', newTotal: 1_000_000 });
    expect(r).toEqual({ ok: true, calc: { newTotal: 1_000_000, newPaid: 1_000_000, newRemaining: 0, newStatus: 'paid', collectNow: 700_000, refundAmount: 0, customerPart: 0 } });
  });

  it("naqdga o'tib summa to'langandan kam — ortig'i qaytariladi", () => {
    const r = computeTypeChange(sale(1_000_000), { kind: 'cash', newTotal: 800_000 });
    expect(r.ok && r.calc).toMatchObject({ newPaid: 800_000, collectNow: 0, refundAmount: 200_000, newStatus: 'paid' });
  });

  it("naqd → qarz: to'langan joyida, qolgani qarz", () => {
    const r = computeTypeChange(sale(200_000), { kind: 'debt', newTotal: 1_000_000 });
    expect(r.ok && r.calc).toMatchObject({ newPaid: 200_000, newRemaining: 800_000, newStatus: 'partial', customerPart: 800_000 });
    expect(r.ok && r.calc.newDown).toBeUndefined();
  });

  it("to'langan sotuv qarz / nasiya bo'lolmaydi", () => {
    expect(computeTypeChange(sale(1_000_000), { kind: 'debt', newTotal: 1_000_000 })).toEqual({ ok: false, error: 'nothingOwed' });
    expect(computeTypeChange(sale(1_000_000), { kind: 'installment', newTotal: 900_000 })).toEqual({ ok: false, error: 'nothingOwed' });
  });

  it("nasiyaga o'tganda to'langan — boshlang'ich to'lov; narx bilan birga (ustama)", () => {
    const r = computeTypeChange(sale(250_000), { kind: 'installment', newTotal: 1_200_000 });
    expect(r.ok && r.calc).toMatchObject({ newTotal: 1_200_000, newPaid: 250_000, newRemaining: 950_000, newDown: 250_000 });
  });

  it('sof bank krediti: qoldiq = bank ulushi', () => {
    const r = computeTypeChange(sale(200_000), { kind: 'bank_credit', newTotal: 1_000_000, bank: 800_000 });
    expect(r.ok && r.calc).toMatchObject({ newPaid: 200_000, newRemaining: 800_000, customerPart: 0, newStatus: 'partial' });
    expect(r.ok && r.calc.newDown).toBeUndefined();
  });

  it("bank + mijoz qismi: qoldiq — faqat mijoz qarzi; oyda — nasiya (boshlang'ich), kunda — qarz", () => {
    const m = computeTypeChange(sale(100_000), { kind: 'bank_credit', newTotal: 1_000_000, bank: 600_000, customerUnit: 'months' });
    expect(m.ok && m.calc).toMatchObject({ newRemaining: 300_000, customerPart: 300_000, newDown: 100_000 });
    const d = computeTypeChange(sale(100_000), { kind: 'bank_credit', newTotal: 1_000_000, bank: 600_000, customerUnit: 'days' });
    expect(d.ok && d.calc.newDown).toBeUndefined();
  });

  it('bank ulushi yo\'q yoki qolgan summadan katta — rad', () => {
    expect(computeTypeChange(sale(0), { kind: 'bank_credit', newTotal: 1_000_000, bank: 0 })).toEqual({ ok: false, error: 'bankRequired' });
    expect(computeTypeChange(sale(300_000), { kind: 'bank_credit', newTotal: 1_000_000, bank: 800_000 })).toEqual({ ok: false, error: 'bankTooBig' });
  });

  it('bekor qilingan va noto\'g\'ri summa — rad', () => {
    expect(computeTypeChange({ ...sale(0), status: 'cancelled' }, { kind: 'cash', newTotal: 1 })).toEqual({ ok: false, error: 'cancelled' });
    expect(computeTypeChange(sale(0), { kind: 'cash', newTotal: 0 })).toEqual({ ok: false, error: 'badAmount' });
  });
});

describe('saleKindOf', () => {
  it('bank ulushi bor sotuv — bank krediti (bank + nasiya / qarz ham)', () => {
    expect(saleKindOf('installment', 500)).toBe('bank_credit');
    expect(saleKindOf('debt', 1)).toBe('bank_credit');
    expect(saleKindOf('installment', 0)).toBe('installment');
    expect(saleKindOf('cash', 0)).toBe('cash');
  });
});
