import type { Model } from 'mongoose';
import type { IShopSettings } from './models/tenant/ShopSettings';
import { DEFAULT_RESTAURANT_SETTINGS } from './restaurant/types';
import { saleRulesOf, type SaleRules } from './sales/saleRules';
import { loyaltySettingsOf, type LoyaltySettings } from './loyalty/calc';

export type ShopSettings = Omit<IShopSettings, 'key' | 'createdAt' | 'updatedAt'>;

export const DEFAULT_SHOP_SETTINGS: ShopSettings = {
  receipt: { paperWidth: 80, showSeller: true, showCustomer: true },
  currency: { rateMode: 'cbu' },
  // Restoran xabarlari sukut bo'yicha yoqiq — faqat `tables` moduli bor do'konlarga boradi (lib/restaurant/digest.ts, alerts.ts)
  notify: { dailySummary: false, shiftDiff: true, newSale: false, restaurantDigest: true, restaurantAlerts: true },
  restaurant: DEFAULT_RESTAURANT_SETTINGS,
  // Sukut: yoqiq — sotish narxi bor tovarlar e-commerce'ga o'zi chiqadi (2026-11 qarori, mavjud do'konlar ham)
  ecom: { autoPublish: true },
};

/** Saqlangan qiymatlarni standartlar ustiga qo'yadi (hujjat yo'q yoki eski bo'lsa ham to'liq obyekt) */
export function mergeShopSettings(doc?: Partial<ShopSettings> | null): ShopSettings {
  const d = DEFAULT_SHOP_SETTINGS;
  return {
    receipt: { ...d.receipt, ...stripUndef(doc?.receipt) },
    profile: { ...stripUndef(doc?.profile) },
    currency: { ...d.currency, ...stripUndef(doc?.currency) },
    notify: { ...d.notify, ...stripUndef(doc?.notify) },
    restaurant: {
      ...d.restaurant,
      ...stripUndef(doc?.restaurant),
      brand: { ...stripUndef(doc?.restaurant?.brand) },
      info: { ...stripUndef(doc?.restaurant?.info) },
    },
    stock: { ...stripUndef(doc?.stock) },
    ecom: { ...d.ecom, ...stripUndef(doc?.ecom) },
    // Sotuv qoidalari — to'liq ko'rinishi lib/sales/saleRules.ts → saleRulesOf (sukut shu yerda emas)
    sale: { ...stripUndef(doc?.sale) },
    // Sodiqlik — to'liq ko'rinishi lib/loyalty/calc.ts → loyaltySettingsOf
    loyalty: { ...stripUndef(doc?.loyalty) },
    // Sukut biznes turiga bog'liq — lib/labels/settings.ts → resolveLabelSettings(label, isPhoneShop(org))
    label: { ...stripUndef(doc?.label) },
    updatedBy: doc?.updatedBy,
  };
}

function stripUndef<T extends object>(o?: T): Partial<T> {
  if (!o) return {};
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as Partial<T>;
}

/** Do'kon sozlamalari (o'qish) — hujjat bo'lmasa standartlar */
export async function getShopSettings(M: Model<IShopSettings>): Promise<ShopSettings> {
  const doc = await M.findOne({ key: 'main' }).lean();
  return mergeShopSettings(doc);
}

/** Sotuv qoidalari (yaxlitlash, narx, tannarx, minus qoldiq) — sotuv yadrosi va kassa shu orqali o'qiydi */
export async function getSaleRules(M: Model<IShopSettings>): Promise<SaleRules> {
  const doc = await M.findOne({ key: 'main' }, { sale: 1 }).lean();
  return saleRulesOf(doc?.sale);
}

/** Sodiqlik dasturi sozlamasi (keshbek, bonus, daraja chegirmasi) — kassa va sotuv yadrosi shu orqali o'qiydi */
export async function getLoyaltySettings(M: Model<IShopSettings>): Promise<LoyaltySettings> {
  const doc = await M.findOne({ key: 'main' }, { loyalty: 1 }).lean();
  return loyaltySettingsOf(doc?.loyalty);
}

/** Bitta bo'limni yangilash (upsert) */
export async function saveShopSettingsPart<K extends 'receipt' | 'profile' | 'currency' | 'notify' | 'restaurant' | 'stock' | 'ecom' | 'label' | 'sale' | 'loyalty'>(
  M: Model<IShopSettings>, part: K, value: Partial<NonNullable<ShopSettings[K]>>, by: string,
): Promise<void> {
  // by bo'sh — avtomatik yangilanish (CBU kursi), oxirgi tahrirlovchi o'zgarmaydi
  const set: Record<string, unknown> = by ? { updatedBy: by } : {};
  for (const [k, v] of Object.entries(value)) set[`${part}.${k}`] = v;
  const unset: Record<string, ''> = {};
  for (const [k, v] of Object.entries(set)) if (v === undefined) { unset[k] = ''; delete set[k]; }
  await M.updateOne(
    { key: 'main' },
    { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}), $setOnInsert: { key: 'main' } },
    { upsert: true },
  );
}
