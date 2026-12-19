/**
 * Aksiyalar dvigateli — SOF funksiyalar (DB importi yo'q): kassa (client ko'rinishi), server yadrosi
 * (lib/sales/pricing → app/actions/pos.ts, mobil API) bir xil hisoblaydi. Server doim qayta hisoblaydi —
 * client jamiga ishonilmaydi.
 *
 * Aksiya turlari:
 *   percent — tovar/turkum/brendga N% chegirma (qator jamidan, butun so'm);
 *   amount  — har donaga N so'm chegirma (qator jamidan oshmaydi);
 *   nm      — «N+M»: N dona olsa M dona bepul. Mos donalar narxi bo'yicha kamayish tartibida N+M lik
 *             guruhlarga bo'linadi, har guruhdagi eng arzon M donasi bepul. Chegirma guruhdagi barcha
 *             qatorlarga qiymatiga mutanosib taqsimlanadi (qaytarishda bepul dona «tekin» qolib ketmaydi);
 *   bundle  — to'plam narxi: ko'rsatilgan tovarlar (miqdori bilan) birga — belgilangan narx;
 *   check   — chek darajasi: qator aksiyalaridan keyingi jami chegaradan (threshold) oshsa — N% yoki N so'm.
 *
 * Ustma-ust tushish (stacking) qoidasi — har qatorga ko'pi bilan BITTA qator aksiyasi:
 *   1) ustuvorlik (priority) kattasi birinchi; bir xil ustuvorlikda — eng katta chegirma beradigani;
 *   2) aksiya qo'llangan qatorlar «band» — keyingi aksiyalar faqat bo'sh qatorlarda hisoblanadi;
 *   3) chek aksiyasi (check) — qator aksiyalaridan KEYIN, bittasi (eng ustuvor, keyin eng kattasi).
 * Jamg'arma (daraja) chegirmasi va qo'lda chegirma — lib/sales/pricing.ts da.
 */
import { priceTimesQty } from '../qty';
import { allocateDiscount } from '../posCart';
import { TASHKENT_OFFSET_MS } from '../period';

export const PROMO_TYPES = ['percent', 'amount', 'nm', 'bundle', 'check'] as const;
export type PromoType = (typeof PROMO_TYPES)[number];

/** Dvigatelga beriladigan aksiya (bazadagi Promo hujjatidan lib/promos/ops → toPromoRule) */
export interface PromoRule {
  id: string;
  name: string;
  type: PromoType;
  /** percent: 1–100 (%); amount: har donaga so'm; check: valueKind bo'yicha */
  value?: number;
  /** Faqat check: 'percent' | 'amount' */
  valueKind?: 'percent' | 'amount';
  /** nm: N dona to'lanadi, M dona bepul */
  n?: number;
  m?: number;
  /** bundle: to'plam tarkibi va narxi */
  bundle?: { productId: string; qty: number }[];
  bundlePrice?: number;
  /** check: qator aksiyalaridan keyingi jami shundan kam bo'lmasa */
  threshold?: number;
  /** Mos tovarlar (percent/amount/nm). Uchalasi ham bo'sh — barcha tovarlar */
  productIds?: string[];
  /** Turkumlar — ichki turkumlari bilan yoyilgan holda (lib/promos/ops) */
  categoryIds?: string[];
  brands?: string[];
  priority: number;
  /** Tannarxdan arzon sotishga ruxsat (do'kon «tannarx taqiqi» qoidasi shu aksiya qatorlariga qo'llanmaydi) */
  allowBelowCost?: boolean;
  /** Promokod bilan ishlaydi (kassada kiritilsa) — katta-kichik harf farqi yo'q */
  code?: string;
  /** Chek jami (aksiyagacha) kamida shuncha bo'lsa */
  minCheck?: number;
  /** Bir mijozga necha chek (server tekshiradi — lib/sales/posPricing; dvigatel e'tiborsiz qoldiradi) */
  perCustomerLimit?: number;
  /** Faqat shu mijoz guruhlariga */
  customerGroupIds?: string[];
  /** Jadval (ms, Toshkent kuni chegaralari saqlashda qo'yiladi) */
  startAt?: number | null;
  endAt?: number | null;
  /** Hafta kunlari: 1 — dushanba … 7 — yakshanba (Toshkent); bo'sh — har kuni */
  weekdays?: number[];
  /** Kun ichidagi oraliq, daqiqa (0–1440), [from, to); from > to — yarim tundan o'tadi */
  minuteFrom?: number | null;
  minuteTo?: number | null;
  /** Filiallar; bo'sh — hammasi */
  branchIds?: string[];
}

