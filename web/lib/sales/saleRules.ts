/**
 * Sotuv qoidalari (do'kon sozlamasi «Sotuv», ShopSettings.sale) — sof funksiyalar, DB importi yo'q:
 * kassa (client), server yadrosi (lib/sales/createSales) va mobil bir xil hisoblaydi.
 *
 *  - Chek jamini yaxlitlash: yo'q / 100 / 500 / 1000 so'm; pastga yoki eng yaqiniga. Farq sotuv qatorlariga
 *    `roundingAdjustment` (ishorali, so'm) bo'lib yoziladi va `totalAmount` ichida bo'ladi — shuning uchun foyda,
 *    kassa, qarz va qaytarish (mutanosib `totalAmount` bo'yicha) so'mma-so'm mos keladi.
 *  - Sotuvda narxni erkin o'zgartirish (yoqiq — huquq bo'yicha, o'chiq — hech kim narxni oshirolmaydi/almashtirolmaydi).
 *  - Tannarxdan arzon sotishni taqiqlash.
 *  - Minus qoldiq (sanaladigan tovar qoldig'idan ko'p sotish).
 * Sukut bo'yicha hammasi avvalgi xulq: yaxlitlash yo'q, narx huquq bo'yicha, tannarx tekshirilmaydi, minus yo'q.
 */
import { allocateDiscount } from '../posCart';
import { priceTimesQty } from '../qty';

export const ROUNDING_STEPS = [0, 100, 500, 1000] as const;
export type RoundingStep = (typeof ROUNDING_STEPS)[number];
export const ROUNDING_MODES = ['down', 'nearest'] as const;
export type RoundingMode = (typeof ROUNDING_MODES)[number];

/** Bazadagi ko'rinishi (hammasi ixtiyoriy — eski hujjatlar) */
export interface StoredSaleRules {
  roundingStep?: number;
  roundingMode?: string;
  allowPriceChange?: boolean;
  forbidBelowCost?: boolean;
  allowNegativeStock?: boolean;
}

export interface SaleRules {
  roundingStep: RoundingStep;
  roundingMode: RoundingMode;
  allowPriceChange: boolean;
  forbidBelowCost: boolean;
  allowNegativeStock: boolean;
}

export const DEFAULT_SALE_RULES: SaleRules = {
  roundingStep: 0,
  roundingMode: 'down',
  allowPriceChange: true,
  forbidBelowCost: false,
  allowNegativeStock: false,
};

export function isRoundingStep(v: unknown): v is RoundingStep {
  return typeof v === 'number' && (ROUNDING_STEPS as readonly number[]).includes(v);
}

/** Saqlangan (yoki yo'q) qiymat → to'liq qoidalar; noma'lum qiymat — sukut */
export function saleRulesOf(s?: StoredSaleRules | null): SaleRules {
  const d = DEFAULT_SALE_RULES;
  return {
    roundingStep: isRoundingStep(s?.roundingStep) ? s.roundingStep : d.roundingStep,
    roundingMode: s?.roundingMode === 'nearest' ? 'nearest' : 'down',
    allowPriceChange: typeof s?.allowPriceChange === 'boolean' ? s.allowPriceChange : d.allowPriceChange,
    forbidBelowCost: s?.forbidBelowCost === true,
    allowNegativeStock: s?.allowNegativeStock === true,
  };
}

export interface RoundedTotal {
  /** Yaxlitlangan jami (mijoz to'laydigan) */
  total: number;
  /** total − asl jami: pastga — manfiy, yuqoriga — musbat; yaxlitlash yo'q — 0 */
  adjustment: number;
}

/**
 * Chek jamini yaxlitlash. Pastga: 12 340 → 12 000 (1000 qadam). Eng yaqini: yarmi yuqoriga (12 500 → 13 000).
 * Natija 0 yoki manfiy bo'lsa (jami qadamdan kichik, pastga) — yaxlitlanmaydi.
 */
export function roundTotal(total: number, rules: Pick<SaleRules, 'roundingStep' | 'roundingMode'>): RoundedTotal {
  const step = rules.roundingStep;
  const t = Math.round(total);
  if (!step || !(t > 0)) return { total: t, adjustment: 0 };
  const rounded = rules.roundingMode === 'nearest' ? Math.floor((t + step / 2) / step) * step : Math.floor(t / step) * step;
  if (!(rounded > 0)) return { total: t, adjustment: 0 };
  return { total: rounded, adjustment: rounded - t };
}

/**
 * Yaxlitlash farqini qatorlarga taqsimlash (yig'indi = farq, butun so'm).
 * Manfiy farq — chegirma kabi (lib/posCart allocateDiscount: hech bir qator manfiyga tushmaydi);
 * musbat farq — summasiga mutanosib, qolgan so'mlar katta qatorlardan boshlab.
 */
export function allocateRounding(lineTotals: readonly number[], adjustment: number): number[] {
  const adj = Math.round(adjustment);
  if (!adj || !lineTotals.length) return lineTotals.map(() => 0);
  if (adj < 0) return allocateDiscount([...lineTotals], -adj).map((n) => (n ? -n : 0));
  const sum = lineTotals.reduce((s, n) => s + Math.max(0, n), 0);
  if (sum <= 0) return lineTotals.map((_, i) => (i === 0 ? adj : 0));
  const parts = lineTotals.map((n) => Math.floor((Math.max(0, n) * adj) / sum));
  let rest = adj - parts.reduce((s, n) => s + n, 0);
  const order = lineTotals.map((n, i) => ({ i, n })).sort((a, b) => b.n - a.n || a.i - b.i);
  for (let k = 0; rest > 0; k = (k + 1) % order.length, rest -= 1) parts[order[k].i] += 1;
  return parts;
}

/**
 * Mobil/oflayn: qurilma yuborgan yaxlitlash farqi joriy qoidaga mosmi — `total − adjustment` (yaxlitlashdan oldingi)
 * yaxlitlanganda aynan `total` chiqishi shart. Mos — farq qaytadi; mos emas — null.
 */
export function checkRoundingAdjustment(total: number, adjustment: unknown, rules: Pick<SaleRules, 'roundingStep' | 'roundingMode'>): number | null {
  if (adjustment == null || adjustment === 0 || adjustment === '') return 0;
  const adj = typeof adjustment === 'number' ? adjustment : Number(adjustment);
  if (!Number.isInteger(adj) || !rules.roundingStep || Math.abs(adj) >= rules.roundingStep) return null;
  const r = roundTotal(total - adj, rules);
  return r.total === total && r.adjustment === adj ? adj : null;
}

/** Qator tannarxi (lib/saleProfit saleCost bilan bir qoida): xarid narxi × miqdor, butun so'm */
export function lineCost(purchasePrice: number | null | undefined, qty: number): number {
  return purchasePrice && purchasePrice > 0 ? priceTimesQty(purchasePrice, qty) : 0;
}

/**
 * Qator tannarxdan arzonmi. Pastga yaxlitlash (do'kon qoidasi) hisobga olinmaydi — faqat narx va chegirma.
 * Tannarxi noma'lum (0) tovar tekshirilmaydi.
 */
export function isBelowCost(line: { total: number; roundingAdjustment?: number; purchasePrice?: number | null; qty: number }): boolean {
  const cost = lineCost(line.purchasePrice, line.qty);
  if (!(cost > 0)) return false;
  const beforeRounding = line.total - Math.min(0, line.roundingAdjustment ?? 0);
  return beforeRounding < cost;
}
