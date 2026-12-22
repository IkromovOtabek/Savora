'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getTenantSession } from '@/lib/tenantSession';
import { afterSales, checkSaleMarking, loadSaleLines, resolveCustomerFor, saleCoreErrorText, writeSales } from '@/lib/sales/createSales';
import { resolveSaleTerms, saleTermsErrorText } from '@/lib/sales/terms';
import { featureDisabledError } from '@/lib/featureAction';
import { checkPermission, userCan } from '@/lib/permissionGuard';
import { permissionDeniedError } from '@/lib/permissions';
import { unitPriceFor } from '@/lib/posCart';
import { parseInput, zId, zMoney, zOneOf, zOptDate, zOptInt, zOptQty, zText } from '@/lib/validation';
import { PAY_METHODS, allocateParts, settlePayment, type PayMethod } from '@/lib/payMethods';
import { newCheckoutId, receiptPath } from '@/lib/receiptLink';
import { isFractionalUnit, priceTimesQty, qtyLabel } from '@/lib/qty';
import { getI18n } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import { MARKING_MAX_PER_LINE } from '@/lib/marking';
import { getSaleRules } from '@/lib/shopSettings';
import { resolveSeller } from '@/lib/sales/seller';
import { canBackdateSale, resolveSaleDay, saleDayErrorText } from '@/lib/sales/saleDay';
import { commitRedeem, posPricingErrorText, reservePricing, serverPriceCart } from '@/lib/sales/posPricing';
import { logError } from '@/lib/logger';

/** Muvaffaqiyatli kassa sotuvi natijasi — muvaffaqiyat oynasi va chek uchun */
export interface PosDone {
  /** Kassa cheki uchun (har qator alohida Sale) */
  saleIds: string[];
  /** Chekdagi raqam: bitta qator — S-0001, ko'p qator — S-0001 – S-0003 */
  receiptNo: string;
  total: number;
  /** Chek jamini yaxlitlash farqi (ishorali, so'm) — `total` ichida */
  rounding: number;
  /** Naqd ortiqcha berilgan — mijozga qaytim */
  change: number;
  /** Qarzga qolgan summa (qarz rejimida) */
  debt: number;
  /** Mijozga ulashiladigan ochiq chek yo'li (/r/…) */
  publicPath: string;
  /** Aksiya chegirmasi jami (so'm) */
  promoTotal?: number;
  /** Bonus bilan to'langan (pul emas) */
  bonusUsed?: number;
}
type State = { error?: string; success?: string; done?: PosDone; saleIds?: string[] } | null;

const POS_MAX_LINES = 100;

export interface PosSaleInput {
  /** markingCodes — skanerlangan DataMatrix kodlari (har dona uchun bittadan, lib/marking.ts) */
  lines: { productId: string; qty: number; price?: number; markingCodes?: string[] }[];
  wholesale: boolean;
  discount: { kind: 'percent' | 'amount'; value: number };
  customerName?: string;
  customerPhone?: string;
  /** Tanlangan / karta skanerlangan mavjud mijoz (sodiqlik, guruh aksiyalari) */
  customerId?: string;
  /** Kassada kiritilgan promokod */
  promoCode?: string;
  /** Bonus bilan to'lanadigan summa (so'm) — server balans va chegarani tekshiradi */
  bonus?: number;
  note?: string;
  /** Sotuvchi logini (kassirdan boshqa xodim sotgan bo'lsa); bo'sh — kassirning o'zi */
  seller?: string;
  /** O'tgan kun bilan kiritish (YYYY-MM-DD) — faqat telefon do'kon egasi; bo'sh — hozir */
  saleDay?: string;
  /**
   * full — to'liq to'lov (aralash bo'lishi mumkin); debt — qarzga (qisman to'lov bilan, qaytarish sanasi);
   * installment — qolgani nasiyaga (oyma-oy, `months`) — faqat bitta tovarli savatchada
   */
  payment: { mode: 'full' | 'debt' | 'installment'; parts: { method: PayMethod; amount: number }[]; dueDate?: string; months?: number };
}

