/**
 * Sodiqlik dasturi — baza amallari (server). Hisob qoidalari va buxgalteriya qarorlari — lib/loyalty/calc.ts.
 *
 * Balans: `Customer.bonusBalance` — LoyaltyEntry yig'indisi bilan doim teng bo'lishi kerak. Har yozuv: avval ledger,
 * keyin atomik `$inc`. Sarflashda (redeem) teskari: avval shartli `$inc −B` (balans ≥ B — parallel ikki kassa bir
 * bonusni ikki marta sarflay olmaydi), sotuv yozilgach ledger; sotuv yozilmasa — `releaseBonus` qaytaradi.
 * Nosozlikdan keyin `reconcileBalance` balansni ledgerdan qayta hisoblaydi.
 *
 * Sotuv qatori bonusi: `syncSaleLoyalty` — to'g'ri qiymat floor(paidAmount × loyaltyRate) bilan ledgerdagi
 * (`Sale.loyaltyAccrued`) farqni yozadi. Optimistik qulf (`loyaltyAccrued` sharti) — parallel hodisada ikki marta yozilmaydi.
 */
import { Types, type Model } from 'mongoose';
import { randomInt } from 'crypto';
import type { ISale } from '../models/tenant/Sale';
import type { ICustomer } from '../models/tenant/Customer';
import type { ICustomerSegment } from '../models/tenant/CustomerSegment';
import type { ILoyaltyEntry } from '../models/tenant/LoyaltyEntry';
import type { IShopSettings } from '../models/tenant/ShopSettings';
import type { LedgerKind, LoyaltySettings, LoyaltyTier } from './calc';
import { accrualTarget, bonusExpiresAt, effectiveRate, loyaltySettingsOf, nextTier, simulateLedger, tierFor } from './calc';
import { isDupKey } from '../dbError';
import { logError } from '../logger';

export interface LoyaltyModels {
  Sale: Model<ISale>;
  Customer: Model<ICustomer>;
  CustomerSegment: Model<ICustomerSegment>;
  LoyaltyEntry: Model<ILoyaltyEntry>;
  ShopSettings: Model<IShopSettings>;
}

export async function loadLoyaltySettings(m: Pick<LoyaltyModels, 'ShopSettings'>): Promise<LoyaltySettings> {
  const doc = await m.ShopSettings.findOne({ key: 'main' }, { loyalty: 1 }).lean();
  return loyaltySettingsOf(doc?.loyalty);
}

const oid = (v: string | Types.ObjectId) => (typeof v === 'string' ? new Types.ObjectId(v) : v);

/** Umrbod xarid: bekor qilinmagan sotuvlar (qaytarishdan keyingi) summasi + bonus bilan to'langan qismi */
export async function lifetimeSpend(m: Pick<LoyaltyModels, 'Sale'>, customerId: string | Types.ObjectId): Promise<number> {
  const [r] = await m.Sale.aggregate<{ total: number }>([
    { $match: { customerId: oid(customerId), status: { $ne: 'cancelled' } } },
    { $group: { _id: null, total: { $sum: { $add: ['$totalAmount', { $ifNull: ['$bonusRedeemed', 0] }] } } } },
  ]);
  return Math.max(0, Math.round(r?.total ?? 0));
}

export interface CustomerLoyaltyView {
  customerId: string;
  balance: number;
  lifetimeSpend: number;
  tier: LoyaltyTier | null;
  nextTier: LoyaltyTier | null;
  /** Kassada qo'llanadigan daraja chegirmasi, % (guruh «daraja yo'q» bo'lsa — 0) */
  tierPercent: number;
  /** Shu mijozga keshbek stavkasi, % */
  cashbackPercent: number;
  groupId?: string;
  groupName?: string;
  cardNo?: string;
}

/** Mijozning sodiqlik holati (kassa, mijoz kartochkasi, Telegram karta). Avval muddati o'tgan bonus ayiriladi. */
export async function customerLoyaltyView(
  m: LoyaltyModels,
  customerId: string,
  opts: { settings?: LoyaltySettings; by?: string; now?: Date } = {},
): Promise<CustomerLoyaltyView | null> {
  if (!Types.ObjectId.isValid(customerId)) return null;
  const s = opts.settings ?? (await loadLoyaltySettings(m));
  await settleExpiry(m, customerId, opts.by ?? 'system', opts.now);
  const c = await m.Customer.findById(customerId, { groupId: 1, bonusBalance: 1, cardNo: 1 }).lean();
  if (!c) return null;
  const group = c.groupId ? await m.CustomerSegment.findOne({ _id: c.groupId, kind: 'group' }).lean() : null;
  const spend = s.tiers.length ? await lifetimeSpend(m, customerId) : 0;
  const tier = s.enabled ? tierFor(spend, s.tiers) : null;
  return {
    customerId,
    balance: Math.round(c.bonusBalance ?? 0),
    lifetimeSpend: spend,
    tier,
    nextTier: s.enabled ? nextTier(spend, s.tiers) : null,
    tierPercent: tier && !group?.noTierDiscount ? tier.percent : 0,
    cashbackPercent: s.enabled ? effectiveRate(s, group?.cashbackPercent, Number.POSITIVE_INFINITY) : 0,
    ...(group ? { groupId: String(group._id), groupName: group.name } : {}),
    ...(c.cardNo ? { cardNo: c.cardNo } : {}),
  };
}

