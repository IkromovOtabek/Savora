/**
 * Moliya → Kassa / bank: hisoblar (Naqd, Plastik, banklar) qoldig'i, davr harakati, jurnal va oy oxiri qoldiqlari.
 *
 * Manbalar (har biri bitta joydan — boshqa sahifalar bilan bir xil son chiqsin):
 * - Naqd: Naqd kassa formulasi (lib/branchCash) — sotuvdagi naqd to'lov − qaytarish + kirim − chiqim + bankdan olingan pul.
 *   Naqd kirim/chiqim CashFlow'da `accountId` siz.
 * - Plastik: sotuvdagi karta/QR to'lovlari (Uzcard, Humo, Click, Payme, UzQR) + `accountId = Plastik` yozuvlari.
 * - Bank hisoblari: boshlang'ich qoldiq + `accountId` yozuvlari.
 * Jurnalda sotuv tushumi kun bo'yicha bitta qator (hisob bo'yicha), qo'lda yozilganlar — har biri alohida.
 * Bekor qilingan (soft-delete) yozuvlar jurnalda ko'rinadi, lekin hech qaysi summaga kirmaydi.
 */
import type { Model } from 'mongoose';
import type { ISale } from './models/tenant/Sale';
import type { ICashFlow } from './models/tenant/CashFlow';
import type { IBankReceipt } from './models/tenant/BankReceipt';
import type { IMoneyAccount, MoneyAccountKind } from './models/tenant/MoneyAccount';
import type { ICashShift } from './models/tenant/CashShift';
import type { IPieceworkEntry } from './models/tenant/PieceworkEntry';
import { isCashMethod } from './payMethods';
import { KASSA_SALE_FILTER, countsInKassa, effectivePaymentType } from './kassa';
import { loadBranchCash } from './branchCash';
import { loadCashFlowLocks } from './cashFlowLock';
import { toDayKey } from './period';

export interface KbAccount {
  id: string;
  name: string;
  kind: MoneyAccountKind;
  system?: 'cash' | 'card';
  openingBalance: number;
  active: boolean;
}

/** Hisob harakati: kirim / chiqim (perekit alohida — «Sof oqim»ga kirmaydi) */
export interface KbMove { in: number; out: number; trIn: number; trOut: number }

export type KbSource = 'manual' | 'sales' | 'refund' | 'bankIn';

export interface KbRow {
  id: string;
  /** ISO vaqt */
  at: string;
  accountId: string;
  type: 'income' | 'expense';
  transfer: boolean;
  source: KbSource;
  amount: number;
  category: string;
  subCategory: string;
  counterparty: string;
  note: string;
  recordedBy: string;
  branchId?: string;
  cancelled?: { at: string; by: string; reason: string };
  /** Bekor qilib bo'lmaydi: avtomatik (sotuv/bank) yoki tizim yozuvi (lib/cashFlowLock) */
  locked: boolean;
}

const emptyMove = (): KbMove => ({ in: 0, out: 0, trIn: 0, trOut: 0 });

type Models = {
  Sale: Model<ISale>;
  CashFlow: Model<ICashFlow>;
  BankReceipt: Model<IBankReceipt>;
  MoneyAccount: Model<IMoneyAccount>;
  CashShift: Model<ICashShift>;
  PieceworkEntry: Model<IPieceworkEntry>;
};

/** Tizim hisoblarini (Naqd, Plastik) yaratadi — takror chaqirish xavfsiz */
export async function ensureMoneyAccounts(MoneyAccount: Model<IMoneyAccount>, names = { cash: 'Naqd', card: 'Plastik' }): Promise<void> {
  const have = await MoneyAccount.find({ system: { $in: ['cash', 'card'] } }).select('system').lean();
  const has = new Set(have.map((a) => a.system));
  const want: { system: 'cash' | 'card'; name: string; kind: MoneyAccountKind; order: number }[] = [
    { system: 'cash', name: names.cash, kind: 'cash', order: 0 },
    { system: 'card', name: names.card, kind: 'card', order: 1 },
  ];
  for (const w of want) {
    if (has.has(w.system)) continue;
    await MoneyAccount.create({ ...w, openingBalance: 0, active: true }).catch(async () => {
      // Shu nomli bank hisobi bor (unikal nom) — nomiga belgi qo'shib yaratamiz
      await MoneyAccount.create({ ...w, name: `${w.name} (${w.system})`, openingBalance: 0, active: true }).catch(() => {});
    });
  }
}

