/**
 * Server narxlash (kassa, mobil API): aksiyalar, mijoz darajasi va bonus bilan — lib/sales/pricing.ts (sof) ustida.
 * Bu yerda bazadan: amaldagi aksiyalar, mijoz (guruh, bonus balansi, umrbod xarid), promokod limitlari.
 * Sotuv yozishdan oldin `reservePricing` — bonus va aksiya limitini band qiladi; sotuv yozilmasa `release`.
 */
import { Types } from 'mongoose';
import type { getTenantModels } from '../tenantDb';
import type { IProduct } from '../models/tenant/Product';
import type { CartDiscount } from '../posCart';
import type { SaleRules } from './saleRules';
import type { Dict } from '../i18n/dict';
import { priceCart, type CartPricing, type PricingError } from './pricing';
import type { PromoRule } from '../promos/engine';
import { normCode } from '../promos/engine';
import { checkPromoCode, loadActivePromos, promoUsesByCustomer, releasePromoUses, reservePromoUses, type PromoCodeError } from '../promos/ops';
import { customerLoyaltyView, loadLoyaltySettings, recordRedeem, releaseBonus, reserveBonus, type CustomerLoyaltyView } from '../loyalty/ops';
import type { LoyaltySettings } from '../loyalty/calc';
import { findCustomerByPhone } from '../daftarOps';

type Models = Awaited<ReturnType<typeof getTenantModels>>;

export type PosPricingError = PricingError | PromoCodeError | 'codeNotApplicable' | 'bonusNeedsCustomer' | 'promoLimit' | 'bonusChanged';

export interface ServerPricing {
  pricing: CartPricing;
  /** Sodiqlik/aksiya uchun aniqlangan mavjud mijoz (yangi mijoz — null) */
  customerId: string | null;
  view: CustomerLoyaltyView | null;
  loyalty: LoyaltySettings;
  /** Qo'llangan aksiyalar id'lari (limit uchun) */
  promoIds: string[];
}

export async function serverPriceCart(
  m: Models,
  input: {
    lines: readonly { product: Pick<IProduct, 'categoryId' | 'brand' | 'branchId'> & { _id: Types.ObjectId }; unit: number; qty: number }[];
    customerId?: string | null;
    customerPhone?: string;
    promoCode?: string;
    bonus?: number;
    manualDiscount?: CartDiscount | null;
    rules: Pick<SaleRules, 'roundingStep' | 'roundingMode'>;
    /** false — aksiya va bonus qo'llanmaydi (eski mobil ilova, oflayn) */
    usePromos?: boolean;
    by: string;
    now?: Date;
  },
): Promise<{ ok: true; data: ServerPricing } | { ok: false; error: PosPricingError }> {
  const now = input.now ?? new Date();
  const usePromos = input.usePromos !== false;
  const loyalty = await loadLoyaltySettings(m);

  // Mijoz: tanlangan (id) yoki telefon bo'yicha mavjud yozuv
  let customerId: string | null = null;
  if (input.customerId && Types.ObjectId.isValid(input.customerId) && (await m.Customer.exists({ _id: input.customerId }))) customerId = input.customerId;
  else if (input.customerPhone) {
    const c = await findCustomerByPhone(m, input.customerPhone);
    if (c) customerId = String(c._id);
  }
  const view = customerId && loyalty.enabled ? await customerLoyaltyView(m, customerId, { settings: loyalty, by: input.by, now }) : null;
  let groupId = view?.groupId;
  if (customerId && !view) {
    const c = await m.Customer.findById(customerId, { groupId: 1 }).lean();
    groupId = c?.groupId ? String(c.groupId) : undefined;
  }

  let promos: PromoRule[] = usePromos ? await loadActivePromos(m, now) : [];
  const code = normCode(input.promoCode);
  if (code && usePromos) {
    const r = await checkPromoCode(m, code, customerId, !customerId && !!input.customerPhone);
    if (!r.ok) return { ok: false, error: r.error };
  }
  // Mijozga limitli aksiyalar: mijozsiz yoki limit tugagan bo'lsa — bu chekka qo'llanmaydi
  const limited = promos.filter((p) => p.perCustomerLimit != null && !p.code);
  for (const p of limited) {
    // Yangi mijoz (telefon bilan, bazada yo'q) — hali ishlatmagan
    const ok = customerId ? (await promoUsesByCustomer(m, p.id, customerId)) < p.perCustomerLimit! : !!input.customerPhone;
    if (!ok) promos = promos.filter((x) => x.id !== p.id);
  }

  const bonus = usePromos ? Math.max(0, Math.floor(input.bonus ?? 0)) : 0;
  if (bonus > 0 && !view) return { ok: false, error: 'bonusNeedsCustomer' };

  const branchId = input.lines[0]?.product.branchId ? String(input.lines[0].product.branchId) : undefined;
  const r = priceCart({
    lines: input.lines.map((l) => ({
      productId: String(l.product._id), categoryId: l.product.categoryId ? String(l.product.categoryId) : undefined,
      brand: l.product.brand, unit: l.unit, qty: l.qty,
    })),
    promos,
    ctx: { now, branchId, code: code || undefined, customerGroupId: groupId },
    manualDiscount: input.manualDiscount ?? null,
    tierPercent: usePromos ? view?.tierPercent ?? 0 : 0,
    loyalty,
    bonus: view ? { balance: view.balance, requested: bonus } : null,
    rules: input.rules,
  });
  if (!r.ok) return { ok: false, error: r.error };
  if (code && !r.pricing.applied.some((p) => p.code === code)) return { ok: false, error: 'codeNotApplicable' };
  return { ok: true, data: { pricing: r.pricing, customerId, view, loyalty, promoIds: r.pricing.applied.map((p) => p.id) } };
}

