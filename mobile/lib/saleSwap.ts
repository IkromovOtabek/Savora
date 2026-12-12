/**
 * Sotuv summasi o'zgarishi / tovar almashtirish hisobi — web/lib/saleEdit.ts `computeProductSwap` NUSXASI
 * (server shu qoida bilan yozadi; o'zgarsa ikkalasini birga yangilang). Ilova oldindan ko'rsatish uchun ishlatadi.
 */
type PaymentType = 'cash' | 'debt' | 'installment' | 'bank_credit';
const MAX_SALE_TOTAL = 100_000_000_000;

export type SwapSettle = 'now' | 'debt';

export type SwapInput = {
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  paymentType: PaymentType;
  status: string;
  /** Bank ulushlari jami (lib/bankCredit saleBankParts) — bankli bo'lmasa 0 */
  bank: number;
  /** Nasiya boshlang'ich to'lovi; boshqa turlarda 0 */
  downPayment?: number;
};

export type SwapCalc = {
  delta: number;
  newTotal: number;
  newPaid: number;
  newRemaining: number;
  newStatus: 'paid' | 'partial';
  /** Mijoz hozir to'laydigan (kassaga tushadigan) summa */
  collectNow: number;
  /** Qarzga (qoldiqqa) qo'shilgan summa */
  addedToDebt: number;
  /** Arzonlashganda qarzdan kamaygani */
  debtReduced: number;
  /** Arzonlashganda mijozga naqd qaytariladigani (kassadan chiqim) */
  refundAmount: number;
  /** Nasiya: yangi boshlang'ich to'lov (o'zgarmasa — undefined) */
  newDown?: number;
  /** Shu sotuvda farqni qarzga yozib bo'ladimi (sof bank kreditida — yo'q) */
  canDebt: boolean;
};

export type SwapError = 'cancelled' | 'badAmount' | 'belowBank' | 'belowDown';

export function computeProductSwap(
  sale: SwapInput,
  newTotal: number,
  settle: SwapSettle,
): { ok: true; calc: SwapCalc } | { ok: false; error: SwapError } {
  if (sale.status === 'cancelled') return { ok: false, error: 'cancelled' };
  if (!Number.isSafeInteger(newTotal) || newTotal < 1 || newTotal > MAX_SALE_TOTAL) return { ok: false, error: 'badAmount' };
  const bank = Math.max(0, sale.bank);
  const pureBank = sale.paymentType === 'bank_credit';
  if (newTotal < bank) return { ok: false, error: 'belowBank' };
  const down = sale.paymentType === 'installment' ? Math.max(0, sale.downPayment ?? 0) : 0;

  const paid = Math.max(0, sale.paidAmount);
  const remaining = Math.max(0, sale.remainingAmount);
  const delta = newTotal - sale.totalAmount;
  const canDebt = !pureBank;
  let newPaid = paid;
  let newRemaining = remaining;
  let collectNow = 0;
  let addedToDebt = 0;
  let debtReduced = 0;
  let refundAmount = 0;
  let newDown: number | undefined;

  if (delta > 0) {
    if (settle === 'now' || !canDebt) {
      collectNow = delta;
      newPaid = paid + delta;
      // Nasiya: hozirgi to'lov boshlang'ichga — oylik jadval (moliyalangan summa) o'zgarmaydi
      if (sale.paymentType === 'installment') newDown = down + delta;
    } else {
      addedToDebt = delta;
      newRemaining = remaining + delta;
    }
  } else if (delta < 0) {
    const cut = -delta;
    // Sof bank kreditida qoldiq — bank ulushi (Kredit kassa), mijoz qarzi emas
    debtReduced = pureBank ? 0 : Math.min(cut, remaining);
    refundAmount = cut - debtReduced;
    if (refundAmount > paid) return { ok: false, error: pureBank ? 'belowBank' : 'badAmount' };
    newPaid = paid - refundAmount;
    newRemaining = remaining - debtReduced;
  }

  if (sale.paymentType === 'installment' && newTotal - bank <= (newDown ?? down)) return { ok: false, error: 'belowDown' };

  return {
    ok: true,
    calc: {
      delta, newTotal, newPaid, newRemaining,
      newStatus: newRemaining > 0 || newPaid < newTotal ? 'partial' : 'paid',
      collectNow, addedToDebt, debtReduced, refundAmount, canDebt,
      ...(newDown !== undefined ? { newDown } : {}),
    },
  };
}
