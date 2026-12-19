/**
 * Tahliliy hisobotlar uchun Mongo so'rovlari (sahifalar va CSV eksport bir xil funksiyadan foydalanadi).
 * Hisob qoidalari — sof funksiyalarda (abc.ts, customers.ts, sellThrough.ts, targets.ts); bu yerda faqat yig'ish.
 *
 * Umumiy qoida (Mahsulotlar/Sotuvchilar hisoboti bilan bir xil): bekor qilingan sotuv kirmaydi; qisman qaytarish sotuvning
 * o'zida `totalAmount` va `productSnapshot.saleQuantity` ni kamaytiradi — shuning uchun tushum = Σ totalAmount (chegirma
 * allaqachon ayirilgan, to'lov turi — naqd/qarz/nasiya/bank — farqi yo'q), soni = Σ saleQuantity, tannarx = SALE_COST_EXPR,
 * yalpi foyda = tushum − tannarx. Sotuv sanasi — createdAt (davr chegaralari chaqiruvchida, lib/period).
 */
import { Types, type Model } from 'mongoose';
import { branchAggMatch, MATCH_NOTHING } from '../branchScope';
import { SALE_COST_EXPR } from '../saleProfit';
import { tashkentMonthBounds } from '../period';
import type { SessionUser } from '../session';
import type { ISale } from '../models/tenant/Sale';
import type { IProduct } from '../models/tenant/Product';
import type { ICustomer } from '../models/tenant/Customer';
import type { ISupplier } from '../models/tenant/Supplier';
import type { IGoodsReceipt } from '../models/tenant/GoodsReceipt';
import type { ISalesTarget } from '../models/tenant/SalesTarget';
import { addQtyByUnit, unitKey, type QtyByUnit } from '../unitTotals';
import { classifyAbc, classifyXyz, weeklySeries, xyzWindow, WEEK_MS, XYZ_MIN_WEEKS, type AbcClass, type XyzClass } from './abc';
import { summarizeCustomers, type CustomerAgg, type CustomersSummary } from './customers';
import { receiptSellThrough, type LineThrough } from './sellThrough';
import { shiftMonth, targetFact, targetProgress, visibleTargets, type TargetProgress } from './targets';

export type Match = Record<string, unknown>;

const SALE_QTY = { $ifNull: ['$productSnapshot.saleQuantity', 1] };
const NOT_CANCELLED = { status: { $ne: 'cancelled' } };

/**
 * Hisobot doirasi: filial login — faqat o'z filiali (branchAggMatch, fail-closed); egasi `?b=` bilan bitta filialni
 * tanlashi mumkin (faqat ro'yxatdagi faol filial). Tanlangan filial id'si va Mongo $match bo'lagi qaytadi.
 */
export function reportScope(
  user: Pick<SessionUser, 'role' | 'branchId'>,
  rawBranch: unknown,
  branchIds: readonly string[],
): { branchSel: string; match: Match } {
  const base = branchAggMatch(user);
  const sel = user.role === 'admin' && typeof rawBranch === 'string' && branchIds.includes(rawBranch) && Types.ObjectId.isValid(rawBranch)
    ? rawBranch : '';
  return { branchSel: sel, match: sel ? { ...base, branchId: new Types.ObjectId(sel) } : { ...base } };
}

/* ───────────────────────────── ABC / XYZ ───────────────────────────── */

export type AbcMetric = 'qty' | 'revenue' | 'profit';
export const ABC_METRICS: readonly AbcMetric[] = ['revenue', 'profit', 'qty'];

export interface AbcItem {
  name: string;
  unit: string;
  qty: number;
  revenue: number;
  cost: number;
  profit: number;
  count: number;
  share: number;
  cumShare: number;
  cls: AbcClass;
  xyz: { cv: number; cls: XyzClass } | null;
}

export interface AbcReport {
  rows: AbcItem[];
  counts: Record<AbcClass, number>;
  /** XYZ uchun olingan to'liq haftalar soni (< XYZ_MIN_WEEKS — XYZ yo'q) */
  weeks: number;
  totals: { qty: QtyByUnit; revenue: number; cost: number };
}