export interface PromoContext {
  now: Date;
  branchId?: string;
  /** Kassada kiritilgan promokod */
  code?: string;
  customerGroupId?: string;
}

/** Narxlanadigan qator (birlik narxi — ulgurji/qo'lda narx tanlangandan keyin) */
export interface PromoLine {
  productId: string;
  categoryId?: string;
  brand?: string;
  /** Birlik narxi (so'm) */
  unit: number;
  qty: number;
}

export interface AppliedPromo { id: string; name: string; amount: number; code?: string }

export interface LinePromoResult {
  /** Qator aksiyasi chegirmasi (so'm) */
  discount: number;
  promo?: AppliedPromo;
  allowBelowCost: boolean;
}

/** Toshkent vaqti: hafta kuni (1 — dushanba … 7 — yakshanba) va kun boshidan daqiqa */
export function tashkentClock(d: Date): { weekday: number; minute: number } {
  const t = new Date(d.getTime() + TASHKENT_OFFSET_MS);
  const wd = t.getUTCDay();
  return { weekday: wd === 0 ? 7 : wd, minute: t.getUTCHours() * 60 + t.getUTCMinutes() };
}

export function normCode(c?: string | null): string {
  return (c ?? '').trim().toUpperCase();
}

/** Aksiya shu lahzada, shu filialda, shu mijoz/kod bilan amal qiladimi (chek summasi — alohida) */
export function promoActive(p: PromoRule, ctx: PromoContext): boolean {
  const t = ctx.now.getTime();
  if (p.startAt != null && t < p.startAt) return false;
  if (p.endAt != null && t >= p.endAt) return false;
  const { weekday, minute } = tashkentClock(ctx.now);
  if (p.weekdays?.length && !p.weekdays.includes(weekday)) return false;
  const from = p.minuteFrom;
  const to = p.minuteTo;
  if (from != null && to != null && from !== to) {
    const inside = from < to ? minute >= from && minute < to : minute >= from || minute < to;
    if (!inside) return false;
  }
  if (p.branchIds?.length && !(ctx.branchId && p.branchIds.includes(ctx.branchId))) return false;
  if (p.code && normCode(p.code) !== normCode(ctx.code)) return false;
  if (p.customerGroupIds?.length && !(ctx.customerGroupId && p.customerGroupIds.includes(ctx.customerGroupId))) return false;
  return true;
}

/** Tovar aksiya doirasidami (percent/amount/nm) */
export function lineMatches(p: PromoRule, l: Pick<PromoLine, 'productId' | 'categoryId' | 'brand'>): boolean {
  const byProduct = p.productIds?.length ?? 0;
  const byCat = p.categoryIds?.length ?? 0;
  const byBrand = p.brands?.length ?? 0;
  if (!byProduct && !byCat && !byBrand) return true;
  if (byProduct && p.productIds!.includes(l.productId)) return true;
  if (byCat && l.categoryId && p.categoryIds!.includes(l.categoryId)) return true;
  if (byBrand && l.brand) {
    const b = l.brand.trim().toLowerCase();
    if (p.brands!.some((x) => x.trim().toLowerCase() === b)) return true;
  }
  return false;
}

const isWholeQty = (q: number) => Number.isInteger(q) && q > 0;

/**
 * Bitta qator aksiyasini berilgan (bo'sh) qatorlarda hisoblaydi: har qator bo'yicha chegirma (so'm) va
 * aksiya «band qiladigan» qatorlar. Chegirma hech qachon qator jamidan oshmaydi.
 */