interface EntryInput {
  customerId: Types.ObjectId | string;
  kind: LedgerKind;
  amount: number;
  by: string;
  expiresAt?: Date;
  saleId?: Types.ObjectId | string;
  saleNo?: string;
  checkoutId?: string;
  branchId?: Types.ObjectId | string;
  note?: string;
  opKey?: string;
  at?: Date;
}

/**
 * Ledger yozuvi + balans `$inc` (sarflashdan boshqa hamma tur). `opKey` takrorlansa — yozilmaydi (false).
 * `skipBalance` — balans oldindan o'zgartirilgan (redeem: reserveBonus).
 */
export async function postEntry(m: Pick<LoyaltyModels, 'LoyaltyEntry' | 'Customer'>, e: EntryInput, skipBalance = false): Promise<boolean> {
  const amount = Math.round(e.amount);
  if (!amount) return false;
  try {
    await m.LoyaltyEntry.create({
      customerId: oid(e.customerId), kind: e.kind, amount, by: e.by,
      ...(e.expiresAt ? { expiresAt: e.expiresAt } : {}),
      ...(e.saleId ? { saleId: oid(e.saleId) } : {}),
      ...(e.saleNo ? { saleNo: e.saleNo } : {}),
      ...(e.checkoutId ? { checkoutId: e.checkoutId } : {}),
      ...(e.branchId ? { branchId: oid(e.branchId) } : {}),
      ...(e.note ? { note: e.note.slice(0, 300) } : {}),
      ...(e.opKey ? { opKey: e.opKey } : {}),
      ...(e.at ? { createdAt: e.at } : {}),
    });
  } catch (err) {
    if (e.opKey && isDupKey(err)) return false;
    throw err;
  }
  if (!skipBalance) await m.Customer.updateOne({ _id: oid(e.customerId) }, { $inc: { bonusBalance: amount } });
  return true;
}

/** Muddati o'tgan bonusni ayiradi (FIFO). Ayirilgan summa qaytadi. */
export async function settleExpiry(m: Pick<LoyaltyModels, 'LoyaltyEntry' | 'Customer'>, customerId: string | Types.ObjectId, by: string, now = new Date()): Promise<number> {
  const id = oid(customerId);
  // Muddatli yozuv yo'q bo'lsa — hisoblashga hojat yo'q
  if (!(await m.LoyaltyEntry.exists({ customerId: id, expiresAt: { $lte: now } }))) return 0;
  const entries = await m.LoyaltyEntry.find({ customerId: id }, { kind: 1, amount: 1, createdAt: 1, expiresAt: 1 }).sort({ createdAt: 1, _id: 1 }).lean();
  const { due } = simulateLedger(entries.map((e) => ({ kind: e.kind, amount: e.amount, at: e.createdAt ?? now, expiresAt: e.expiresAt ?? null })), now);
  if (due <= 0) return 0;
  // Kalit — hisob asosidagi oxirgi yozuv: parallel ikki chaqiruv bir xil muddatni ikki marta ayirmaydi
  const last = entries[entries.length - 1];
  const wrote = await postEntry(m, { customerId: id, kind: 'expire', amount: -due, by, at: now, note: 'Muddati tugadi', opKey: `exp:${String(last._id)}` });
  return wrote ? due : 0;
}

/** Sarflash uchun bonusni band qiladi (balans ≥ summa shartida atomik). Avval muddati o'tgani ayiriladi. */
export async function reserveBonus(m: Pick<LoyaltyModels, 'LoyaltyEntry' | 'Customer'>, customerId: string, amount: number, by: string): Promise<boolean> {
  const a = Math.round(amount);
  if (a <= 0) return true;
  await settleExpiry(m, customerId, by);
  const r = await m.Customer.updateOne({ _id: oid(customerId), bonusBalance: { $gte: a } }, { $inc: { bonusBalance: -a } });
  return r.modifiedCount === 1;
}

/** Band qilingan bonusni qaytarish (sotuv yozilmadi — kompensatsiya) */
export async function releaseBonus(m: Pick<LoyaltyModels, 'Customer'>, customerId: string, amount: number): Promise<void> {
  const a = Math.round(amount);
  if (a > 0) await m.Customer.updateOne({ _id: oid(customerId) }, { $inc: { bonusBalance: a } });
}

