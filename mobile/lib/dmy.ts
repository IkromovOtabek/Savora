import { digits } from './format';

/** Qo'lda yoziladigan sana: "KK.OO.YYYY" ↔ "YYYY-MM-DD" */

/** "05.11.2026" → "2026-11-05"; noto'g'ri — null */
export function dmyToIso(v: string): string | null {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(v.trim());
  if (!m) return null;
  const [dd, mm, yyyy] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(yyyy, mm - 1, dd));
  return dt.getUTCFullYear() === yyyy && dt.getUTCMonth() === mm - 1 && dt.getUTCDate() === dd ? `${m[3]}-${m[2]}-${m[1]}` : null;
}
/** Kun kaliti "2026-11-05" → "05.11.2026" */
export function dayToDmy(v: string): string {
  return v.split('-').reverse().join('.');
}
/** Yozish paytida nuqtalarni o'zi qo'yadi: 05112026 → 05.11.2026 */
export function maskDmy(v: string): string {
  const x = digits(v).slice(0, 8);
  return [x.slice(0, 2), x.slice(2, 4), x.slice(4, 8)].filter(Boolean).join('.');
}