export async function loadAccounts(MoneyAccount: Model<IMoneyAccount>): Promise<KbAccount[]> {
  const list = await MoneyAccount.find().sort({ order: 1, createdAt: 1 }).lean();
  return list.map((a) => ({
    id: String(a._id), name: a.name, kind: a.kind, system: a.system,
    openingBalance: a.openingBalance ?? 0, active: a.active !== false,
  }));
}

/* ───────────── Sof funksiyalar: sotuv to'lovlari → hisob harakati ───────────── */

type SaleLike = Pick<ISale, 'status' | 'paymentType' | 'payments' | 'returns'> & { cancelledAt?: Date | null; branchId?: unknown };

export interface SalePiece { at: Date; account: 'cash' | 'card'; amount: number; refund: boolean; branchId?: string }

/**
 * Sotuvdagi pul: naqd (Naqd kassa qoidasi bilan bir xil — isCashMethod + effectivePaymentType 'cash'),
 * karta/QR (Plastik), qisman qaytarishda mijozga qaytarilgan naqd (Naqd chiqimi). [start, end) oralig'ida.
 */
export function salePieces(sales: SaleLike[], start: Date, end: Date): SalePiece[] {
  const out: SalePiece[] = [];
  for (const s of sales) {
    if (!countsInKassa(s)) continue;
    const branchId = s.branchId ? String(s.branchId) : undefined;
    for (const p of s.payments ?? []) {
      const at = new Date(p.paidAt);
      if (!(at >= start && at < end) || !(p.amount > 0)) continue;
      if (isCashMethod(p.method)) {
        if (effectivePaymentType(s.paymentType, p) === 'cash') out.push({ at, account: 'cash', amount: p.amount, refund: false, branchId });
      } else {
        out.push({ at, account: 'card', amount: p.amount, refund: false, branchId });
      }
    }
    for (const r of s.returns ?? []) {
      const at = new Date(r.returnedAt);
      if (!(at >= start && at < end) || !(r.refundAmount > 0)) continue;
      out.push({ at, account: 'cash', amount: r.refundAmount, refund: true, branchId });
    }
  }
  return out;
}

/** Davr harakati: hisob → {kirim, chiqim, perekit} */
export function movesOf(
  pieces: SalePiece[],
  flows: { accountId?: unknown; type: 'income' | 'expense'; amount: number; transferId?: unknown; createdAt?: Date }[],
  receipts: { amount: number; receivedAt: Date }[],
  ids: { cash: string; card: string },
  start: Date,
  end: Date,
): Map<string, KbMove> {
  const map = new Map<string, KbMove>();
  const m = (id: string) => { let v = map.get(id); if (!v) map.set(id, (v = emptyMove())); return v; };
  const inR = (d?: Date) => !!d && d >= start && d < end;
  for (const p of pieces) {
    if (!inR(p.at)) continue;
    const v = m(p.account === 'cash' ? ids.cash : ids.card);
    if (p.refund) v.out += p.amount;
    else v.in += p.amount;
  }
  for (const f of flows) {
    if (!inR(f.createdAt ? new Date(f.createdAt) : undefined)) continue;
    const v = m(f.accountId ? String(f.accountId) : ids.cash);
    if (f.transferId) {
      if (f.type === 'income') v.trIn += f.amount;
      else v.trOut += f.amount;
    } else if (f.type === 'income') v.in += f.amount;
    else v.out += f.amount;
  }
  for (const r of receipts) {
    if (!inR(new Date(r.receivedAt))) continue;
    m(ids.cash).in += r.amount;
  }
  return map;
}

export const moveNet = (v?: KbMove) => (v ? v.in - v.out + v.trIn - v.trOut : 0);

/* ───────────── Yuklovchilar ───────────── */

/** Hisoblarning joriy (barcha vaqt) qoldig'i */
export async function loadBalances(m: Models, accounts: KbAccount[]): Promise<Map<string, number>> {
  const cash = accounts.find((a) => a.system === 'cash');
  const card = accounts.find((a) => a.system === 'card');
  const [cashRes, cardSales, flows] = await Promise.all([
    loadBranchCash(m),
    m.Sale.aggregate<{ total: number }>([
      { $match: KASSA_SALE_FILTER },
      { $unwind: '$payments' },
      { $match: { 'payments.method': { $nin: [null, 'cash'] }, 'payments.amount': { $gt: 0 } } },
      { $group: { _id: null, total: { $sum: '$payments.amount' } } },
    ]),
    m.CashFlow.aggregate<{ _id: { a: unknown; t: string }; total: number }>([
      { $match: { accountId: { $ne: null } } },
      { $group: { _id: { a: '$accountId', t: '$type' }, total: { $sum: '$amount' } } },
    ]),
  ]);
  const bal = new Map<string, number>();
  for (const a of accounts) bal.set(a.id, a.system === 'cash' ? 0 : a.openingBalance);
  if (cash) {
    let total = cashRes.unbranched.income - cashRes.unbranched.expense + cashRes.unbranched.bankIn;
    for (const r of cashRes.byBranch.values()) total += r.cash;
    bal.set(cash.id, total);
  }
  if (card) bal.set(card.id, (bal.get(card.id) ?? 0) + (cardSales[0]?.total ?? 0));
  for (const f of flows) {
    const id = String(f._id.a);
    if (!bal.has(id)) continue;
    bal.set(id, (bal.get(id) ?? 0) + (f._id.t === 'income' ? f.total : -f.total));
  }
  return bal;
}

