import { describe, expect, it } from 'vitest';
import { applyLinePromos, pickCheckPromo, promoActive, tashkentClock, type PromoRule, type PromoLine } from '@/lib/promos/engine';
import { priceCart } from '@/lib/sales/pricing';
import {
  accrualTarget, bonusExpiresAt, bonusRefundFor, effectiveRate, loyaltySettingsOf, maxRedeemable, mulBpFloor,
  nextTier, simulateLedger, tierFor, DEFAULT_LOYALTY,
} from '@/lib/loyalty/calc';

/** Sof hisob: aksiya dvigateli, narxlash, sodiqlik (keshbek, muddat, qaytarish) */

const rule = (p: Partial<PromoRule> & Pick<PromoRule, 'id' | 'type'>): PromoRule => ({ name: p.id, priority: 0, ...p });
const line = (productId: string, unit: number, qty: number, extra: Partial<PromoLine> = {}): PromoLine => ({ productId, unit, qty, ...extra });
// 2026-12-16 — chorshanba; Toshkent 12:00 = 07:00 UTC
const NOW = new Date('2026-12-16T07:00:00Z');
const ctx = { now: NOW };
const noRound = { roundingStep: 0, roundingMode: 'none' } as never;
const sumOf = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe('aksiya jadvali (Toshkent vaqti)', () => {
  it('hafta kuni va daqiqa Toshkent bo\'yicha', () => {
    expect(tashkentClock(NOW)).toEqual({ weekday: 3, minute: 12 * 60 });
    // 2026-12-20 yakshanba 23:30 Toshkent = 18:30 UTC
    expect(tashkentClock(new Date('2026-12-20T18:30:00Z'))).toEqual({ weekday: 7, minute: 23 * 60 + 30 });
    // UTC bo'yicha hali shanba 19:00, Toshkentda yakshanba 00:00
    expect(tashkentClock(new Date('2026-12-19T19:00:00Z'))).toEqual({ weekday: 7, minute: 0 });
  });

  it('boshlanish/tugash chegaralari: [startAt, endAt)', () => {
    const p = rule({ id: 'a', type: 'percent', value: 10, startAt: NOW.getTime(), endAt: NOW.getTime() + 1000 });
    expect(promoActive(p, { now: new Date(NOW.getTime() - 1) })).toBe(false);
    expect(promoActive(p, { now: NOW })).toBe(true);
    expect(promoActive(p, { now: new Date(NOW.getTime() + 999) })).toBe(true);
    expect(promoActive(p, { now: new Date(NOW.getTime() + 1000) })).toBe(false);
  });

  it('hafta kunlari, soatlar (yarim tundan o\'tuvchi), filial, promokod, guruh', () => {
    expect(promoActive(rule({ id: 'a', type: 'percent', value: 5, weekdays: [3] }), ctx)).toBe(true);
    expect(promoActive(rule({ id: 'a', type: 'percent', value: 5, weekdays: [1, 2] }), ctx)).toBe(false);
    expect(promoActive(rule({ id: 'a', type: 'percent', value: 5, minuteFrom: 600, minuteTo: 720 }), ctx)).toBe(false); // 12:00 — tugash chegarasi
    expect(promoActive(rule({ id: 'a', type: 'percent', value: 5, minuteFrom: 600, minuteTo: 721 }), ctx)).toBe(true);
    // 22:00–02:00: 23:30 va 01:00 ichida, 12:00 tashqarida
    const night = rule({ id: 'n', type: 'percent', value: 5, minuteFrom: 22 * 60, minuteTo: 2 * 60 });
    expect(promoActive(night, ctx)).toBe(false);
    expect(promoActive(night, { now: new Date('2026-12-16T18:30:00Z') })).toBe(true);
    expect(promoActive(night, { now: new Date('2026-12-16T20:00:00Z') })).toBe(true);
    expect(promoActive(rule({ id: 'b', type: 'percent', value: 5, branchIds: ['B1'] }), { now: NOW, branchId: 'B2' })).toBe(false);
    expect(promoActive(rule({ id: 'b', type: 'percent', value: 5, branchIds: ['B1'] }), { now: NOW, branchId: 'B1' })).toBe(true);
    expect(promoActive(rule({ id: 'c', type: 'percent', value: 5, code: 'YANGI' }), ctx)).toBe(false);
    expect(promoActive(rule({ id: 'c', type: 'percent', value: 5, code: 'YANGI' }), { now: NOW, code: 'YANGI' })).toBe(true);
    expect(promoActive(rule({ id: 'g', type: 'percent', value: 5, customerGroupIds: ['G'] }), ctx)).toBe(false);
    expect(promoActive(rule({ id: 'g', type: 'percent', value: 5, customerGroupIds: ['G'] }), { now: NOW, customerGroupId: 'G' })).toBe(true);
  });
});

