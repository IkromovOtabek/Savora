import type { Types } from 'mongoose';
import type { getTenantModels } from './tenantDb';
import { getTenantModels as tenantModels } from './tenantDb';
import { syncSaleLoyalty } from './loyalty/ops';
import { logError } from './logger';
import type { SessionUser } from './session';
import type { ISaleEditChange, ISaleReturn } from './models/tenant/Sale';
import { branchFilter } from './branchScope';
import { recordAudit } from './audit';
import {
  FIRST_PAY_MAX_MONTHS, INSTALLMENT_MAX, UNIT_WORD, addInstallmentUnits, computeInstallmentPlan, normInstallmentUnit, type InstallmentUnit,
} from './installment';
import { addMonthsClamped } from './dates';
import { localDateKey } from './gs1';
import { relabelInstallmentPayments } from './sales/editPayment';
import { resolveSaleCustomer, type SaleCustomerError } from './saleCustomer';
import { computeProductSwap, respreadInstallmentAmounts, type PriceEditError, type SwapCalc, type SwapError, type SwapSettle } from './saleEdit';
import { parseFirstPayDay } from './sales/terms';
import type { IProduct } from './models/tenant/Product';
import type { PayMethod } from './payMethods';
import { bankPartsTotal, saleBankParts } from './bankCredit';
import { checkSaleQty } from './productQuantity';
import { priceTimesQty, qtyLabel } from './qty';
import { reserveStock, releaseStock } from './stock';
import { markingModeOf } from './marking';
import { getShopSettings } from './shopSettings';

/**
 * Sotuvni tahrirlash — web (editSaleAction) va mobil (PATCH /api/mobile/sales/[id]) uchun umumiy.
 * Huquq chaqiruvchida: «sale.edit»; narx uchun qo'shimcha «sale.editPrice» (`canEditPrice`).
 *
 * Maydonlar (undefined — o'zgarmaydi):
 *  - customer: mijoz (ro'yxatdan tanlangan id yoki ism + telefon); null — olib tashlash (faqat qoldiqsiz naqd sotuvda).
 *    Bitta xariddagi (checkoutId) barcha tovarlarga qo'llanadi — xarid bir mijozniki bo'lib qoladi.
 *  - notes: izoh ('' — o'chirish)
 *  - dueDate: qarz muddati (null — olib tashlash) — faqat qarz / qoldiqli naqd sotuvda (nasiyada jadval bo'yicha)
 *  - totalAmount: narx — pul qoidasi lib/saleEdit (oshsa — qoldiqqa, kamaysa — avval qarzdan, ortig'i naqd qaytariladi)
 *  - product: tovarni almashtirish (shu miqdorda) — eski tovar omborga qaytadi, yangisi ayiriladi. Summa — yangi tovar
 *    narxi × miqdor (yoki `totalAmount`, «sale.editPrice» bilan). Farq: `settle` 'now' — mijoz hozir to'laydi
 *    (`method` bilan to'lov yoziladi), 'debt' — qoldiqqa; arzonlashsa — avval qarzdan, ortig'i naqd qaytariladi.
 *    Bank ulushi o'zgarmaydi (lib/saleEdit computeProductSwap).
 */
type AllModels = Awaited<ReturnType<typeof getTenantModels>>;
type Models = Pick<AllModels, 'Sale' | 'Customer'> & Partial<Pick<AllModels, 'Product' | 'ShopSettings'>>;
type ProductDoc = IProduct & { _id: Types.ObjectId };

