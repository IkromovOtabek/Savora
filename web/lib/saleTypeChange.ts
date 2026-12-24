import type { Types } from 'mongoose';
import type { getTenantModels } from './tenantDb';
import { getTenantModels as tenantModels } from './tenantDb';
import { syncSaleLoyalty } from './loyalty/ops';
import { logError } from './logger';
import type { SessionUser } from './session';
import type { ISaleEditChange, ISaleReturn, PaymentType } from './models/tenant/Sale';
import type { Locale } from './i18n/config';
import type { PayMethod } from './payMethods';
import { branchFilter } from './branchScope';
import { recordAudit } from './audit';
import { resolveSaleCustomer, type SaleCustomerError } from './saleCustomer';
import { computeTypeChange, saleKindOf, type SaleKind, type TypeChangeCalc, type TypeChangeError } from './saleEdit';
import { resolveSaleTerms, type SaleTermsError } from './sales/terms';
import { normInstallmentUnit, type InstallmentUnit } from './installment';
import { bankPartsLabel, bankPartsTotal, saleBankParts } from './bankCredit';
import { SALE_NOTES_MAX } from './saleEditOps';

/**
 * Sotuv turini almashtirish — naqd ↔ qarz ↔ nasiya ↔ bank krediti (bank + nasiya / qarz ham).
 * Huquq chaqiruvchida: «sale.edit» + «sale.editPrice» (pul bilan bog'liq amal).
 *
 * Pul qoidasi (lib/saleEdit computeTypeChange): mijoz to'lagan pul joyida qoladi (kassaga o'z kunida tushgan),
 * faqat qolgan summa qayta belgilanadi. Naqdga o'tilsa — qolgani bugun, tanlangan usul bilan to'lanadi; summa
 * to'langandan kam bo'lsa — ortig'i naqd qaytariladi (`returns` kind 'price').
 * Shartlar yangi sotuv bilan BIR qoida: lib/sales/terms resolveSaleTerms (nasiya/kredit kassa yoqilgani, banklar
 * faolligi, ulushlar yig'indisi, PQ-294 oy chegarasi, muddatlar).
 * Nasiya jadvali o'tkazilgan kundan (yoki tanlangan birinchi to'lov sanasidan) boshlanadi (`installmentStartAt`), boshlang'ich to'lov — shu paytgacha to'langan.
 * Bank tushumlari sotuvga bog'lanmagan: bank ulushi olib tashlansa Kredit kassada shu bankning «Kiritilgan»i kamayadi.
 * Tovar almashtirish bu yerda yo'q (lib/saleEditOps) — avval tur, keyin tovar alohida saqlanadi.
 */
type AllModels = Awaited<ReturnType<typeof getTenantModels>>;
type Models = Pick<AllModels, 'Sale' | 'Customer'>;

export interface SaleTypeChangeInput {
  kind: SaleKind;
  /** Yangi summa (o'zgarsa — narx huquqi kerak) */
  totalAmount?: number;
  /** Naqdga o'tganda qolgan summa qanday to'landi */
  method?: PayMethod;
  /** Nasiya / bank + nasiya: oylar va to'lov kuni */
  months?: number;
  installmentUnit?: InstallmentUnit;
  /** Birinchi to'lov sanasi (YYYY-MM-DD); yo'q — bugundan 1 davr keyin */
  firstPayAt?: string;
  payDay?: number | null;
  /** Qarz muddati */
  dueDate?: Date | null;
  /** Bank krediti: ulushlar; mijoz qismi (jami − to'langan − banklar) muddati — oyda nasiya, kunda qarz */
  bankParts?: { bankName: string; amount: number }[];
  customerUnit?: 'months' | 'days';
  debtDays?: number;
  /** undefined — o'zgarmaydi; null — olib tashlash (faqat qoldiqsiz naqdda) */
  customer?: { id?: string; name: string; phone: string } | null;
  notes?: string;
}

export type SaleTypeChangeError =
  | 'notFound' | 'typeSame' | 'typeReturned' | 'pricePerm' | 'conflict' | 'customerRequired' | 'loyaltyCustomer'
  | TypeChangeError | SaleCustomerError;

export type SaleTypeChangeResult =
  | { ok: true; saleNo: string; changes: ISaleEditChange[]; calc: TypeChangeCalc; siblings: number }
  | { ok: false; error: SaleTypeChangeError }
  | { ok: false; error: 'terms'; terms: SaleTermsError };