export function evaluateLinePromo(
  p: PromoRule,
  lines: readonly PromoLine[],
  free: readonly boolean[],
): { perLine: number[]; claims: boolean[] } {
  const totals = lines.map((l) => priceTimesQty(l.unit, l.qty));
  const perLine = lines.map(() => 0);
  const claims = lines.map(() => false);
  const value = Math.max(0, p.value ?? 0);

  if (p.type === 'percent' || p.type === 'amount') {
    lines.forEach((l, i) => {
      if (!free[i] || totals[i] <= 0 || !lineMatches(p, l)) return;
      const raw = p.type === 'percent'
        ? Math.round((totals[i] * Math.min(value, 100)) / 100)
        : priceTimesQty(Math.round(value), l.qty);
      const disc = Math.max(0, Math.min(raw, totals[i]));
      if (disc > 0) { perLine[i] = disc; claims[i] = true; }
    });
    return { perLine, claims };
  }

  if (p.type === 'nm') {
    const n = Math.floor(p.n ?? 0);
    const m = Math.floor(p.m ?? 0);
    if (n < 1 || m < 1) return { perLine, claims };
    // Butun miqdorli, mos, bo'sh qatorlar donalarga yoyiladi (kasrli — kg — N+M da qatnashmaydi)
    const units: { i: number; price: number }[] = [];
    lines.forEach((l, i) => {
      if (!free[i] || !isWholeQty(l.qty) || l.unit <= 0 || !lineMatches(p, l)) return;
      for (let k = 0; k < l.qty; k++) units.push({ i, price: Math.round(l.unit) });
    });
    // Narx kamayish tartibida; teng narxda — qator tartibida (barqaror)
    units.sort((a, b) => b.price - a.price || a.i - b.i);
    const size = n + m;
    const groups = Math.floor(units.length / size);
    if (groups === 0) return { perLine, claims };
    const share = lines.map(() => 0); // guruhlarga kirgan qiymat (qator bo'yicha)
    let discount = 0;
    for (let g = 0; g < groups; g++) {
      const grp = units.slice(g * size, (g + 1) * size);
      for (const u of grp) share[u.i] += u.price;
      for (const u of grp.slice(n)) discount += u.price;
    }
    const alloc = allocateDiscount(share, discount);
    lines.forEach((_, i) => {
      if (share[i] > 0) { claims[i] = true; perLine[i] = Math.min(alloc[i], totals[i]); }
    });
    return { perLine, claims };
  }

  if (p.type === 'bundle') {
    const items = (p.bundle ?? []).filter((b) => b.productId && b.qty > 0);
    const price = Math.round(p.bundlePrice ?? -1);
    if (!items.length || price < 0) return { perLine, claims };
    // Har tarkib tovari uchun bo'sh qatorlardagi miqdor (bir tovar bir nechta qatorda bo'lishi mumkin)
    let sets = Number.POSITIVE_INFINITY;
    for (const it of items) {
      const have = lines.reduce((s, l, i) => s + (free[i] && l.productId === it.productId && isWholeQty(l.qty) ? l.qty : 0), 0);
      sets = Math.min(sets, Math.floor(have / Math.floor(it.qty)));
    }
    if (!Number.isFinite(sets) || sets < 1) return { perLine, claims };
    // To'plamga kirgan donalar qiymati — qatorlar bo'yicha (birinchi bo'sh qatorlardan)
    const share = lines.map(() => 0);
    for (const it of items) {
      let need = sets * Math.floor(it.qty);
      lines.forEach((l, i) => {
        if (need <= 0 || !free[i] || l.productId !== it.productId || !isWholeQty(l.qty)) return;
        const take = Math.min(need, l.qty);
        share[i] += Math.round(l.unit) * take;
        need -= take;
      });
    }
    const listValue = share.reduce((s, x) => s + x, 0);
    const discount = Math.max(0, listValue - sets * price);
    if (discount <= 0) return { perLine, claims };
    const alloc = allocateDiscount(share, discount);
    lines.forEach((_, i) => {
      if (share[i] > 0) { claims[i] = true; perLine[i] = Math.min(alloc[i], totals[i]); }
    });
    return { perLine, claims };
  }

  return { perLine, claims };
}

