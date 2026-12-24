/**
 * Qabul qilingan to'lov summasi va sanasini tuzatish — xato kiritilgan to'lov (masalan, 1 950 000 o'rniga 2 000 000).
 * Huquq chaqiruvchida: «sale.edit» + «sale.editPrice» (pul bilan bog'liq amal).
 *
 * Usul o'zgarmaydi; kassada ham to'lov kunining kirimi tuzaladi (yangi kirim/chiqim yozilmaydi), sana o'zgarsa
 * kirim yangi kunga ko'chadi. Sana sotuv kuni, oldingi va keyingi to'lovlar oralig'ida — tarix tartibi, oylar va
 * «to'lovdan keyingi qoldiq» buzilmasin. Farq qoldiqqa: kamaysa — qarz oshadi, oshsa — kamayadi.
 * Nasiyada oy summalari o'zgarmaydi (farq navbatdagi oydan ko'rinadi); shu va keyingi to'lovlarning
 * avtomatik izohi, oylari va «to'lovdan keyingi qoldiq»i qayta hisoblanadi (chek uchun).
 */
import type { Model } from 'mongoose';
import type { ISale, ISaleEditChange, ISalePayment } from '../models/tenant/Sale';
import type { SessionUser } from '../session';
import { branchFilter } from '../branchScope';
import { bankPartsTotal, saleBankParts } from '../bankCredit';
import { DOWN_NOTE, UNIT_WORD, computeInstallmentPlan, installmentPaymentMonths, installmentPaymentNote } from '../installment';
import { localDateKey } from '../gs1';
import { respreadInstallmentAmounts } from '../saleEdit';
import { recordAudit } from '../audit';
import { getTenantModels } from '../tenantDb';
import { syncSaleLoyalty } from '../loyalty/ops';
import { logError } from '../logger';

export type PaymentEditError =
  | { code: 'notFound' | 'cancelled' | 'notAllowed' | 'badAmount' | 'noChanges' | 'customerRequired' | 'conflict' }
  | { code: 'tooMuch'; max: number }
  /** Ruxsat etilgan kunlar (YYYY-MM-DD) */
  | { code: 'badDay'; from: string; to: string };

type PaymentRow = ISalePayment & { _id?: unknown };
type SaleForEdit = Pick<ISale, 'paymentType' | 'status' | 'totalAmount' | 'paidAmount' | 'remainingAmount' | 'orderId' | 'customerId' | 'customerSnapshot'
  | 'installmentMonths' | 'installmentUnit' | 'edits' | 'payDay' | 'installmentAmounts' | 'downPayment' | 'installmentStartAt' | 'createdAt' | 'bankParts' | 'bankName'> & { payments: PaymentRow[] };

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

/** Sotuv nasiyaga keyin o'tkazilgan vaqt (lib/saleTypeChange tarixidan); boshidan nasiya bo'lsa — yo'q */
function convertedAt(sale: Pick<ISale, 'edits'>): Date | null {
  const e = [...(sale.edits ?? [])].reverse().find((x) => x.changes.some((c) => c.field === 'paymentType' && /installment$/.test(c.to ?? '')));
  return e ? new Date(e.at) : null;
}

/**
 * Boshlang'ich to'lovmi — nasiyaga keyin o'tkazilgan sotuvda o'tkazilguncha to'langani ham boshlang'ich.
 * `installmentStartAt` ga qaralmaydi: birinchi to'lov sanasi kalendardan tanlangan sotuvda u sotuvdan keyin bo'lishi mumkin.
 */
export function isDownPayment(sale: Pick<ISale, 'paymentType' | 'edits'>, p: Pick<ISalePayment, 'note' | 'paidAt'>): boolean {
  if (sale.paymentType !== 'installment') return false;
  if (p.note === DOWN_NOTE) return true;
  const conv = convertedAt(sale);
  return !!conv && new Date(p.paidAt) <= conv;
}

