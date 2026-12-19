import type { WebhookEvent } from '../api/scopes';

/**
 * Webhook hodisasini chiqarish — sotuv/buyurtma/mahsulot kodidan chaqiriladigan YAGONA kirish nuqtasi.
 *  - Fon rejimida (await qilinmaydi): chaqiruvchi tranzaksiyasi hech qachon kutmaydi va xato olmaydi;
 *  - faqat navbatga yoziladi (lib/webhooks/outbox.ts), yuborishni cron bajaradi;
 *  - modul dinamik yuklanadi (aylanma import yo'q: models/tenant/Product → emit → outbox → masterDb).
 * Testlarda (vitest) o'chiq — `globalThis.__savoraWebhooksInTests = true` bilan yoqiladi.
 */
function disabled(): boolean {
  if ((globalThis as { __savoraWebhooksInTests?: boolean }).__savoraWebhooksInTests) return false;
  return process.env.NODE_ENV === 'test' || !!process.env.VITEST || process.env.NEXT_PHASE === 'phase-production-build';
}

/** Oxirgi fon yozuvi (testlar kutishi uchun) */
let last: Promise<unknown> = Promise.resolve();
export function webhooksSettled(): Promise<unknown> {
  return last;
}

export function emitWebhook(dbName: string | undefined | null, event: WebhookEvent, data: unknown): void {
  if (!dbName || disabled()) return;
  last = import('./outbox')
    .then((m) => m.enqueueEvent(dbName, event, data))
    .catch(() => { /* enqueueEvent o'zi logError qiladi */ });
}

// ── Mahsulot o'zgarishlari (models/tenant/Product.ts ilgaklari) ────────────────
// Bir do'konning ketma-ket yozuvlari bitta to'plamga yig'iladi (debounce) — kassa ketma-ket sotsa ham har mahsulot
// bo'yicha bitta hodisa. Qoldiq maydonlari tegilgan bo'lsa — qo'shimcha `stock.changed`.
const DEBOUNCE_MS = 2000;
const MAX_WAIT_MS = 10_000;
const MAX_IDS = 500;
type Pending = { timer: ReturnType<typeof setTimeout>; since: number; ids: Map<string, boolean> };
const pending = new Map<string, Pending>();

/** Ilgak filtridan mahsulot id'lari: { _id: x } yoki { _id: { $in: [...] } } */
export function idsFromFilter(filter: unknown): string[] {
  const id = (filter as { _id?: unknown } | null | undefined)?._id;
  if (id === undefined || id === null) return [];
  const one = (v: unknown) => (typeof v === 'string' || (typeof v === 'object' && v !== null && 'toHexString' in v) ? String(v) : null);
  if (typeof id === 'object' && id !== null && '$in' in id && Array.isArray((id as { $in: unknown[] }).$in)) {
    return (id as { $in: unknown[] }).$in.map(one).filter((x): x is string => !!x && /^[a-f0-9]{24}$/i.test(x));
  }
  const s = one(id);
  return s && /^[a-f0-9]{24}$/i.test(s) ? [s] : [];
}

const STOCK_FIELDS = /"(quantity|soldQuantity|status|branchId|trackQuantity)"|\$(quantity|soldQuantity)\b/;

/** Yangilash ifodasi qoldiqqa tegadimi (pipeline ham) */
export function updateTouchesStock(update: unknown): boolean {
  if (!update) return false;
  try {
    return STOCK_FIELDS.test(JSON.stringify(update));
  } catch {
    return true;
  }
}

export function markProductsChanged(dbName: string | undefined | null, ids: string[], stock: boolean): void {
  if (!dbName || !ids.length || disabled()) return;
  const now = Date.now();
  const prev = pending.get(dbName);
  const merged = prev?.ids ?? new Map<string, boolean>();
  for (const id of ids) {
    if (merged.size >= MAX_IDS && !merged.has(id)) break;
    merged.set(id, (merged.get(id) ?? false) || stock);
  }
  if (prev && prev.since + MAX_WAIT_MS - now <= DEBOUNCE_MS) return; // mavjud taymer o'z vaqtida ishlaydi
  if (prev) clearTimeout(prev.timer);
  const t = setTimeout(() => {
    const p = pending.get(dbName);
    pending.delete(dbName);
    if (!p) return;
    last = import('./products')
      .then((m) => m.flushProductEvents(dbName, p.ids))
      .catch(() => { /* flush o'zi logError qiladi */ });
  }, DEBOUNCE_MS);
  if (typeof t === 'object' && t && 'unref' in t) t.unref();
  pending.set(dbName, { timer: t, since: prev?.since ?? now, ids: merged });
}
