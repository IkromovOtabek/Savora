import { computeInstallmentPlan } from './installment';
import type { ISale } from './models/tenant/Sale';

/**
 * Mijoz reytingi (Savora bahosi) — faqat qarz / nasiya / kredit tarixidan, faktlar bilan:
 * hozir necha kun kechikkan, ilgari necha marta kechikkan, joriy qarz, jami xarid va to'lov.
 *  - bad (Yomon): hozir 30+ kun kechikkan yoki ilgari 60+ kun kechikkan
 *  - mid (O'rta): hozir kechikkan (1–30 kun), yoki 2+ marta / 7+ kun kechikkan
 *  - good (Yaxshi): qarz/nasiya bor, kechikish yo'q (yoki bir marta, qisqa)
 *  - none: qarz/nasiya tarixi yo'q — baholab bo'lmaydi
 */
export type CustomerGrade = 'good' | 'mid' | 'bad' | 'none';

export type RatingSale = Pick<ISale, 'paymentType' | 'status' | 'totalAmount' | 'paidAmount' | 'remainingAmount' | 'payments' | 'createdAt'
  | 'installmentMonths' | 'downPayment' | 'payDay' | 'installmentAmounts' | 'dueDate'> & Partial<Pick<ISale, 'bankParts' | 'installmentStartAt' | 'installmentUnit'>>;

export interface CustomerRating {
  grade: CustomerGrade;
  /** Hozir eng ko'p kechikkan kun (to'lanmagan muddat) */
  lateNow: number;
  /** Ilgari kechikib yopilgan to'lovlar soni (3 kundan ortiq) */
  lateCount: number;
  /** Eng uzoq kechikish (kun) — hozirgisi ham */
  maxLate: number;
  /** Joriy qarz (qarz + nasiya + kreditning mijoz qismi) */
  debt: number;
  /** Jami xarid / jami to'langan (bekor qilinmagan sotuvlar) */
  bought: number;
  paid: number;
  /** Qarz/nasiya/kredit sotuvlar soni */
  creditSales: number;
}

const DAY = 86_400_000;
/** Kichik kechikish (kun) e'tiborga olinmaydi: vaqt zonasi, dam olish kuni */
const GRACE = 3;
const CREDIT_TYPES = new Set(['debt', 'installment', 'bank_credit']);

const days = (ms: number) => Math.max(0, Math.floor(ms / DAY));

/** Bitta sotuvning kechikishlari: hozirgi va ilgari yopilgan oylar/muddat */
function saleLateness(s: RatingSale, now: Date): { now: number; events: number[] } {
  const nowT = now.getTime();
  const pays = [...(s.payments ?? [])]
    .filter((p) => p.amount > 0 && p.paidAt)
    .sort((a, b) => new Date(a.paidAt).getTime() - new Date(b.paidAt).getTime());
  const events: number[] = [];

  if (s.paymentType === 'installment' && (s.installmentMonths ?? 0) > 0) {
    const plan = computeInstallmentPlan(s, now);
    if (!plan) return { now: 0, events };
    // To'lovlar vaqt bo'yicha oylarga (FIFO): avval boshlang'ich, keyin 1-oy, 2-oy…
    let down = plan.down;
    let cum = 0;
    const closedAt: number[] = [];
    let need = 0;
    let mi = 0;
    for (const p of pays) {
      let amt = p.amount;
      const take = Math.min(down, amt);
      down -= take;
      amt -= take;
      cum += amt;
      while (mi < plan.schedule.length) {
        const a = plan.schedule[mi].amount;
        if (a > 0 && cum < need + a) break;
        need += a;
        if (a > 0) closedAt[mi] = new Date(p.paidAt).getTime();
        mi++;
      }
    }
    let lateNow = 0;
    // Kunlik / haftalik: ketma-ket kechikkan to'lovlar — bitta kechikish (bir hafta to'lamagan mijoz «7 marta» emas)
    const streaks = plan.unit !== 'month';
    let run = 0;
    const endRun = () => { if (run > 0) events.push(run); run = 0; };
    plan.schedule.forEach((m, i) => {
      const due = m.dueDate.getTime();
      if (closedAt[i] !== undefined) {
        const late = days(closedAt[i] - due);
        if (late > GRACE) { if (streaks) run = Math.max(run, late); else events.push(late); } else endRun();
      } else if (!m.paid && due < nowT) {
        lateNow = Math.max(lateNow, days(nowT - due));
      }
    });
    endRun();
    return { now: lateNow, events };
  }

  // Qarz / kredit (mijoz qismi): bitta muddat
  if (!s.dueDate) return { now: 0, events };
  const due = new Date(s.dueDate).getTime();
  if (s.remainingAmount > 0) return { now: due < nowT ? days(nowT - due) : 0, events };
  const last = pays.length ? new Date(pays[pays.length - 1].paidAt).getTime() : 0;
  const late = last ? days(last - due) : 0;
  if (late > GRACE) events.push(late);
  return { now: 0, events };
}

export function rateCustomer(sales: RatingSale[], now: Date = new Date()): CustomerRating {
  const live = sales.filter((s) => s.status !== 'cancelled');
  const credit = live.filter((s) => CREDIT_TYPES.has(s.paymentType));
  let lateNow = 0;
  const events: number[] = [];
  for (const s of credit) {
    const l = saleLateness(s, now);
    lateNow = Math.max(lateNow, l.now);
    events.push(...l.events);
  }
  const maxLate = Math.max(lateNow, ...events, 0);
  const lateCount = events.length;
  const grade: CustomerGrade = credit.length === 0
    ? 'none'
    : lateNow > 30 || maxLate > 60
      ? 'bad'
      : lateNow > GRACE || lateCount >= 2 || maxLate > 7
        ? 'mid'
        : 'good';
  return {
    grade,
    lateNow: lateNow > GRACE ? lateNow : 0,
    lateCount,
    maxLate: maxLate > GRACE ? maxLate : 0,
    debt: credit.reduce((a, s) => a + (s.status === 'partial' ? Math.max(0, s.remainingAmount) : 0), 0),
    bought: live.reduce((a, s) => a + s.totalAmount, 0),
    paid: live.reduce((a, s) => a + s.paidAmount, 0),
    creditSales: credit.length,
  };
}

/** Reyting uchun sotuvdan o'qiladigan maydonlar (Mongo proyeksiya) */
export const RATING_SALE_FIELDS = 'customerId paymentType status totalAmount paidAmount remainingAmount payments.amount payments.paidAt payments.note createdAt installmentMonths downPayment payDay installmentAmounts dueDate bankParts installmentStartAt installmentUnit';