/**
 * Kassa (POS) savatchasini sotish: har bir qator — alohida sotuv, umumiy checkoutId bilan.
 * To'lov: naqd/UzCard/HUMO/Click/Payme (aralash ham) yoki qarzga — qismlar qatorlarga ketma-ket taqsimlanadi.
 * Narx va chegirma serverda qayta hisoblanadi (client faqat tanlov yuboradi).
 * Chegirma katalog narxini O'ZGARTIRMAYDI — faqat sotuv summasi kamayadi.
 * Do'kon sotuv qoidalari (lib/sales/saleRules): chek jami yaxlitlanadi (farq qatorlarga `roundingAdjustment`),
 * narxni o'zgartirish o'chiq bo'lishi mumkin; tannarx taqiqi va minus qoldiq — yadroda (writeSales).
 */
export async function posSaleAction(input: PosSaleInput): Promise<State> {
  const models = await getTenantSession();
  const { user, org, Product, Sale, Customer, User, features, ShopSettings } = models;
  const { d, locale } = await getI18n();
  const m = d.sales.actions;
  const k = d.sales.pos;
  if (!features.sales) return featureDisabledError('sales');
  { const denied = await checkPermission(user, 'sale.create'); if (denied) return denied; }

  const parsed = parseInput(z.object({
    lines: z.array(z.object({
      productId: zId(m.badProductId),
      qty: zOptQty(m.badQty),
      price: zMoney(m.priceWhole, { optional: true }),
      markingCodes: z.array(z.string().min(8).max(200)).max(MARKING_MAX_PER_LINE).optional(),
    })).min(1, m.noProductsSelected).max(POS_MAX_LINES, m.noProductsSelected),
    wholesale: z.boolean(),
    discount: z.object({
      kind: zOneOf(['percent', 'amount'] as const, k.discountBad),
      value: zMoney(k.discountBad, { optional: true }),
    }),
    customerName: zText(100),
    customerPhone: zText(30),
    customerId: z.string().regex(/^[a-f0-9]{24}$/i, k.badPayment).optional(),
    promoCode: zText(40),
    bonus: zMoney(k.badPayment, { optional: true }),
    note: zText(300),
    seller: zText(60),
    saleDay: zText(10),
    payment: z.object({
      mode: zOneOf(['full', 'debt', 'installment'] as const, k.badPayment),
      parts: z.array(z.object({
        method: zOneOf(PAY_METHODS, k.badPayment),
        amount: zMoney(k.badPayment),
      })).max(PAY_METHODS.length * 2, k.badPayment),
      dueDate: zOptDate(k.badPayment),
      months: zOptInt(m.monthsRequired, 1, 60),
    }),
  }), input, m.noProductsSelected);
  if (!parsed.ok) return { error: parsed.error };
  const { lines, wholesale, discount, customerName, note, payment } = parsed.data;
  // Telefon faqat raqamlar — formatlangan kirishlar bir mijozga tushadi (mobil API bilan bir xil)
  const customerPhone = parsed.data.customerPhone.replace(/\D/g, '');
  if (parsed.data.customerPhone && (customerPhone.length < 9 || customerPhone.length > 15)) return { error: k.badPhone };
  // Nasiya ham qarz kabi: mijoz majburiy, qoldiq Qarzdorlik/Nasiya bo'limiga tushadi
  const isInstall = payment.mode === 'installment';
  const isDebt = payment.mode !== 'full';
  const customerId = parsed.data.customerId;
  if (isDebt && !customerId && (!customerName || !customerPhone)) return { error: k.debtNeedsCustomer };

  const day = resolveSaleDay(parsed.data.saleDay, canBackdateSale(user, org));
  if (!day.ok) return { error: saleDayErrorText(day.error, d) };

  const rules = await getSaleRules(ShopSettings);
  // Sotuvchi: kassirdan boshqa faol xodim (filial kassiri — o'z filiali xodimlari va egasi)
  const seller = await resolveSeller(User, user, parsed.data.seller);
  if (seller === null) return { error: saleCoreErrorText({ code: 'badSeller' }, d) };

  // Tovarlar (filial doirasi, omborda, miqdor) — lib/sales/createSales (barcha sotuv yo'llari bilan bir yadro)
  const loaded = await loadSaleLines({ Product }, user, lines.map((l) => ({ productId: l.productId, qty: l.qty })), rules);
  if (!loaded.ok) return { error: saleCoreErrorText(loaded.error, d) };
  // Birlik narxi: ulgurji / chakana; arzonroq — «Chegirma» huquqi (asl narx listTotal sotuvda saqlanadi, chekda
  // «asl narx → berilgan, −X%»); qimmatroq — do'kon qoidasi yoqiq va «Narxni o'zgartirish» huquqi bilan.
  const canEditPrice = await userCan(user, 'sale.editPrice');
  const canDiscount = canEditPrice || (await userCan(user, 'sale.discount'));
  const prepared = [];
  for (const [i, pl] of loaded.lines.entries()) {
    const base = unitPriceFor(pl.product, wholesale);
    let unit = base;
    const price = lines[i].price;
    if (price > 0 && price !== unit) {
      if (base > 0 && price > base && !rules.allowPriceChange) return { error: saleCoreErrorText({ code: 'priceChangeOff', name: pl.product.name }, d) };
      if (base > 0 && price > base && !canEditPrice) return permissionDeniedError('sale.editPrice');
      if (base > 0 && price < base && !canDiscount) return permissionDeniedError('sale.discount');
      unit = price;
    }
    if (!unit || unit <= 0) return { error: tr(m.enterPriceFor, { name: pl.product.name }) };
    prepared.push({ ...pl, unit, listTotal: base > 0 ? priceTimesQty(base, pl.qty) : 0 });
  }

  // Markirovka: kodlar formati, tovarga mosligi, avval sotilmaganligi; «majburiy» rejimda kodsiz sotilmaydi
  const marking = await checkSaleMarking({ Sale, ShopSettings }, prepared, lines.map((l) => l.markingCodes ?? []));
  if (!marking.ok) return { error: saleCoreErrorText(marking.error, d) };

  // Narx: aksiyalar, mijoz darajasi, qo'lda chegirma, bonus va yaxlitlash — lib/sales/pricing (server qayta hisoblaydi;
  // chegirma katalog narxini O'ZGARTIRMAYDI). Aksiya/daraja/bonus yo'q bo'lsa — avvalgi hisob aynan
  const priced = await serverPriceCart(models, {
    lines: prepared.map((p) => ({ product: p.product, unit: p.unit, qty: p.qty })),
    customerId, customerPhone: customerPhone || undefined,
    promoCode: parsed.data.promoCode || undefined, bonus: parsed.data.bonus || 0,
    manualDiscount: discount, rules, by: user.username,
  });
  if (!priced.ok) return { error: posPricingErrorText(priced.error, d) };
  const pricing = priced.data.pricing;
  if (pricing.manualTotal > 0 && !(await userCan(user, 'sale.discount'))) return permissionDeniedError('sale.discount');
  const finalTotals = pricing.lines.map((l) => l.total);
  const grandTotal = pricing.total;

  // To'lov: naqd/karta (aralash ham) yoki qarz / nasiya — qismlar qatorlarga ketma-ket taqsimlanadi
  const settled = settlePayment(grandTotal, payment.parts, isDebt ? 'debt' : 'full');
  if (!settled.ok) return { error: k[settled.reason] };
  const lineParts = allocateParts(finalTotals, settled.parts);

  // To'lov shartlari (nasiya oylari, PQ-294, muddat) — lib/sales/terms (web va mobil bilan bir qoida)
  const t = await resolveSaleTerms({
    paymentType: isInstall ? 'installment' : isDebt ? 'debt' : 'cash', total: grandTotal, paid: settled.paid, lineCount: prepared.length,
    months: payment.months, dueDate: payment.dueDate, features, locale, now: day.at,
  }, async () => false);
  if (!t.ok) return { error: t.error.code === 'installmentOneItem' ? d.crm.money.restOneItem : saleTermsErrorText(t.error, d) };

  const cust = await resolveCustomerFor({ Customer }, { customerId, name: customerName, phone: customerPhone }, isDebt);
  if (!cust.ok) return { error: cust.error.code === 'customer' && cust.error.reason === 'badPhone' ? k.badPhone : saleCoreErrorText(cust.error, d) };

  // Bonus va aksiya limiti band qilinadi (atomik); sotuv yozilmasa — qaytariladi
  const reserved = await reservePricing(models, priced.data, user.username);
  if (!reserved.ok) return { error: posPricingErrorText(reserved.error, d) };
  const checkoutId = newCheckoutId();
  const written = await writeSales({ Product, Sale }, user, {
    lines: prepared.map((p, i) => {
      const pl = pricing.lines[i];
      return {
        ...p, total: finalTotals[i], parts: lineParts[i], discount: pl.discount || undefined,
        roundingAdjustment: pl.rounding || undefined, marking: marking.lines[i],
        promoDiscount: pl.promoDiscount || undefined, promos: pl.promos.length ? pl.promos : undefined,
        tierDiscount: pl.tierDiscount || undefined, tierPercent: pl.tierDiscount ? pricing.tierPercent : undefined,
        bonusRedeemed: pl.bonus || undefined, allowBelowCost: pl.allowBelowCost || undefined,
      };
    }),
    terms: t.terms, customer: cust.customer, checkoutId, notes: note, rules, seller, at: day.at,
    productSet: { soldPaymentType: isDebt ? 'debt' : 'cash' },
    stockDetail: (l) => `${qtyLabel(l.qty, l.product.unit)} · ${l.total.toLocaleString('uz-UZ')} so'm`,
  });
  if (!written.ok) {
    await reserved.release();
    return { error: 'error' in written ? saleCoreErrorText(written.error, d) : m.sellFailed };
  }
  const results = written.sales;
  try {
    await commitRedeem(models, priced.data, results, user.username, checkoutId);
  } catch (err) {
    logError('pos bonus redeem ledger failed', err, { dbName: user.dbName, checkoutId });
  }

  const payLabel = isInstall
    ? `nasiya ${t.terms.months} oy (${settled.paid.toLocaleString('uz-UZ')} to'landi)`
    : isDebt
    ? `qarz (${settled.paid.toLocaleString('uz-UZ')} to'landi)`
    : settled.parts.map((p) => `${p.method} ${p.amount.toLocaleString('uz-UZ')}`).join(' + ');
  await afterSales(user, results, {
    terms: t.terms, methods: settled.parts.map((p) => p.method), source: 'pos', checkoutId, at: day.at,
    extra: `Kassa${wholesale ? ' (ulgurji)' : ''} · ${payLabel}${seller ? ` · sotuvchi ${seller}` : ''}`,
  });

  // Dona o'lchovli savatchada — dona soni; kasrli (kg) qatorlar bo'lsa — qatorlar soni
  const soldCount = results.some((r) => isFractionalUnit(r.product.unit))
    ? results.length
    : results.reduce((sum, r) => sum + r.qty, 0);
  const soldTotal = results.reduce((sum, r) => sum + r.total, 0);

  revalidatePath('/app');
  revalidatePath('/app/products');
  revalidatePath('/app/sales');
  revalidatePath('/app/shifts');
  if (isDebt) revalidatePath('/app/debts');
  if (isInstall) revalidatePath('/app/nasiya');
  const saleIds = results.map((r) => r.saleId);
  const sorted = results.map((r) => r.saleNo).sort();
  return {
    success: tr(m.quickSold, { n: soldCount, sum: soldTotal.toLocaleString('uz-UZ') }),
    saleIds,
    done: {
      saleIds,
      receiptNo: sorted.length > 1 ? `${sorted[0]} – ${sorted[sorted.length - 1]}` : sorted[0],
      total: soldTotal,
      rounding: pricing.rounding,
      change: settled.change,
      debt: soldTotal - settled.paid,
      publicPath: receiptPath(String(org._id), checkoutId),
      ...(pricing.promoTotal ? { promoTotal: pricing.promoTotal } : {}),
      ...(pricing.bonusUsed ? { bonusUsed: pricing.bonusUsed } : {}),
    },
  };
}
