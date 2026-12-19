/**
 * Sodiqlik dasturi (bonus/keshbek va jamg'arma chegirma) — SOF funksiyalar (DB importi yo'q, client'da ham).
 *
 * BUXGALTERIYA QAROLARI (hamma yo'l bir xil):
 *  - Bonus bilan to'lov PUL EMAS. Sotuv `totalAmount` — mijoz PUL bilan to'laydigan summa (aksiya, chegirma va
 *    bonusdan keyin); bonus qismi qatorda `bonusRedeemed` bo'lib turadi. Shuning uchun kassa/bank/smena faqat
 *    haqiqiy pulni ko'radi, `Σ payments = paidAmount ≤ totalAmount` o'zgarmaydi.
 *  - Tushum va foyda: bonus sarfi chegirma kabi tushumni kamaytiradi (bonus — do'kon xarajati, ishlatilganda tan
 *    olinadi). Hisoblangan bonus — mijoz oldidagi MAJBURIYAT: ledger (LoyaltyEntry) va `Customer.bonusBalance` da,
 *    foyda/kassaga ta'sir qilmaydi.
 *  - Hisoblash faqat to'langan pul uchun: sotuv qatorining to'g'ri hisoblangan bonusi doim
 *    `floor(paidAmount × stavka)` (stavka sotuv paytida qotiriladi — `Sale.loyaltyRate`). To'lov, qaytarish,
 *    bekor qilish, tahrirdan keyin farq (delta) ledgerga yoziladi — qarz/nasiya keyin to'lansa bonus o'shanda keladi,
 *    qaytarishda mutanosib qaytadi, bekor qilinsa 0 ga tushadi.
 *  - Bonusning amal qilish muddati (kun): D kuni (Toshkent) hisoblangan bonus D+N kun oxirigacha amal qiladi.
 *    Sarflash eng oldin tugaydigan qismdan (FIFO). Muddati o'tgani `expire` yozuvi bilan ayiriladi.
 *  - Qaytarishda (sotuv qaytgandan keyin) balans manfiy bo'lishi mumkin (mijoz bonusni allaqachon sarflagan) —
 *    bu holda keyingi hisoblangan bonus avval qarzni yopadi; manfiy balansdan sarflab bo'lmaydi.
 */
import { tashkentDayKey, tashkentDayStart } from '../period';

const DAY_MS = 86_400_000;

export interface LoyaltyTier { minSpend: number; percent: number }

/** Bazadagi ko'rinishi (ShopSettings.loyalty — hammasi ixtiyoriy) */
export interface StoredLoyaltySettings {
  enabled?: boolean;
  /** Keshbek, % (0–50, 0.1 aniqlikda) */
  cashbackPercent?: number;
  /** Bonus hisoblanadigan chekning eng kam summasi (pul, so'm) */
  minPurchase?: number;
  /** Bonus amal qilish muddati, kun (0 — muddatsiz) */
  expiryDays?: number;
  /** Chekning ko'pi bilan necha foizini bonus bilan to'lash mumkin (1–90) */
  maxRedeemPercent?: number;
  /** Bonus bilan to'lash yoqiqmi */
  redeemEnabled?: boolean;
  /** Jamg'arma chegirma darajalari: umrbod xarid summasi → chegirma % */
  tiers?: LoyaltyTier[];
  /** Daraja chegirmasi aksiyali qatorlarga ham qo'shiladimi (sukut: yo'q — aksiyali qatorga faqat aksiya) */
  tierStacksWithPromo?: boolean;
}

export interface LoyaltySettings {
  enabled: boolean;
  cashbackPercent: number;
  minPurchase: number;
  expiryDays: number;
  maxRedeemPercent: number;
  redeemEnabled: boolean;
  tiers: LoyaltyTier[];
  tierStacksWithPromo: boolean;
}

export const LOYALTY_LIMITS = { maxCashback: 50, maxRedeem: 90, maxExpiryDays: 3650, maxTiers: 10, maxTierPercent: 50 } as const;

export const DEFAULT_LOYALTY: LoyaltySettings = {
  enabled: false,
  cashbackPercent: 0,
  minPurchase: 0,
  expiryDays: 0,
  maxRedeemPercent: 50,
  redeemEnabled: true,
  tiers: [],
  tierStacksWithPromo: false,
};

