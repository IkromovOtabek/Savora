/**
 * Chek ko'rinish-modeli — YAGONA manba: brauzer cheki (ReceiptPaper), termal printer (ESC/POS, lib/escpos/receipt)
 * va sozlamalardagi jonli ko'rinish shu obyektdan chiziladi. Shuning uchun ekrandagi va qog'ozdagi summalar hech
 * qachon farq qilmaydi. Obyekt oddiy (JSON) — server sahifadan client komponentga uzatiladi.
 *
 * Hisob (sotuv yozuvlaridan, hech narsa qayta hisoblanmaydi):
 *   oraliq jami − chegirma ± yaxlitlash − qaytarilgan = JAMI (= Σ totalAmount)
 *   Σ to'lov usullari − mijozga qaytarilgan = to'langan (= Σ paidAmount)
 *   to'langan + qoldiq = JAMI (sotuv yozuvi izchil bo'lsa)
 *
 * Qisman qaytarishdan keyin (lib/sales/undoSale) sotuv soni va summasi kamaygan, `payments` esa asl holida —
 * shuning uchun qatorlar ASL xarid bo'yicha, qaytarish alohida qator bo'lib chiqadi.
 *
 * Kengaytirish (bonus, aksiya): `adjustments` va `payments` — umumiy ro'yxatlar; yangi qator yoki to'lov usuli
 * qo'shilsa, hamma chizuvchi uni o'zgarishsiz chiqaradi.
 */
import type { ISale } from '@/lib/models/tenant/Sale';
import type { ShopSettings } from '@/lib/shopSettings';
import type { Dict } from '@/lib/i18n/dict';
import { fmtDate, fmtDateTime, fmtMoney } from '@/lib/format';
import { computeInstallmentPlan } from '@/lib/installment';
import { qtyWithUnit, tr } from '@/lib/i18n/fmt';
import { isFractionalUnit, roundQty } from '@/lib/qty';
import { PAY_METHODS, methodOf } from '@/lib/payMethods';
import { isBankDebt, isBankNasiya, saleBankParts } from '@/lib/bankCredit';
import { markingLabel } from '@/lib/gs1';
import { percentOff, saleListPrice } from '@/lib/posCart';

export type ReceiptSale = Pick<ISale, 'saleNo' | 'productSnapshot' | 'customerSnapshot' | 'paymentType' | 'bankName' | 'bankParts' | 'totalAmount' | 'paidAmount' | 'remainingAmount' | 'soldBy' | 'dueDate' | 'createdAt' | 'discount'>
  & Partial<Pick<ISale, 'listTotal' | 'tableNumber' | 'forTableNumber' | 'markingCodes' | 'roundingAdjustment' | 'seller' | 'returns' | 'promoDiscount' | 'bonusRedeemed'>>
  & Parameters<typeof computeInstallmentPlan>[0];

export const RECEIPT_CODE_TYPES = ['none', 'barcode', 'qr'] as const;
export type ReceiptCodeType = (typeof RECEIPT_CODE_TYPES)[number];
export const RECEIPT_FONT_SIZES = ['normal', 'large'] as const;
export type ReceiptFontSize = (typeof RECEIPT_FONT_SIZES)[number];

/** Chek shabloni (BILLZ: «Chek shablonlari») — saqlangan sozlamadan to'liq ko'rinish (eski hujjatlar — sukut) */
export interface ReceiptTemplate {
  showLogo: boolean;
  showAddress: boolean;
  showPhone: boolean;
  showSeller: boolean;
  showCustomer: boolean;
  codeType: ReceiptCodeType;
  fontSize: ReceiptFontSize;
}

export function receiptTemplate(r: Partial<ShopSettings['receipt']> | null | undefined): ReceiptTemplate {
  const x = r ?? {};
  return {
    showLogo: x.showLogo === true,
    showAddress: x.showAddress !== false,
    showPhone: x.showPhone !== false,
    showSeller: x.showSeller !== false,
    showCustomer: x.showCustomer !== false,
    codeType: (RECEIPT_CODE_TYPES as readonly string[]).includes(x.codeType ?? '') ? x.codeType! : 'none',
    fontSize: x.fontSize === 'large' ? 'large' : 'normal',
  };
}