type AbcGroup = { _id: { name: string; unit: string }; qty: number; revenue: number; cost: number; count: number; first: Date };

export async function loadAbc(Sale: Model<ISale>, match: Match, start: Date, end: Date, metric: AbcMetric): Promise<AbcReport> {
  const base = { ...match, createdAt: { $gte: start, $lt: end }, ...NOT_CANCELLED };
  const nameKey = { name: { $ifNull: ['$productSnapshot.name', '—'] }, unit: { $ifNull: ['$productSnapshot.unit', 'dona'] } };
  const groups = await Sale.aggregate<AbcGroup>([
    { $match: base },
    { $group: { _id: nameKey, qty: { $sum: SALE_QTY }, revenue: { $sum: '$totalAmount' }, cost: { $sum: SALE_COST_EXPR }, count: { $sum: 1 }, first: { $min: '$createdAt' } } },
  ]);
  const firstSale = groups.reduce<Date | null>((m, g) => (!m || g.first < m ? g.first : m), null);
  const win = xyzWindow(start, end, firstSale);

  const weekly = new Map<string, { week: number; qty: number }[]>();
  if (groups.length && win.weeks >= XYZ_MIN_WEEKS) {
    const buckets = await Sale.aggregate<{ _id: { name: string; unit: string; w: number }; qty: number }>([
      { $match: { ...base, createdAt: { $gte: win.from, $lt: end } } },
      { $group: { _id: { ...nameKey, w: { $floor: { $divide: [{ $subtract: [end, '$createdAt'] }, WEEK_MS] } } }, qty: { $sum: SALE_QTY } } },
    ]);
    for (const b of buckets) {
      const k = `${b._id.name}\u0000${b._id.unit}`;
      const list = weekly.get(k) ?? [];
      list.push({ week: b._id.w, qty: b.qty });
      weekly.set(k, list);
    }
  }

  const valueOf = (g: AbcGroup) => (metric === 'qty' ? g.qty : metric === 'profit' ? g.revenue - g.cost : g.revenue);
  const byKey = new Map(groups.map((g) => [`${g._id.name}\u0000${g._id.unit}`, g]));
  const abc = classifyAbc(groups.map((g) => ({ key: `${g._id.name}\u0000${g._id.unit}`, value: valueOf(g), label: `${g._id.name} ${g._id.unit}` })));
  const totals = { qty: {} as QtyByUnit, revenue: 0, cost: 0 };
  const rows: AbcItem[] = abc.rows.map((r) => {
    const g = byKey.get(r.key)!;
    addQtyByUnit(totals.qty, g.qty, g._id.unit);
    totals.revenue += g.revenue;
    totals.cost += g.cost;
    const series = win.weeks >= XYZ_MIN_WEEKS ? weeklySeries(weekly.get(r.key) ?? [], win.weeks) : [];
    return {
      name: g._id.name, unit: unitKey(g._id.unit), qty: g.qty, revenue: g.revenue, cost: g.cost, profit: g.revenue - g.cost, count: g.count,
      share: r.share, cumShare: r.cumShare, cls: r.cls, xyz: series.length ? classifyXyz(series) : null,
    };
  });
  return { rows, counts: abc.counts, weeks: win.weeks, totals };
}

/* ───────────────────────────── Mijozlar ───────────────────────────── */

export interface CustomersReport extends CustomersSummary {
  names: Map<string, { name: string; phone: string }>;
}