/** To'lov sanasi qaysi oraliqda bo'lishi mumkin: sotuv kuni / oldingi to'lov … keyingi to'lov / hozir (o'z sanasi doim kiradi) */
export function paymentDateRange(
  sale: Pick<ISale, 'paymentType' | 'edits' | 'createdAt'> & { payments: Pick<ISalePayment, 'note' | 'paidAt'>[] },
  index: number,
  now: Date = new Date(),
): { from: Date; to: Date } {
  const own = new Date(sale.payments[index].paidAt).getTime();
  const lo = [sale.createdAt, sale.payments[index - 1]?.paidAt];
  const hi = [now, sale.payments[index + 1]?.paidAt];
  const conv = sale.paymentType === 'installment' ? convertedAt(sale) : null;
  // Nasiyaga o'tkazilgan kun chegarasidan o'tmaydi — boshlang'ich to'lov oylik to'lovga aylanib qolmasin (va aksincha)
  if (conv && sale.payments[index].note !== DOWN_NOTE) (isDownPayment(sale, sale.payments[index]) ? hi : lo).push(conv);
  const t = (xs: (Date | undefined)[]) => xs.filter((x): x is Date => !!x).map((x) => new Date(x).getTime());
  return { from: new Date(Math.min(own, Math.max(...t(lo)))), to: new Date(Math.max(own, Math.min(...t(hi)))) };
}

/** `YYYY-MM-DD` → shu kun, to'lovning o'z soati bilan (oraliqdan chiqmaydi); oraliqda bo'lmagan yoki noto'g'ri kun — null */
function movePaidAt(old: Date, day: string, range: { from: Date; to: Date }): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m || day < localDateKey(range.from) || day > localDateKey(range.to)) return null;
  const d = new Date(old);
  d.setFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (localDateKey(d) !== day) return null;
  return new Date(Math.min(range.to.getTime(), Math.max(range.from.getTime(), d.getTime())));
}

