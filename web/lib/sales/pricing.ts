/**
 * Kassa savatchasi narxlash quvuri — SOF funksiya (DB importi yo'q): kassa ekrani, server (app/actions/pos.ts) va
 * mobil API (/api/mobile/pos/price, /api/mobile/sales) bir xil hisoblaydi. Server natijasi — yagona haqiqat.
 *
 * Tartib (har bosqich butun so'mda, qatorlarga taqsimlanib):
 *   1) ro'yxat jami (birlik narxi × miqdor);
 *   2) qator aksiyalari (lib/promos/engine — har qatorga ko'pi bilan bitta);
 *   3) jamg'arma (daraja) chegirmasi — aksiyasiz qatorlarga (sozlama `tierStacksWithPromo` bo'lsa — hammasiga);
 *   4) qo'lda chegirma (kassir, `sale.discount` huquqi) — 3-bosqichdan keyingi jamidan, mutanosib;
 *   5) chek aksiyasi (threshold) — 3-bosqichdan keyingi jami bo'yicha, qo'lda chegirmadan keyingi qoldiqqa;
 *   6) bonus bilan to'lov (pul emas — `bonusRedeemed`), sozlamadagi % chegarasi va balans bilan;
 *   7) chek jamini yaxlitlash (do'kon qoidasi) — PUL jamiga (bonusdan keyin).
 * Aksiya/daraja/bonus yo'q bo'lsa natija avvalgi kassa hisobi bilan aynan bir xil (chegirma ro'yxat jamidan).
 */
import { allocateDiscount, discountAmount, type CartDiscount } from '../posCart';
import { priceTimesQty } from '../qty';
import { allocateRounding, roundTotal, type SaleRules } from './saleRules';
import { applyLinePromos, pickCheckPromo, type AppliedPromo, type PromoContext, type PromoLine, type PromoRule } from '../promos/engine';
import { maxRedeemable, type LoyaltySettings } from '../loyalty/calc';

export interface PricedLine {
  listTotal: number;
  /** Qator + chek aksiyasi ulushi */
  promoDiscount: number;
  tierDiscount: number;
  manualDiscount: number;
  /** Jami chegirma (promo + daraja + qo'lda) — Sale.discount */
  discount: number;
  /** Bonus bilan to'langan qism (pul emas) */
  bonus: number;
  /** Yaxlitlash ulushi (ishorali) */
  rounding: number;
  /** Mijoz PUL bilan to'laydigan qator summasi — Sale.totalAmount */
  total: number;
  /** Qatorga tushgan aksiyalar (qator aksiyasi va chek aksiyasi ulushi) */
  promos: AppliedPromo[];
  /** Aksiya tannarxdan arzon sotishga ruxsat bergan */
  allowBelowCost: boolean;
}

export interface CartPricing {
  lines: PricedLine[];
  /** Ro'yxat jami */
  subtotal: number;
  promoTotal: number;
  tierTotal: number;
  tierPercent: number;
  manualTotal: number;
  checkPromo: AppliedPromo | null;
  /** Chegirmalardan keyingi jami (bonus va yaxlitlashdan oldin) */
  afterDiscounts: number;
  bonusMax: number;
  bonusUsed: number;
  /** Yaxlitlash farqi (ishorali) */
  rounding: number;
  /** To'lanadigan PUL jami */
  total: number;
  /** Chekdagi barcha aksiyalar (nomi va jami) — ko'rsatish uchun */
  applied: AppliedPromo[];
}

export type PricingError = 'discountTooBig' | 'bonusTooBig' | 'bonusOff';

export interface PricingInput {
  lines: readonly PromoLine[];
  promos?: readonly PromoRule[];
  ctx: PromoContext;
  manualDiscount?: CartDiscount | null;
  /** Mijozning daraja chegirmasi, % (0 — yo'q) */
  tierPercent?: number;
  loyalty?: Pick<LoyaltySettings, 'enabled' | 'redeemEnabled' | 'maxRedeemPercent' | 'tierStacksWithPromo'> | null;
  /** Mijoz bonus balansi va sarflamoqchi bo'lgan summa */
  bonus?: { balance: number; requested: number } | null;
  rules: Pick<SaleRules, 'roundingStep' | 'roundingMode'>;
}