export interface ReceiptRow {
  /** Barqaror kalit (test, CSS): 'discount', 'rounding', 'return', 'pay:cash', 'paid', 'remaining' … */
  key: string;
  label: string;
  value: string;
  /** Summa qatori bo'lsa — ishorali so'm (chegirma, qaytarish — manfiy) */
  amount?: number;
  /** Qarz/qoldiq — ajratib ko'rsatiladi */
  tone?: 'rem';
}

export interface ReceiptItemView {
  key: string;
  name: string;
  /** Qator summasi (chegirmadan keyin, yaxlitlashsiz), so'm */
  sum: number;
  /** «2 dona × 15 000 − 500» */
  detail: string;
  /** Kod, MXIK, markirovka */
  extra: string[];
}

export interface ReceiptView {
  paperWidth: 58 | 80;
  fontSize: ReceiptFontSize;
  header: {
    name: string;
    /** Logo bo'lmasa — nomning bosh harfi */
    mark: string;
    logoUrl: string | null;
    /** Sarlavha osti: izoh, manzil, telefon, ish vaqti */
    lines: string[];
    title: string;
  };
  meta: ReceiptRow[];
  items: ReceiptItemView[];
  /** Mahsulotlar soni, oraliq jami va jamiga tuzatishlar (chegirma, yaxlitlash, qaytarish, bonus …) */
  summary: ReceiptRow[];
  total: { label: string; amount: number; value: string };
  /** To'lov turi, usullar bo'yicha, bank, to'langan, qoldiq, nasiya */
  payments: ReceiptRow[];
  footer: { text: string; code: string; notFiscal: string; codeType: ReceiptCodeType; codeValue: string };
  /** Sonlar (testlar, pul qutisi): hammasi so'm */
  sums: {
    subtotal: number;
    discount: number;
    rounding: number;
    returned: number;
    /** Bonus bilan to'langan (pul emas — kassaga tushmaydi) */
    bonus: number;
    total: number;
    /** To'lov usullari yig'indisi (qaytarishdan oldin) */
    tendered: number;
    refunded: number;
    paid: number;
    remaining: number;
    /** Naqd to'lov (pul qutisini ochish sharti) */
    cash: number;
  };
}

export interface ReceiptViewInput {
  sales: ReceiptSale[];
  org: { name: string; phone?: string | null };
  /** Sotuv filiali — manzil va telefon (filial telefoni bo'lsa — do'kon telefoni o'rniga) */
  branch?: { address?: string | null; phone?: string | null } | null;
  receipt: ShopSettings['receipt'];
  d: Dict;
  /** Ochiq havola (/r/…) — mijoz telefoni ko'rsatilmaydi */
  publicView?: boolean;
  /** Chek logosi (brauzer uchun tayyor URL) */
  logoUrl?: string | null;
}

const money = (n: number, d: Dict) => `${fmtMoney(n)} ${d.common.sum}`;
const signed = (n: number, d: Dict) => `${n > 0 ? '+' : '−'} ${fmtMoney(Math.abs(n))} ${d.common.sum}`;

/** Qaytarishlar: dona qaytarish (miqdor) va narx tuzatish (kind: 'price', miqdorsiz) */
function returnsOf(s: ReceiptSale): { qty: number; amount: number; refund: number; bonus: number } {
  let qty = 0;
  let amount = 0;
  let refund = 0;
  let bonus = 0;
  for (const r of s.returns ?? []) {
    if (r.kind !== 'price') qty = roundQty(qty + (r.qty ?? 0));
    amount += r.amount ?? 0;
    refund += r.refundAmount ?? 0;
    bonus += r.bonusRefund ?? 0;
  }
  return { qty, amount, refund, bonus };
}