export async function loadCustomers(
  Sale: Model<ISale>, Customer: Model<ICustomer>, match: Match, start: Date, end: Date, top = 100,
): Promise<CustomersReport> {
  const aggs = await Sale.aggregate<CustomerAgg & { _id: Types.ObjectId; name?: string; phone?: string }>([
    { $match: { ...match, createdAt: { $gte: start, $lt: end }, ...NOT_CANCELLED, customerId: { $type: 'objectId' } } },
    // Avval chek (kassa savatchasi) bo'yicha, keyin mijoz bo'yicha — cheklar soni to'g'ri chiqadi
    { $group: {
      _id: { c: '$customerId', k: { $ifNull: ['$checkoutId', { $toString: '$_id' }] } },
      spent: { $sum: '$totalAmount' }, at: { $min: '$createdAt' },
      name: { $max: '$customerSnapshot.fullName' }, phone: { $max: '$customerSnapshot.phone' },
    } },
    { $group: {
      _id: '$_id.c', checks: { $sum: 1 }, spent: { $sum: '$spent' }, first: { $min: '$at' }, last: { $max: '$at' },
      name: { $max: '$name' }, phone: { $max: '$phone' },
    } },
  ]);
  const ids = aggs.map((a) => a._id);
  // Yangi/qaytgan — do'kondagi (barcha filiallar) birinchi bekor qilinmagan xarid bo'yicha
  const firsts = ids.length
    ? await Sale.aggregate<{ _id: Types.ObjectId; first: Date }>([
        { $match: { customerId: { $in: ids }, ...NOT_CANCELLED } },
        { $group: { _id: '$customerId', first: { $min: '$createdAt' } } },
      ])
    : [];
  const summary = summarizeCustomers(
    aggs.map((a) => ({ customerId: String(a._id), checks: a.checks, spent: a.spent, first: a.first, last: a.last })),
    new Map(firsts.map((f) => [String(f._id), f.first])),
    start,
  );
  const topIds = summary.rows.slice(0, top).map((r) => r.customerId);
  const docs = topIds.length ? await Customer.find({ _id: { $in: topIds } }).select('fullName phone').lean() : [];
  const snap = new Map(aggs.map((a) => [String(a._id), { name: a.name ?? '—', phone: a.phone ?? '' }]));
  const names = new Map(topIds.map((id) => [id, snap.get(id) ?? { name: '—', phone: '' }]));
  for (const c of docs) names.set(String(c._id), { name: c.fullName, phone: c.phone });
  return { ...summary, names };
}

/* ───────────────────────────── Yetkazib beruvchilar ───────────────────────────── */

export interface SupplierRow {
  supplierId: string | null;
  name: string;
  qty: QtyByUnit;
  revenue: number;
  cost: number;
  profit: number;
  count: number;
  products: number;
  share: number;
}

/**
 * Sotuvlar mahsulotning JORIY yetkazib beruvchisi (Product.supplierId; kirim aktida ham shu yoziladi) bo'yicha.
 * O'chirilgan mahsulot ham hisobga kiradi ($lookup soft-delete'ni chetlab o'tadi); mahsulot topilmasa yoki
 * yetkazib beruvchisi yo'q bo'lsa — «ko'rsatilmagan» qatori.
 */