export function priceCart(input: PricingInput): { ok: true; pricing: CartPricing } | { ok: false; error: PricingError } {
  const { lines, ctx, rules } = input;
  const promos = input.promos ?? [];
  const listTotals = lines.map((l) => priceTimesQty(l.unit, l.qty));
  const subtotal = listTotals.reduce((s, n) => s + n, 0);

  // 2) Qator aksiyalari
  const linePromo = promos.length ? applyLinePromos(promos, lines, ctx) : lines.map(() => ({ discount: 0, allowBelowCost: false } as { discount: number; promo?: AppliedPromo; allowBelowCost: boolean }));
  const afterPromo = listTotals.map((t, i) => t - linePromo[i].discount);

  // 3) Daraja chegirmasi
  const tierPercent = Math.max(0, Math.min(100, input.tierPercent ?? 0));
  const stacks = !!input.loyalty?.tierStacksWithPromo;
  const tierDisc = afterPromo.map((t, i) => {
    if (!(tierPercent > 0) || t <= 0) return 0;
    if (!stacks && linePromo[i].promo) return 0;
    return Math.max(0, Math.min(t, Math.round((t * tierPercent) / 100)));
  });
  const afterTier = afterPromo.map((t, i) => t - tierDisc[i]);
  const afterLine = afterTier.reduce((s, n) => s + n, 0);

  // 4) Qo'lda chegirma (avvalgi kassa qoidasi: chegirma jamiga teng yoki katta bo'lmaydi)
  const manual = discountAmount(afterLine, input.manualDiscount ?? null);
  if (manual > 0 && manual >= afterLine) return { ok: false, error: 'discountTooBig' };
  const manualAlloc = allocateDiscount(afterTier, manual);
  const afterManual = afterTier.map((t, i) => t - manualAlloc[i]);

  // 5) Chek aksiyasi — jami 0 ga tushmaydi (kamida 1 so'm qoladi)
  const restAfterManual = afterLine - manual;
  const check = promos.length ? pickCheckPromo(promos, afterLine, subtotal, ctx, Math.max(0, restAfterManual - 1)) : null;
  const checkAlloc = check ? allocateDiscount(afterManual, check.amount) : lines.map(() => 0);
  const afterDisc = afterManual.map((t, i) => t - checkAlloc[i]);
  const afterDiscounts = afterDisc.reduce((s, n) => s + n, 0);

  // 6) Bonus
  const balance = Math.max(0, Math.floor(input.bonus?.balance ?? 0));
  const bonusMax = input.loyalty ? maxRedeemable(input.loyalty, afterDiscounts, balance) : 0;
  const requested = Math.max(0, Math.floor(input.bonus?.requested ?? 0));
  if (requested > 0 && !(input.loyalty?.enabled && input.loyalty.redeemEnabled)) return { ok: false, error: 'bonusOff' };
  if (requested > bonusMax) return { ok: false, error: 'bonusTooBig' };
  const bonusAlloc = allocateDiscount(afterDisc, requested);
  const money = afterDisc.map((t, i) => t - bonusAlloc[i]);

  // 7) Yaxlitlash — pul jamiga
  const rounded = roundTotal(afterDiscounts - requested, rules);
  const roundAlloc = allocateRounding(money, rounded.adjustment);

  const out: PricedLine[] = lines.map((_, i) => {
    const promosOf: AppliedPromo[] = [];
    if (linePromo[i].promo && linePromo[i].discount > 0) promosOf.push(linePromo[i].promo!);
    if (check && checkAlloc[i] > 0) promosOf.push({ id: check.id, name: check.name, amount: checkAlloc[i], ...(check.code ? { code: check.code } : {}) });
    const promoDiscount = linePromo[i].discount + checkAlloc[i];
    return {
      listTotal: listTotals[i],
      promoDiscount,
      tierDiscount: tierDisc[i],
      manualDiscount: manualAlloc[i],
      discount: promoDiscount + tierDisc[i] + manualAlloc[i],
      bonus: bonusAlloc[i],
      rounding: roundAlloc[i],
      total: money[i] + roundAlloc[i],
      promos: promosOf,
      allowBelowCost: linePromo[i].allowBelowCost || (!!check?.allowBelowCost && checkAlloc[i] > 0),
    };
  });

  const byPromo = new Map<string, AppliedPromo>();
  for (const l of out) for (const p of l.promos) {
    const prev = byPromo.get(p.id);
    byPromo.set(p.id, prev ? { ...prev, amount: prev.amount + p.amount } : { ...p });
  }
  return {
    ok: true,
    pricing: {
      lines: out,
      subtotal,
      promoTotal: out.reduce((s, l) => s + l.promoDiscount, 0),
      tierTotal: tierDisc.reduce((s, n) => s + n, 0),
      tierPercent: tierDisc.some((n) => n > 0) ? tierPercent : 0,
      manualTotal: manual,
      checkPromo: check ? { id: check.id, name: check.name, amount: check.amount, ...(check.code ? { code: check.code } : {}) } : null,
      afterDiscounts,
      bonusMax,
      bonusUsed: requested,
      rounding: rounded.adjustment,
      total: rounded.total,
      applied: [...byPromo.values()],
    },
  };
}
