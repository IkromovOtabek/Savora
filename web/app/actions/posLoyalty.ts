'use server';

import { Types } from 'mongoose';
import { z } from 'zod';
import { getTenantSession } from '@/lib/tenantSession';
import { loadSaleLines, saleCoreErrorText } from '@/lib/sales/createSales';
import { featureDisabledError } from '@/lib/featureAction';
import { checkPermission, userCan } from '@/lib/permissionGuard';
import { permissionDeniedError } from '@/lib/permissions';
import { unitPriceFor } from '@/lib/posCart';
import { parseInput, zId, zMoney, zOneOf, zOptQty, zText } from '@/lib/validation';
import { getI18n } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import { getSaleRules } from '@/lib/shopSettings';
import { posPricingErrorText, serverPriceCart } from '@/lib/sales/posPricing';
import type { CartPricing } from '@/lib/sales/pricing';
import { customerLoyaltyView, loadLoyaltySettings, parseCardCode } from '@/lib/loyalty/ops';
import { searchSaleCustomers } from '@/lib/saleCustomer';

/**
 * Kassa (POS): aksiya, mijoz sodiqligi va bonus — oldindan ko'rish (narx serverda, posSaleAction bilan BIR XIL qadamlar)
 * va mijozni topish (karta kodi, id, ism/telefon). Faqat o'qiydi: bonus/aksiya limiti band qilinmaydi.
 */

/** Kassaga biriktirilgan mijoz — chip va bonus kiritish uchun */
export interface PosLinkedCustomer {
  id: string;
  name: string;
  phone: string;
  /** Sodiqlik dasturi yoqiq — bonus/daraja ko'rsatiladi */
  loyalty: boolean;
  balance: number;
  tierPercent: number;
  cashbackPercent: number;
  groupName?: string;
  cardNo?: string;
}

export type PosPreviewResult =
  | { ok: true; pricing: CartPricing; customer: PosLinkedCustomer | null }
  | { ok: false; error: string };

export interface PosPreviewInput {
  lines: { productId: string; qty: number; price?: number }[];
  wholesale: boolean;
  discount: { kind: 'percent' | 'amount'; value: number };
  customerId?: string;
  customerPhone?: string;
  promoCode?: string;
  bonus?: number;
}

const POS_MAX_LINES = 100;
type Models = Awaited<ReturnType<typeof getTenantSession>>;

async function linkedOf(models: Models, customerId: string, loyaltyOn: boolean, view?: Awaited<ReturnType<typeof customerLoyaltyView>>): Promise<PosLinkedCustomer | null> {
  const c = await models.Customer.findById(customerId, { fullName: 1, phone: 1, cardNo: 1 }).lean();
  if (!c) return null;
  return {
    id: String(c._id), name: c.fullName, phone: c.phone ?? '', loyalty: loyaltyOn && !!view,
    balance: view?.balance ?? 0, tierPercent: view?.tierPercent ?? 0, cashbackPercent: view?.cashbackPercent ?? 0,
    ...(view?.groupName ? { groupName: view.groupName } : {}),
    ...(c.cardNo ? { cardNo: c.cardNo } : {}),
  };
}

/**
 * Savatcha narxini serverda hisoblaydi (aksiyalar, daraja, qo'lda chegirma, bonus, yaxlitlash) — sotuvdagi bilan aynan:
 * tovarlar (loadSaleLines), birlik narxi (ulgurji / narx o'zgartirish huquqlari), serverPriceCart.
 */