export async function loadSuppliers(
  Sale: Model<ISale>, Product: Model<IProduct>, Supplier: Model<ISupplier>, match: Match, start: Date, end: Date,
): Promise<{ rows: SupplierRow[]; totals: { qty: QtyByUnit; revenue: number; cost: number; count: number } }> {
  const groups = await Sale.aggregate<{ _id: { s: Types.ObjectId | null; u: string }; qty: number; revenue: number; cost: number; count: number; products: number }>([
    { $match: { ...match, createdAt: { $gte: start, $lt: end }, ...NOT_CANCELLED } },
    { $group: {
      _id: { p: '$productId', u: { $ifNull: ['$productSnapshot.unit', 'dona'] } },
      qty: { $sum: SALE_QTY }, revenue: { $sum: '$totalAmount' }, cost: { $sum: SALE_COST_EXPR }, count: { $sum: 1 },
    } },
    { $lookup: { from: Product.collection.collectionName, localField: '_id.p', foreignField: '_id', as: 'p', pipeline: [{ $project: { supplierId: 1 } }] } },
    { $group: {
      _id: { s: { $ifNull: [{ $arrayElemAt: ['$p.supplierId', 0] }, null] }, u: '$_id.u' },
      qty: { $sum: '$qty' }, revenue: { $sum: '$revenue' }, cost: { $sum: '$cost' }, count: { $sum: '$count' }, products: { $sum: 1 },
    } },
  ]);
  const ids = [...new Set(groups.map((g) => (g._id.s ? String(g._id.s) : '')).filter(Boolean))];
  const sups = ids.length ? await Supplier.find({ _id: { $in: ids } }).setOptions({ withDeleted: true }).select('name').lean() : [];
  const nameOf = new Map(sups.map((s) => [String(s._id), s.name]));
  const by = new Map<string, SupplierRow>();
  const totals = { qty: {} as QtyByUnit, revenue: 0, cost: 0, count: 0 };
  for (const g of groups) {
    const id = g._id.s ? String(g._id.s) : '';
    const row = by.get(id) ?? { supplierId: id || null, name: id ? (nameOf.get(id) ?? '—') : '', qty: {}, revenue: 0, cost: 0, profit: 0, count: 0, products: 0, share: 0 };
    addQtyByUnit(row.qty, g.qty, g._id.u);
    row.revenue += g.revenue;
    row.cost += g.cost;
    row.profit = row.revenue - row.cost;
    row.count += g.count;
    row.products += g.products;
    by.set(id, row);
    addQtyByUnit(totals.qty, g.qty, g._id.u);
    totals.revenue += g.revenue;
    totals.cost += g.cost;
    totals.count += g.count;
  }
  const rows = [...by.values()]
    .map((r) => ({ ...r, share: totals.revenue > 0 ? Math.round((r.revenue / totals.revenue) * 1000) / 10 : 0 }))
    .sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name));
  return { rows, totals };
}

/* ───────────────────────────── Kirimlar bo'yicha sotilish ───────────────────────────── */

export interface ReceiptThroughRow {
  id: string;
  docNo: string;
  postedAt: Date;
  supplierName: string;
  branchId: string;
  value: number;
  soldValue: number;
  pct: number;
  lines: (LineThrough & { name: string; unit: string; received: number; amount: number })[];
}

export const RECEIPTS_LIMIT = 200;

/** Davrda o'tkazilgan (posted) kirim aktlari va har qatorning akt sanasidan beri sotilishi (sellThrough.ts qoidasi) */
export async function loadReceiptSellThrough(
  GoodsReceipt: Model<IGoodsReceipt>, Sale: Model<ISale>, match: Match, start: Date, end: Date,
  opts: { now?: Date; limit?: number } = {},
): Promise<ReceiptThroughRow[]> {
  const now = opts.now ?? new Date();
  const receipts = await GoodsReceipt.find({ ...match, status: 'posted', createdAt: { $lt: end }, postedAt: { $gte: start, $lt: end } })
    .sort({ postedAt: -1 }).limit(opts.limit ?? RECEIPTS_LIMIT)
    .select('docNo postedAt supplierName branchId lines.productId lines.name lines.baseQty lines.baseUnit lines.amount')
    .lean();
  if (!receipts.length) return [];
  // (mahsulot, akt sanasi) → shu sanadan keyin sotilgan miqdor. Har akt sanasi — alohida $sum bo'lagi; ko'p akt
  // bo'lsa — 100 tadan bo'lib so'raladi (bitta $group'da yuzlab akkumulyator bo'lmasin)
  const soldSince = new Map<string, number>();
  const CHUNK = 100;
  for (let i = 0; i < receipts.length; i += CHUNK) {
    const part = receipts.slice(i, i + CHUNK);
    const thresholds = [...new Set(part.map((r) => (r.postedAt as Date).getTime()))].sort((a, b) => a - b);
    const productIds = [...new Set(part.flatMap((r) => r.lines.map((l) => String(l.productId))))].map((id) => new Types.ObjectId(id));
    const sums: Record<string, unknown> = {};
    thresholds.forEach((t, k) => { sums[`s${k}`] = { $sum: { $cond: [{ $gte: ['$createdAt', new Date(t)] }, SALE_QTY, 0] } }; });
    const sold = await Sale.aggregate<Record<string, number> & { _id: Types.ObjectId }>([
      { $match: { ...match, productId: { $in: productIds }, ...NOT_CANCELLED, createdAt: { $gte: new Date(thresholds[0]), $lte: now } } },
      { $group: { _id: '$productId', ...sums } },
    ]);
    for (const row of sold) thresholds.forEach((t, k) => soldSince.set(`${row._id}|${t}`, row[`s${k}`] ?? 0));
  }
  return receipts.map((r) => {
    const t = (r.postedAt as Date).getTime();
    const st = receiptSellThrough(r.lines.map((l) => ({
      received: l.baseQty, amount: l.amount ?? 0, soldSince: soldSince.get(`${l.productId}|${t}`) ?? 0,
    })));
    return {
      id: String(r._id), docNo: r.docNo, postedAt: r.postedAt as Date, supplierName: r.supplierName ?? '', branchId: String(r.branchId),
      value: st.value, soldValue: st.soldValue, pct: st.pct,
      lines: st.lines.map((x, i) => ({ ...x, name: r.lines[i].name, unit: unitKey(r.lines[i].baseUnit), received: r.lines[i].baseQty, amount: r.lines[i].amount ?? 0 })),
    };
  });
}