/** Sotuv yozilgach — sarflangan bonus ledgerga (balans reserveBonus da kamaygan). Har qator — alohida yozuv. */
export async function recordRedeem(
  m: Pick<LoyaltyModels, 'LoyaltyEntry' | 'Customer'>,
  input: { customerId: string; by: string; checkoutId?: string; lines: { saleId: string; saleNo: string; branchId?: unknown; bonus: number }[] },
): Promise<void> {
  for (const l of input.lines) {
    if (!(l.bonus > 0)) continue;
    await postEntry(m, {
      customerId: input.customerId, kind: 'redeem', amount: -l.bonus, by: input.by, saleId: l.saleId, saleNo: l.saleNo,
      checkoutId: input.checkoutId, branchId: l.branchId as Types.ObjectId | undefined, opKey: `redeem:${l.saleId}`,
    }, true);
  }
}

/**
 * Yangi sotuv qatorlari: stavka qotiriladi (`loyaltyRate`; dastur o'chiq yoki mijoz yo'q — tegilmaydi) va
 * to'langan pul uchun bonus hisoblanadi. Chek pul summasi `minPurchase` dan kam — stavka 0.
 */
export async function initSalesLoyalty(
  m: LoyaltyModels,
  by: string,
  sales: readonly { saleId: string }[],
  opts: { settings?: LoyaltySettings } = {},
): Promise<void> {
  if (!sales.length) return;
  const s = opts.settings ?? (await loadLoyaltySettings(m));
  if (!s.enabled) return;
  const docs = await m.Sale.find({ _id: { $in: sales.map((x) => x.saleId) } }, { customerId: 1, totalAmount: 1 }).lean();
  const customerId = docs.find((x) => x.customerId)?.customerId;
  if (!customerId) return;
  const c = await m.Customer.findById(customerId, { groupId: 1 }).lean();
  if (!c) return;
  const group = c.groupId ? await m.CustomerSegment.findOne({ _id: c.groupId, kind: 'group' }, { cashbackPercent: 1 }).lean() : null;
  const checkMoney = docs.reduce((a, x) => a + (x.totalAmount ?? 0), 0);
  const rate = effectiveRate(s, group?.cashbackPercent, checkMoney);
  await m.Sale.updateMany({ _id: { $in: docs.filter((x) => x.customerId).map((x) => x._id) }, loyaltyRate: { $exists: false } }, { $set: { loyaltyRate: rate, loyaltyAccrued: 0 } });
  if (rate > 0) for (const x of docs) await syncSaleLoyalty(m, String(x._id), by, s);
}

/**
 * Sotuv qatorining bonusini to'g'rilaydi: target = floor(paidAmount × loyaltyRate) (bekor qilingan — 0).
 * Dastur keyin o'chirilgan bo'lsa — faqat kamayadi (qaytarish/bekor), yangi bonus berilmaydi.
 * Natija — yozilgan farq (ishorali).
 */
export async function syncSaleLoyalty(m: LoyaltyModels, saleId: string, by: string, settings?: LoyaltySettings): Promise<number> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const sale = await m.Sale.findById(saleId, { customerId: 1, loyaltyRate: 1, loyaltyAccrued: 1, paidAmount: 1, status: 1, saleNo: 1, branchId: 1, checkoutId: 1 }).lean();
    if (!sale || !sale.customerId || sale.loyaltyRate == null) return 0;
    const s = settings ?? (await loadLoyaltySettings(m));
    const prev = sale.loyaltyAccrued ?? 0;
    let target = sale.status === 'cancelled' ? 0 : accrualTarget(sale.paidAmount, sale.loyaltyRate);
    if (!s.enabled) target = Math.min(prev, target);
    const delta = target - prev;
    if (delta === 0) return 0;
    const locked = await m.Sale.updateOne({ _id: sale._id, loyaltyAccrued: sale.loyaltyAccrued ?? { $exists: false } }, { $set: { loyaltyAccrued: target } });
    if (locked.modifiedCount !== 1) continue; // parallel hodisa — qayta o'qiladi
    try {
      const now = new Date();
      await postEntry(m, {
        customerId: sale.customerId, kind: delta > 0 ? 'accrue' : 'reverse', amount: delta, by,
        saleId: sale._id, saleNo: sale.saleNo, checkoutId: sale.checkoutId, branchId: sale.branchId,
        ...(delta > 0 ? { expiresAt: bonusExpiresAt(now, s.expiryDays) } : {}),
      });
    } catch (err) {
      // Ledger yozilmadi — qulf qaytariladi (keyingi hodisa qayta urinadi)
      await m.Sale.updateOne({ _id: sale._id, loyaltyAccrued: target }, { $set: { loyaltyAccrued: prev } }).catch(() => {});
      logError('loyalty sync failed', err, { saleId });
      return 0;
    }
    return delta;
  }
  return 0;
}