describe('qator aksiyalari', () => {
  it('foiz: so\'mgacha yaxlitlanadi', () => {
    const r = applyLinePromos([rule({ id: 'p', type: 'percent', value: 15 })], [line('x', 9999, 3)], ctx);
    expect(r[0].discount).toBe(Math.round(29997 * 0.15));
  });

  it('summa: har donaga, narxdan oshmaydi', () => {
    const r = applyLinePromos([rule({ id: 'a', type: 'amount', value: 5000 })], [line('x', 3000, 2), line('y', 10000, 2)], ctx);
    expect(r[0].discount).toBe(6000);
    expect(r[1].discount).toBe(10000);
  });

  it('N+M: aralash narx va miqdorda eng arzonlari bepul', () => {
    // 2+1: birliklar narx kamayish tartibida 500,500,300,300,300,100 → guruhlar (500,500,300) (300,300,100) → bepul 300 va 100
    const promos = [rule({ id: 'nm', type: 'nm', n: 2, m: 1 })];
    const lines = [line('a', 500, 2), line('b', 300, 3), line('c', 100, 1)];
    const r = applyLinePromos(promos, lines, ctx);
    expect(sumOf(r.map((x) => x.discount))).toBe(400);
    // Har qatorda chegirma qator summasidan oshmaydi
    r.forEach((x, i) => expect(x.discount).toBeLessThanOrEqual(lines[i].unit * lines[i].qty));
  });

  it('N+M: to\'liq guruh bo\'lmasa — chegirma yo\'q', () => {
    const r = applyLinePromos([rule({ id: 'nm', type: 'nm', n: 2, m: 1 })], [line('a', 500, 2)], ctx);
    expect(sumOf(r.map((x) => x.discount))).toBe(0);
    expect(r[0].promo).toBeUndefined();
  });

  it('to\'plam narxi: faqat to\'liq to\'plamlar', () => {
    const promos = [rule({ id: 'bd', type: 'bundle', bundle: [{ productId: 'a', qty: 1 }, { productId: 'b', qty: 2 }], bundlePrice: 20000 })];
    const r = applyLinePromos(promos, [line('a', 10000, 3), line('b', 8000, 4)], ctx);
    // 2 to'plam: ro'yxat 2×(10000+16000)=52000 → 40000, chegirma 12000
    expect(sumOf(r.map((x) => x.discount))).toBe(12000);
  });

  it('ustma-ust aksiyalar: qatorga bittasi — ustuvorlik, keyin eng katta chegirma', () => {
    const lines = [line('x', 10000, 1)];
    const a = rule({ id: 'a', type: 'percent', value: 10, priority: 5 });
    const b = rule({ id: 'b', type: 'percent', value: 30, priority: 1 });
    expect(applyLinePromos([a, b], lines, ctx)[0].promo?.id).toBe('a');
    const c = rule({ id: 'c', type: 'percent', value: 30, priority: 5 });
    expect(applyLinePromos([a, c], lines, ctx)[0].promo?.id).toBe('c');
    expect(applyLinePromos([a, c], lines, ctx)[0].discount).toBe(3000);
  });

  it('minCheck — ro\'yxat jami bo\'yicha', () => {
    const p = rule({ id: 'm', type: 'percent', value: 10, minCheck: 50000 });
    expect(applyLinePromos([p], [line('x', 40000, 1)], ctx)[0].discount).toBe(0);
    expect(applyLinePromos([p], [line('x', 25000, 2)], ctx)[0].discount).toBe(5000);
  });

  it('chek aksiyasi: chegaradan, bitta (eng foydalisi), kamida 1 so\'m qoladi', () => {
    const promos = [
      rule({ id: 'c1', type: 'check', valueKind: 'amount', value: 10000, threshold: 100000 }),
      rule({ id: 'c2', type: 'check', valueKind: 'percent', value: 5, threshold: 100000 }),
    ];
    expect(pickCheckPromo(promos, 99999, 99999, ctx, 99998)).toBeNull();
    // 5% = 15000 > 10000 — foizli tanlanadi
    expect(pickCheckPromo(promos, 300000, 300000, ctx, 299999)).toMatchObject({ id: 'c2', amount: 15000 });
    // Cap: chekda kamida 1 so'm qoladi
    expect(pickCheckPromo([rule({ id: 'big', type: 'check', valueKind: 'amount', value: 500000, threshold: 0 })], 1000, 1000, ctx, 999)?.amount).toBe(999);
  });
});