/* ───────────────────────────── Targetlar fakti ───────────────────────────── */

/** Oy [start, keyingi oy boshi) — Toshkent vaqti */
export function monthRange(ym: string): { start: Date; end: Date } {
  return { start: tashkentMonthBounds(ym).start, end: tashkentMonthBounds(shiftMonth(ym, 1)).start };
}

/** Oy sotuvlari filial × sotuvchi bo'yicha (targetFact uchun) */
export async function loadMonthSales(Sale: Model<ISale>, match: Match, ym: string): Promise<{ branchId: string; soldBy: string; revenue: number }[]> {
  const { start, end } = monthRange(ym);
  const rows = await Sale.aggregate<{ _id: { b: Types.ObjectId; s: string }; revenue: number }>([
    { $match: { ...match, createdAt: { $gte: start, $lt: end }, ...NOT_CANCELLED } },
    { $group: { _id: { b: '$branchId', s: '$soldBy' }, revenue: { $sum: '$totalAmount' } } },
  ]);
  return rows.map((r) => ({ branchId: String(r._id.b), soldBy: r._id.s ?? '', revenue: r.revenue }));
}

export interface TargetView {
  id: string;
  month: string;
  branchId: string | null;
  seller: string | null;
  amount: number;
  progress: TargetProgress;
}

/** Oy targetlari (foydalanuvchi ko'radiganlari) va har birining fakti/prognozi — sahifa va bosh sahifa vidjeti */
export async function loadTargetViews(
  SalesTarget: Model<ISalesTarget>, Sale: Model<ISale>,
  user: Pick<SessionUser, 'role' | 'branchId' | 'username'>, ym: string, mode: 'page' | 'widget', now = new Date(),
): Promise<TargetView[]> {
  const own = user.role === 'admin' ? {}
    : user.branchId && Types.ObjectId.isValid(user.branchId) ? { branchId: new Types.ObjectId(user.branchId) } : MATCH_NOTHING;
  const docs = await SalesTarget.find({ month: ym, ...own }).lean();
  const items = visibleTargets(
    docs.map((t) => ({ id: String(t._id), month: t.month, branchId: t.branchId ? String(t.branchId) : null, seller: t.seller ?? null, amount: t.amount })),
    { role: user.role, branchId: user.branchId ?? null, username: user.username },
    mode,
  );
  if (!items.length) return [];
  const groups = await loadMonthSales(Sale, branchAggMatch(user), ym);
  return items.map((t) => ({ ...t, progress: targetProgress(t.amount, targetFact(groups, t), ym, now) }));
}
