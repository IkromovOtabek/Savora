/**
 * Ochiq REST API v1 ruxsatlari (scope) va webhook hodisalari — client'da ham ishlaydi (DB importi yo'q).
 * Hujjat: docs/API_V1.md, sahifa /developers.
 */
export const API_SCOPES = [
  'products:read',
  'stock:read',
  'customers:read',
  'customers:write',
  'sales:read',
  'orders:write',
] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export function isApiScope(v: unknown): v is ApiScope {
  return typeof v === 'string' && (API_SCOPES as readonly string[]).includes(v);
}

/** Tashqi tizimga yuboriladigan hodisalar */
export const WEBHOOK_EVENTS = [
  'sale.created',
  'sale.returned',
  'product.updated',
  'stock.changed',
  'order.created',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export function isWebhookEvent(v: unknown): v is WebhookEvent {
  return typeof v === 'string' && (WEBHOOK_EVENTS as readonly string[]).includes(v);
}

/** Bir do'konga ko'pi bilan */
export const MAX_API_KEYS = 10;
export const MAX_WEBHOOKS = 5;
/** Kalit uchun standart limit: daqiqasiga so'rov */
export const DEFAULT_RATE_PER_MIN = 120;
export const MAX_RATE_PER_MIN = 600;
