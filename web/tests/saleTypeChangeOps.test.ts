/**
 * Sotuv turini almashtirish (lib/saleTypeChange) — haqiqiy MongoDB bilan (MONGO_TEST_URI berilsa):
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/saleTypeChangeOps.test.ts
 * Barcha o'tishlar: pul joyida qoladi, kassaga yangi to'lov / qaytarish, maydonlar tozalanadi, tarix, qulf.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import mongoose, { Types } from 'mongoose';

vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }));

const URI = process.env.MONGO_TEST_URI;

describe.skipIf(!URI)('changeSaleType (MongoDB)', () => {
  let conn: mongoose.Connection;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let m: any;
  let changeSaleType: typeof import('@/lib/saleTypeChange').changeSaleType;
  let computeInstallmentPlan: typeof import('@/lib/installment').computeInstallmentPlan;
  const branchA = new Types.ObjectId();
  const admin = { id: 'a', username: 'egasi', role: 'admin' as const, tokenVersion: 1, dbName: 'test' };
  const now = new Date('2026-12-02T10:00:00Z');
  const opts = (over: Record<string, unknown> = {}) => ({
    canEditPrice: true,
    features: { nasiya: true, creditKassa: true },
    bankActive: async (names: string[]) => names.every((n) => ['Ishonch', 'Uzum'].includes(n)),
    now,
    ...over,
  });
  const cust = { fullName: 'Ali Valiyev', phone: '+998901112233' };
  let n = 0;
  const base = (over: Record<string, unknown> = {}) => ({
    saleNo: `T-${++n}`, productId: new Types.ObjectId(), productSnapshot: { name: 'Telefon', imei: `TI${n}`, purchasePrice: 500_000 },
    branchId: branchA, paymentType: 'cash', totalAmount: 1_000_000, paidAmount: 1_000_000, remainingAmount: 0, status: 'paid',
    payments: [{ amount: 1_000_000, paidAt: new Date('2026-11-01'), method: 'cash', note: "Naqd to'lov" }], soldBy: 'ali',
    createdAt: new Date('2026-11-01'),
    ...over,
  });
  const debtSale = (over: Record<string, unknown> = {}) => base({
    paymentType: 'debt', paidAmount: 300_000, remainingAmount: 700_000, status: 'partial', customerSnapshot: cust,
    dueDate: new Date('2026-12-20'), payments: [{ amount: 300_000, paidAt: new Date('2026-11-01'), method: 'cash', note: "Boshlang'ich to'lov" }],
    ...over,
  });

  beforeAll(async () => {
    conn = await mongoose.createConnection(`${URI}/savora_saletype_test_${Date.now()}`).asPromise();
    m = {
      Sale: conn.model('Sale', (await import('@/lib/models/tenant/Sale')).saleSchema),
      Customer: conn.model('Customer', (await import('@/lib/models/tenant/Customer')).customerSchema),
    };
    await Promise.all(Object.values(m).map((M) => (M as mongoose.Model<unknown>).init()));
    changeSaleType = (await import('@/lib/saleTypeChange')).changeSaleType;
    computeInstallmentPlan = (await import('@/lib/installment')).computeInstallmentPlan;
  });
  afterAll(async () => {
    await conn?.dropDatabase();
    await conn?.close();
  });

  it("qarz → naqd: qolgani bugun to'lanadi (usul bilan), muddat o'chadi, tarix", async () => {
    const s = await m.Sale.create(debtSale());
    const r = await changeSaleType(m, admin, String(s._id), { kind: 'cash', method: 'uzcard' }, opts());
    expect(r.ok).toBe(true);
    const a = await m.Sale.findById(s._id).lean();
    expect(a).toMatchObject({ paymentType: 'cash', totalAmount: 1_000_000, paidAmount: 1_000_000, remainingAmount: 0, status: 'paid' });
    expect(a.dueDate).toBeUndefined();
    expect(a.payments).toHaveLength(2);
    expect(a.payments[1]).toMatchObject({ amount: 700_000, method: 'uzcard', recordedBy: 'egasi', balanceAfter: 0 });
    expect(a.edits[0].changes[0]).toEqual({ field: 'paymentType', from: 'debt', to: 'cash' });
  });

  it("naqd → nasiya ustama bilan: to'langan — boshlang'ich, jadval bugundan", async () => {
    const s = await m.Sale.create(base({ paidAmount: 200_000, payments: [{ amount: 200_000, paidAt: new Date('2026-11-01'), method: 'cash' }], customerSnapshot: cust }));
    const r = await changeSaleType(m, admin, String(s._id), { kind: 'installment', totalAmount: 1_400_000, months: 6, payDay: 5 }, opts());
    expect(r.ok).toBe(true);
    const a = await m.Sale.findById(s._id).lean();
    expect(a).toMatchObject({ paymentType: 'installment', totalAmount: 1_400_000, paidAmount: 200_000, remainingAmount: 1_200_000, downPayment: 200_000, installmentMonths: 6, payDay: 5, status: 'partial' });
    expect(a.installmentStartAt.toISOString()).toBe(now.toISOString());
    const plan = computeInstallmentPlan(a, now)!;
    expect(plan.schedule[0].dueDate.toISOString().slice(0, 10)).toBe('2027-01-05');
    expect(plan.schedule.every((x) => x.amount === 200_000)).toBe(true);
    expect(plan.overdueCount).toBe(0);
    // Oxirgi oy — muddat
    expect(a.dueDate.toISOString().slice(0, 10)).toBe('2027-06-05');
  });

  it('nasiya → qarz: jadval maydonlari tozalanadi, muddat kiritilgani', async () => {
    const s = await m.Sale.create(debtSale({ paymentType: 'installment', installmentMonths: 3, downPayment: 300_000, payDay: 10, installmentAmounts: [300_000, 200_000, 200_000], dueDate: undefined }));
    const r = await changeSaleType(m, admin, String(s._id), { kind: 'debt', dueDate: new Date('2027-01-15') }, opts());
    expect(r.ok).toBe(true);
    const a = await m.Sale.findById(s._id).lean();
    expect(a).toMatchObject({ paymentType: 'debt', remainingAmount: 700_000 });
    for (const f of ['installmentMonths', 'downPayment', 'payDay', 'installmentAmounts', 'installmentStartAt']) expect(a[f]).toBeUndefined();
    expect(a.dueDate.toISOString().slice(0, 10)).toBe('2027-01-15');
  });

  it('qarz → bank krediti (sof): bank ulushi, qoldiq = bank ulushi', async () => {
    const s = await m.Sale.create(debtSale());
    const r = await changeSaleType(m, admin, String(s._id), { kind: 'bank_credit', bankParts: [{ bankName: 'Ishonch', amount: 400_000 }, { bankName: 'Uzum', amount: 300_000 }] }, opts());
    expect(r.ok).toBe(true);
    const a = await m.Sale.findById(s._id).lean();
    expect(a).toMatchObject({ paymentType: 'bank_credit', bankName: 'Ishonch, Uzum', paidAmount: 300_000, remainingAmount: 700_000, status: 'partial' });
    expect(a.bankParts.map((p: { amount: number }) => p.amount)).toEqual([400_000, 300_000]);
    expect(a.dueDate).toBeUndefined();
  });

  it('naqd → bank + nasiya: mijoz qismi oylik jadvalga, bank qismi alohida', async () => {
    const s = await m.Sale.create(base({ paidAmount: 100_000, payments: [{ amount: 100_000, paidAt: new Date('2026-11-01') }], customerSnapshot: cust }));
    const r = await changeSaleType(m, admin, String(s._id), { kind: 'bank_credit', bankParts: [{ bankName: 'Uzum', amount: 600_000 }], customerUnit: 'months', months: 3 }, opts());
    expect(r.ok).toBe(true);
    const a = await m.Sale.findById(s._id).lean();
    expect(a).toMatchObject({ paymentType: 'installment', remainingAmount: 300_000, downPayment: 100_000, installmentMonths: 3 });
    expect(r.ok && r.changes[0]).toEqual({ field: 'paymentType', from: 'cash', to: 'bank_installment' });
    const plan = computeInstallmentPlan(a, now)!;
    expect(plan.bank).toBe(600_000);
    expect(plan.schedule.map((x) => x.amount)).toEqual([100_000, 100_000, 100_000]);
  });

  it("bank krediti → naqd: bank ulushi o'chadi, qolganini mijoz hozir to'laydi", async () => {
    const s = await m.Sale.create(base({ paymentType: 'bank_credit', bankName: 'Ishonch', bankParts: [{ bankName: 'Ishonch', amount: 800_000 }], paidAmount: 200_000, remainingAmount: 800_000, status: 'partial', payments: [{ amount: 200_000, paidAt: new Date('2026-11-01') }], customerSnapshot: cust }));
    const r = await changeSaleType(m, admin, String(s._id), { kind: 'cash' }, opts());
    expect(r.ok).toBe(true);
    const a = await m.Sale.findById(s._id).lean();
    expect(a).toMatchObject({ paymentType: 'cash', paidAmount: 1_000_000, remainingAmount: 0, status: 'paid' });
    expect(a.bankParts).toBeUndefined();
    expect(a.bankName).toBeUndefined();
    const bankChange = a.edits[0].changes.find((c: { field: string }) => c.field === 'bank');
    expect(bankChange.to).toBe('');
    expect(bankChange.from.replace(/\s/g, ' ')).toBe('Ishonch 800 000');
  });

  it("naqdga o'tib narx to'langandan past — ortig'i qaytarish yozuvi", async () => {
    const s = await m.Sale.create(debtSale({ paidAmount: 900_000, remainingAmount: 100_000 }));
    const r = await changeSaleType(m, admin, String(s._id), { kind: 'cash', totalAmount: 800_000 }, opts());
    expect(r.ok).toBe(true);
    const a = await m.Sale.findById(s._id).lean();
    expect(a).toMatchObject({ totalAmount: 800_000, paidAmount: 800_000, remainingAmount: 0, status: 'paid' });
    expect(a.returns[0]).toMatchObject({ kind: 'price', qty: 0, amount: 200_000, refundAmount: 100_000, debtReduced: 100_000 });
    expect(a.payments).toHaveLength(1);
  });

  it("rad etish: bir xil tur, to'langan → qarz, mijozsiz, qaytarilgan, narx huquqi, nasiya o'chiq, bank nofaol", async () => {
    const cash = await m.Sale.create(base());
    expect(await changeSaleType(m, admin, String(cash._id), { kind: 'cash' }, opts())).toEqual({ ok: false, error: 'typeSame' });
    expect(await changeSaleType(m, admin, String(cash._id), { kind: 'debt' }, opts())).toEqual({ ok: false, error: 'nothingOwed' });
    const noCust = await m.Sale.create(base({ paidAmount: 0, payments: [] }));
    expect(await changeSaleType(m, admin, String(noCust._id), { kind: 'debt' }, opts())).toEqual({ ok: false, error: 'customerRequired' });
    const ret = await m.Sale.create(debtSale({ returns: [{ qty: 1, amount: 1, debtReduced: 1, refundAmount: 0, returnedAt: new Date(), by: 'x' }] }));
    expect(await changeSaleType(m, admin, String(ret._id), { kind: 'cash' }, opts())).toEqual({ ok: false, error: 'typeReturned' });
    const d = await m.Sale.create(debtSale());
    expect(await changeSaleType(m, admin, String(d._id), { kind: 'cash', totalAmount: 5 }, opts({ canEditPrice: false }))).toEqual({ ok: false, error: 'pricePerm' });
    expect(await changeSaleType(m, admin, String(d._id), { kind: 'installment', months: 3 }, opts({ features: { nasiya: false } })))
      .toEqual({ ok: false, error: 'terms', terms: { code: 'nasiyaDisabled' } });
    expect(await changeSaleType(m, admin, String(d._id), { kind: 'bank_credit', bankParts: [{ bankName: 'Yoq', amount: 700_000 }] }, opts()))
      .toEqual({ ok: false, error: 'terms', terms: { code: 'bankNotFound' } });
    // Hech narsa yozilmagan
    expect(await m.Sale.findById(d._id).lean()).toMatchObject({ paymentType: 'debt', remainingAmount: 700_000 });
  });

  it("qulf: o'qilgandan keyin to'lov bo'lsa — conflict", async () => {
    const s = await m.Sale.create(debtSale());
    const orig = m.Sale.findOne.bind(m.Sale);
    // findOne dan keyin, yozishdan oldin to'lov tushadi
    m.Sale.findOne = (...args: unknown[]) => {
      const q = orig(...args);
      const lean = q.lean.bind(q);
      q.lean = () => lean().then(async (doc: unknown) => {
        await m.Sale.updateOne({ _id: s._id }, { $inc: { paidAmount: 100_000, remainingAmount: -100_000 } });
        return doc;
      });
      return q;
    };
    try {
      expect(await changeSaleType(m, admin, String(s._id), { kind: 'cash' }, opts())).toEqual({ ok: false, error: 'conflict' });
    } finally {
      m.Sale.findOne = orig;
    }
  });

  it("qarz → haftalik nasiya: birinchi to'lov sanasi, birlik; naqdga qaytsa tozalanadi", async () => {
    const s = await m.Sale.create(debtSale());
    expect((await changeSaleType(m, admin, String(s._id), { kind: 'installment', months: 7, installmentUnit: 'week', firstPayAt: '2026-12-05' }, opts())).ok).toBe(true);
    let after = await m.Sale.findById(s._id).lean();
    expect(after).toMatchObject({ paymentType: 'installment', installmentUnit: 'week', installmentMonths: 7, downPayment: 300_000 });
    const plan = computeInstallmentPlan(after, now)!;
    expect([plan.unit, plan.schedule[0].dueDate.getDate(), plan.schedule[1].dueDate.getDate(), plan.schedule[0].amount]).toEqual(['week', 5, 12, 100_000]);
    expect((await changeSaleType(m, admin, String(s._id), { kind: 'cash' }, opts())).ok).toBe(true);
    after = await m.Sale.findById(s._id).lean();
    expect(after.installmentUnit).toBeUndefined();
  });
});