/** Qaytarish/bekor qilishda sarflangan bonusning qaytgan qismi mijoz balansiga (yangi lot, muddat — bugundan) */
export async function refundBonus(
  m: Pick<LoyaltyModels, 'LoyaltyEntry' | 'Customer' | 'ShopSettings'>,
  input: { customerId: Types.ObjectId | string; amount: number; by: string; saleId: string; saleNo: string; branchId?: unknown; opKey: string; note?: string },
): Promise<void> {
  if (!(input.amount > 0)) return;
  const s = await loadLoyaltySettings(m);
  await postEntry(m, {
    customerId: input.customerId, kind: 'refund', amount: input.amount, by: input.by, saleId: input.saleId, saleNo: input.saleNo,
    branchId: input.branchId as Types.ObjectId | undefined, opKey: input.opKey, note: input.note, expiresAt: bonusExpiresAt(new Date(), s.expiryDays),
  });
}

/** Bonusni qo'lda tuzatish (huquq va sabab — chaqiruvchida). Kamaytirish balansdan oshmaydi. */
export async function adjustBonus(
  m: Pick<LoyaltyModels, 'LoyaltyEntry' | 'Customer' | 'ShopSettings'>,
  input: { customerId: string; amount: number; note: string; by: string },
): Promise<{ ok: true; balance: number } | { ok: false; error: 'notFound' | 'tooMuch' | 'zero' }> {
  const a = Math.round(input.amount);
  if (!a) return { ok: false, error: 'zero' };
  const c = await m.Customer.findById(input.customerId, { bonusBalance: 1 }).lean();
  if (!c) return { ok: false, error: 'notFound' };
  await settleExpiry(m, input.customerId, input.by);
  if (a < 0) {
    const r = await m.Customer.updateOne({ _id: oid(input.customerId), bonusBalance: { $gte: -a } }, { $inc: { bonusBalance: a } });
    if (r.modifiedCount !== 1) return { ok: false, error: 'tooMuch' };
    try {
      await postEntry(m, { customerId: input.customerId, kind: 'adjust', amount: a, by: input.by, note: input.note }, true);
    } catch (err) {
      await m.Customer.updateOne({ _id: oid(input.customerId) }, { $inc: { bonusBalance: -a } });
      throw err;
    }
  } else {
    const s = await loadLoyaltySettings(m);
    await postEntry(m, { customerId: input.customerId, kind: 'adjust', amount: a, by: input.by, note: input.note, expiresAt: bonusExpiresAt(new Date(), s.expiryDays) });
  }
  const after = await m.Customer.findById(input.customerId, { bonusBalance: 1 }).lean();
  return { ok: true, balance: Math.round(after?.bonusBalance ?? 0) };
}

/** Balansni ledgerdan qayta hisoblaydi (nosozlikdan keyin, test) — yangi balans */
export async function reconcileBalance(m: Pick<LoyaltyModels, 'LoyaltyEntry' | 'Customer'>, customerId: string): Promise<number> {
  const [r] = await m.LoyaltyEntry.aggregate<{ total: number }>([
    { $match: { customerId: oid(customerId) } },
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ]);
  const total = Math.round(r?.total ?? 0);
  await m.Customer.updateOne({ _id: oid(customerId) }, { $set: { bonusBalance: total } });
  return total;
}

export const CARD_PREFIX = 'LC';
const CARD_RE = /^LC\d{10}$/;

/** Skanerlangan kod sodiqlik kartasimi (LC + 10 raqam; kichik harf ham) */
export function parseCardCode(raw: string): string | null {
  const v = raw.trim().toUpperCase();
  return CARD_RE.test(v) ? v : null;
}

/** Mijozga karta raqami (bo'lmasa — yaratiladi, noyob) */
export async function ensureCardNo(m: Pick<LoyaltyModels, 'Customer'>, customerId: string): Promise<string | null> {
  const c = await m.Customer.findById(customerId, { cardNo: 1 }).lean();
  if (!c) return null;
  if (c.cardNo) return c.cardNo;
  for (let i = 0; i < 6; i++) {
    const no = `${CARD_PREFIX}${String(randomInt(0, 1e10)).padStart(10, '0')}`;
    try {
      const r = await m.Customer.updateOne({ _id: c._id, cardNo: { $exists: false } }, { $set: { cardNo: no } });
      if (r.modifiedCount === 1) return no;
      const again = await m.Customer.findById(customerId, { cardNo: 1 }).lean();
      if (again?.cardNo) return again.cardNo;
    } catch (err) {
      if (!isDupKey(err)) throw err;
    }
  }
  return null;
}