describe('priceCart — narxlash quvuri', () => {
  it('aksiyasiz: eski kassa hisobi (chegirma + yaxlitlash)', () => {
    const r = priceCart({ lines: [line('a', 12345, 2), line('b', 1000, 1)], ctx, manualDiscount: { kind: 'amount', value: 690 } as never, rules: { roundingStep: 1000, roundingMode: 'down' } as never });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pricing.subtotal).toBe(25690);
    expect(r.pricing.total % 1000).toBe(0);
    expect(sumOf(r.pricing.lines.map((l) => l.total))).toBe(r.pricing.total);
    expect(r.pricing.promoTotal).toBe(0);
  });

  it('aksiya + daraja (aksiyasiz qatorga) + bonus: Σ qator = jami, bonus pul emas', () => {
    const r = priceCart({
      lines: [line('a', 100000, 1), line('b', 50000, 2)],
      promos: [rule({ id: 'p', type: 'percent', value: 10, productIds: ['a'] })],
      ctx,
      tierPercent: 5,
      loyalty: { ...DEFAULT_LOYALTY, enabled: true },
      bonus: { balance: 30000, requested: 20000 },
      rules: noRound,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const p = r.pricing;
    expect(p.lines[0].promoDiscount).toBe(10000);
    expect(p.lines[0].tierDiscount).toBe(0); // aksiyali qatorga daraja qo'shilmaydi
    expect(p.lines[1].tierDiscount).toBe(5000);
    expect(p.bonusUsed).toBe(20000);
    expect(p.total).toBe(200000 - 10000 - 5000 - 20000);
    expect(sumOf(p.lines.map((l) => l.total))).toBe(p.total);
    expect(sumOf(p.lines.map((l) => l.bonus))).toBe(20000);
    for (const l of p.lines) expect(l.listTotal - l.discount - l.bonus + l.rounding).toBe(l.total);
  });

  it('bonus chegarasi: balans va chek foizi', () => {
    const base = { lines: [line('a', 100000, 1)], ctx, loyalty: { ...DEFAULT_LOYALTY, enabled: true, maxRedeemPercent: 30 }, rules: noRound };
    expect(priceCart({ ...base, bonus: { balance: 50000, requested: 30001 } }).ok).toBe(false);
    const ok = priceCart({ ...base, bonus: { balance: 50000, requested: 30000 } });
    expect(ok.ok && ok.pricing.total).toBe(70000);
    expect(priceCart({ ...base, loyalty: { ...base.loyalty, redeemEnabled: false }, bonus: { balance: 50000, requested: 1 } }).ok).toBe(false);
  });
});

describe('sodiqlik hisobi', () => {
  it('keshbek: butun bp, pastga yaxlitlash', () => {
    expect(mulBpFloor(99999, 150)).toBe(1499);
    expect(accrualTarget(99999, 1.5)).toBe(1499);
    expect(accrualTarget(0, 5)).toBe(0);
    expect(accrualTarget(1000, null)).toBe(0);
  });

  it('guruh stavkasi ustun, eng kam chek', () => {
    const s = loyaltySettingsOf({ enabled: true, cashbackPercent: 2, minPurchase: 50000 });
    expect(effectiveRate(s, null, 49999)).toBe(0);
    expect(effectiveRate(s, null, 50000)).toBe(2);
    expect(effectiveRate(s, 7, 50000)).toBe(7);
    expect(effectiveRate({ ...s, enabled: false }, 7, 50000)).toBe(0);
  });

  it('darajalar', () => {
    const tiers = [{ minSpend: 1_000_000, percent: 3 }, { minSpend: 5_000_000, percent: 5 }];
    expect(tierFor(999_999, tiers)).toBeNull();
    expect(tierFor(1_000_000, tiers)?.percent).toBe(3);
    expect(tierFor(7_000_000, tiers)?.percent).toBe(5);
    expect(nextTier(2_000_000, tiers)?.minSpend).toBe(5_000_000);
    expect(nextTier(9_000_000, tiers)).toBeNull();
  });

  it('maxRedeemable: chekda kamida 1 so\'m pul qoladi', () => {
    const s = { enabled: true, redeemEnabled: true, maxRedeemPercent: 90 };
    expect(maxRedeemable(s, 10, 100)).toBe(9);
    expect(maxRedeemable(s, 1, 100)).toBe(0);
    expect(maxRedeemable({ ...s, redeemEnabled: false }, 1000, 100)).toBe(0);
  });

  it('muddat: D kuni olingan bonus D+N kuni oxirigacha (Toshkent)', () => {
    // 2026-12-16 23:59 Toshkent = 18:59 UTC
    const at = new Date('2026-12-16T18:59:00Z');
    expect(bonusExpiresAt(at, 0)).toBeUndefined();
    expect(bonusExpiresAt(at, 1)?.toISOString()).toBe('2026-12-17T19:00:00.000Z'); // 12-18 00:00 Toshkent
    // 2026-12-17 00:00 Toshkent = 12-16 19:00 UTC — ertangi kun
    expect(bonusExpiresAt(new Date('2026-12-16T19:00:00Z'), 1)?.toISOString()).toBe('2026-12-18T19:00:00.000Z');
  });

  it('ledger FIFO: muddati o\'tgan qism, sarf eng tez tugaydigandan, qarz keyingi kirimdan', () => {
    const t0 = Date.UTC(2026, 0, 1);
    const day = 86_400_000;
    const ev = [
      { kind: 'accrue' as const, amount: 1000, at: t0, expiresAt: t0 + 10 * day },
      { kind: 'accrue' as const, amount: 500, at: t0 + day, expiresAt: t0 + 30 * day },
      { kind: 'redeem' as const, amount: -700, at: t0 + 2 * day },
    ];
    const s = simulateLedger(ev, t0 + 10 * day);
    expect(s.balance).toBe(800);
    expect(s.due).toBe(300); // birinchi lotdan 300 qoldi va muddati tugadi
    const after = simulateLedger([...ev, { kind: 'expire' as const, amount: -300, at: t0 + 10 * day }], t0 + 11 * day);
    expect(after.due).toBe(0);
    expect(after.balance).toBe(500);
    // Qaytarishdan keyin manfiy balans — keyingi kirim avval qarzni yopadi
    const neg = simulateLedger([
      { kind: 'accrue', amount: 100, at: t0 },
      { kind: 'redeem', amount: -100, at: t0 + 1 },
      { kind: 'reverse', amount: -50, at: t0 + 2 },
      { kind: 'accrue', amount: 80, at: t0 + 3, expiresAt: t0 + day },
    ], t0 + 2 * day);
    expect(neg.balance).toBe(30);
    expect(neg.debt).toBe(0);
    expect(neg.due).toBe(30);
  });

  it('qisman qaytarishda sarflangan bonus mutanosib (kasr miqdor ham)', () => {
    expect(bonusRefundFor(10000, 3, 1)).toBe(3333);
    expect(bonusRefundFor(10000, 3, 3)).toBe(10000);
    expect(bonusRefundFor(10000, 2.5, 1.25)).toBe(5000);
    expect(bonusRefundFor(0, 3, 1)).toBe(0);
    // Ketma-ket qaytarishlar yig'indisi asl bonusdan oshmaydi
    const first = bonusRefundFor(10000, 3, 1);
    const second = bonusRefundFor(10000 - first, 2, 2);
    expect(first + second).toBe(10000);
  });
});