const num = (v: unknown, min: number, max: number, def: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : def;

/** Foiz — 0.1 aniqlikda */
export const round1 = (n: number) => Math.round(n * 10) / 10;

/** Saqlangan qiymat → to'liq sozlama (noto'g'ri qiymat — sukut) */
export function loyaltySettingsOf(s?: StoredLoyaltySettings | null): LoyaltySettings {
  const d = DEFAULT_LOYALTY;
  const tiers = Array.isArray(s?.tiers)
    ? s!.tiers
      .filter((t) => t && Number.isInteger(t.minSpend) && t.minSpend >= 0 && typeof t.percent === 'number' && t.percent > 0 && t.percent <= LOYALTY_LIMITS.maxTierPercent)
      .map((t) => ({ minSpend: t.minSpend, percent: round1(t.percent) }))
      .sort((a, b) => a.minSpend - b.minSpend)
      .slice(0, LOYALTY_LIMITS.maxTiers)
    : [];
  return {
    enabled: s?.enabled === true,
    cashbackPercent: round1(num(s?.cashbackPercent, 0, LOYALTY_LIMITS.maxCashback, d.cashbackPercent)),
    minPurchase: Math.round(num(s?.minPurchase, 0, 1e12, d.minPurchase)),
    expiryDays: Math.round(num(s?.expiryDays, 0, LOYALTY_LIMITS.maxExpiryDays, d.expiryDays)),
    maxRedeemPercent: Math.round(num(s?.maxRedeemPercent, 1, LOYALTY_LIMITS.maxRedeem, d.maxRedeemPercent)),
    redeemEnabled: s?.redeemEnabled !== false,
    tiers,
    tierStacksWithPromo: s?.tierStacksWithPromo === true,
  };
}

/** Umrbod xarid bo'yicha daraja (eng katta mos `minSpend`); yo'q — null */
export function tierFor(lifetimeSpend: number, tiers: readonly LoyaltyTier[]): LoyaltyTier | null {
  let best: LoyaltyTier | null = null;
  for (const t of tiers) if (lifetimeSpend >= t.minSpend && (!best || t.minSpend >= best.minSpend)) best = t;
  return best;
}

/** Keyingi daraja (mijoz kartasida «yana N so'm») */
export function nextTier(lifetimeSpend: number, tiers: readonly LoyaltyTier[]): LoyaltyTier | null {
  return [...tiers].sort((a, b) => a.minSpend - b.minSpend).find((t) => t.minSpend > lifetimeSpend) ?? null;
}

/** Foiz (0.1 aniqlik) → bazis punkt (1% = 100), butun */
export const toBp = (percent: number) => Math.round(percent * 100);

/**
 * `amount × bp / 10000`, pastga — butun arifmetikada (katta summalarda ham float xatosisiz).
 */
export function mulBpFloor(amount: number, bp: number): number {
  if (!(amount > 0) || !(bp > 0)) return 0;
  const a = Math.floor(amount);
  const q = Math.floor(a / 10000);
  const r = a % 10000;
  return q * bp + Math.floor((r * bp) / 10000);
}

/** Sotuv qatori uchun to'g'ri hisoblangan bonus: floor(to'langan pul × stavka) */
export function accrualTarget(paidAmount: number, ratePercent: number | null | undefined): number {
  return mulBpFloor(paidAmount, toBp(ratePercent ?? 0));
}

/** Sotuvdagi stavka: guruh stavkasi (bo'lsa) yoki do'kon stavkasi; chek pul summasi kam bo'lsa — 0 */
export function effectiveRate(s: LoyaltySettings, groupCashback: number | null | undefined, checkMoneyTotal: number): number {
  if (!s.enabled) return 0;
  if (checkMoneyTotal < s.minPurchase) return 0;
  const r = typeof groupCashback === 'number' && groupCashback >= 0 ? groupCashback : s.cashbackPercent;
  return round1(Math.max(0, Math.min(LOYALTY_LIMITS.maxCashback, r)));
}

/** Chekda bonus bilan to'lash mumkin bo'lgan eng ko'p summa */
export function maxRedeemable(s: Pick<LoyaltySettings, 'enabled' | 'redeemEnabled' | 'maxRedeemPercent'>, checkTotal: number, balance: number): number {
  if (!s.enabled || !s.redeemEnabled || !(checkTotal > 0) || !(balance > 0)) return 0;
  const cap = Math.floor((Math.round(checkTotal) * s.maxRedeemPercent) / 100);
  return Math.max(0, Math.min(Math.floor(balance), cap, Math.round(checkTotal) - 1));
}

/**
 * Bonus muddati: D kuni (Toshkent) hisoblangan — D+N kun oxirigacha, ya'ni D+N+1 kun 00:00 (UTC+5) da tugaydi.
 * expiryDays 0 — muddatsiz (undefined).
 */
export function bonusExpiresAt(at: Date, expiryDays: number): Date | undefined {
  if (!(expiryDays > 0)) return undefined;
  return new Date(tashkentDayStart(tashkentDayKey(at)).getTime() + (expiryDays + 1) * DAY_MS);
}

export const LEDGER_KINDS = ['accrue', 'reverse', 'redeem', 'refund', 'expire', 'adjust'] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

export interface LedgerEvent {
  kind: LedgerKind;
  /** Ishorali: + balansga qo'shiladi, − ayiriladi */
  amount: number;
  at: Date | number;
  expiresAt?: Date | number | null;
}

const ms = (d: Date | number | null | undefined) => (d == null ? Number.POSITIVE_INFINITY : typeof d === 'number' ? d : d.getTime());

/**
 * FIFO hisob: ijobiy yozuvlar — «lot» (muddati bilan); manfiylar eng tez tugaydigan amaldagi lotdan sarflanadi.
 * Yozuvlar vaqt tartibida (teng vaqtda — berilgan tartibda). `expire` yozuvi avval muddati o'tgan lotlardan oladi.
 * Natija: `now` lahzasida muddati o'tgan, lekin hali ayirilmagan bonus (`due`), amaldagi lotlar va qarz.
 */
export function simulateLedger(events: readonly LedgerEvent[], now: Date | number): { due: number; balance: number; debt: number; lots: { remaining: number; expiresAt: number }[] } {
  const sorted = events.map((e, idx) => ({ e, idx })).sort((a, b) => ms(a.e.at) - ms(b.e.at) || a.idx - b.idx).map((x) => x.e);
  const lots: { remaining: number; expiresAt: number }[] = [];
  let debt = 0;
  let balance = 0;
  const take = (need: number, pred: (l: { expiresAt: number }) => boolean): number => {
    for (const l of lots) {
      if (need <= 0) break;
      if (l.remaining <= 0 || !pred(l)) continue;
      const x = Math.min(need, l.remaining);
      l.remaining -= x;
      need -= x;
    }
    return need;
  };
  for (const e of sorted) {
    balance += e.amount;
    const t = ms(e.at);
    if (e.amount > 0) {
      let a = e.amount;
      const pay = Math.min(a, debt);
      debt -= pay;
      a -= pay;
      if (a > 0) {
        const exp = ms(e.expiresAt);
        // Muddat bo'yicha tartiblangan (barqaror) — FIFO eng tez tugaydigandan
        let pos = lots.length;
        while (pos > 0 && lots[pos - 1].expiresAt > exp) pos -= 1;
        lots.splice(pos, 0, { remaining: a, expiresAt: exp });
      }
    } else if (e.amount < 0) {
      let need = -e.amount;
      if (e.kind === 'expire') need = take(need, (l) => l.expiresAt <= t);
      need = take(need, (l) => l.expiresAt > t);
      debt += need;
    }
  }
  const n = ms(now);
  const due = lots.reduce((s, l) => s + (l.expiresAt <= n ? l.remaining : 0), 0);
  return { due, balance, debt, lots: lots.filter((l) => l.remaining > 0) };
}

/** Qisman qaytarishda qaytariladigan bonus (sarflangan bonusning mutanosib qismi) — miqdorlar 0.001 birlikda */
export function bonusRefundFor(bonusRedeemed: number, qty: number, returnQty: number): number {
  const b = Math.max(0, Math.round(bonusRedeemed));
  if (!b || !(qty > 0) || !(returnQty > 0)) return 0;
  const r = Math.round(returnQty * 1000);
  const q = Math.round(qty * 1000);
  if (r >= q) return b;
  return Math.min(b, Math.round((b * r) / q));
}
