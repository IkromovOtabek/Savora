/**
 * Server narxlash (onlayn sotuv): aksiyalar, mijoz darajasi, bonus, promokod — POST /api/mobile/pos/price.
 * Sotuv POST'ida `pricing: { v: 1, ... }` yuboriladi; server jamini qayta hisoblaydi, farq bo'lsa 409 priceChanged.
 * Oflayn sotuvda aksiya/bonus qo'llanmaydi (eski hisob).
 */
import { api } from './api';

export interface PriceLine {
  productId: string;
  listTotal: number;
  total: number;
  promoDiscount: number;
  tierDiscount: number;
  promos: { name: string; amount: number }[];
  bonus: number;
}

export interface PriceQuote {
  total: number;
  subtotal: number;
  promoTotal: number;
  tierPercent: number;
  tierTotal: number;
  bonusMax: number;
  bonusUsed: number;
  rounding: number;
  promos: { name: string; amount: number; code?: string }[];
  lines: PriceLine[];
  redeemEnabled: boolean;
  customer: { id: string; name: string; phone: string; balance: number; tierPercent: number; cashbackPercent: number; cardNo?: string } | null;
}

export interface PriceRequest {
  items: { productId: string; qty?: number }[];
  customerId?: string;
  customerPhone?: string;
  promoCode?: string;
  bonus?: number;
}

export function fetchPrice(req: PriceRequest): Promise<PriceQuote> {
  return api<PriceQuote>('/api/mobile/pos/price', { method: 'POST', body: req });
}

/** Sotuv POST'idagi narxlash tanlovi (server shu bilan qayta hisoblaydi) */
export function pricingField(req: PriceRequest) {
  return { v: 1 as const, ...(req.customerId ? { customerId: req.customerId } : {}), ...(req.promoCode ? { promoCode: req.promoCode } : {}), ...(req.bonus ? { bonus: req.bonus } : {}) };
}

/** Sodiqlik kartasi kodi (LC + 10 raqam; kichik harf ham) — web lib/loyalty/ops parseCardCode bilan bir xil */
export function parseCardCode(raw: string): string | null {
  const v = raw.trim().toUpperCase();
  return /^LC\d{10}$/.test(v) ? v : null;
}

export interface CardLookup {
  customer: { id: string; name: string; phone: string; cardNo?: string };
  loyalty: { enabled: boolean; redeemEnabled: boolean; balance: number; tierPercent: number; cashbackPercent: number };
}

export function lookupCard(code: string): Promise<CardLookup> {
  return api<CardLookup>(`/api/mobile/customers/loyalty?code=${encodeURIComponent(code)}`);
}
