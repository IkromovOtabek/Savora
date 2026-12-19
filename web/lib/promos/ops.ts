/**
 * Aksiyalar — baza amallari (server): kassaga amaldagi aksiyalarni yuklash (dvigatel ko'rinishida), promokod
 * limitlari (jami va mijoz bo'yicha). Hisob — lib/promos/engine.ts.
 */
import { Types, type Model } from 'mongoose';
import type { IPromo, PromoDoc } from '../models/tenant/Promo';
import type { ISale } from '../models/tenant/Sale';
import type { IProductCategory } from '../models/tenant/ProductCategory';
import { categorySubtreeIds, type CategoryItem } from '../productCatalog';
import { normCode, type PromoRule } from './engine';

export interface PromoModels {
  Promo: Model<IPromo>;
  ProductCategory: Model<IProductCategory>;
  Sale: Model<ISale>;
}

/** Bazadagi aksiya → dvigatel qoidasi (turkumlar ichki turkumlari bilan yoyiladi) */
export function toPromoRule(p: PromoDoc, categories: CategoryItem[] = []): PromoRule {
  const cats = (p.categoryIds ?? []).map(String);
  const expanded = cats.length ? [...new Set(cats.flatMap((id) => [...categorySubtreeIds(categories, id)]))] : undefined;
  return {
    id: String(p._id),
    name: p.name,
    type: p.type,
    value: p.value,
    valueKind: p.valueKind,
    n: p.n,
    m: p.m,
    bundle: p.bundle?.map((b) => ({ productId: String(b.productId), qty: b.qty })),
    bundlePrice: p.bundlePrice,
    threshold: p.threshold,
    productIds: p.productIds?.map(String),
    categoryIds: expanded,
    brands: p.brands,
    priority: p.priority ?? 0,
    allowBelowCost: !!p.allowBelowCost,
    code: p.code ? normCode(p.code) : undefined,
    minCheck: p.minCheck,
    perCustomerLimit: p.perCustomerLimit ?? undefined,
    customerGroupIds: p.customerGroupIds?.map(String),
    startAt: p.startAt ? p.startAt.getTime() : null,
    endAt: p.endAt ? p.endAt.getTime() : null,
    weekdays: p.weekdays,
    minuteFrom: p.minuteFrom ?? null,
    minuteTo: p.minuteTo ?? null,
    branchIds: p.branchIds?.map(String),
  };
}

/**
 * Hozir (yoki keyinroq bugun) amal qilishi mumkin bo'lgan faol aksiyalar — kassaga beriladi.
 * Kod limiti tugaganlari chiqarib tashlanadi. Jadval/filial/kod/mijoz tekshiruvi — dvigatelda (sotuv lahzasida).
 */
export async function loadActivePromos(m: Pick<PromoModels, 'Promo' | 'ProductCategory'>, now = new Date()): Promise<PromoRule[]> {
  const docs = await m.Promo.find({
    active: true,
    $and: [
      { $or: [{ endAt: { $exists: false } }, { endAt: null }, { endAt: { $gt: now } }] },
      { $or: [{ maxUses: { $exists: false } }, { maxUses: null }, { $expr: { $lt: [{ $ifNull: ['$usedCount', 0] }, '$maxUses'] } }] },
    ],
  }).lean<PromoDoc[]>();
  if (!docs.length) return [];
  const needCats = docs.some((p) => p.categoryIds?.length);
  const categories: CategoryItem[] = needCats
    ? (await m.ProductCategory.find({}, { name: 1, parentId: 1 }).lean()).map((c) => ({ id: String(c._id), name: c.name, parentId: c.parentId ? String(c.parentId) : null }))
    : [];
  return docs.map((p) => toPromoRule(p, categories));
}

export type PromoCodeError = 'codeNotFound' | 'codeUsedUp' | 'codeCustomerRequired' | 'codeCustomerLimit';

/**
 * Promokod tekshiruvi (sotuvdan oldin): kod bor va faol, mijoz limiti. Jami limit — `reservePromoUses` da atomik.
 */
export async function checkPromoCode(
  m: Pick<PromoModels, 'Promo' | 'Sale'>,
  code: string,
  customerId: string | null,
  /** Mijoz yangi (telefon bilan, hali bazada yo'q) — ishlatishlari 0 */
  newCustomer = false,
): Promise<{ ok: true; promo: PromoDoc } | { ok: false; error: PromoCodeError }> {
  const c = normCode(code);
  if (!c) return { ok: false, error: 'codeNotFound' };
  const promo = await m.Promo.findOne({ code: c, active: true }).lean<PromoDoc>();
  if (!promo) return { ok: false, error: 'codeNotFound' };
  if (promo.maxUses != null && (promo.usedCount ?? 0) >= promo.maxUses) return { ok: false, error: 'codeUsedUp' };
  if (promo.perCustomerLimit != null) {
    if (!customerId && !newCustomer) return { ok: false, error: 'codeCustomerRequired' };
    const used = !customerId ? 0 : await promoUsesByCustomer(m, String(promo._id), customerId);
    if (used >= promo.perCustomerLimit) return { ok: false, error: 'codeCustomerLimit' };
  }
  return { ok: true, promo };
}
/** Mijoz shu aksiyani necha chekda ishlatgan (bekor qilinmagan) */
export async function promoUsesByCustomer(m: Pick<PromoModels, 'Sale'>, promoId: string, customerId: string): Promise<number> {
  const ids = await m.Sale.distinct('checkoutId', {
    'promos.promoId': new Types.ObjectId(promoId), customerId: new Types.ObjectId(customerId), status: { $ne: 'cancelled' },
  });
  return ids.filter(Boolean).length;
}

/**
 * Cheklangan aksiyalar uchun ishlatish soni atomik oshiriladi (limit oshsa — rad). Muvaffaqiyatda band qilinganlar
 * ro'yxati — sotuv yozilmasa `releasePromoUses` bilan qaytariladi.
 */
export async function reservePromoUses(m: Pick<PromoModels, 'Promo'>, promoIds: readonly string[]): Promise<{ ok: true; reserved: string[] } | { ok: false; reserved: [] }> {
  const reserved: string[] = [];
  for (const id of new Set(promoIds)) {
    const p = await m.Promo.findById(id, { maxUses: 1 }).lean();
    if (!p) continue;
    if (p.maxUses == null) {
      await m.Promo.updateOne({ _id: id }, { $inc: { usedCount: 1 } });
      reserved.push(id);
      continue;
    }
    const r = await m.Promo.updateOne({ _id: id, $expr: { $lt: [{ $ifNull: ['$usedCount', 0] }, '$maxUses'] } }, { $inc: { usedCount: 1 } });
    if (r.modifiedCount !== 1) {
      await releasePromoUses(m, reserved);
      return { ok: false, reserved: [] };
    }
    reserved.push(id);
  }
  return { ok: true, reserved };
}

export async function releasePromoUses(m: Pick<PromoModels, 'Promo'>, ids: readonly string[]): Promise<void> {
  for (const id of ids) await m.Promo.updateOne({ _id: id, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } });
}
