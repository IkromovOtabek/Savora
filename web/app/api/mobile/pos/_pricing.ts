/**
 * Mobil narxlash (aksiya, daraja, bonus, promokod) — /api/mobile/pos/price va /api/mobile/sales (pricing rejimi)
 * uchun umumiy. Hisob — lib/sales/posPricing (kassa bilan bir yadro); bu yerda faqat so'rovni o'qish,
 * narx huquqlari va JSON shakli.
 */
import { userCan } from '@/lib/permissionGuard';
import { permissionDeniedError } from '@/lib/permissions';
import type { getTenantModels } from '@/lib/tenantDb';
import type { PreparedLine } from '@/lib/sales/createSales';
import { saleCoreErrorText } from '@/lib/sales/createSales';
import type { CartDiscount } from '@/lib/posCart';
import type { SaleRules } from '@/lib/sales/saleRules';
import type { Dict } from '@/lib/i18n/dict';
import type { SessionUser } from '@/lib/session';
import { posPricingErrorText, serverPriceCart, type ServerPricing } from '@/lib/sales/posPricing';
import { parseIntegerSum } from '@/lib/security';

type Models = Awaited<ReturnType<typeof getTenantModels>>;

export type MobilePricingFail = { ok: false; status: number; error: string; code: string };

/** So'rovdagi narxlash tanlovi (pricing / price body) — noto'g'ri qiymat: null */
export interface PricingChoice {
  customerId?: string;
  promoCode?: string;
  bonus: number;
  discount: CartDiscount | null;
}

export function parsePricingChoice(raw: unknown): PricingChoice | null {
  const o = (raw ?? {}) as { customerId?: unknown; promoCode?: unknown; bonus?: unknown; discount?: unknown };
  const customerId = o.customerId == null || o.customerId === '' ? undefined : typeof o.customerId === 'string' && /^[a-f0-9]{24}$/i.test(o.customerId) ? o.customerId : null;
  if (customerId === null) return null;
  const promoCode = o.promoCode == null || o.promoCode === '' ? undefined : typeof o.promoCode === 'string' && o.promoCode.trim().length <= 40 ? o.promoCode.trim() : null;
  if (promoCode === null) return null;
  const bonus = o.bonus == null || o.bonus === '' ? 0 : parseIntegerSum(o.bonus);
  if (bonus === null) return null;
  let discount: CartDiscount | null = null;
  if (o.discount != null) {
    const dd = o.discount as { kind?: unknown; value?: unknown };
    const value = parseIntegerSum(dd.value ?? 0);
    if ((dd.kind !== 'percent' && dd.kind !== 'amount') || value === null) return null;
    discount = value > 0 ? { kind: dd.kind, value } : null;
  }
  return { customerId, promoCode, bonus, discount };
}

/**
 * Yuklangan qatorlar bo'yicha server narxi. `prices[i]` — qo'lda birlik narxi (ixtiyoriy):
 * arzonroq — «Chegirma» huquqi, qimmatroq — do'kon qoidasi yoqiq va «Narxni o'zgartirish» huquqi (kassa bilan bir xil).
 */
export async function priceMobileCart(
  m: Models,
  user: SessionUser,
  input: { lines: readonly PreparedLine[]; prices?: readonly (number | undefined)[]; choice: PricingChoice; customerPhone?: string },
  rules: SaleRules,
  d: Dict,
): Promise<{ ok: true; data: ServerPricing; units: number[] } | MobilePricingFail> {
  const canEditPrice = await userCan(user, 'sale.editPrice');
  const canDiscount = canEditPrice || (await userCan(user, 'sale.discount'));
  const units: number[] = [];
  for (const [i, l] of input.lines.entries()) {
    const base = l.product.salePrice > 0 ? l.product.salePrice : 0;
    let unit = base;
    const price = input.prices?.[i];
    if (price && price > 0 && price !== base) {
      if (base > 0 && price > base && !rules.allowPriceChange) return { ok: false, status: 403, code: 'priceChangeOff', error: saleCoreErrorText({ code: 'priceChangeOff', name: l.product.name }, d) };
      if (base > 0 && price > base && !canEditPrice) return { ok: false, status: 403, code: 'forbidden', ...permissionDeniedError('sale.editPrice') };
      if (base > 0 && price < base && !canDiscount) return { ok: false, status: 403, code: 'forbidden', ...permissionDeniedError('sale.discount') };
      unit = price;
    }
    if (!(unit > 0)) return { ok: false, status: 400, code: 'enterPriceFor', error: saleCoreErrorText({ code: 'enterPriceFor', name: l.product.name }, d) };
    units.push(unit);
  }
  const c = input.choice;
  const priced = await serverPriceCart(m, {
    lines: input.lines.map((l, i) => ({ product: l.product, unit: units[i], qty: l.qty })),
    customerId: c.customerId, customerPhone: input.customerPhone || undefined,
    promoCode: c.promoCode, bonus: c.bonus, manualDiscount: c.discount, rules, by: user.username,
  });
  if (!priced.ok) return { ok: false, status: 400, code: priced.error, error: posPricingErrorText(priced.error, d) };
  if (priced.data.pricing.manualTotal > 0 && !(await userCan(user, 'sale.discount'))) {
    return { ok: false, status: 403, code: 'forbidden', ...permissionDeniedError('sale.discount') };
  }
  return { ok: true, data: priced.data, units };
}

/** Ilovaga narx natijasi (chek oldi ko'rinishi) */
export async function pricingJson(m: Models, lines: readonly PreparedLine[], data: ServerPricing) {
  const p = data.pricing;
  const cust = data.customerId ? await m.Customer.findById(data.customerId, { fullName: 1, phone: 1 }).lean() : null;
  return {
    total: p.total,
    subtotal: p.subtotal,
    promoTotal: p.promoTotal,
    tierPercent: p.tierPercent,
    tierTotal: p.tierTotal,
    manualTotal: p.manualTotal,
    afterDiscounts: p.afterDiscounts,
    bonusMax: p.bonusMax,
    bonusUsed: p.bonusUsed,
    rounding: p.rounding,
    promos: p.applied.map((a) => ({ name: a.name, amount: a.amount, ...(a.code ? { code: a.code } : {}) })),
    lines: p.lines.map((l, i) => ({
      productId: String(lines[i].product._id),
      listTotal: l.listTotal,
      total: l.total,
      promoDiscount: l.promoDiscount,
      tierDiscount: l.tierDiscount,
      promos: l.promos.map((x) => ({ name: x.name, amount: x.amount })),
      bonus: l.bonus,
    })),
    loyaltyEnabled: data.loyalty.enabled,
    redeemEnabled: data.loyalty.enabled && data.loyalty.redeemEnabled,
    customer: cust ? {
      id: String(cust._id),
      name: cust.fullName,
      phone: cust.phone,
      balance: data.view?.balance ?? 0,
      tierPercent: data.view?.tierPercent ?? 0,
      cashbackPercent: data.view?.cashbackPercent ?? 0,
      ...(data.view?.cardNo ? { cardNo: data.view.cardNo } : {}),
    } : null,
  };
}