/** [start, end) oralig'idagi xom ma'lumot (sotuv bo'laklari, yozuvlar — bekor qilinganlar bilan, bank tushumlari) */
async function loadWindow(m: Models, start: Date, end: Date) {
  const range = { $gte: start, $lt: end };
  const [sales, flows, receipts] = await Promise.all([
    m.Sale.find({ $and: [KASSA_SALE_FILTER, { $or: [{ 'payments.paidAt': range }, { 'returns.returnedAt': range }] }] })
      .select('status cancelledAt paymentType payments returns branchId')
      .limit(50000)
      .lean(),
    m.CashFlow.find({ createdAt: range }).setOptions({ withDeleted: true }).sort({ createdAt: -1 }).limit(20000).lean(),
    m.BankReceipt.find({ receivedAt: range }).select('bankName amount receivedAt note branchId recordedBy').limit(20000).lean(),
  ]);
  return { pieces: salePieces(sales as SaleLike[], start, end), flows, receipts };
}

export interface KbView {
  accounts: KbAccount[];
  balance: Map<string, number>;
  today: Map<string, KbMove>;
  month: Map<string, KbMove>;
  period: Map<string, KbMove>;
  rows: KbRow[];
  /** Davr chiqimlari toifa bo'yicha (perekit va bekor qilinganlarsiz) */
  expenseByCategory: { name: string; total: number }[];
}

/**
 * Kassa / bank sahifasi uchun hammasi bitta yuklashda. `start..end` — tanlangan davr (jurnal va kartalar);
 * «Bugun» va «Shu oy» qatorlari uchun oyning boshidan ham yuklanadi.
 */