export interface SaleEditInput {
  customer?: { id?: string; name: string; phone: string } | null;
  notes?: string;
  dueDate?: Date | null;
  totalAmount?: number;
  product?: { id: string; settle?: SwapSettle; method?: PayMethod };
  /** Summa oshganda farq: 'now' — hozir to'lanadi (`method` bilan), 'debt' — qoldiqqa (standart) */
  settle?: SwapSettle;
  method?: PayMethod;
  /** Nasiya muddati: oylar soni (to'langan oylar saqlanadi, jadval teng bo'linadi) */
  installmentMonths?: number;
  /** Nasiya tartibi: kunlik / haftalik / oylik */
  installmentUnit?: InstallmentUnit;
  /** Birinchi to'lov sanasi (YYYY-MM-DD) — butun jadval shu kundan suriladi (oylikda to'lov kuni ham shu kun) */
  firstPayAt?: string;
  /** Nasiya to'lov kuni (1–31); null — sotuv sanasi bo'yicha (faqat oylikda) */
  payDay?: number | null;
}

export type SaleEditError =
  | 'notFound' | 'noChanges' | 'conflict' | 'pricePerm' | 'customerRequired' | 'dueNotAllowed' | 'badDate'
  | Exclude<PriceEditError, 'same'> | SwapError | SaleCustomerError
  | 'swapSame' | 'swapNotInStock' | 'swapQty' | 'swapMarked' | 'swapNoPrice' | 'termsNotAllowed' | 'badMonths' | 'badPayDay' | 'badFirstPay'
  /** Bonus hisoblangan yoki bonus bilan to'langan sotuvda mijozni almashtirib bo'lmaydi (bonus boshqa mijozniki bo'lib qoladi) */
  | 'loyaltyCustomer';

export type SaleEditResult =
  | { ok: true; saleNo: string; changes: ISaleEditChange[]; price: SwapCalc | null; swap: SwapCalc | null; siblings: number }
  | { ok: false; error: SaleEditError };

export const SALE_NOTES_MAX = 500;
const SNAP_MAX = 300;

