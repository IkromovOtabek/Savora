/**
 * Sotuvni o'tgan kun bilan kiritish — faqat telefon do'kon egasi (admin). Web formalar, kassa, «Sotildi»,
 * tez sotuv va mobil API shu yagona qoidadan foydalanadi; vaqt yadroga `writeSales({ at })` bilan beriladi
 * (sotuv, to'lov va ombor tarixi shu kunga tushadi). Sof funksiyalar — brauzerda ham ishlaydi.
 */
import type { Role } from '../session';
import type { Dict } from '../i18n/dict';
import { isPhoneShop } from '../businessTypes';
import { localDateKey } from '../gs1';

/** Eng eski ruxsat etilgan kun — adashib yozilgan yildan (0202, 1926) himoya */
export const SALE_DAY_MIN = '2020-01-01';

export type SaleDayError = 'denied' | 'bad' | 'future';

export function canBackdateSale(user: { role: Role }, org: { businessType?: string }): boolean {
  return user.role === 'admin' && isPhoneShop(org);
}

/**
 * `YYYY-MM-DD` → sotuv vaqti. Bo'sh yoki bugun — `at` yo'q (oddiy sotuv, hozirgi vaqt); o'tgan kun — o'sha kun,
 * hozirgi soat bilan (bir kunga kiritilgan sotuvlar kiritilish tartibida turadi). Kelajak va noto'g'ri sana — xato.
 */
export function resolveSaleDay(raw: unknown, allowed: boolean, now: Date = new Date()): { ok: true; at?: Date } | { ok: false; error: SaleDayError } {
  if (raw === undefined || raw === null || raw === '') return { ok: true };
  const m = typeof raw === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim()) : null;
  if (!m) return { ok: false, error: 'bad' };
  const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
  const key = m[0];
  if (localDateKey(at) !== key || key < SALE_DAY_MIN) return { ok: false, error: 'bad' };
  const today = localDateKey(now);
  if (key === today) return { ok: true };
  if (key > today) return { ok: false, error: 'future' };
  if (!allowed) return { ok: false, error: 'denied' };
  return { ok: true, at };
}

export function saleDayErrorText(e: SaleDayError, d: Dict): string {
  return d.sales.saleDay[e];
}