export async function posPricePreviewAction(input: PosPreviewInput): Promise<PosPreviewResult> {
  const models = await getTenantSession();
  const { user, Product, features, ShopSettings } = models;
  const { d } = await getI18n();
  const m = d.sales.actions;
  const k = d.sales.pos;
  if (!features.sales) return { ok: false, error: (await featureDisabledError('sales'))?.error ?? '' };
  { const denied = await checkPermission(user, 'sale.create'); if (denied) return { ok: false, error: denied.error }; }

  const parsed = parseInput(z.object({
    lines: z.array(z.object({
      productId: zId(m.badProductId),
      qty: zOptQty(m.badQty),
      price: zMoney(m.priceWhole, { optional: true }),
    })).min(1, m.noProductsSelected).max(POS_MAX_LINES, m.noProductsSelected),
    wholesale: z.boolean(),
    discount: z.object({
      kind: zOneOf(['percent', 'amount'] as const, k.discountBad),
      value: zMoney(k.discountBad, { optional: true }),
    }),
    customerId: z.string().regex(/^[a-f0-9]{24}$/i, k.badPayment).optional(),
    customerPhone: zText(30),
    promoCode: zText(40),
    bonus: zMoney(k.badPayment, { optional: true }),
  }), input, m.noProductsSelected);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const { lines, wholesale, discount } = parsed.data;
  const phone = parsed.data.customerPhone.replace(/\D/g, '');
  const customerPhone = phone.length >= 9 && phone.length <= 15 ? phone : undefined;

  const rules = await getSaleRules(ShopSettings);
  const loaded = await loadSaleLines({ Product }, user, lines.map((l) => ({ productId: l.productId, qty: l.qty })), rules);
  if (!loaded.ok) return { ok: false, error: saleCoreErrorText(loaded.error, d) };
  const canEditPrice = await userCan(user, 'sale.editPrice');
  const canDiscount = canEditPrice || (await userCan(user, 'sale.discount'));
  const prepared = [];
  for (const [i, pl] of loaded.lines.entries()) {
    const base = unitPriceFor(pl.product, wholesale);
    let unit = base;
    const price = lines[i].price;
    if (price > 0 && price !== unit) {
      if (base > 0 && price > base && !rules.allowPriceChange) return { ok: false, error: saleCoreErrorText({ code: 'priceChangeOff', name: pl.product.name }, d) };
      if (base > 0 && price > base && !canEditPrice) return { ok: false, error: permissionDeniedError('sale.editPrice').error };
      if (base > 0 && price < base && !canDiscount) return { ok: false, error: permissionDeniedError('sale.discount').error };
      unit = price;
    }
    if (!unit || unit <= 0) return { ok: false, error: tr(m.enterPriceFor, { name: pl.product.name }) };
    prepared.push({ product: pl.product, unit, qty: pl.qty });
  }

  const priced = await serverPriceCart(models, {
    lines: prepared, customerId: parsed.data.customerId, customerPhone,
    promoCode: parsed.data.promoCode || undefined, bonus: parsed.data.bonus || 0,
    manualDiscount: discount, rules, by: user.username,
  });
  if (!priced.ok) return { ok: false, error: posPricingErrorText(priced.error, d) };
  const { pricing, customerId, view, loyalty } = priced.data;
  if (pricing.manualTotal > 0 && !(await userCan(user, 'sale.discount'))) return { ok: false, error: permissionDeniedError('sale.discount').error };
  const customer = customerId ? await linkedOf(models, customerId, loyalty.enabled, view) : null;
  return { ok: true, pricing, customer };
}

export type PosCustomerLookup =
  | { ok: true; loyalty: boolean; customer: PosLinkedCustomer | null; hits: { id: string; name: string; phone: string }[] }
  | { ok: false; error: string };

/**
 * Mijozni topish: karta kodi (LC + 10 raqam) yoki id — bitta mijoz sodiqlik holati bilan;
 * aks holda ism/telefon bo'yicha ro'yxat (sodiqlik holati tanlanganda — id bilan qayta so'raladi).
 */
export async function posCustomerLookupAction(q: string): Promise<PosCustomerLookup> {
  const models = await getTenantSession();
  const { user, features, Customer } = models;
  if (!features.sales) return { ok: false, error: (await featureDisabledError('sales'))?.error ?? '' };
  { const denied = await checkPermission(user, 'sale.create'); if (denied) return { ok: false, error: denied.error }; }
  const raw = typeof q === 'string' ? q.trim().slice(0, 60) : '';
  const settings = await loadLoyaltySettings(models);
  const single = async (id: string) => {
    const view = settings.enabled ? await customerLoyaltyView(models, id, { settings, by: user.username }) : null;
    return linkedOf(models, id, settings.enabled, view);
  };

  const card = parseCardCode(raw);
  if (card) {
    const c = await Customer.findOne({ cardNo: card }, { _id: 1 }).lean();
    return { ok: true, loyalty: settings.enabled, customer: c ? await single(String(c._id)) : null, hits: [] };
  }
  if (/^[a-f0-9]{24}$/i.test(raw) && Types.ObjectId.isValid(raw)) {
    return { ok: true, loyalty: settings.enabled, customer: await single(raw), hits: [] };
  }
  const found = await searchSaleCustomers({ Customer }, raw, 10);
  return { ok: true, loyalty: settings.enabled, customer: null, hits: found.hits };
}
