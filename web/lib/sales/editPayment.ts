/**
 * Qabul qilingan to'lov summasini tuzatish — xato kiritilgan to'lov (masalan, 1 950 000 o'rniga 2 000 000).
 * Huquq chaqiruvchida: «sale.edit» + «sale.editPrice» (pul bilan bog'liq amal).
 *
 * To'lov o'z sanasi va usulida qoladi, faqat summasi o'zgaradi — kassada ham o'sha kunning kirimi tuzaladi
 * (yangi kirim/chiqim yozilmaydi). Farq qoldiqqa: kamaysa — qarz oshadi, oshsa — kamayadi.
 * Nasiyada oy summalari o'zgarmaydi (farq navbatdagi oydan ko'rinadi); shu va keyingi to'lovlarning
 * avtomatik izohi, oylari va «to'lovdan keyingi qoldiq»i qayta hisoblanadi (chek uchun).
 */
import type { Model } from 'mongoose';
import type { ISale, ISaleEditChange, ISalePayment } from '../models/tenant/Sale';
import type { SessionUser } from '../session';
import { branchFilter } from '../branchScope';
import { bankPartsTotal, saleBankParts } from '../bankCredit';
import { DOWN_NOTE, computeInstallmentPlan, installmentPaymentMonths, installmentPaymentNote } from '../installment';
import { respreadInstallmentAmounts } from '../saleEdit';
import { recordAudit } from '../audit';
import { getTenantModels } from '../tenantDb';
import { syncSaleLoyalty } from '../loyalty/ops';
import { logError } from '../logger';

export type PaymentEditError =
  | { code: 'notFound' | 'cancelled' | 'notAllowed' | 'badAmount' | 'noChanges' | 'customerRequired' | 'conflict' }
  | { code: 'tooMuch'; max: number };

type PaymentRow = ISalePayment & { _id?: unknown };
type SaleForEdit = Pick<ISale, 'paymentType' | 'status' | 'totalAmount' | 'paidAmount' | 'remainingAmount' | 'orderId' | 'customerId' | 'customerSnapshot'
  | 'installmentMonths' | 'payDay' | 'installmentAmounts' | 'downPayment' | 'installmentStartAt' | 'createdAt' | 'bankParts' | 'bankName'> & { payments: PaymentRow[] };

export interface PaymentEditCalc {
  paidAmount: number;
  remainingAmount: number;
  status: 'paid' | 'partial';
  downPayment?: number;
  /** null — saqlangan oylik summalar olib tashlanadi (teng bo'linadi) */
  installmentAmounts?: number[] | null;
  payments: PaymentRow[];
}

/** Bank krediti (pul bank bilan) va restoran buyurtmasi (to'lovlar buyurtmaga bog'langan) — tuzatilmaydi */
export function canEditPayments(sale: Pick<ISale, 'status' | 'paymentType' | 'orderId'>): boolean {
  return sale.status !== 'cancelled' && sale.paymentType !== 'bank_credit' && !sale.orderId;
}

/** Boshlang'ich to'lovmi — nasiyaga keyin o'tkazilgan sotuvda o'tkazilguncha to'langani ham boshlang'ich */
export function isDownPayment(sale: Pick<ISale, 'paymentType' | 'installmentStartAt'>, p: Pick<ISalePayment, 'note' | 'paidAt'>): boolean {
  if (sale.paymentType !== 'installment') return false;
  return p.note === DOWN_NOTE || (!!sale.installmentStartAt && new Date(p.paidAt) <= new Date(sale.installmentStartAt));
}