/**
 * Qator aksiyalari (percent/amount/nm/bundle) — ustuvorlik va «bitta qatorga bitta aksiya» qoidasi bilan.
 * `subtotal` — aksiyagacha chek jami (minCheck uchun).
 */
export function applyLinePromos(promos: readonly PromoRule[], lines: readonly PromoLine[], ctx: PromoContext): LinePromoResult[] {
  const out: LinePromoResult[] = lines.map(() => ({ discount: 0, allowBelowCost: false }));
  const subtotal = lines.reduce((s, l) => s + priceTimesQty(l.unit, l.qty), 0);
  const pool = promos
    .filter((p) => p.type !== 'check' && promoActive(p, ctx) && subtotal >= (p.minCheck ?? 0))
    .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  const free = lines.map(() => true);
  const levels = [...new Set(pool.map((p) => p.priority))];
  for (const level of levels) {
    let candidates = pool.filter((p) => p.priority === level);
    // Bir xil ustuvorlikda — har qadamda eng katta chegirma beradigani (teng bo'lsa — id tartibi)
    for (;;) {
      let best: { p: PromoRule; perLine: number[]; claims: boolean[]; sum: number } | null = null;
      for (const p of candidates) {
        const r = evaluateLinePromo(p, lines, free);
        const sum = r.perLine.reduce((s, x) => s + x, 0);
        if (sum > 0 && (!best || sum > best.sum)) best = { p, ...r, sum };
      }
      if (!best) break;
      const { p, perLine, claims } = best;
      lines.forEach((_, i) => {
        if (!claims[i]) return;
        // Guruhda qatnashgan qator band (chegirmasi yaxlitlashda 0 bo'lsa ham) — boshqa aksiya ikki marta olmaydi
        free[i] = false;
        out[i] = perLine[i] > 0
          ? { discount: perLine[i], promo: { id: p.id, name: p.name, amount: perLine[i], ...(p.code ? { code: normCode(p.code) } : {}) }, allowBelowCost: !!p.allowBelowCost }
          : { discount: 0, allowBelowCost: !!p.allowBelowCost };
      });
      candidates = candidates.filter((c) => c.id !== p.id);
    }
  }
  return out;
}

/**
 * Chek aksiyasi: qator aksiyalaridan keyingi jami (`afterLines`) bo'yicha — eng ustuvor, keyin eng katta bittasi.
 * Natija `cap` dan oshmaydi (chek jami 0 ga tushmasin — chaqiruvchi beradi).
 */
export function pickCheckPromo(
  promos: readonly PromoRule[],
  afterLines: number,
  listSubtotal: number,
  ctx: PromoContext,
  cap: number,
): AppliedPromo & { allowBelowCost: boolean } | null {
  let best: (AppliedPromo & { allowBelowCost: boolean; priority: number }) | null = null;
  for (const p of promos) {
    if (p.type !== 'check' || !promoActive(p, ctx)) continue;
    if (listSubtotal < (p.minCheck ?? 0) || afterLines < (p.threshold ?? 0) || afterLines <= 0) continue;
    const v = Math.max(0, p.value ?? 0);
    const raw = p.valueKind === 'amount' ? Math.round(v) : Math.round((afterLines * Math.min(v, 100)) / 100);
    const amount = Math.max(0, Math.min(raw, cap));
    if (amount <= 0) continue;
    const better = !best || p.priority > best.priority || (p.priority === best.priority && (amount > best.amount || (amount === best.amount && p.id < best.id)));
    if (better) best = { id: p.id, name: p.name, amount, allowBelowCost: !!p.allowBelowCost, priority: p.priority, ...(p.code ? { code: normCode(p.code) } : {}) };
  }
  if (!best) return null;
  const { priority: _priority, ...rest } = best;
  void _priority;
  return rest;
}
