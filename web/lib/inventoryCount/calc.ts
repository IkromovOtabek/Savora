/**
 * Inventarizatsiya — sof hisob qoidalari (client va server bir xil ishlatadi, DB importi yo'q).
 *
 * BIR VAQTDA SOTUV QOIDASI (sanoq paytida do'kon ishlayveradi):
 *   Har qator sanalganda (skaner/qo'lda) server o'sha paytdagi hisobdagi qoldiqni `bookQty` ga yozadi.
 *   Farq = sanalgan − bookQty, ya'ni «sanagan paytdagi jismoniy va hisobdagi qoldiq farqi».
 *   Sanoqdan keyingi har qanday harakat (sotuv, qaytarish, kirim) jismoniy va hisobdagi qoldiqni bir xil
 *   o'zgartiradi, shuning uchun qo'llashda omborga aynan shu FARQ (delta) qo'shiladi/ayriladi — farq
 *   saqlanadi, sanoqdan keyingi sotuv «yo'qolgan» bo'lib qolmaydi va ikki marta ayrilmaydi.
 *   (Oddiy «sanalgan − qo'llash paytidagi qoldiq» usuli sanoqdan keyin sotilganni ham kamomad deb chiqarardi.)
 *
 *   To'liq sanoqda umuman sanalmagan qator = 0 dona: farq = −(qo'llash paytidagi qoldiq), ya'ni hozir hisobda
 *   turgan, lekin topilmagan tovar to'liq kamomad. Qisman sanoqda sanalmagan qator omborga ta'sir qilmaydi.
 *   Kamomad qo'llash paytidagi qoldiqdan katta bo'lsa (shu orada sotib bo'lingan) — qoldiqqacha qisqaradi
 *   (`clamped`), qoldiq manfiy bo'lmaydi.
 */
import { getStockQty } from '../productQuantity';
import { isValidQty, priceTimesQty, roundQty, QTY_MAX } from '../qty';

/** Sanoqqa kiradigan holatlar: sotuvda, yoki sanaladigan tovar tugagan («Sotilgan», qoldiq 0) */
export interface StockLike {
  trackQuantity?: boolean;
  quantity?: number;
  soldQuantity?: number;
  status?: string;
  kind?: string | null;
}

/** Xizmat/to'plam sanalmaydi (o'z qoldig'i yo'q) */
export function isCountable(p: { kind?: string | null }): boolean {
  return p.kind !== 'service' && p.kind !== 'bundle';
}

/**
 * Sanoq uchun hisobdagi qoldiq: sotuvda — jismoniy qoldiq; sanaladigan va «Sotilgan» (tugagan) — 0..;
 * nuqsonli / berilgan / o'chirilgan — 0 (sanoqqa ta'sir qilmaydi).
 */
export function bookStock(p: StockLike | null | undefined): number {
  if (!p || !isCountable(p)) return 0;
  if (p.status === 'in_stock') return getStockQty({ trackQuantity: !!p.trackQuantity, quantity: p.quantity ?? 0, soldQuantity: p.soldQuantity ?? 0, status: 'in_stock', kind: p.kind });
  if (p.trackQuantity && p.status === 'sold') return getStockQty({ trackQuantity: true, quantity: p.quantity ?? 0, soldQuantity: p.soldQuantity ?? 0, status: 'sold', kind: p.kind });
  return 0;
}

/**
 * Sanalgan miqdor yaroqlimi: 0 (topilmadi) mumkin; IMEI/dona (son yuritilmaydi) — faqat 0 yoki 1;
 * sanaladiganda — birlikka mos (dona — butun, kg — ≤3 xona).
 */
export function isValidCount(qty: number, p: { trackQuantity?: boolean; unit?: string | null }): boolean {
  if (!Number.isFinite(qty) || qty < 0 || qty > QTY_MAX) return false;
  if (qty === 0) return true;
  if (!p.trackQuantity) return qty === 1;
  return isValidQty(qty, p.unit);
}

export interface DiffLine {
  countedQty?: number | null;
  bookQty?: number | null;
}

/**
 * Qator farqi. Sanalgan — sanalgan − bookQty; sanalmagan: to'liq sanoqda −liveQty (hammasi kamomad),
 * qisman sanoqda — null (omborga ta'sir qilmaydi).
 */