/** Tizim yozgan davr izohi («2-oy to'lovi», «2–3-kun (3-kun qisman)…») — foydalanuvchi izohiga tegilmaydi */
const AUTO_NOTE = /^\d+(–\d+)?-(oy|hafta|kun)( to'lovi| \()/;

/**
 * Oylar va avtomatik izohlarni qayta hisoblash (`from` dan boshlab): to'lov summasi yoki nasiya shartlari
 * (to'lovlar soni, tartibi) o'zgarganda. Oxirgi to'lovdan orqaga — har to'lovdan oldingi oylik puli shu tariqa topiladi.
 * `payments` joyida o'zgaradi (chaqiruvchi nusxa beradi).
 */
export function relabelInstallmentPayments(sale: Omit<SaleForEdit, 'payments'>, payments: PaymentRow[], down: number, from = 0): void {
  let pool = sale.paidAmount - down;
  for (let i = payments.length - 1; i >= from; i--) {
    const p = payments[i];
    if (isDownPayment(sale, p)) continue;
    pool -= p.amount;
    if (!p.months && !AUTO_NOTE.test(p.note ?? '')) continue;
    const before = computeInstallmentPlan({ ...sale, payments, downPayment: down, paidAmount: down + Math.max(0, pool) });
    const months = before ? installmentPaymentMonths(before.schedule, p.amount) : undefined;
    if (!before || !months) continue;
    // Yetmagani keyingi oylarga bo'lingan to'lov: oy yopilgan, lekin qisman to'langan
    const carried = !!p.carry && months.to < p.carry.from;
    p.months = carried ? { ...months, partialLast: true } : months;
    if (AUTO_NOTE.test(p.note ?? '')) {
      const w = UNIT_WORD[before.unit];
      p.note = carried && p.carry
        ? `${months.from === months.to ? `${months.to}-${w} (qisman)` : `${months.from}–${months.to}-${w} (${months.to}-${w} qisman)`} · ${p.note!.split(' · ').slice(1).join(' · ')}`
        : installmentPaymentNote(before.schedule, p.amount, null, before.unit);
    }
  }
}

export function computePaymentEdit(
  sale: SaleForEdit,
  index: number,
  amount: number,
  /** Yangi to'lov kuni (YYYY-MM-DD); yo'q yoki o'sha kun — o'zgarmaydi */
  paidOn?: string,
  now: Date = new Date(),
): { ok: true; calc: PaymentEditCalc } | { ok: false; error: PaymentEditError } {
  if (sale.status === 'cancelled') return { ok: false, error: { code: 'cancelled' } };
  if (!canEditPayments(sale)) return { ok: false, error: { code: 'notAllowed' } };
  const target = sale.payments[index];
  if (!target) return { ok: false, error: { code: 'notFound' } };
  if (!Number.isSafeInteger(amount) || amount < 1) return { ok: false, error: { code: 'badAmount' } };
  const delta = amount - target.amount;
  const newDay = paidOn && paidOn !== localDateKey(new Date(target.paidAt)) ? paidOn : undefined;
  let paidAt = target.paidAt;
  if (newDay) {
    const range = paymentDateRange(sale, index, now);
    const moved = movePaidAt(new Date(target.paidAt), newDay, range);
    if (!moved) return { ok: false, error: { code: 'badDay', from: localDateKey(range.from), to: localDateKey(range.to) } };
    paidAt = moved;
  }
  if (delta === 0 && !newDay) return { ok: false, error: { code: 'noChanges' } };
  if (delta > sale.remainingAmount) return { ok: false, error: { code: 'tooMuch', max: target.amount + sale.remainingAmount } };

  const paidAmount = sale.paidAmount + delta;
  const remainingAmount = sale.remainingAmount - delta;
  // Mijozga qaytarilgan puldan kam bo'lib qolmasin
  if (paidAmount < 0) return { ok: false, error: { code: 'badAmount' } };
  if (delta !== 0 && remainingAmount > 0 && !sale.customerId && !sale.customerSnapshot?.fullName && !sale.customerSnapshot?.phone) {
    return { ok: false, error: { code: 'customerRequired' } };
  }

  const payments = sale.payments.map((p, i): PaymentRow => {
    if (i < index) return p;
    return {
      ...p,
      ...(i === index ? { amount, paidAt } : {}),
      ...(p.balanceAfter !== undefined ? { balanceAfter: Math.max(0, p.balanceAfter - delta) } : {}),
    };
  });
  const calc: PaymentEditCalc = { paidAmount, remainingAmount, status: remainingAmount > 0 ? 'partial' : 'paid', payments };

  const plan = delta !== 0 && sale.paymentType === 'installment' ? computeInstallmentPlan(sale) : null;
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

  relabelInstallmentPayments({ ...sale, installmentAmounts, paidAmount }, payments, down, index);
  return { ok: true, calc };
}

export async function editSalePayment(
  m: { Sale: Model<ISale> },
  user: SessionUser,
  input: { saleId: string; paymentId: string; amount: number; paidOn?: string },
): Promise<{ ok: true; saleNo: string; remainingAmount: number } | { ok: false; error: PaymentEditError }> {
  const scope = branchFilter(user);
  const sale = await m.Sale.findOne({ _id: input.saleId, ...scope }).lean();
  if (!sale) return { ok: false, error: { code: 'notFound' } };
  const rows = sale.payments as PaymentRow[];
  const index = rows.findIndex((p) => String(p._id) === input.paymentId);
  if (index < 0) return { ok: false, error: { code: 'notFound' } };

  const r = computePaymentEdit({ ...sale, payments: rows }, index, input.amount, input.paidOn);
  if (!r.ok) return r;
  const c = r.calc;
  const old = rows[index].amount;
  const oldDay = localDateKey(new Date(rows[index].paidAt));
  const newDay = localDateKey(new Date(c.payments[index].paidAt));
  const changes: ISaleEditChange[] = [];
  if (input.amount !== old) changes.push({ field: 'payment', from: String(old), to: String(input.amount) });
  if (newDay !== oldDay) changes.push({ field: 'paymentDate', from: oldDay, to: newDay });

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
      $push: { edits: { at: new Date(), by: user.username, changes } },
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
    summary: `To'lov tuzatildi: ${sale.saleNo} · ${input.amount !== old ? `${sum(old)} → ${sum(input.amount)}` : sum(old)} so'm${newDay !== oldDay ? `, sana ${oldDay} → ${newDay}` : ''} (qoldiq ${sum(c.remainingAmount)} so'm)`,
    meta: { paymentId: input.paymentId, changes, paidAt: rows[index].paidAt, remaining: c.remainingAmount, status: c.status },
  });
  return { ok: true, saleNo: sale.saleNo, remainingAmount: c.remainingAmount };
}