/** Tizim yozgan oy izohi («2-oy to'lovi», «2–3-oy (3-oy qisman)…») — foydalanuvchi izohiga tegilmaydi */
const AUTO_NOTE = /^\d+(–\d+)?-oy( to'lovi| \()/;

export function computePaymentEdit(
  sale: SaleForEdit,
  index: number,
  amount: number,
): { ok: true; calc: PaymentEditCalc } | { ok: false; error: PaymentEditError } {
  if (sale.status === 'cancelled') return { ok: false, error: { code: 'cancelled' } };
  if (!canEditPayments(sale)) return { ok: false, error: { code: 'notAllowed' } };
  const target = sale.payments[index];
  if (!target) return { ok: false, error: { code: 'notFound' } };
  if (!Number.isSafeInteger(amount) || amount < 1) return { ok: false, error: { code: 'badAmount' } };
  const delta = amount - target.amount;
  if (delta === 0) return { ok: false, error: { code: 'noChanges' } };
  if (delta > sale.remainingAmount) return { ok: false, error: { code: 'tooMuch', max: target.amount + sale.remainingAmount } };

  const paidAmount = sale.paidAmount + delta;
  const remainingAmount = sale.remainingAmount - delta;
  // Mijozga qaytarilgan puldan kam bo'lib qolmasin
  if (paidAmount < 0) return { ok: false, error: { code: 'badAmount' } };
  if (remainingAmount > 0 && !sale.customerId && !sale.customerSnapshot?.fullName && !sale.customerSnapshot?.phone) {
    return { ok: false, error: { code: 'customerRequired' } };
  }

  const payments = sale.payments.map((p, i): PaymentRow => {
    if (i < index) return p;
    return {
      ...p,
      ...(i === index ? { amount } : {}),
      ...(p.balanceAfter !== undefined ? { balanceAfter: Math.max(0, p.balanceAfter - delta) } : {}),
    };
  });
  const calc: PaymentEditCalc = { paidAmount, remainingAmount, status: remainingAmount > 0 ? 'partial' : 'paid', payments };

  const plan = sale.paymentType === 'installment' ? computeInstallmentPlan(sale) : null;
  if (!plan) return { ok: true, calc };

  let down = plan.down;
  let installmentAmounts = sale.installmentAmounts;
  if (isDownPayment(sale, target)) {
    down = Math.max(0, plan.down + delta);
    calc.downPayment = down;
    // Nasiyaga qolgan summa o'zgardi: to'langan oylar qoladi, farq to'lanmagan oylarga
    const financed = sale.totalAmount - bankPartsTotal(saleBankParts(sale)) - down;
    const amounts = respreadInstallmentAmounts(plan.schedule, financed);
    calc.installmentAmounts = amounts;
    installmentAmounts = amounts ?? undefined;
  }

  // Oylar va izohlar — oxirgi to'lovdan orqaga: har to'lovdan oldingi oylik puli shu tariqa topiladi
  let pool = paidAmount - down;
  for (let i = payments.length - 1; i >= index; i--) {
    const p = payments[i];
    if (isDownPayment(sale, p)) continue;
    pool -= p.amount;
    if (!p.months && !AUTO_NOTE.test(p.note ?? '')) continue;
    const before = computeInstallmentPlan({ ...sale, payments, downPayment: down, installmentAmounts, paidAmount: down + Math.max(0, pool) });
    const months = before ? installmentPaymentMonths(before.schedule, p.amount) : undefined;
    if (!before || !months) continue;
    // Yetmagani keyingi oylarga bo'lingan to'lov: oy yopilgan, lekin qisman to'langan
    const carried = !!p.carry && months.to < p.carry.from;
    p.months = carried ? { ...months, partialLast: true } : months;
    if (AUTO_NOTE.test(p.note ?? '')) {
      p.note = carried && p.carry
        ? `${months.from === months.to ? `${months.to}-oy (qisman)` : `${months.from}–${months.to}-oy (${months.to}-oy qisman)`} · ${p.note!.split(' · ').slice(1).join(' · ')}`
        : installmentPaymentNote(before.schedule, p.amount);
    }
  }
  return { ok: true, calc };
}

export async function editSalePayment(
  m: { Sale: Model<ISale> },
  user: SessionUser,
  input: { saleId: string; paymentId: string; amount: number },
): Promise<{ ok: true; saleNo: string; remainingAmount: number } | { ok: false; error: PaymentEditError }> {
  const scope = branchFilter(user);
  const sale = await m.Sale.findOne({ _id: input.saleId, ...scope }).lean();
  if (!sale) return { ok: false, error: { code: 'notFound' } };
  const rows = sale.payments as PaymentRow[];
  const index = rows.findIndex((p) => String(p._id) === input.paymentId);
  if (index < 0) return { ok: false, error: { code: 'notFound' } };

  const r = computePaymentEdit({ ...sale, payments: rows }, index, input.amount);
  if (!r.ok) return r;
  const c = r.calc;
  const old = rows[index].amount;
  const change: ISaleEditChange = { field: 'payment', from: String(old), to: String(input.amount) };

  const set: Record<string, unknown> = { paidAmount: c.paidAmount, remainingAmount: c.remainingAmount, status: c.status, payments: c.payments };
  if (c.downPayment !== undefined) set.downPayment = c.downPayment;
  if (c.installmentAmounts) set.installmentAmounts = c.installmentAmounts;

  // Optimistik qulf: o'qilgandan beri to'lov/qaytarish/tahrir bo'lmagan bo'lsagina yoziladi
  const updated = await m.Sale.findOneAndUpdate(
    {
      _id: sale._id,
      ...scope,
      status: sale.status,
      totalAmount: sale.totalAmount,
      paidAmount: sale.paidAmount,
      remainingAmount: sale.remainingAmount,
      payments: { $size: rows.length },
      [`payments.${index}.amount`]: old,
      // Ikki to'lovni bir vaqtda tuzatish jami summani o'zgartirmasligi mumkin — tarix uzunligi ham tekshiriladi
      ...(sale.edits?.length ? { edits: { $size: sale.edits.length } } : { 'edits.0': { $exists: false } }),
    },
    {
      $set: set,
      ...(c.installmentAmounts === null ? { $unset: { installmentAmounts: '' } } : {}),
      $push: { edits: { at: new Date(), by: user.username, changes: [change] } },
    },
    { new: true, projection: { _id: 1 } },
  ).lean();
  if (!updated) return { ok: false, error: { code: 'conflict' } };

  // Sodiqlik: bonus to'langan pulga moslanadi
  if (sale.loyaltyRate != null && sale.customerId && user.dbName) {
    try { await syncSaleLoyalty(await getTenantModels(user.dbName), input.saleId, user.username); } catch (err) { logError('loyalty payment edit sync failed', err, { saleId: input.saleId }); }
  }

  const sum = (n: number) => n.toLocaleString('uz-UZ');
  await recordAudit(user, {
    action: 'sale.edit',
    entity: 'sale',
    entityId: input.saleId,
    summary: `To'lov tuzatildi: ${sale.saleNo} · ${sum(old)} → ${sum(input.amount)} so'm (qoldiq ${sum(c.remainingAmount)} so'm)`,
    meta: { paymentId: input.paymentId, changes: [change], paidAt: rows[index].paidAt, remaining: c.remainingAmount, status: c.status },
  });
  return { ok: true, saleNo: sale.saleNo, remainingAmount: c.remainingAmount };
}
