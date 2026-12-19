/**
 * Sotuv targetlari (reja) — sof funksiyalar (tests/reportsPure.test.ts).
 *
 * Fakt = oy ichidagi bekor qilinmagan sotuvlar Σ totalAmount (qisman qaytarishdan keyingi qiymat — «Sotuv summasi»
 * bilan bir qoida); filial berilsa — shu filial, sotuvchi berilsa — shu sotuvchi (Sale.soldBy). Oy — Toshkent vaqti.
 * Prognoz (joriy oy) = fakt × oydagi kunlar / o'tgan kunlar (bugun ham kiradi); o'tgan oy — fakt o'zi; kelajak oy — 0.
 * «Hozirgacha reja» = reja × o'tgan kunlar / oydagi kunlar.
 */
import { tashkentDayKey } from '../period';

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isMonthKey(v: unknown): v is string {
  return typeof v === 'string' && MONTH_RE.test(v) && Number(v.slice(0, 4)) >= 2000;
}

/** Toshkent bo'yicha joriy oy — YYYY-MM */
export function currentMonthKey(now = new Date()): string {
  return tashkentDayKey(now).slice(0, 7);
}

export function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + delta;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

export function daysInMonth(ym: string): number {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Oyning o'tgan kunlari (bugun ham): o'tgan oy — hammasi, kelajak — 0 */
export function elapsedDays(ym: string, now = new Date()): number {
  const cur = currentMonthKey(now);
  if (ym < cur) return daysInMonth(ym);
  if (ym > cur) return 0;
  return Number(tashkentDayKey(now).slice(8, 10));
}

export interface TargetScope {
  branchId?: string | null;
  seller?: string | null;
}

/** Oy sotuvlari (filial × sotuvchi bo'yicha yig'ilgan) → target fakti */
export function targetFact(groups: readonly { branchId: string; soldBy: string; revenue: number }[], t: TargetScope): number {
  let sum = 0;
  for (const g of groups) {
    if (t.branchId && g.branchId !== t.branchId) continue;
    if (t.seller && g.soldBy !== t.seller) continue;
    sum += g.revenue;
  }
  return sum;
}

export interface TargetProgress {
  target: number;
  fact: number;
  /** Bajarilish, % (bir kasr xona); reja 0 — null */
  pct: number | null;
  left: number;
  forecast: number;
  forecastPct: number | null;
  /** Bugungacha bo'lishi kerak bo'lgan fakt (bir tekis sur'atda) */
  planToDate: number;
  days: number;
  elapsed: number;
}

const pct = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 1000) / 10 : null);

export function targetProgress(target: number, fact: number, ym: string, now = new Date()): TargetProgress {
  const days = daysInMonth(ym);
  const elapsed = elapsedDays(ym, now);
  const forecast = elapsed === 0 ? 0 : elapsed >= days ? fact : Math.round((fact * days) / elapsed);
  return {
    target,
    fact,
    pct: pct(fact, target),
    left: Math.max(0, target - fact),
    forecast,
    forecastPct: pct(forecast, target),
    planToDate: Math.round((target * elapsed) / days),
    days,
    elapsed,
  };
}

export interface TargetLike {
  branchId: string | null;
  seller: string | null;
}

/**
 * Kim qaysi targetni ko'radi: egasi — hammasi (vidjetda — sotuvchisizlar); filial login — faqat o'z filiali
 * targetlari (vidjetda — filial umumiy va o'zining shaxsiy targeti). Do'kon bo'yicha (filialsiz) target filialga ko'rinmaydi.
 */
export function visibleTargets<T extends TargetLike>(
  list: readonly T[],
  user: { role: string; branchId?: string | null; username: string },
  mode: 'page' | 'widget',
): T[] {
  const rank = (t: T) => (t.branchId ? 1 : 0) * 2 + (t.seller ? 1 : 0);
  const out = list.filter((t) => {
    if (user.role === 'admin') return mode === 'page' || !t.seller;
    if (!user.branchId || t.branchId !== user.branchId) return false;
    return mode === 'page' || !t.seller || t.seller === user.username;
  });
  return out.sort((a, b) => rank(a) - rank(b));
}