/**
 * Sotuv yozishdan oldin: aksiya ishlatish soni (limit — atomik) va bonus (balans ≥ summa — atomik) band qilinadi.
 * Natija `release` — sotuv yozilmasa chaqiriladi.
 */
export async function reservePricing(
  m: Models,
  p: ServerPricing,
  by: string,
): Promise<{ ok: true; release: () => Promise<void> } | { ok: false; error: PosPricingError }> {
  const promos = await reservePromoUses(m, p.promoIds);
  if (!promos.ok) return { ok: false, error: 'promoLimit' };
  const bonus = p.pricing.bonusUsed;
  if (bonus > 0) {
    const ok = p.customerId ? await reserveBonus(m, p.customerId, bonus, by) : false;
    if (!ok) {
      await releasePromoUses(m, promos.reserved);
      return { ok: false, error: 'bonusChanged' };
    }
  }
  return {
    ok: true,
    release: async () => {
      await releasePromoUses(m, promos.reserved);
      if (bonus > 0 && p.customerId) await releaseBonus(m, p.customerId, bonus);
    },
  };
}

/** Sotuv yozilgach — sarflangan bonus ledgerga (qator bo'yicha) */
export async function commitRedeem(
  m: Models,
  p: ServerPricing,
  sales: readonly { saleId: string; saleNo: string; product: { branchId?: unknown } }[],
  by: string,
  checkoutId?: string,
): Promise<void> {
  if (!(p.pricing.bonusUsed > 0) || !p.customerId) return;
  await recordRedeem(m, {
    customerId: p.customerId, by, checkoutId,
    lines: sales.map((s, i) => ({ saleId: s.saleId, saleNo: s.saleNo, branchId: s.product.branchId, bonus: p.pricing.lines[i]?.bonus ?? 0 })),
  });
}

/** Xato matni (joriy til) */
export function posPricingErrorText(e: PosPricingError, d: Dict): string {
  if (e === 'discountTooBig') return d.sales.pos.discountTooBig;
  return d.loyalty.errors[e];
}