export async function loadKassaBank(m: Models, start: Date, end: Date, now = new Date()): Promise<KbView> {
  await ensureMoneyAccounts(m.MoneyAccount);
  const accounts = await loadAccounts(m.MoneyAccount);
  const ids = {
    cash: accounts.find((a) => a.system === 'cash')?.id ?? 'cash',
    card: accounts.find((a) => a.system === 'card')?.id ?? 'card',
  };

  const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0);
  const tomorrow = new Date(todayStart); tomorrow.setDate(tomorrow.getDate() + 1);
  const monthStart = new Date(todayStart); monthStart.setDate(1);
  const wStart = new Date(Math.min(start.getTime(), monthStart.getTime()));
  const wEnd = new Date(Math.max(end.getTime(), tomorrow.getTime()));

  const [balance, w] = await Promise.all([loadBalances(m, accounts), loadWindow(m, wStart, wEnd)]);
  const live = w.flows.filter((f) => !(f as { deletedAt?: Date | null }).deletedAt);
  const moves = (a: Date, b: Date) => movesOf(w.pieces, live, w.receipts, ids, a, b);

  const inSel = (d: Date) => d >= start && d < end;
  const selFlows = w.flows.filter((f) => f.createdAt && inSel(new Date(f.createdAt)));
  const locks = await loadCashFlowLocks(m, selFlows);

  const rows: KbRow[] = [];
  for (const f of selFlows) {
    const del = f as { deletedAt?: Date | null; deletedBy?: string };
    rows.push({
      id: String(f._id),
      at: new Date(f.createdAt!).toISOString(),
      accountId: f.accountId ? String(f.accountId) : ids.cash,
      type: f.type,
      transfer: !!f.transferId,
      source: 'manual',
      amount: f.amount,
      category: f.category || '',
      subCategory: f.subCategory || '',
      counterparty: f.counterparty || '',
      note: f.description && f.description !== f.category ? f.description : '',
      recordedBy: f.recordedBy,
      branchId: f.branchId ? String(f.branchId) : undefined,
      ...(del.deletedAt ? { cancelled: { at: new Date(del.deletedAt).toISOString(), by: del.deletedBy ?? '', reason: f.cancelReason ?? '' } } : {}),
      locked: !!del.deletedAt || locks.has(String(f._id)),
    });
  }

  // Sotuv tushumi — kun va hisob bo'yicha bitta qator (har sotuv alohida emas)
  const daySales = new Map<string, KbRow>();
  for (const p of w.pieces) {
    if (!inSel(p.at)) continue;
    const day = toDayKey(p.at);
    const acc = p.account === 'cash' ? ids.cash : ids.card;
    const key = `${p.refund ? 'refund' : 'sales'}:${day}:${acc}`;
    let r = daySales.get(key);
    if (!r) {
      const at = new Date(p.at); at.setHours(23, 59, 0, 0);
      r = {
        id: key, at: at.toISOString(), accountId: acc, type: p.refund ? 'expense' : 'income', transfer: false,
        source: p.refund ? 'refund' : 'sales', amount: 0, category: '', subCategory: '', counterparty: '', note: '',
        recordedBy: '', locked: true,
      };
      daySales.set(key, r);
    }
    r.amount += p.amount;
  }
  rows.push(...daySales.values());

  for (const r of w.receipts) {
    const at = new Date(r.receivedAt);
    if (!inSel(at)) continue;
    rows.push({
      id: `bank:${String(r._id)}`, at: at.toISOString(), accountId: ids.cash, type: 'income', transfer: false,
      source: 'bankIn', amount: r.amount, category: '', subCategory: '', counterparty: r.bankName, note: r.note ?? '',
      recordedBy: r.recordedBy, branchId: r.branchId ? String(r.branchId) : undefined, locked: true,
    });
  }
  rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

  const byCat = new Map<string, number>();
  for (const f of selFlows) {
    if (f.type !== 'expense' || f.transferId || (f as { deletedAt?: Date | null }).deletedAt) continue;
    const name = f.category || '—';
    byCat.set(name, (byCat.get(name) ?? 0) + f.amount);
  }

  return {
    accounts,
    balance,
    today: moves(todayStart, tomorrow),
    month: moves(monthStart, tomorrow),
    period: moves(start, end),
    rows,
    expenseByCategory: [...byCat.entries()].map(([name, total]) => ({ name, total })).sort((a, b) => b.total - a.total),
  };
}

/**
 * Oy oxiri qoldiqlari: oxirgi `months` oy (joriy oy ham) har biri oxiridagi qoldiq.
 * Joriy qoldiqdan orqaga: qoldiq(oy oxiri) = joriy − (oy oxiridan keyingi sof harakat).
 */
export async function loadMonthEnds(m: Models, months = 12, now = new Date()): Promise<{ accounts: KbAccount[]; rows: { ym: string; end: Date; values: Map<string, number> }[] }> {
  await ensureMoneyAccounts(m.MoneyAccount);
  const accounts = await loadAccounts(m.MoneyAccount);
  const ids = {
    cash: accounts.find((a) => a.system === 'cash')?.id ?? 'cash',
    card: accounts.find((a) => a.system === 'card')?.id ?? 'card',
  };
  const first = new Date(now.getFullYear(), now.getMonth() - (months - 1), 1);
  // Kelajak sanali yozuv bo'lmaydi (forma rad etadi) — oyna ertangi kun oxirigacha
  const wEnd = new Date(now); wEnd.setHours(0, 0, 0, 0); wEnd.setDate(wEnd.getDate() + 2);
  const [balance, w] = await Promise.all([loadBalances(m, accounts), loadWindow(m, first, wEnd)]);
  const live = w.flows.filter((f) => !(f as { deletedAt?: Date | null }).deletedAt);

  const rows: { ym: string; end: Date; values: Map<string, number> }[] = [];
  for (let i = 0; i < months; i++) {
    const mStart = new Date(first.getFullYear(), first.getMonth() + i, 1);
    const mEnd = new Date(first.getFullYear(), first.getMonth() + i + 1, 1);
    // Oy oxiridan bugungacha (va kelajak sanali yozuvlar) — orqaga ayiriladi
    const after = movesOf(w.pieces, live, w.receipts, ids, mEnd, wEnd);
    const values = new Map<string, number>();
    for (const a of accounts) values.set(a.id, (balance.get(a.id) ?? 0) - moveNet(after.get(a.id)));
    rows.push({ ym: `${mStart.getFullYear()}-${String(mStart.getMonth() + 1).padStart(2, '0')}`, end: new Date(mEnd.getTime() - 1), values });
  }
  return { accounts, rows: rows.reverse() };
}