/** Tarix uchun tur kodi: bank + nasiya / qarz alohida (sahifa lug'atdan nomlaydi) */
export function saleTypeCode(paymentType: PaymentType, bank: number): string {
  if (bank <= 0) return paymentType;
  return paymentType === 'installment' ? 'bank_installment' : paymentType === 'debt' ? 'bank_debt' : 'bank_credit';
}

const SNAP_MAX = 300;
const snap = (s: string) => s.slice(0, SNAP_MAX);
const sum = (n: number) => n.toLocaleString('uz-UZ');
const dayKey = (d?: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const custLabel = (c?: { fullName?: string; phone?: string } | null) =>
  c?.fullName || c?.phone ? [c.fullName, c.phone].filter(Boolean).join(' · ') : '';
const bankLine = (parts: { bankName: string; amount: number }[]) => parts.map((p) => `${p.bankName} ${sum(p.amount)}`).join(', ');

export async function changeSaleType(
  m: Models,
  user: SessionUser,
  saleId: string,
  input: SaleTypeChangeInput,
  opts: {
    canEditPrice: boolean;
    features: { nasiya?: boolean; variant?: boolean; creditKassa?: boolean };
    bankActive: (names: string[]) => Promise<boolean>;
    locale?: Locale;
    now?: Date;
  },
): Promise<SaleTypeChangeResult> {
  const now = opts.now ?? new Date();
  const scope = branchFilter(user);
  const sale = await m.Sale.findOne({ _id: saleId, ...scope }).lean();
  if (!sale) return { ok: false, error: 'notFound' };
  if (sale.status === 'cancelled') return { ok: false, error: 'cancelled' };

  const oldParts = saleBankParts(sale);
  const oldBank = bankPartsTotal(oldParts);
  if (saleKindOf(sale.paymentType, oldBank) === input.kind) return { ok: false, error: 'typeSame' };
  // Dona qaytarilgan sotuv — miqdor va pul tarixi murakkab; avval qaytarishsiz holatda o'zgartiriladi
  if ((sale.returns ?? []).some((r) => r.kind !== 'price')) return { ok: false, error: 'typeReturned' };

  const total = input.totalAmount ?? sale.totalAmount;
  if (total !== sale.totalAmount && !opts.canEditPrice) return { ok: false, error: 'pricePerm' };

  const isBank = input.kind === 'bank_credit';
  const rawParts = isBank ? (input.bankParts ?? []) : [];
  const r = computeTypeChange(
    { totalAmount: sale.totalAmount, paidAmount: sale.paidAmount, status: sale.status },
    { kind: input.kind, newTotal: total, bank: bankPartsTotal(rawParts), customerUnit: input.customerUnit },
  );
  if (!r.ok) return { ok: false, error: r.error };
  const calc = r.calc;

  // Shartlar — yangi sotuv qoidasi bilan (bank + mijoz qismi bo'lsa haqiqiy tur shu yerda aniqlanadi)
  const t = await resolveSaleTerms({
    paymentType: input.kind,
    total,
    paid: calc.newPaid,
    lineCount: 1,
    months: input.months,
    installmentUnit: input.installmentUnit,
    firstPayAt: input.firstPayAt,
    payDay: input.payDay ?? undefined,
    dueDate: input.dueDate ?? undefined,
    bankParts: isBank ? rawParts : undefined,
    nasiyaAmount: isBank ? calc.customerPart : undefined,
    bankTermUnit: input.customerUnit,
    debtDays: input.debtDays,
    features: opts.features,
    locale: opts.locale,
    now,
  }, opts.bankActive);
  if (!t.ok) return { ok: false, error: 'terms', terms: t.error };
  const terms = t.terms;
  const newBank = bankPartsTotal(terms.bankParts);

  const changes: ISaleEditChange[] = [];
  const set: Record<string, unknown> = {
    paymentType: terms.paymentType,
    totalAmount: calc.newTotal,
    paidAmount: calc.newPaid,
    remainingAmount: calc.newRemaining,
    status: calc.newStatus,
  };
  const unset: Record<string, ''> = {};

  changes.push({ field: 'paymentType', from: saleTypeCode(sale.paymentType, oldBank), to: saleTypeCode(terms.paymentType, newBank) });
  if (total !== sale.totalAmount) changes.push({ field: 'totalAmount', from: String(sale.totalAmount), to: String(total) });

  // Bank ulushlari
  if (terms.bankParts?.length) {
    set.bankParts = terms.bankParts;
    set.bankName = bankPartsLabel(terms.bankParts);
  } else {
    unset.bankParts = '';
    unset.bankName = '';
  }
  const bankFrom = bankLine(oldParts);
  const bankTo = bankLine(terms.bankParts ?? []);
  if (bankFrom !== bankTo) changes.push({ field: 'bank', from: snap(bankFrom), to: snap(bankTo) });

  // Nasiya jadvali — bugundan, boshlang'ich = shu paytgacha to'langan; eski oylik summalar yaroqsiz
  unset.installmentAmounts = '';
  if (terms.paymentType === 'installment') {
    set.installmentMonths = terms.months;
    set.downPayment = calc.newPaid;
    set.installmentStartAt = terms.installmentStartAt ?? now;
    if (terms.unit !== 'month') set.installmentUnit = terms.unit;
    else unset.installmentUnit = '';
    if (terms.unit !== normInstallmentUnit(sale.installmentUnit)) changes.push({ field: 'installmentUnit', from: normInstallmentUnit(sale.installmentUnit), to: terms.unit });
    if (terms.payDay) set.payDay = terms.payDay;
    else unset.payDay = '';
    changes.push({ field: 'installmentMonths', from: String(sale.installmentMonths ?? ''), to: String(terms.months ?? '') });
    if ((terms.payDay ?? null) !== (sale.payDay ?? null)) {
      changes.push({ field: 'payDay', from: sale.payDay ? String(sale.payDay) : '', to: terms.payDay ? String(terms.payDay) : '' });
    }
  } else {
    unset.installmentMonths = '';
    unset.installmentUnit = '';
    unset.payDay = '';
    unset.downPayment = '';
    unset.installmentStartAt = '';
  }

  // Muddat — faqat qoldiq bo'lsa
  const due = calc.newRemaining > 0 ? terms.dueDate : undefined;
  if (due) set.dueDate = due;
  else unset.dueDate = '';
  if (dayKey(due) !== dayKey(sale.dueDate)) changes.push({ field: 'dueDate', from: dayKey(sale.dueDate), to: dayKey(due) });

  // Mijoz: naqddan boshqa turda (va qoldiq bo'lsa) — majburiy
  const customerRequired = terms.paymentType !== 'cash' || calc.newRemaining > 0;
  const hadCustomer = !!(sale.customerId || custLabel(sale.customerSnapshot));
  let customerSet: { customerId: Types.ObjectId; customerSnapshot: { fullName: string; phone: string } } | null = null;
  let customerCleared = false;
  if (input.customer === null) {
    if (customerRequired) return { ok: false, error: 'customerRequired' };
    if (hadCustomer) {
      customerCleared = true;
      changes.push({ field: 'customer', from: snap(custLabel(sale.customerSnapshot)), to: '' });
    }
  } else if (input.customer) {
    const res = await resolveSaleCustomer(m, { customerId: input.customer.id, name: input.customer.name, phone: input.customer.phone });
    if (!res.ok) return { ok: false, error: res.error };
    const c = res.customer;
    const digitsOf = (v?: string) => (v ?? '').replace(/\D/g, '').slice(-9);
    const same = (sale.customerSnapshot?.fullName ?? '').trim() === c.fullName.trim()
      && digitsOf(sale.customerSnapshot?.phone) === digitsOf(c.phone)
      && (!sale.customerId || String(sale.customerId) === String(c._id));
    if (!same) {
      customerSet = { customerId: c._id, customerSnapshot: { fullName: c.fullName, phone: c.phone } };
      changes.push({ field: 'customer', from: snap(custLabel(sale.customerSnapshot)), to: snap(custLabel(c)) });
    }
  } else if (customerRequired && !hadCustomer) {
    return { ok: false, error: 'customerRequired' };
  }
  if ((customerSet || customerCleared) && ((sale.loyaltyAccrued ?? 0) !== 0 || (sale.bonusRedeemed ?? 0) > 0)) return { ok: false, error: 'loyaltyCustomer' };
  if (customerSet) Object.assign(set, customerSet);
  if (customerCleared) { unset.customerId = ''; unset.customerSnapshot = ''; }

  // Izoh
  if (input.notes !== undefined) {
    const next = input.notes.trim().slice(0, SALE_NOTES_MAX);
    const prev = sale.notes ?? '';
    if (next !== prev) {
      if (next) set.notes = next;
      else unset.notes = '';
      changes.push({ field: 'notes', from: snap(prev), to: snap(next) });
    }
  }

  for (const k of Object.keys(set)) delete unset[k];

  const typeLine = `${saleTypeCode(sale.paymentType, oldBank)} → ${saleTypeCode(terms.paymentType, newBank)}`;
  const push: Record<string, unknown> = { edits: { at: now, by: user.username, changes } };
  const method: PayMethod = input.method ?? 'cash';
  if (calc.collectNow > 0) {
    // Qolgan summani mijoz hozir to'ladi — kassaga bugun, tanlangan usul bilan
    push.payments = {
      amount: calc.collectNow,
      paidAt: now,
      note: "Turi o'zgardi — qoldiq to'landi",
      recordedBy: user.username,
      method,
      balanceAfter: 0,
    };
  }
  if (calc.refundAmount > 0) {
    // Summa to'langandan kam — ortig'i mijozga naqd (kassa/foyda buni qaytarish kabi hisoblaydi)
    const cut = Math.max(calc.refundAmount, sale.totalAmount - total);
    const ret: ISaleReturn = {
      kind: 'price',
      qty: 0,
      amount: cut,
      debtReduced: cut - calc.refundAmount,
      refundAmount: calc.refundAmount,
      reason: `Turi o'zgardi (${typeLine}): ${sum(sale.totalAmount)} → ${sum(total)} so'm`.slice(0, 300),
      returnedAt: now,
      by: user.username,
    };
    push.returns = ret;
  }

  // Optimistik qulf: o'qilgandan beri to'lov/qaytarish/tahrir bo'lmagan bo'lsagina yoziladi
  const updated = await m.Sale.findOneAndUpdate(
    {
      _id: sale._id,
      ...scope,
      status: { $ne: 'cancelled' },
      paymentType: sale.paymentType,
      totalAmount: sale.totalAmount,
      paidAmount: sale.paidAmount,
      remainingAmount: sale.remainingAmount,
    },
    { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}), $push: push },
    { new: true, projection: { _id: 1 } },
  ).lean();
  if (!updated) return { ok: false, error: 'conflict' };

  // Bitta xarid — bitta mijoz
  let siblings = 0;
  if ((customerSet || customerCleared) && sale.checkoutId) {
    const custChange = changes.filter((c) => c.field === 'customer');
    const u = await m.Sale.updateMany(
      { checkoutId: sale.checkoutId, _id: { $ne: sale._id }, ...scope },
      {
        ...(customerSet ? { $set: customerSet } : { $unset: { customerId: '', customerSnapshot: '' } }),
        $push: { edits: { at: now, by: user.username, changes: custChange } },
      },
    );
    siblings = u.modifiedCount ?? 0;
  }

  const extra = calc.collectNow > 0 ? ` · mijoz to'ladi ${sum(calc.collectNow)} so'm (${method})`
    : calc.refundAmount > 0 ? ` · mijozga qaytarildi ${sum(calc.refundAmount)} so'm` : '';
  await recordAudit(user, {
    action: 'sale.edit',
    entity: 'sale',
    entityId: String(sale._id),
    summary: `Sotuv turi o'zgardi: ${sale.saleNo} · ${typeLine}${total !== sale.totalAmount ? ` · narx ${sum(sale.totalAmount)} → ${sum(total)}` : ''}`
      + `${bankFrom !== bankTo ? ` · bank: ${bankFrom || '—'} → ${bankTo || '—'}` : ''} · qoldiq ${sum(calc.newRemaining)} so'm${extra}`,
    meta: {
      changes,
      typeFrom: saleTypeCode(sale.paymentType, oldBank),
      typeTo: saleTypeCode(terms.paymentType, newBank),
      remaining: calc.newRemaining,
      collectNow: calc.collectNow,
      refundAmount: calc.refundAmount,
      ...(calc.collectNow ? { method } : {}),
      ...(siblings ? { siblings } : {}),
    },
  });

  await loyaltyResync(user, sale);
  return { ok: true, saleNo: sale.saleNo, changes, calc, siblings };
}

/** Sodiqlik: sotuv puli o'zgargach bonus to'langan pulga moslanadi (dasturdagi sotuv bo'lsa) */
async function loyaltyResync(user: SessionUser, sale: { _id: unknown; loyaltyRate?: number; customerId?: unknown }): Promise<void> {
  if (sale.loyaltyRate == null || !sale.customerId || !user.dbName) return;
  try { await syncSaleLoyalty(await tenantModels(user.dbName), String(sale._id), user.username); } catch (err) { logError('loyalty edit sync failed', err, { saleId: String(sale._id) }); }
}

