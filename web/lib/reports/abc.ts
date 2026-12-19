/**
 * ABC va XYZ tahlil — sof funksiyalar (DB'siz, tests/reportsAbc.test.ts).
 *
 * ABC: tovarlar tanlangan ko'rsatkich (soni / tushum / yalpi foyda) bo'yicha kamayish tartibida; har tovarning ulushi
 * va jamlangan ulushi. Sinf — tovardan OLDINGI jamlangan ulush bo'yicha: < 80% → A, < 95% → B, qolgani → C
 * (standart 80/15/5). Shunda 80% chegarasini kesib o'tgan tovar A'da qoladi, yagona tovar — doim A.
 * Teng qiymatli tovarlar bir sinfga tushadi (guruhning birinchisi bo'yicha) — tartib tasodifi sinfni o'zgartirmaydi.
 * Qiymati 0 yoki manfiy (zararli foyda) tovarlar — C, jamlangan ulushga qo'shilmaydi; ulush musbat jami bo'yicha.
 * Hisob butun sonlarda (miqdor 0.001 aniqlikda ×1000) — float qoldig'i chegarada sinfni buzmaydi.
 *
 * XYZ: haftalik sotuv sonining variatsiya koeffitsienti CV = σ / o'rtacha (populyatsiya σ, nol haftalar ham kiradi):
 * < 10% → X (barqaror), < 25% → Y, ≥ 25% → Z (tasodifiy). Kamida XYZ_MIN_WEEKS to'liq hafta bo'lmasa — hisoblanmaydi.
 */

export type AbcClass = 'A' | 'B' | 'C';
export type XyzClass = 'X' | 'Y' | 'Z';

export const ABC_A = 80;
export const ABC_B = 95;
export const XYZ_X = 10;
export const XYZ_Y = 25;
export const XYZ_MIN_WEEKS = 4;
export const WEEK_MS = 7 * 86_400_000;

const SCALE = 1000;
const toInt = (v: number) => Math.round((Number.isFinite(v) ? v : 0) * SCALE);

export interface AbcInput<K> {
  key: K;
  value: number;
  /** Teng qiymatda barqaror tartib uchun (nom) */
  label: string;
}

export interface AbcRow<K> {
  key: K;
  value: number;
  /** Ulush, % (musbat jami bo'yicha; manfiy qiymatda manfiy) */
  share: number;
  /** Jamlangan ulush, % (shu tovar bilan birga) */
  cumShare: number;
  cls: AbcClass;
}

function pct(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 10000) / 100 : 0;
}

export function classifyAbc<K>(items: readonly AbcInput<K>[]): { rows: AbcRow<K>[]; total: number; counts: Record<AbcClass, number> } {
  const sorted = [...items].sort((a, b) => toInt(b.value) - toInt(a.value) || a.label.localeCompare(b.label));
  const totalInt = sorted.reduce((s, x) => s + Math.max(0, toInt(x.value)), 0);
  const counts: Record<AbcClass, number> = { A: 0, B: 0, C: 0 };
  const rows: AbcRow<K>[] = [];
  let cum = 0;
  let groupValue: number | null = null;
  let groupCls: AbcClass = 'A';
  for (const it of sorted) {
    const v = toInt(it.value);
    let cls: AbcClass;
    if (v <= 0 || totalInt <= 0) cls = 'C';
    else if (groupValue === v) cls = groupCls;
    else {
      // prevCum / total < 80% ⇔ prevCum × 100 < 80 × total (butun sonlarda)
      cls = cum * 100 < ABC_A * totalInt ? 'A' : cum * 100 < ABC_B * totalInt ? 'B' : 'C';
      groupValue = v;
      groupCls = cls;
    }
    if (v > 0) cum += v;
    counts[cls] += 1;
    rows.push({ key: it.key, value: it.value, share: pct(v, totalInt), cumShare: pct(cum, totalInt), cls });
  }
  return { rows, total: totalInt / SCALE, counts };
}

/** Haftalik miqdorlar (eng eskidan yangiga yoki teskari — farqi yo'q) → CV va sinf; kam hafta yoki o'rtacha 0 — null */
export function classifyXyz(weekly: readonly number[]): { cv: number; cls: XyzClass } | null {
  if (weekly.length < XYZ_MIN_WEEKS) return null;
  const n = weekly.length;
  const mean = weekly.reduce((s, x) => s + x, 0) / n;
  if (!(mean > 0)) return null;
  const variance = weekly.reduce((s, x) => s + (x - mean) ** 2, 0) / n;
  const cv = Math.round((Math.sqrt(variance) / mean) * 10000) / 100;
  return { cv, cls: cv < XYZ_X ? 'X' : cv < XYZ_Y ? 'Y' : 'Z' };
}

/**
 * XYZ oynasi: davr oxiridan orqaga butun haftalar. `firstSale` — tanlangan sotuvlarning eng eskisi
 * («Hammasi» davrida boshlanish shu). Eski to'liq bo'lmagan bo'lak tashlanadi.
 */
export function xyzWindow(start: Date, end: Date, firstSale: Date | null): { weeks: number; from: Date } {
  const s = Math.max(start.getTime(), firstSale ? firstSale.getTime() : end.getTime());
  const weeks = Math.max(0, Math.floor((end.getTime() - s) / WEEK_MS));
  return { weeks, from: new Date(end.getTime() - weeks * WEEK_MS) };
}

/** Sotuv lahzasi → hafta indeksi (0 — eng oxirgi hafta); oynadan tashqarida — -1 */
export function weekIndex(at: Date, end: Date, weeks: number): number {
  const i = Math.floor((end.getTime() - at.getTime()) / WEEK_MS);
  return i >= 0 && i < weeks ? i : -1;
}

/** Hafta indekslari bo'yicha yig'indilar → to'liq massiv (sotuvsiz haftalar 0) */
export function weeklySeries(buckets: readonly { week: number; qty: number }[], weeks: number): number[] {
  const out = new Array<number>(weeks).fill(0);
  for (const b of buckets) if (b.week >= 0 && b.week < weeks) out[b.week] += b.qty;
  return out;
}