export function lineDiff(line: DiffLine, opts: { full: boolean; liveQty: number }): number | null {
  if (line.countedQty !== null && line.countedQty !== undefined) {
    return roundQty(line.countedQty - (line.bookQty ?? 0));
  }
  if (!opts.full) return null;
  return roundQty(0 - Math.max(0, opts.liveQty));
}

/** Farq qiymati (butun so'm, ishorasi bilan): −2 × 1500 = −3000 */
export function diffValue(diff: number, price: number): number {
  if (!diff || !(price > 0)) return 0;
  const v = priceTimesQty(price, Math.abs(diff));
  return diff < 0 ? -v : v;
}

export interface AktLine {
  diff: number | null;
  costPrice: number;
  salePrice: number;
  counted: boolean;
}

export interface AktTotals {
  lines: number;
  counted: number;
  diffLines: number;
  shortageQty: number;
  surplusQty: number;
  shortageCost: number;
  surplusCost: number;
  shortageSale: number;
  surplusSale: number;
}

export const EMPTY_TOTALS: AktTotals = {
  lines: 0, counted: 0, diffLines: 0, shortageQty: 0, surplusQty: 0, shortageCost: 0, surplusCost: 0, shortageSale: 0, surplusSale: 0,
};

/**
 * Farq akti jamlari. Miqdorlar birliklar aralash bo'lsa ham jami son sifatida (ma'lumot uchun),
 * qiymatlar — har qatorda butun so'mga yaxlitlangan qiymatlar yig'indisi (hujjatdagi qatorlar bilan bir xil).
 * Kamomad qiymatlari musbat son sifatida qaytadi.
 */
export function aktTotals(lines: readonly AktLine[]): AktTotals {
  const t = { ...EMPTY_TOTALS };
  for (const l of lines) {
    t.lines += 1;
    if (l.counted) t.counted += 1;
    const diff = l.diff ?? 0;
    if (!diff) continue;
    t.diffLines += 1;
    if (diff < 0) {
      t.shortageQty = roundQty(t.shortageQty - diff);
      t.shortageCost += -diffValue(diff, l.costPrice);
      t.shortageSale += -diffValue(diff, l.salePrice);
    } else {
      t.surplusQty = roundQty(t.surplusQty + diff);
      t.surplusCost += diffValue(diff, l.costPrice);
      t.surplusSale += diffValue(diff, l.salePrice);
    }
  }
  return t;
}

/** Sof natija (ortiqcha − kamomad), kelish va sotuv narxida */
export function netTotals(t: AktTotals): { cost: number; sale: number } {
  return { cost: t.surplusCost - t.shortageCost, sale: t.surplusSale - t.shortageSale };
}

export type ApplyPlan =
  | { kind: 'none' }
  /** Kamomad: `qty` hisobdan chiqadi (clamped — qoldiq yetmagani uchun qisqartirilgan) */
  | { kind: 'shortage'; qty: number; clamped: boolean }
  /** Ortiqcha: sanaladigan tovar qoldig'i `qty` ga ortadi */
  | { kind: 'surplus'; qty: number }
  /** Qo'llab bo'lmaydi (IMEI dona sotilgan/nuqsonli, tovar holati o'zgargan) — akt qatorida belgilanadi */
  | { kind: 'skip' };

/**
 * Farqni joriy mahsulot holatiga qo'llash rejasi (qo'llash paytida, har qator uchun):
 *  - kamomad: min(|farq|, hozirgi qoldiq); qoldiq 0 — skip (clamped);
 *  - ortiqcha: faqat sanaladigan va «Sotuvda»/«Sotilgan» tovar; IMEI dona (1 nusxa) ortiqcha bo'lmaydi.
 */
export function planApply(diff: number | null, p: StockLike | null | undefined): ApplyPlan {
  if (!diff) return { kind: 'none' };
  if (!p || !isCountable(p)) return { kind: 'skip' };
  if (diff < 0) {
    const need = roundQty(-diff);
    const available = bookStock(p);
    if (!(available > 0)) return { kind: 'skip' };
    if (p.status !== 'in_stock') return { kind: 'skip' };
    const qty = Math.min(need, available);
    return { kind: 'shortage', qty: roundQty(qty), clamped: qty < need };
  }
  if (!p.trackQuantity) return { kind: 'skip' };
  if (p.status !== 'in_stock' && p.status !== 'sold') return { kind: 'skip' };
  return { kind: 'surplus', qty: roundQty(diff) };
}