const dayKey = (d?: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const custLabel = (c?: { fullName?: string; phone?: string } | null) =>
  c?.fullName || c?.phone ? [c.fullName, c.phone].filter(Boolean).join(' · ') : '';
const snap = (s: string) => s.slice(0, SNAP_MAX);
const sum = (n: number) => n.toLocaleString('uz-UZ');

export async function editSale(
  m: Models,
  user: SessionUser,
  saleId: string,
  input: SaleEditInput,
  opts: { canEditPrice: boolean },
): Promise<SaleEditResult> {
  const scope = branchFilter(user);
  const sale = await m.Sale.findOne({ _id: saleId, ...scope }).lean();
  if (!sale) return { ok: false, error: 'notFound' };
  if (sale.status === 'cancelled') return { ok: false, error: 'cancelled' };

  const changes: ISaleEditChange[] = [];
  const set: Record<string, unknown> = {};
  const unset: Record<string, ''> = {};
  let price: SwapCalc | null = null;
  let swap: { calc: SwapCalc; product: ProductDoc; qty: number } | null = null;
  const method: PayMethod = input.method ?? input.product?.method ?? 'cash';
  const settle: SwapSettle = input.settle ?? input.product?.settle ?? 'debt';
  const oldQty = sale.productSnapshot?.saleQuantity ?? 1;
  const plan = sale.paymentType === 'installment' ? computeInstallmentPlan(sale) : null;
  // Boshlang'ich to'lov: oylar soni yozilmagan eski nasiyada ham (to'lov izohidan) — reja shunda ham hisoblanadi
  const down = sale.paymentType === 'installment'
    ? plan?.down ?? computeInstallmentPlan({ ...sale, installmentMonths: 1 })?.down ?? 0
    : 0;
  const bank = bankPartsTotal(saleBankParts(sale));

  // 0) Tovarni almashtirish — summa yangi tovar narxidan (yoki qo'lda, «sale.editPrice» bilan)
  let newProduct: { product: ProductDoc; qty: number } | null = null;
  let targetTotal: number | undefined;
  if (input.product) {
    if (!m.Product || !m.ShopSettings) return { ok: false, error: 'swapNotInStock' };
    // Markirovka kodlari eski tovarniki — almashtirilsa chek/kodlar noto'g'ri bo'ladi
    if (sale.markingKeys?.length) return { ok: false, error: 'swapMarked' };
    if (String(sale.productId) === input.product.id) return { ok: false, error: 'swapSame' };
    const product = await m.Product.findOne({ _id: input.product.id, ...scope }).lean<ProductDoc>();
    // Ombor va kassa filial bo'yicha — yangi tovar sotuv filialidan bo'lishi kerak
    if (!product || product.status !== 'in_stock' || String(product.branchId) !== String(sale.branchId)) {
      return { ok: false, error: 'swapNotInStock' };
    }
    const marked = (product.kind ?? 'goods') === 'goods' && !!product.marked;
    if (marked && markingModeOf((await getShopSettings(m.ShopSettings)).stock?.markingMode) === 'require') {
      return { ok: false, error: 'swapMarked' };
    }
    const q = checkSaleQty(product, oldQty);
    if (!q.ok) return { ok: false, error: 'swapQty' };
    targetTotal = priceTimesQty(product.salePrice, q.qty);
    if (input.totalAmount !== undefined && input.totalAmount !== targetTotal) {
      if (!opts.canEditPrice) return { ok: false, error: 'pricePerm' };
      targetTotal = input.totalAmount;
    }
    if (!(targetTotal >= 1)) return { ok: false, error: 'swapNoPrice' };
    newProduct = { product, qty: q.qty };
  } else if (input.totalAmount !== undefined && input.totalAmount !== sale.totalAmount) {
    if (!opts.canEditPrice) return { ok: false, error: 'pricePerm' };
    targetTotal = input.totalAmount;
  }

  // 1) Summa — barcha to'lov turlarida bitta qoida (lib/saleEdit computeProductSwap): to'langan pul va bank ulushi
  // hisobga olinadi; oshsa — hozir to'lanadi yoki qarzga, kamaysa — avval qarzdan, ortig'i naqd qaytariladi
  if (targetTotal !== undefined) {
    const r = computeProductSwap({
      totalAmount: sale.totalAmount,
      paidAmount: sale.paidAmount,
      remainingAmount: sale.remainingAmount,
      paymentType: sale.paymentType,
      status: sale.status,
      bank,
      downPayment: down,
    }, targetTotal, settle);
    if (!r.ok) return { ok: false, error: r.error };
    const c = r.calc;
    if (c.delta !== 0) {
      price = c;
      set.totalAmount = c.newTotal;
      set.paidAmount = c.newPaid;
      set.remainingAmount = c.newRemaining;
      set.status = c.newStatus;
      if (c.newDown !== undefined) set.downPayment = c.newDown;
      if (plan && c.newDown === undefined) {
        // Moliyalangan summa o'zgardi: to'langan oylar qoladi, farq to'lanmagan oylarga (bo'lolmasa — teng bo'linadi)
        const amounts = respreadInstallmentAmounts(plan.schedule, c.newTotal - bank - plan.down);
        if (amounts) set.installmentAmounts = amounts;
        else unset.installmentAmounts = '';
      }
    }
    if (newProduct) {
      const { product, qty } = newProduct;
      swap = { calc: c, product, qty };
      set.productId = product._id;
      set.productSnapshot = {
        name: product.name, imei: product.imei, brand: product.brand, deviceModel: product.deviceModel,
        purchasePrice: product.purchasePrice, saleQuantity: qty, unit: product.unit,
        ...(product.ikpu ? { ikpu: product.ikpu } : {}),
      };
      // Chegirma (aksiya, daraja ham) va asl narx eski tovarniki edi
      if (sale.discount) unset.discount = '';
      if (sale.listTotal) unset.listTotal = '';
      if (sale.promoDiscount) { unset.promoDiscount = ''; unset.promos = ''; }
      if (sale.tierDiscount) { unset.tierDiscount = ''; unset.tierPercent = ''; }
      changes.push({ field: 'product', from: snap(sale.productSnapshot?.name ?? ''), to: snap(product.name) });
    }
    if (c.delta !== 0) changes.push({ field: 'totalAmount', from: String(sale.totalAmount), to: String(c.newTotal) });
  }
  const remainingAfter = price ? price.newRemaining : sale.remainingAmount;

  // 2) Mijoz
  let customerSet: { customerId: Types.ObjectId; customerSnapshot: { fullName: string; phone: string } } | null = null;
  let customerCleared = false;
  if (input.customer !== undefined) {
    const before = custLabel(sale.customerSnapshot);
    if (input.customer === null) {
      if (sale.customerId || before) {
        // Qarz/nasiya yoki qoldiq bor — mijozsiz qolmaydi
        if (sale.paymentType !== 'cash' || remainingAfter > 0) return { ok: false, error: 'customerRequired' };
        customerCleared = true;
        changes.push({ field: 'customer', from: snap(before), to: '' });
      }
    } else {
      const res = await resolveSaleCustomer(m, input.customer);
      if (!res.ok) return { ok: false, error: res.error };
      const c = res.customer;
      // Ism va telefon (raqamlari) bir xil — o'zgarish emas: telefon formati farqi ham, eski (mijozga
      // bog'lanmagan) sotuv ham shunday qoladi
      const digitsOf = (v?: string) => (v ?? '').replace(/\D/g, '').slice(-9);
      const same = (sale.customerSnapshot?.fullName ?? '').trim() === c.fullName.trim()
        && digitsOf(sale.customerSnapshot?.phone) === digitsOf(c.phone)
        && (!sale.customerId || String(sale.customerId) === String(c._id));
      if (!same) {
        customerSet = { customerId: c._id, customerSnapshot: { fullName: c.fullName, phone: c.phone } };
        changes.push({ field: 'customer', from: snap(before), to: snap(custLabel(c)) });
      }
    }
  }
  if ((customerSet || customerCleared) && ((sale.loyaltyAccrued ?? 0) !== 0 || (sale.bonusRedeemed ?? 0) > 0)) return { ok: false, error: 'loyaltyCustomer' };
  if (customerSet) Object.assign(set, customerSet);
  if (customerCleared) { unset.customerId = ''; unset.customerSnapshot = ''; }

  // 3) Izoh
  if (input.notes !== undefined) {
    const next = input.notes.trim().slice(0, SALE_NOTES_MAX);
    const prev = sale.notes ?? '';
    if (next !== prev) {
      if (next) set.notes = next;
      else unset.notes = '';
      changes.push({ field: 'notes', from: snap(prev), to: snap(next) });
    }
  }

  // 4) Qarz muddati
  if (input.dueDate !== undefined) {
    const next = input.dueDate;
    if (next && (Number.isNaN(next.getTime()) || next.getUTCFullYear() < 2000 || next.getUTCFullYear() > 2100)) {
      return { ok: false, error: 'badDate' };
    }
    if (dayKey(next) !== dayKey(sale.dueDate)) {
      // Nasiyada muddat — oylik jadvaldan; bank kreditida — bank bilan; to'langan sotuvda muddat yo'q (olib tashlash mumkin)
      const allowed = (sale.paymentType === 'debt' || sale.paymentType === 'cash') && (remainingAfter > 0 || !next);
      if (!allowed) return { ok: false, error: 'dueNotAllowed' };
      if (next) set.dueDate = next;
      else unset.dueDate = '';
      changes.push({ field: 'dueDate', from: dayKey(sale.dueDate), to: dayKey(next) });
    }
  }

  // 5) Nasiya muddati: tartib, to'lovlar soni, birinchi to'lov sanasi va to'lov kuni (to'lovlar jadvalga qaytadan taqsimlanadi)
  const oldUnit = normInstallmentUnit(sale.installmentUnit);
  const unit = input.installmentUnit ?? oldUnit;
  const unitChanged = unit !== oldUnit;
  const parts = input.installmentMonths ?? sale.installmentMonths ?? 0;
  const partsChanged = parts !== (sale.installmentMonths ?? 0);
  if ((unitChanged || partsChanged) && sale.paymentType !== 'installment') return { ok: false, error: 'termsNotAllowed' };
  if ((unitChanged || partsChanged) && (!Number.isInteger(parts) || parts < 1 || parts > INSTALLMENT_MAX[unit])) return { ok: false, error: 'badMonths' };
  if (unitChanged) {
    if (unit === 'month') unset.installmentUnit = '';
    else set.installmentUnit = unit;
    changes.push({ field: 'installmentUnit', from: oldUnit, to: unit });
  }
  if (partsChanged) {
    set.installmentMonths = parts;
    // To'lovlar soni o'zgarsa — eski summalar yaroqsiz (narx bilan qayta taqsimlangan bo'lsa ham)
    delete set.installmentAmounts;
    unset.installmentAmounts = '';
    changes.push({ field: 'installmentMonths', from: String(sale.installmentMonths ?? ''), to: String(parts) });
  }
  let payDay = input.payDay;
  if (unit !== 'month') payDay = sale.payDay ? null : undefined;
  if (input.firstPayAt) {
    if (sale.paymentType !== 'installment') return { ok: false, error: 'termsNotAllowed' };
    const first = parseFirstPayDay(input.firstPayAt);
    const oldFirst = plan ? localDateKey(plan.schedule[0].dueDate) : '';
    if (!first || first === 'bad') return { ok: false, error: 'badFirstPay' };
    if (input.firstPayAt !== oldFirst || unitChanged) {
      // Sotuv kunidan oldin yoki (bugundan) 3 oydan uzoq bo'lmasin; o'zgarmagan sana tekshirilmaydi
      const bad = (sale.createdAt && input.firstPayAt < localDateKey(new Date(sale.createdAt))) || first > addMonthsClamped(new Date(), FIRST_PAY_MAX_MONTHS);
      if (input.firstPayAt !== oldFirst && bad) return { ok: false, error: 'badFirstPay' };
      set.installmentStartAt = addInstallmentUnits(first, -1, unit);
      if (unit === 'month') payDay = first.getDate();
      if (input.firstPayAt !== oldFirst) changes.push({ field: 'firstPay', from: oldFirst, to: input.firstPayAt });
    }
  }
  if (payDay !== undefined && (payDay ?? null) !== (sale.payDay ?? null)) {
    if (sale.paymentType !== 'installment') return { ok: false, error: 'termsNotAllowed' };
    if (payDay !== null && (!Number.isInteger(payDay) || payDay < 1 || payDay > 31)) return { ok: false, error: 'badPayDay' };
    if (payDay === null) unset.payDay = '';
    else set.payDay = payDay;
    // Kunlik / haftalikka o'tganda to'lov kuni shunchaki kerak emas — tarixda alohida yozilmaydi
    if (unit === 'month') changes.push({ field: 'payDay', from: sale.payDay ? String(sale.payDay) : '', to: payDay ? String(payDay) : '' });
  }
  if (sale.paymentType === 'installment' && changes.some((c) => ['installmentUnit', 'installmentMonths', 'firstPay', 'payDay'].includes(c.field))) {
    const next = {
      ...sale, ...set, installmentMonths: parts,
      installmentUnit: unit === 'month' ? undefined : unit,
      payDay: unset.payDay === '' ? undefined : ((set.payDay as number | undefined) ?? sale.payDay),
      installmentAmounts: unset.installmentAmounts === '' ? undefined : ((set.installmentAmounts as number[] | undefined) ?? sale.installmentAmounts),
    };
    // Muddat — yangi jadvalning oxirgi to'lovi
    const last = computeInstallmentPlan(next)?.schedule.at(-1);
    if (last && remainingAfter > 0) set.dueDate = last.dueDate;
    if (unitChanged || partsChanged) {
      // Eski to'lovlar endi boshqa davrlarga tushadi — izoh va cheklar yangi jadval bo'yicha
      const rows = sale.payments.map((p) => ({ ...p, ...(partsChanged ? { carry: undefined } : {}) }));
      // Bo'linish izohi («… 2–3-oylarga bo'lindi») ham carry bilan birga eskiradi — relabel asosiy qismini yozadi
      relabelInstallmentPayments({ ...next, paidAmount: sale.paidAmount }, rows, price?.newDown ?? down);
      set.payments = rows;
    }
  }

  if (changes.length === 0) return { ok: false, error: 'noChanges' };

  const now = new Date();
  const edit = { at: now, by: user.username, changes };
  const push: Record<string, unknown> = { edits: edit };
  const money = price;
  if (money && money.refundAmount > 0) {
    // Ortiqcha to'langan pul mijozga naqd — kassa/kirim-chiqim/foyda buni qaytarish kabi hisoblaydi (lib/kassa)
    const ret: ISaleReturn = {
      kind: 'price',
      qty: 0,
      amount: -money.delta,
      debtReduced: money.debtReduced,
      refundAmount: money.refundAmount,
      reason: swap
        ? `Tovar almashtirildi: ${sale.productSnapshot?.name ?? ''} → ${swap.product.name} (${sum(sale.totalAmount)} → ${sum(money.newTotal)} so'm)`.slice(0, 300)
        : `Narx o'zgartirildi: ${sum(sale.totalAmount)} → ${sum(money.newTotal)} so'm`,
      returnedAt: now,
      by: user.username,
    };
    push.returns = ret;
  }
  if (price && price.collectNow > 0) {
    // Farqni mijoz hozir to'ladi — kassaga bugun, tanlangan usul bilan
    const collected = {
      amount: price.collectNow,
      paidAt: now,
      note: swap ? 'Tovar almashtirildi — farq' : "Narx o'zgartirildi — farq",
      recordedBy: user.username,
      method,
      balanceAfter: price.newRemaining,
    };
    // Izohlar qayta yozilgan bo'lsa massiv to'liq yoziladi ($set va $push bir maydonga birga bo'lmaydi)
    if (Array.isArray(set.payments)) (set.payments as unknown[]).push(collected);
    else push.payments = collected;
  }

  // Yangi tovar ombordan (atomik); sotuv yozilmasa — qaytariladi
  if (swap) {
    const reserved = await reserveStock(m.Product!, swap.product._id, swap.qty, {
      scope,
      history: { action: 'sold', detail: `Sotuv ${sale.saleNo}: ${qtyLabel(swap.qty, swap.product.unit)} (${sale.productSnapshot?.name ?? ''} o'rniga)`.slice(0, 300), by: user.username, at: now },
    });
    if (!reserved) return { ok: false, error: 'swapNotInStock' };
  }

  // Optimistik qulf: o'qilgandan beri to'lov/qaytarish bo'lmagan bo'lsagina yoziladi
  const updated = await m.Sale.findOneAndUpdate(
    {
      _id: sale._id,
      ...scope,
      status: { $ne: 'cancelled' },
      totalAmount: sale.totalAmount,
      paidAmount: sale.paidAmount,
      remainingAmount: sale.remainingAmount,
      productId: sale.productId,
      ...(set.payments ? { payments: { $size: sale.payments.length } } : {}),
    },
    {
      ...(Object.keys(set).length ? { $set: set } : {}),
      ...(Object.keys(unset).length ? { $unset: unset } : {}),
      $push: push,
    },
    { new: true, projection: { _id: 1 } },
  ).lean();
  if (!updated) {
    if (swap) await releaseStock(m.Product!, swap.product._id, swap.qty, { action: 'returned', detail: `Sotuv ${sale.saleNo}: almashtirish yakunlanmadi`, by: user.username, at: new Date() });
    return { ok: false, error: 'conflict' };
  }
  // Eski tovar omborga
  if (swap && sale.productId) {
    await releaseStock(m.Product!, sale.productId, oldQty, {
      action: 'returned',
      detail: `Sotuv ${sale.saleNo}: tovar almashtirildi → ${swap.product.name}`.slice(0, 300),
      by: user.username,
      at: new Date(),
    });
  }

  // Bitta xarid — bitta mijoz: qolgan tovarlarga ham (tarixda shu o'zgarish bilan)
  let siblings = 0;
  if ((customerSet || customerCleared) && sale.checkoutId) {
    const custChange = changes.filter((c) => c.field === 'customer');
    const r = await m.Sale.updateMany(
      { checkoutId: sale.checkoutId, _id: { $ne: sale._id }, ...scope },
      {
        ...(customerSet ? { $set: customerSet } : { $unset: { customerId: '', customerSnapshot: '' } }),
        $push: { edits: { at: now, by: user.username, changes: custChange } },
      },
    );
    siblings = r.modifiedCount ?? 0;
  }

  const lines = changes.map((c) => {
    if (c.field === 'product') return `tovar: ${c.from || '—'} → ${c.to || '—'}`;
    if (c.field === 'totalAmount') {
      const extra = money && money.refundAmount > 0 ? ` (mijozga qaytarildi ${sum(money.refundAmount)} so'm)`
        : money && money.collectNow > 0 ? ` (mijoz to'ladi ${sum(money.collectNow)} so'm, ${method})`
        : money && money.addedToDebt > 0 ? ` (qarzga ${sum(money.addedToDebt)} so'm)` : '';
      return `narx ${sum(Number(c.from))} → ${sum(Number(c.to))} so'm${extra}`;
    }
    if (c.field === 'customer') return `mijoz: ${c.from || '—'} → ${c.to || '—'}${siblings ? ` (xariddagi yana ${siblings} ta tovar)` : ''}`;
    if (c.field === 'dueDate') return `muddat: ${c.from || '—'} → ${c.to || '—'}`;
    if (c.field === 'installmentMonths') return `nasiya: ${c.from || '—'} → ${c.to} ${UNIT_WORD[unit]}`;
    if (c.field === 'installmentUnit') return `tartib: ${UNIT_WORD[normInstallmentUnit(c.from)]} → ${UNIT_WORD[unit]}`;
    if (c.field === 'firstPay') return `birinchi to'lov: ${c.from || '—'} → ${c.to}`;
    if (c.field === 'payDay') return `to'lov kuni: ${c.from || '—'} → ${c.to || '—'}`;
    return 'izoh';
  });
  await recordAudit(user, {
    action: 'sale.edit',
    entity: 'sale',
    entityId: String(sale._id),
    summary: `Sotuv tahrirlandi: ${sale.saleNo} · ${lines.join(' · ')}`,
    meta: {
      changes,
      ...(money ? { delta: money.delta, refundAmount: money.refundAmount, debtReduced: money.debtReduced, remaining: money.newRemaining } : {}),
      ...(money ? { collectNow: money.collectNow, addedToDebt: money.addedToDebt, ...(money.collectNow ? { method } : {}) } : {}),
      ...(swap ? { productFrom: String(sale.productId), productTo: String(swap.product._id) } : {}),
      ...(siblings ? { siblings } : {}),
    },
  });

  await loyaltyResync(user, sale);
  return { ok: true, saleNo: sale.saleNo, changes, price, swap: swap?.calc ?? null, siblings };
}

/** Sodiqlik: sotuv puli o'zgargach bonus to'langan pulga moslanadi (dasturdagi sotuv bo'lsa) */
async function loyaltyResync(user: SessionUser, sale: { _id: unknown; loyaltyRate?: number; customerId?: unknown }): Promise<void> {
  if (sale.loyaltyRate == null || !sale.customerId || !user.dbName) return;
  try { await syncSaleLoyalty(await tenantModels(user.dbName), String(sale._id), user.username); } catch (err) { logError('loyalty edit sync failed', err, { saleId: String(sale._id) }); }
}