export function buildReceiptView(input: ReceiptViewInput): ReceiptView {
  const { sales, org, branch, receipt, d, publicView = false } = input;
  if (!sales.length) throw new Error('buildReceiptView: sotuv yo\'q');
  const k = d.sales.receipt;
  const tpl = receiptTemplate(receipt);
  const first = sales[0];

  const total = sales.reduce((s, x) => s + x.totalAmount, 0);
  const paid = sales.reduce((s, x) => s + x.paidAmount, 0);
  const remaining = sales.reduce((s, x) => s + x.remainingAmount, 0);
  // Chek jamini yaxlitlash (do'kon qoidasi): har qatorda ulushi `totalAmount` ichida — chekda alohida qator
  const rounding = sales.reduce((s, x) => s + (x.roundingAdjustment ?? 0), 0);
  const ret = sales.map(returnsOf);
  // Qator summasi — asl xarid bo'yicha (qaytarish qo'shib), yaxlitlashsiz; asl narx (listTotal — qator narxi
  // tushirilgan) shu summa bilan solishtiriladi: yaxlitlash chegirma emas
  // Bonus bilan to'langan qism (pul emas): qator qiymatiga qo'shiladi, jamigacha alohida qator bo'lib ayiriladi
  const bonusNow = sales.reduce((s, x) => s + (x.bonusRedeemed ?? 0), 0);
  const lineSums = sales.map((s, i) => s.totalAmount + ret[i].amount + (s.bonusRedeemed ?? 0) + ret[i].bonus - (s.roundingAdjustment ?? 0));
  const lists = sales.map((s, i) => saleListPrice({ totalAmount: lineSums[i], discount: s.discount, listTotal: s.listTotal }));
  // Chegirma: qator narxi tushirilgani + kassa chegirmasi (asl narx − sotuv summasi)
  const discount = sales.reduce((sum, _, i) => sum + lists[i] - lineSums[i], 0);
  // Aksiya ulushi chegirma ichida (alohida qator) — qolgani oddiy chegirma
  const promo = Math.min(discount, sales.reduce((s, x) => s + (x.promoDiscount ?? 0), 0));
  // Qaytarilgan qiymat: pul + qaytarilgan bonus
  const returned = ret.reduce((s, r) => s + r.amount + r.bonus, 0);
  const refunded = ret.reduce((s, r) => s + r.refund, 0);
  const subtotal = total + bonusNow + returned - rounding + discount;
  const sameType = sales.every((x) => x.paymentType === first.paymentType);
  // Nasiya jadvali faqat bitta sotuvli chekda (kassa cheki — doim naqd)
  const plan = sales.length === 1 && first.paymentType === 'installment' ? computeInstallmentPlan(first) : null;
  const nextDue = plan?.schedule.find((m) => !m.paid);

  /* ── sarlavha ── */
  // Chekdagi telefon: Sozlamalardagi (bo'lsa), aks holda filial, so'ng do'kon telefoni
  const phone = (receipt.phone || branch?.phone || org.phone || '').trim();
  const headerLines = [
    receipt.headerNote || '',
    tpl.showAddress && branch?.address ? branch.address.trim() : '',
    tpl.showPhone && phone ? `Tel: ${phone}` : '',
    receipt.workHours ? `${k.workHours}: ${receipt.workHours}` : '',
  ].filter(Boolean);

  /* ── chek ma'lumoti ── */
  const meta: ReceiptRow[] = [
    { key: 'no', label: k.no, value: sales.length > 1 ? `${first.saleNo} – ${sales[sales.length - 1].saleNo}` : first.saleNo },
    { key: 'date', label: d.common.date, value: fmtDateTime(first.createdAt!) },
  ];
  // Restoran to'lovi: stol raqami; saboy — qaysi stol mehmonlariga
  if (first.tableNumber) meta.push({ key: 'table', label: d.restaurant.common.table, value: String(first.tableNumber) });
  else if (first.forTableNumber) meta.push({ key: 'forTable', label: d.restaurant.common.orderTypes.takeaway, value: tr(d.restaurant.common.tableN, { n: first.forTableNumber }) });
  if (tpl.showSeller) meta.push({ key: 'seller', label: k.seller, value: first.seller || first.soldBy });
  const customer = tpl.showCustomer ? first.customerSnapshot?.fullName : undefined;
  const custPhone = tpl.showCustomer && !publicView ? first.customerSnapshot?.phone : undefined;
  if (customer) meta.push({ key: 'customer', label: d.common.customer, value: customer });
  if (custPhone) meta.push({ key: 'phone', label: d.common.phone, value: custPhone });

  /* ── mahsulotlar (asl xarid bo'yicha) ── */
  const items: ReceiptItemView[] = sales.map((s, i) => {
    const r = ret[i];
    const qty = roundQty((s.productSnapshot.saleQuantity ?? 1) + r.qty);
    // Birlik narx — chegirma va yaxlitlashdan oldingi (chekda "1 dona × 15 000", chegirma va yaxlitlash alohida)
    const lineSum = lineSums[i];
    const before = lists[i];
    // Qator chegirmasi (narx tushirilgani + kassa chegirmasi ulushi)
    const lineDisc = before - lineSum;
    const unit = qty > 0 ? Math.round(before / qty) : before;
    const extra: string[] = [];
    if (s.productSnapshot.imei) extra.push(tr(k.code, { code: s.productSnapshot.imei }));
    // Soliq: MXIK va markirovka belgisi (seriya) — fiskal chek EMAS, pastdagi yozuv
    if (s.productSnapshot.ikpu) extra.push(tr(k.mxik, { code: s.productSnapshot.ikpu }));
    if (s.markingCodes?.length) extra.push(`[M] ${tr(k.marking, { list: s.markingCodes.map(markingLabel).join(', ') })}`);
    return {
      key: s.saleNo,
      name: s.productSnapshot.name,
      sum: lineSum,
      // «1 dona × 4 100 000 − 615 000 (15%)» — asl narx, chegirma summasi va foizi
      detail: `${qtyWithUnit(qty, s.productSnapshot.unit, d.stock.fields.units)} × ${fmtMoney(unit)}${lineDisc > 0 ? ` − ${fmtMoney(lineDisc)} (${percentOff(before, lineSum)}%)` : ''}`,
      extra,
    };
  });

  /* ── jamigacha ── */
  // Jami mahsulotlar soni: kasr birlik (kg/m…) aralashsa — qatorlar soni
  const fractional = sales.some((x) => isFractionalUnit(x.productSnapshot.unit));
  const itemsCount = fractional
    ? sales.length
    : sales.reduce((s, x, i) => roundQty(s + (x.productSnapshot.saleQuantity ?? 1) + ret[i].qty), 0);
  const summary: ReceiptRow[] = [{
    key: 'count',
    label: k.itemsCount,
    value: fractional ? tr(d.common.nPcs, { n: itemsCount }) : qtyWithUnit(itemsCount, null, d.stock.fields.units),
  }];
  if (discount > 0 || rounding !== 0 || returned > 0 || bonusNow > 0) summary.push({ key: 'subtotal', label: k.subtotal, value: money(subtotal, d), amount: subtotal });
  if (promo > 0) summary.push({ key: 'promo', label: d.loyalty.receipt.promo, value: `− ${money(promo, d)}`, amount: -promo });
  if (discount - promo > 0) summary.push({ key: 'discount', label: k.discount, value: `− ${money(discount - promo, d)}`, amount: -(discount - promo) });
  if (rounding !== 0) summary.push({ key: 'rounding', label: d.sales.rules.rounding, value: signed(rounding, d), amount: rounding });
  if (returned > 0) summary.push({ key: 'return', label: k.returned, value: `− ${money(returned, d)}`, amount: -returned });
  if (bonusNow > 0) summary.push({ key: 'bonus', label: d.loyalty.receipt.bonusPaid, value: `− ${money(bonusNow, d)}`, amount: -bonusNow });

  /* ── to'lov ── */
  const byMethod = new Map<string, number>();
  for (const x of sales) for (const p of x.payments ?? []) byMethod.set(methodOf(p), (byMethod.get(methodOf(p)) ?? 0) + p.amount);
  const known = PAY_METHODS as readonly string[];
  const methods = [...known.filter((m) => byMethod.has(m)), ...[...byMethod.keys()].filter((m) => !known.includes(m)).sort()]
    .filter((m) => (byMethod.get(m) ?? 0) > 0);
  const tendered = methods.reduce((s, m) => s + (byMethod.get(m) ?? 0), 0);
  const methodLabels = d.sales.payMethods as Record<string, string>;
  const payments: ReceiptRow[] = [];
  // Naqd/karta sotuvda — usullar bo'yicha; qarz/nasiya/kreditda — turi va to'langan qismi usullari
  if (sameType && first.paymentType !== 'cash') {
    payments.push({
      key: 'type',
      label: d.sales.paymentType,
      value: sales.length === 1 && isBankNasiya(first) ? d.sales.bankNasiya : sales.length === 1 && isBankDebt(first) ? d.sales.bankDebt : d.sales.paymentTypesFull[first.paymentType],
    });
  }
  for (const m of methods) payments.push({ key: `pay:${m}`, label: methodLabels[m] ?? m, value: money(byMethod.get(m) ?? 0, d), amount: byMethod.get(m) ?? 0 });
  if (refunded > 0) payments.push({ key: 'refund', label: k.refunded, value: `− ${money(refunded, d)}`, amount: -refunded });
  // Bank krediti (va bank + nasiya): har bank o'z ulushi bilan
  if (sales.length === 1) {
    for (const p of saleBankParts(first)) payments.push({ key: `bank:${p.bankName}`, label: p.bankName, value: money(p.amount, d), amount: p.amount });
  }
  if (remaining > 0 || methods.length === 0 || refunded > 0) payments.push({ key: 'paid', label: d.common.paid, value: money(paid, d), amount: paid });
  if (remaining > 0) {
    payments.push({
      key: 'remaining',
      label: first.paymentType === 'debt' ? k.debtLine : first.paymentType === 'bank_credit' && sameType ? d.sales.newSale.viaBank : d.common.remaining,
      value: money(remaining, d),
      amount: remaining,
      tone: 'rem',
    });
  }
  if (plan) {
    payments.push({ key: 'nasiya', label: d.common.installment, value: tr(d.sales.periods[plan.unit].lineSum, { n: plan.months, sum: fmtMoney(plan.monthly) }) });
    if (first.payDay && plan.unit === 'month') payments.push({ key: 'payDay', label: d.sales.newSale.payDayLabel, value: tr(d.sales.newSale.payDayEvery, { n: first.payDay }) });
    if (nextDue && first.remainingAmount > 0) payments.push({ key: 'nextDue', label: d.sales.nextPayment, value: fmtDate(nextDue.dueDate) });
  } else if (sales.length === 1 && first.dueDate && first.remainingAmount > 0) {
    payments.push({ key: 'dueDate', label: d.sales.dueDate, value: fmtDate(first.dueDate) });
  }

  return {
    paperWidth: receipt.paperWidth === 58 ? 58 : 80,
    fontSize: tpl.fontSize,
    header: {
      name: org.name,
      mark: org.name.trim().charAt(0).toUpperCase() || 'S',
      logoUrl: tpl.showLogo && input.logoUrl ? input.logoUrl : null,
      lines: headerLines,
      title: k.title,
    },
    meta,
    items,
    summary,
    total: { label: k.total, amount: total, value: money(total, d) },
    payments,
    footer: {
      text: receipt.footer || k.thanks,
      code: first.saleNo,
      // Halollik: Savora cheki fiskal chek o'rnini bosmaydi (onlayn-NKM / virtual kassa — docs/SOLIQ.md)
      notFiscal: k.notFiscal,
      codeType: tpl.codeType,
      codeValue: first.saleNo,
    },
    sums: {
      subtotal,
      discount,
      rounding,
      returned,
      bonus: bonusNow,
      total,
      tendered,
      refunded,
      paid,
      remaining,
      cash: byMethod.get('cash') ?? 0,
    },
  };
}
