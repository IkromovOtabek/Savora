/**
 * Inventarizatsiya (sanoq) amallari — server. Web (server action), web API (eksport) va mobil API shu
 * funksiyalarni `InventoryCtx` bilan chaqiradi. Hisob qoidalari — ./calc.ts (bir vaqtda sotuv qoidasi o'sha yerda).
 *
 * Oqim: yaratish (draft) → boshlash (counting: qatorlar + qoldiq «surati») → skaner/qo'lda sanash →
 * farq akti (ko'rib chiqish) → qo'llash (completed: kamomad — HC-… «Inventarizatsiya kamomadi», ortiqcha — OR-…
 * StockAdjustment hujjatlari, mahsulot tarixi, audit) yoki bekor qilish (cancelled — omborga hech narsa yozilmaydi).
 *
 * Qo'llash idempotent: hujjat atomik «band qilinadi» (applyLock), ikkinchi bosish/so'rov omborni qayta
 * o'zgartirmaydi; birorta mahsulot yangilanmasa — hammasi qaytariladi (runWithCompensation).
 */
import { Types } from 'mongoose';
import { recordAudit } from '../audit';
import { nextDocNo } from '../counters';
import { runWithCompensation } from '../compensate';
import { planWriteOff } from '../stockAdjust';
import { logError } from '../logger';
import { isBranchScoped } from '../branchScope';
import { fmtMoney } from '../format';
import { fmtQty, priceTimesQty, qtyLabel, roundQty } from '../qty';
import { scanVariants } from '../scanCode';
import { gtinBarcodes, parseGs1 } from '../gs1';
import { escapeRegExp } from '../security';
import type { IProduct } from '../models/tenant/Product';
import type { IStockAdjustmentItem } from '../models/tenant/StockAdjustment';
import type { InventoryCountDoc, InventoryCountType, IInventoryCountTotals } from '../models/tenant/InventoryCount';
import { OPS_KEEP, type InventoryCountLineDoc } from '../models/tenant/InventoryCountLine';
import { aktTotals, bookStock, isCountable, isValidCount, lineDiff, planApply, diffValue, type AktTotals } from './calc';
import { fail, guard, iso, ok, validId, type InvResult, type InventoryCtx } from './context';

type ProductLean = IProduct & { _id: Types.ObjectId };

/** Bitta filialdagi qatorlar chegarasi (hujjat va so'rovlar o'lchami) */
export const MAX_LINES = 20000;
const MAX_PARTIAL_PRODUCTS = 1000;
const MAX_CATEGORIES = 100;
const APPLY_RETRIES = 4;

const PRODUCT_FIELDS = 'name barcode imei productId variantName categoryId unit trackQuantity quantity soldQuantity status kind purchasePrice salePrice branchId';

/* ───────────── yordamchilar ───────────── */

const scopedFilter = (ctx: InventoryCtx): Record<string, unknown> =>
  (isBranchScoped(ctx.user) ? { branchId: new Types.ObjectId(ctx.user.branchId!) } : {});

async function loadCount(ctx: InventoryCtx, id: string): Promise<InventoryCountDoc | null> {
  if (!validId(id)) return null;
  return ctx.m.InventoryCount.findOne({ _id: id, ...scopedFilter(ctx) }).lean<InventoryCountDoc>();
}

const canViewCost = (ctx: InventoryCtx) => ctx.perms.has('product.viewCost');

function lineSnapshot(countId: Types.ObjectId, p: ProductLean) {
  return {
    countId,
    productId: p._id,
    name: p.name,
    code: p.barcode || p.imei || p.productId || undefined,
    barcode: p.barcode || undefined,
    variantName: p.variantName || undefined,
    categoryId: p.categoryId,
    unit: p.unit || undefined,
    trackQuantity: !!p.trackQuantity,
    expectedQty: bookStock(p),
    costPrice: p.purchasePrice ?? 0,
    salePrice: p.salePrice ?? 0,
  };
}

/** Sanoq qamrovidami: qisman sanoqda tanlangan turkum/mahsulot (ikkalasi bo'sh — istalgan skanerlangan) */
function inScope(count: InventoryCountDoc, p: ProductLean): boolean {
  if (count.type === 'full') return true;
  const cats = count.categoryIds ?? [];
  const prods = count.productIds ?? [];
  if (!cats.length && !prods.length) return true;
  return (p.categoryId !== undefined && cats.some((c) => String(c) === String(p.categoryId)))
    || prods.some((id) => String(id) === String(p._id));
}

function totalsToDoc(t: AktTotals): IInventoryCountTotals {
  return { ...t };
}

function hideCost(t: AktTotals, show: boolean): AktTotals {
  return show ? t : { ...t, shortageCost: 0, surplusCost: 0 };
}

/* ───────────── ko'rinishlar ───────────── */

export interface CountLineView {
  id: string;
  productId: string;
  name: string;
  code: string | null;
  barcode: string | null;
  variantName: string | null;
  unit: string | null;
  trackQuantity: boolean;
  expectedQty: number;
  bookQty: number | null;
  countedQty: number | null;
  /** Hozirgi hisobdagi qoldiq (yakunlangan sanoqda — qo'llangandagi bookQty) */
  liveQty: number;
  /** Farq: ochiq sanoqda — ko'rib chiqish (calc.lineDiff), yakunlanganda — omborga haqiqatda qo'llangani */
  diff: number | null;
  /** Yakunlangan sanoqda: qoldiq yetmagani/holat o'zgargani uchun farq to'liq qo'llanmagan */
  clamped: boolean;
  /** Sanoq boshlanganidan beri hisobdagi qoldiq o'zgargan (sotuv/kirim) */
  moved: boolean;
  costPrice: number | null;
  salePrice: number;
  diffCost: number | null;
  diffSale: number;
  countedAt: string | null;
  countedBy: string | null;
}

export interface CountSummary {
  id: string;
  docNo: string;
  branchId: string;
  branchName: string;
  type: InventoryCountType;
  status: InventoryCountDoc['status'];
  scope: { categories: number; products: number };
  note: string | null;
  createdBy: string;
  createdAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  completedBy: string | null;
  cancelledAt: string | null;
  writeOffNo: string | null;
  surplusNo: string | null;
  /** Yakunlanganda — muzlatilgan akt; ochiqda — sanalganlar soni (lines, counted) */
  totals: AktTotals | null;
  applying: boolean;
}

export interface CountView extends CountSummary {
  lines: CountLineView[];
  /** Barcha qatorlar bo'yicha akt (filtrdan qat'i nazar) */
  akt: AktTotals;
  canViewCost: boolean;
  total: number;
  categoryNames: string[];
}

function summaryOf(c: InventoryCountDoc, branchName: string, show: boolean): CountSummary {
  return {
    id: String(c._id),
    docNo: c.docNo,
    branchId: String(c.branchId),
    branchName,
    type: c.type,
    status: c.status,
    scope: { categories: c.categoryIds?.length ?? 0, products: c.productIds?.length ?? 0 },
    note: c.note ?? null,
    createdBy: c.createdBy,
    createdAt: iso(c.createdAt),
    startedAt: iso(c.startedAt),
    completedAt: iso(c.completedAt),
    completedBy: c.completedBy ?? null,
    cancelledAt: iso(c.cancelledAt),
    writeOffNo: c.writeOffNo ?? null,
    surplusNo: c.surplusNo ?? null,
    totals: c.totals ? hideCost({ ...c.totals }, show) : null,
    applying: !!c.applyLock && c.status === 'counting',
  };
}

async function branchNames(ctx: InventoryCtx, ids: string[]): Promise<Map<string, string>> {
  const rows = await ctx.m.Branch.find({ _id: { $in: [...new Set(ids)] } }).select('name').lean<{ _id: Types.ObjectId; name: string }[]>();
  return new Map(rows.map((b) => [String(b._id), b.name]));
}

/* ───────────── ro'yxat ───────────── */

export async function listCounts(
  ctx: InventoryCtx,
  opts: { status?: string; branchId?: string; open?: boolean; page?: number; limit?: number } = {},
): Promise<InvResult<{ items: CountSummary[]; total: number; page: number; pages: number }>> {
  const g = guard(ctx, 'inventory.view');
  if (g) return g;
  const filter: Record<string, unknown> = { ...scopedFilter(ctx) };
  if (opts.open) filter.status = { $in: ['draft', 'counting'] };
  else if (opts.status && ['draft', 'counting', 'completed', 'cancelled'].includes(opts.status)) filter.status = opts.status;
  if (opts.branchId && validId(opts.branchId) && !isBranchScoped(ctx.user)) filter.branchId = new Types.ObjectId(opts.branchId);
  const limit = Math.min(100, Math.max(1, opts.limit ?? 30));
  const page = Math.min(1000, Math.max(1, opts.page ?? 1));
  const [rows, total] = await Promise.all([
    ctx.m.InventoryCount.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean<InventoryCountDoc[]>(),
    ctx.m.InventoryCount.countDocuments(filter),
  ]);
  const names = await branchNames(ctx, rows.map((r) => String(r.branchId)));
  const show = canViewCost(ctx);
  // Ochiq sanoqlar uchun: qatorlar va sanalganlar soni (progress)
  const openIds = rows.filter((r) => r.status === 'counting').map((r) => r._id);
  const progress = new Map<string, { lines: number; counted: number }>();
  if (openIds.length) {
    const agg = await ctx.m.InventoryCountLine.aggregate<{ _id: Types.ObjectId; lines: number; counted: number }>([
      { $match: { countId: { $in: openIds } } },
      { $group: { _id: '$countId', lines: { $sum: 1 }, counted: { $sum: { $cond: [{ $eq: [{ $type: '$countedQty' }, 'missing'] }, 0, { $cond: [{ $eq: ['$countedQty', null] }, 0, 1] }] } } } },
    ]);
    for (const a of agg) progress.set(String(a._id), { lines: a.lines, counted: a.counted });
  }
  const items = rows.map((r) => {
    const s = summaryOf(r, names.get(String(r.branchId)) ?? '', show);
    const pr = progress.get(String(r._id));
    if (!s.totals && pr) s.totals = { ...aktTotals([]), lines: pr.lines, counted: pr.counted };
    return s;
  });
  return ok({ items, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
}

/* ───────────── yaratish / boshlash ───────────── */

export interface CreateCountInput {
  branchId?: string;
  type: InventoryCountType;
  categoryIds?: string[];
  productIds?: string[];
  note?: string;
}

const isDupKey = (e: unknown, field: string): boolean =>
  !!e && typeof e === 'object' && (e as { code?: number }).code === 11000
  && JSON.stringify((e as { keyPattern?: unknown }).keyPattern ?? (e as { message?: string }).message ?? '').includes(field);

export async function createCount(ctx: InventoryCtx, input: CreateCountInput): Promise<InvResult<{ count: CountSummary }>> {
  const g = guard(ctx, 'inventory.count');
  if (g) return g;
  const { d } = ctx;
  if (input.type !== 'full' && input.type !== 'partial') return fail(d, 'badInput');
  const branchId = isBranchScoped(ctx.user) ? ctx.user.branchId! : input.branchId;
  if (!validId(branchId)) return fail(d, 'branchNotFound');
  if (isBranchScoped(ctx.user) && input.branchId && input.branchId !== branchId) return fail(d, 'branchNotFound');
  const branch = await ctx.m.Branch.findOne({ _id: branchId, active: true }).select('name').lean<{ _id: Types.ObjectId; name: string }>();
  if (!branch) return fail(d, 'branchNotFound');

  let categoryIds: Types.ObjectId[] | undefined;
  let productIds: Types.ObjectId[] | undefined;
  if (input.type === 'partial') {
    const cats = [...new Set(input.categoryIds ?? [])];
    const prods = [...new Set(input.productIds ?? [])];
    if (cats.length > MAX_CATEGORIES || prods.length > MAX_PARTIAL_PRODUCTS || !cats.every(validId) || !prods.every(validId)) return fail(d, 'badInput');
    if (cats.length) {
      // Turkum ichma-ich: tanlangan turkumning barcha ichki turkumlari ham qamrovga kiradi
      const all = await ctx.m.ProductCategory.find({}).select('parentId').lean<{ _id: Types.ObjectId; parentId?: Types.ObjectId | null }[]>();
      const known = new Set(all.map((c) => String(c._id)));
      if (!cats.every((c) => known.has(c))) return fail(d, 'badInput');
      const picked = new Set(cats);
      for (let grew = true; grew;) {
        grew = false;
        for (const c of all) {
          if (c.parentId && picked.has(String(c.parentId)) && !picked.has(String(c._id))) { picked.add(String(c._id)); grew = true; }
        }
      }
      categoryIds = [...picked].map((c) => new Types.ObjectId(c));
    }
    if (prods.length) {
      const n = await ctx.m.Product.countDocuments({ _id: { $in: prods }, branchId: branch._id, kind: { $nin: ['service', 'bundle'] } });
      if (n !== prods.length) return fail(d, 'productNotFound');
      productIds = prods.map((p) => new Types.ObjectId(p));
    }
  }

  const docNo = await nextDocNo(ctx.m.InventoryCount, 'docNo', 'invcount', 'INV');
  try {
    const doc = await ctx.m.InventoryCount.create({
      docNo, branchId: branch._id, type: input.type, categoryIds, productIds,
      note: input.note?.trim() || undefined, status: 'draft', createdBy: ctx.user.username, openKey: String(branch._id),
    });
    await recordAudit(ctx.user, {
      action: 'inventory.create', entity: 'product', entityId: String(doc._id),
      summary: `Inventarizatsiya ${docNo} ochildi (${branch.name}, ${input.type === 'full' ? "to'liq" : 'qisman'})${ctx.via ?? ''}`,
      meta: { docNo, type: input.type, branchId: String(branch._id) },
    });
    return ok({ count: summaryOf(doc.toObject() as InventoryCountDoc, branch.name, canViewCost(ctx)) });
  } catch (e) {
    if (isDupKey(e, 'openKey')) {
      const open = await ctx.m.InventoryCount.findOne({ openKey: String(branch._id) }).select('docNo').lean<{ _id: Types.ObjectId; docNo: string }>();
      return fail(d, 'openExists', { no: open?.docNo ?? '' }, open ? { id: String(open._id), docNo: open.docNo } : undefined);
    }
    logError('inventory.create failed', e, { user: ctx.user.username, dbName: ctx.user.dbName });
    return fail(d, 'failed');
  }
}

/** Boshlash: qamrovdagi mahsulotlar qatorga «surat» qilib olinadi (expectedQty, narxlar) */
export async function startCount(ctx: InventoryCtx, id: string): Promise<InvResult<{ count: CountSummary; lines: number }>> {
  const g = guard(ctx, 'inventory.count');
  if (g) return g;
  const { d } = ctx;
  const count = await loadCount(ctx, id);
  if (!count) return fail(d, 'countNotFound');
  if (count.status !== 'draft') return fail(d, 'badState');

  const filter: Record<string, unknown> = { branchId: count.branchId, status: 'in_stock', kind: { $nin: ['service', 'bundle'] } };
  const partialScoped = count.type === 'partial' && ((count.categoryIds?.length ?? 0) + (count.productIds?.length ?? 0) > 0);
  if (count.type === 'partial') {
    if (!partialScoped) filter._id = { $in: [] }; // faqat skanerlanganlar — oldindan qator yo'q
    else filter.$or = [
      ...(count.categoryIds?.length ? [{ categoryId: { $in: count.categoryIds } }] : []),
      ...(count.productIds?.length ? [{ _id: { $in: count.productIds } }] : []),
    ];
  }
  const total = await ctx.m.Product.countDocuments(filter);
  if (total > MAX_LINES) return fail(d, 'tooMany', { n: MAX_LINES });

  const at = new Date();
  const claimed = await ctx.m.InventoryCount.findOneAndUpdate(
    { _id: count._id, status: 'draft' },
    { $set: { status: 'counting', startedAt: at, startedBy: ctx.user.username } },
    { new: true },
  ).lean<InventoryCountDoc>();
  if (!claimed) return fail(d, 'badState');

  try {
    const products = total ? await ctx.m.Product.find(filter).select(PRODUCT_FIELDS).lean<ProductLean[]>() : [];
    if (products.length) {
      await ctx.m.InventoryCountLine.insertMany(products.map((p) => lineSnapshot(count._id, p)), { ordered: false });
    }
    await recordAudit(ctx.user, {
      action: 'inventory.start', entity: 'product', entityId: String(count._id),
      summary: `Inventarizatsiya ${count.docNo} boshlandi: ${products.length} ta mahsulot${ctx.via ?? ''}`,
      meta: { docNo: count.docNo, lines: products.length },
    });
    const names = await branchNames(ctx, [String(count.branchId)]);
    return ok({ count: summaryOf(claimed, names.get(String(count.branchId)) ?? '', canViewCost(ctx)), lines: products.length });
  } catch (e) {
    logError('inventory.start failed', e, { user: ctx.user.username, dbName: ctx.user.dbName });
    await ctx.m.InventoryCountLine.deleteMany({ countId: count._id }).catch(() => {});
    await ctx.m.InventoryCount.updateOne({ _id: count._id, status: 'counting' }, { $set: { status: 'draft' }, $unset: { startedAt: '', startedBy: '' } }).catch(() => {});
    return fail(d, 'failed');
  }
}

/* ───────────── sanash (skaner / qo'lda) ───────────── */

export interface CountLineInput {
  countId: string;
  /** Mahsulot ID (ro'yxatdan/qidiruvdan) yoki `code` (skaner) — bittasi */
  productId?: string;
  code?: string;
  /** add — sanalganga qo'shish (skaner: +1), set — aniq miqdor (null — «sanalmagan» holatiga qaytarish) */
  mode: 'add' | 'set';
  qty?: number | null;
  /**
   * «add» uchun mijoz kaliti (UUID): javob kelmay qayta yuborilsa o'sha opId yuboriladi — server takrorni
   * no-op qiladi va joriy natijani qaytaradi (`already: true`). Bo'lmasa — har so'rov yangi qo'shish.
   */
  opId?: string;
}

/** opId: 8–64 belgi, harf/raqam/-/_ (UUID ham, zaxira kalit ham mos) */
export const OP_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** Skanerlangan kod bo'yicha filial mahsulotlari (shtrix-kod, IMEI, mahsulot ID; GS1 → GTIN) */
async function productsByCode(ctx: InventoryCtx, branchId: Types.ObjectId, raw: string): Promise<ProductLean[]> {
  const variants = new Set(scanVariants(raw));
  const gs1 = parseGs1(raw);
  if (gs1) for (const b of gtinBarcodes(gs1.gtin)) variants.add(b);
  const list = [...variants].filter((v) => v.length <= 64);
  if (!list.length) return [];
  const upper = list.map((v) => v.toUpperCase());
  return ctx.m.Product.find({
    branchId,
    kind: { $nin: ['service', 'bundle'] },
    $and: [
      { $or: [{ status: 'in_stock' }, { trackQuantity: true, status: 'sold' }] },
      { $or: [{ barcode: { $in: [...new Set([...list, ...upper, ...list.map((v) => v.toLowerCase())])] } }, { imei: { $in: upper } }, { productId: { $in: upper } }] },
    ],
  }).select(PRODUCT_FIELDS).limit(20).lean<ProductLean[]>();
}

export async function countLine(ctx: InventoryCtx, input: CountLineInput): Promise<InvResult<{ line: CountLineView; already: boolean }>> {
  const g = guard(ctx, 'inventory.count');
  if (g) return g;
  const { d } = ctx;
  const count = await loadCount(ctx, input.countId);
  if (!count) return fail(d, 'countNotFound');
  if (count.status !== 'counting') return fail(d, 'badState');
  if (count.applyLock) return fail(d, 'locked');

  let p: ProductLean | null = null;
  if (input.productId) {
    if (!validId(input.productId)) return fail(d, 'productNotFound');
    p = await ctx.m.Product.findOne({ _id: input.productId, branchId: count.branchId }).select(PRODUCT_FIELDS).lean<ProductLean>();
    if (!p) return fail(d, 'productNotFound');
  } else {
    const code = String(input.code ?? '').trim();
    if (!code) return fail(d, 'badInput');
    const found = await productsByCode(ctx, count.branchId, code);
    if (!found.length) return fail(d, 'productNotFound', undefined, { code });
    let pick = found;
    if (found.length > 1) {
      // Bir kodli bir nechta hujjat: avval shu sanoq qatoridagilar, keyin sotuvdagilar
      const inLines = await ctx.m.InventoryCountLine.find({ countId: count._id, productId: { $in: found.map((f) => f._id) } }).select('productId').lean<{ productId: Types.ObjectId }[]>();
      const lineSet = new Set(inLines.map((l) => String(l.productId)));
      const tier1 = found.filter((f) => lineSet.has(String(f._id)));
      const tier2 = found.filter((f) => f.status === 'in_stock');
      pick = tier1.length ? tier1 : tier2.length ? tier2 : found;
    }
    if (pick.length > 1) {
      return fail(d, 'ambiguous', undefined, {
        candidates: pick.map((f) => ({ id: String(f._id), name: f.name, variantName: f.variantName ?? null, code: f.barcode || f.imei || null, stock: bookStock(f) })),
      });
    }
    p = pick[0];
  }
  if (!isCountable(p)) return fail(d, 'notCountable', { name: p.name });
  if (!inScope(count, p)) return fail(d, 'outOfScope', { name: p.name });

  const book = bookStock(p);
  const at = new Date();
  const L = ctx.m.InventoryCountLine;
  const key = { countId: count._id, productId: p._id };
  let existing = await L.findOne(key).lean<InventoryCountLineDoc>();
  if (!existing) {
    try {
      await L.create(lineSnapshot(count._id, p));
    } catch (e) {
      if (!isDupKey(e, 'countId')) throw e; // parallel skaner — qator allaqachon yaratildi
    }
    existing = await L.findOne(key).lean<InventoryCountLineDoc>();
    if (!existing) return fail(d, 'failed');
  }

  let already = false;
  if (input.mode === 'set') {
    if (input.qty === null || input.qty === undefined) {
      await L.updateOne(key, { $unset: { countedQty: '', bookQty: '', countedAt: '', countedBy: '' } });
    } else {
      const qty = roundQty(input.qty);
      if (!isValidCount(qty, p)) return fail(d, 'badQty', { name: p.name });
      await L.updateOne(key, { $set: { countedQty: qty, bookQty: book, countedAt: at, countedBy: ctx.user.username } });
    }
  } else if (!p.trackQuantity) {
    // IMEI/dona — 1 nusxa: qayta skanerlash idempotent (2 bo'lib qolmaydi)
    already = existing.countedQty === 1;
    await L.updateOne(key, { $set: { countedQty: 1, bookQty: book, countedAt: at, countedBy: ctx.user.username } });
  } else {
    const inc = roundQty(input.qty ?? 1);
    if (!(inc > 0) || !isValidCount(inc, p)) return fail(d, 'badQty', { name: p.name });
    const next = roundQty((existing.countedQty ?? 0) + inc);
    if (!isValidCount(next, p)) return fail(d, 'badQty', { name: p.name });
    const opId = input.opId;
    if (opId !== undefined && !OP_ID_RE.test(opId)) return fail(d, 'badInput');
    // Atomik qo'shish: bir vaqtda bir nechta qurilma skanerlasa ham hisob yo'qolmaydi.
    // opId bilan: filtr «bu opId hali qo'llanmagan» — qo'shish va kalitni yozish bitta hujjat update'ida,
    // shuning uchun bir xil opId parallel kelsa ham faqat bittasi o'tadi.
    const r = await L.updateOne(opId ? { ...key, ops: { $ne: opId } } : key, [{
      $set: {
        countedQty: { $round: [{ $add: [{ $ifNull: ['$countedQty', 0] }, inc] }, 3] },
        bookQty: book, countedAt: at, countedBy: ctx.user.username,
        ...(opId ? { ops: { $slice: [{ $concatArrays: [{ $ifNull: ['$ops', []] }, [opId]] }, -OPS_KEEP] } } : {}),
      },
    }]);
    if (opId && r.matchedCount === 0) already = true; // takroriy so'rov — avval qo'llangan
  }

  // Shu orada qo'llash boshlangan bo'lsa — foydalanuvchi bilsin (qator akt bilan muzlatiladi)
  const after = await ctx.m.InventoryCount.findById(count._id).select('status applyLock').lean<{ status: string; applyLock?: Date }>();
  if (!after || after.status !== 'counting' || after.applyLock) return fail(d, 'locked');

  const line = await L.findOne(key).lean<InventoryCountLineDoc>();
  if (!line) return fail(d, 'failed');
  return ok({ line: lineView(line, p, count, canViewCost(ctx)), already });
}

function lineView(l: InventoryCountLineDoc, p: ProductLean | null | undefined, count: InventoryCountDoc, show: boolean): CountLineView {
  const done = count.status === 'completed';
  const live = done ? (l.bookQty ?? 0) : bookStock(p);
  const counted = l.countedQty === null || l.countedQty === undefined ? null : l.countedQty;
  const diff = done
    ? (l.appliedQty ?? null)
    : count.status === 'cancelled' ? null : lineDiff(l, { full: count.type === 'full', liveQty: live });
  return {
    id: String(l._id),
    productId: String(l.productId),
    name: l.name,
    code: l.code ?? null,
    barcode: l.barcode ?? null,
    variantName: l.variantName ?? null,
    unit: l.unit ?? null,
    trackQuantity: !!l.trackQuantity,
    expectedQty: l.expectedQty,
    bookQty: l.bookQty ?? null,
    countedQty: counted,
    liveQty: live,
    diff,
    clamped: !!l.clamped,
    moved: !done && count.status === 'counting' && roundQty(live) !== roundQty(l.expectedQty),
    costPrice: show ? l.costPrice : null,
    salePrice: l.salePrice,
    diffCost: show ? diffValue(diff ?? 0, l.costPrice) : null,
    diffSale: diffValue(diff ?? 0, l.salePrice),
    countedAt: iso(l.countedAt),
    countedBy: l.countedBy ?? null,
  };
}

export interface ProductPick {
  id: string;
  name: string;
  variantName: string | null;
  code: string | null;
  unit: string | null;
  trackQuantity: boolean;
  stock: number;
}

/** Sanoqqa qo'lda qo'shish uchun qidiruv: shu filialning sanaladigan tovarlari (nom, shtrix-kod, IMEI, ID) */
export async function searchCountProducts(ctx: InventoryCtx, countId: string, raw: string): Promise<InvResult<{ items: ProductPick[] }>> {
  const g = guard(ctx, 'inventory.count');
  if (g) return g;
  const count = await loadCount(ctx, countId);
  if (!count) return fail(ctx.d, 'countNotFound');
  const q = escapeRegExp(String(raw ?? '').trim().slice(0, 50));
  if (q.length < 2) return ok({ items: [] });
  const rx = { $regex: q, $options: 'i' };
  const rows = await ctx.m.Product.find({
    branchId: count.branchId,
    kind: { $nin: ['service', 'bundle'] },
    $and: [
      { $or: [{ status: 'in_stock' }, { trackQuantity: true, status: 'sold' }] },
      { $or: [{ name: rx }, { barcode: rx }, { imei: rx }, { productId: rx }, { variantName: rx }] },
    ],
  }).select(PRODUCT_FIELDS).sort({ status: -1, name: 1 }).limit(12).lean<ProductLean[]>();
  return ok({
    items: rows.filter((p) => inScope(count, p)).map((p) => ({
      id: String(p._id), name: p.name, variantName: p.variantName ?? null, code: p.barcode || p.imei || p.productId || null,
      unit: p.unit ?? null, trackQuantity: !!p.trackQuantity, stock: bookStock(p),
    })),
  });
}

/* ───────────── ko'rish (akt) ───────────── */

export type LineFilter = 'all' | 'counted' | 'uncounted' | 'diff' | 'shortage' | 'surplus';

export async function getCount(
  ctx: InventoryCtx,
  id: string,
  opts: { q?: string; filter?: LineFilter; offset?: number; limit?: number } = {},
): Promise<InvResult<CountView>> {
  const g = guard(ctx, 'inventory.view');
  if (g) return g;
  const count = await loadCount(ctx, id);
  if (!count) return fail(ctx.d, 'countNotFound');
  const show = canViewCost(ctx);
  const lines = await ctx.m.InventoryCountLine.find({ countId: count._id }).sort({ name: 1, _id: 1 }).lean<InventoryCountLineDoc[]>();
  const live = count.status === 'counting' || count.status === 'draft'
    ? await ctx.m.Product.find({ _id: { $in: lines.map((l) => l.productId) } }).select('trackQuantity quantity soldQuantity status kind').lean<ProductLean[]>()
    : [];
  const byId = new Map(live.map((p) => [String(p._id), p]));
  const views = lines.map((l) => lineView(l, byId.get(String(l.productId)) ?? null, count, show));
  const akt = count.status === 'completed' && count.totals
    ? hideCost({ ...count.totals }, show)
    : hideCost(aktTotals(views.map((v) => ({ diff: v.diff, costPrice: lines.find((l) => String(l._id) === v.id)?.costPrice ?? 0, salePrice: v.salePrice, counted: v.countedQty !== null }))), show);

  const q = String(opts.q ?? '').trim().toLowerCase().slice(0, 64);
  const f = opts.filter ?? 'all';
  const filtered = views.filter((v) => {
    if (q && !(v.name.toLowerCase().includes(q) || (v.code ?? '').toLowerCase().includes(q) || (v.barcode ?? '').toLowerCase().includes(q) || (v.variantName ?? '').toLowerCase().includes(q))) return false;
    switch (f) {
      case 'counted': return v.countedQty !== null;
      case 'uncounted': return v.countedQty === null;
      case 'diff': return !!v.diff;
      case 'shortage': return (v.diff ?? 0) < 0;
      case 'surplus': return (v.diff ?? 0) > 0;
      default: return true;
    }
  });
  const offset = Math.max(0, opts.offset ?? 0);
  const limit = Math.min(MAX_LINES, Math.max(1, opts.limit ?? MAX_LINES));
  const [names, cats] = await Promise.all([
    branchNames(ctx, [String(count.branchId)]),
    count.categoryIds?.length
      ? ctx.m.ProductCategory.find({ _id: { $in: count.categoryIds } }).select('name').lean<{ name: string }[]>()
      : Promise.resolve([] as { name: string }[]),
  ]);
  return ok({
    ...summaryOf(count, names.get(String(count.branchId)) ?? '', show),
    lines: filtered.slice(offset, offset + limit),
    total: filtered.length,
    akt,
    canViewCost: show,
    categoryNames: cats.map((c) => c.name),
  });
}

/* ───────────── bekor qilish ───────────── */

export async function cancelCount(ctx: InventoryCtx, id: string): Promise<InvResult<{ count: CountSummary }>> {
  const g = guard(ctx, ['inventory.apply', 'inventory.count']);
  if (g) return g;
  const { d } = ctx;
  const count = await loadCount(ctx, id);
  if (!count) return fail(d, 'countNotFound');
  // Boshqaning sanog'ini bekor qilish — faqat natijani qo'llay oladigan (mas'ul) xodim
  if (!ctx.perms.has('inventory.apply') && count.createdBy !== ctx.user.username) {
    return fail(d, 'noPermission', { label: d.catalog.permissions['inventory.apply'].label });
  }
  const at = new Date();
  const res = await ctx.m.InventoryCount.findOneAndUpdate(
    { _id: count._id, status: { $in: ['draft', 'counting'] }, applyLock: { $exists: false } },
    { $set: { status: 'cancelled', cancelledAt: at, cancelledBy: ctx.user.username }, $unset: { openKey: '' } },
    { new: true },
  ).lean<InventoryCountDoc>();
  if (!res) return fail(d, count.applyLock ? 'locked' : 'badState');
  await recordAudit(ctx.user, {
    action: 'inventory.cancel', entity: 'product', entityId: String(count._id),
    summary: `Inventarizatsiya ${count.docNo} bekor qilindi — omborga hech narsa yozilmadi${ctx.via ?? ''}`,
    meta: { docNo: count.docNo },
  });
  const names = await branchNames(ctx, [String(count.branchId)]);
  return ok({ count: summaryOf(res, names.get(String(count.branchId)) ?? '', canViewCost(ctx)) });
}

/* ───────────── qo'llash ───────────── */

interface Applied {
  lineId: Types.ObjectId;
  productId: Types.ObjectId;
  name: string;
  unit?: string;
  /** Omborga haqiqatda qo'llangan farq (manfiy — kamomad) */
  applied: number;
  clamped: boolean;
  /** To'liq sanoqda sanalmagan qator: qo'llash paytidagi qoldiq (countedQty = 0 bo'lib muzlatiladi) */
  freezeBook?: number;
  costPrice: number;
  salePrice: number;
  /** Mahsulotni avvalgi holatiga qaytarish (hujjat yozilmasa) */
  undo: () => Promise<void>;
}

const noop = async () => {};

export async function applyCount(ctx: InventoryCtx, id: string): Promise<InvResult<{ count: CountSummary; alreadyApplied: boolean }>> {
  const g = guard(ctx, 'inventory.apply');
  if (g) return g;
  const { d, m, user } = ctx;
  const count = await loadCount(ctx, id);
  if (!count) return fail(d, 'countNotFound');
  const names = await branchNames(ctx, [String(count.branchId)]);
  const branchName = names.get(String(count.branchId)) ?? '';
  // Takroriy so'rov (ikki marta bosish, mobil qayta yuborish) — ombor qayta o'zgarmaydi
  if (count.status === 'completed') return ok({ count: summaryOf(count, branchName, canViewCost(ctx)), alreadyApplied: true });
  if (count.status !== 'counting') return fail(d, 'badState');

  const lockAt = new Date();
  const claimed = await m.InventoryCount.findOneAndUpdate(
    { _id: count._id, status: 'counting', applyLock: { $exists: false } },
    { $set: { applyLock: lockAt } },
    { new: true },
  ).lean<InventoryCountDoc>();
  if (!claimed) {
    const now = await m.InventoryCount.findById(count._id).lean<InventoryCountDoc>();
    if (now?.status === 'completed') return ok({ count: summaryOf(now, branchName, canViewCost(ctx)), alreadyApplied: true });
    return fail(d, 'locked');
  }
  const release = () => m.InventoryCount.updateOne({ _id: count._id, applyLock: lockAt }, { $unset: { applyLock: '' } });

  try {
    const full = count.type === 'full';
    const lines = await m.InventoryCountLine.find({ countId: count._id }).lean<InventoryCountLineDoc[]>();
    // Qisman sanoqda sanalmagan qatorlar omborga ta'sir qilmaydi
    const relevant = lines.filter((l) => full || (l.countedQty !== null && l.countedQty !== undefined));
    const products = await m.Product.find({ _id: { $in: relevant.map((l) => l.productId) }, branchId: count.branchId }).select(PRODUCT_FIELDS).lean<ProductLean[]>();
    const byId = new Map(products.map((p) => [String(p._id), p]));
    const at = new Date();
    const tag = `Inventarizatsiya ${count.docNo}`;

    const zero: Applied[] = [];
    const work: InventoryCountLineDoc[] = [];
    for (const l of relevant) {
      const p = byId.get(String(l.productId));
      const diff = lineDiff(l, { full, liveQty: bookStock(p) });
      const uncounted = l.countedQty === null || l.countedQty === undefined;
      if (!diff) {
        zero.push({ lineId: l._id, productId: l.productId, name: l.name, unit: l.unit, applied: 0, clamped: false, costPrice: l.costPrice, salePrice: l.salePrice, undo: noop, ...(uncounted ? { freezeBook: bookStock(p) } : {}) });
      } else work.push(l);
    }

    let conflictName: string | null = null;
    const outcome = await runWithCompensation<InventoryCountLineDoc, Applied>(work, async (l) => {
      const uncounted = l.countedQty === null || l.countedQty === undefined;
      for (let attempt = 0; attempt < APPLY_RETRIES; attempt++) {
        const p = await m.Product.findOne({ _id: l.productId, branchId: count.branchId }).select(PRODUCT_FIELDS).lean<ProductLean>();
        const liveQty = bookStock(p);
        const diff = lineDiff(l, { full, liveQty }) ?? 0;
        const base = { lineId: l._id, productId: l.productId, name: l.name, unit: l.unit, costPrice: l.costPrice, salePrice: l.salePrice, ...(uncounted ? { freezeBook: liveQty } : {}) };
        const plan = planApply(diff, p);
        if (plan.kind === 'none') return { result: { ...base, applied: 0, clamped: false, undo: noop }, undo: noop };
        if (plan.kind === 'skip' || !p) return { result: { ...base, applied: 0, clamped: true, undo: noop }, undo: noop };

        if (plan.kind === 'shortage') {
          const wo = planWriteOff(p, plan.qty);
          if (!wo.ok) return { result: { ...base, applied: 0, clamped: true, undo: noop }, undo: noop };
          const res = await m.Product.updateOne(
            {
              _id: p._id, status: 'in_stock',
              ...(p.trackQuantity ? { trackQuantity: true, quantity: p.quantity, soldQuantity: p.soldQuantity } : { trackQuantity: { $ne: true } }),
            },
            { $set: wo.set, $push: { history: { action: 'writtenOff', detail: `${qtyLabel(plan.qty, p.unit)} · ${tag}`, by: user.username, at } } },
          );
          if (res.modifiedCount !== 1) continue; // shu orada sotildi — qayta o'qib urinamiz
          const undo = async () => { await m.Product.updateOne({ _id: p._id }, { $set: { quantity: p.quantity, status: p.status }, $pop: { history: 1 } }); };
          return { result: { ...base, applied: roundQty(-plan.qty), clamped: plan.clamped, undo }, undo };
        }

        // Ortiqcha: sanaladigan tovar qoldig'i ortadi («Sotilgan» bo'lsa — yana «Sotuvda»)
        const res = await m.Product.updateOne(
          { _id: p._id, status: p.status, trackQuantity: true, quantity: p.quantity, soldQuantity: p.soldQuantity },
          {
            $set: { quantity: roundQty((p.quantity ?? 0) + plan.qty), status: 'in_stock' },
            $push: { history: { action: 'restocked', detail: `+${qtyLabel(plan.qty, p.unit)} · ${tag}`, by: user.username, at } },
          },
        );
        if (res.modifiedCount !== 1) continue;
        const undo = async () => { await m.Product.updateOne({ _id: p._id }, { $set: { quantity: p.quantity, status: p.status }, $pop: { history: 1 } }); };
        return { result: { ...base, applied: plan.qty, clamped: false, undo }, undo };
      }
      conflictName = l.name;
      return null;
    });
    if (!outcome.ok) {
      if (outcome.error) logError('inventory.apply failed', outcome.error, { user: user.username, dbName: user.dbName });
      await release();
      return conflictName ? fail(d, 'conflict', { name: conflictName }) : fail(d, 'failed');
    }

    const applied = [...zero, ...outcome.results];
    const shortage = applied.filter((a) => a.applied < 0);
    const surplus = applied.filter((a) => a.applied > 0);
    const totals = aktTotals(lines.map((l) => {
      const a = applied.find((x) => String(x.lineId) === String(l._id));
      return { diff: a ? a.applied : null, costPrice: l.costPrice, salePrice: l.salePrice, counted: (l.countedQty !== null && l.countedQty !== undefined) || (full && !!a) };
    }));

    let writeOff: { _id: Types.ObjectId; docNo: string } | null = null;
    let surplusDoc: { _id: Types.ObjectId; docNo: string } | null = null;
    try {
      if (shortage.length) {
        const items: IStockAdjustmentItem[] = shortage.map((a) => ({ productId: a.productId, name: a.name, qty: roundQty(-a.applied), purchasePrice: a.costPrice }));
        const docNo = await nextDocNo(m.StockAdjustment, 'docNo', 'stockadj', 'HC');
        const doc = await m.StockAdjustment.create({
          docNo, type: 'writeoff', reason: 'inventory', note: tag, items,
          totalCost: items.reduce((s, i) => s + priceTimesQty(i.purchasePrice ?? 0, i.qty ?? 0), 0),
          by: user.username, branchId: count.branchId, inventoryCountId: count._id,
        });
        writeOff = { _id: doc._id, docNo };
      }
      if (surplus.length) {
        const items: IStockAdjustmentItem[] = surplus.map((a) => ({ productId: a.productId, name: a.name, qty: a.applied, purchasePrice: a.costPrice }));
        const docNo = await nextDocNo(m.StockAdjustment, 'docNo', 'stockadj', 'OR');
        const doc = await m.StockAdjustment.create({
          docNo, type: 'surplus', note: tag, items,
          totalCost: items.reduce((s, i) => s + priceTimesQty(i.purchasePrice ?? 0, i.qty ?? 0), 0),
          by: user.username, branchId: count.branchId, inventoryCountId: count._id,
        });
        surplusDoc = { _id: doc._id, docNo };
      }

      if (applied.length) {
        await m.InventoryCountLine.bulkWrite(applied.map((a) => ({
          updateOne: {
            filter: { _id: a.lineId },
            update: {
              $set: {
                appliedQty: a.applied, clamped: a.clamped,
                ...(a.freezeBook !== undefined ? { countedQty: 0, bookQty: a.freezeBook, countedAt: at } : {}),
              },
            },
          },
        })), { ordered: false });
      }
      const done = await m.InventoryCount.findOneAndUpdate(
        { _id: count._id, applyLock: lockAt },
        {
          $set: {
            status: 'completed', completedAt: at, completedBy: user.username, totals: totalsToDoc(totals),
            ...(writeOff ? { writeOffId: writeOff._id, writeOffNo: writeOff.docNo } : {}),
            ...(surplusDoc ? { surplusId: surplusDoc._id, surplusNo: surplusDoc.docNo } : {}),
          },
          $unset: { openKey: '', applyLock: '' },
        },
        { new: true },
      ).lean<InventoryCountDoc>();
      if (!done) throw new Error('inventory count lock lost');

      await recordAudit(user, {
        action: 'inventory.apply', entity: 'product', entityId: String(count._id),
        summary: `${tag} qo'llandi: kamomad ${fmtQty(totals.shortageQty)} (${fmtMoney(totals.shortageCost)} so'm), ortiqcha ${fmtQty(totals.surplusQty)} (${fmtMoney(totals.surplusCost)} so'm)${writeOff ? ` · ${writeOff.docNo}` : ''}${surplusDoc ? ` · ${surplusDoc.docNo}` : ''}${ctx.via ?? ''}`,
        meta: { docNo: count.docNo, ...totals, writeOffNo: writeOff?.docNo, surplusNo: surplusDoc?.docNo },
      });
      return ok({ count: summaryOf(done, branchName, canViewCost(ctx)), alreadyApplied: false });
    } catch (e) {
      logError('inventory.apply docs failed', e, { user: user.username, dbName: user.dbName });
      // Hujjat yozilmadi — ombor ham, qatorlar ham avvalgi holatiga (iz qolmasin)
      for (const r of [...outcome.results].reverse()) await r.undo().catch(() => {});
      if (writeOff) await m.StockAdjustment.deleteOne({ _id: writeOff._id }).catch(() => {});
      if (surplusDoc) await m.StockAdjustment.deleteOne({ _id: surplusDoc._id }).catch(() => {});
      await m.InventoryCountLine.updateMany({ countId: count._id }, { $unset: { appliedQty: '', clamped: '' } }).catch(() => {});
      const frozen = applied.filter((a) => a.freezeBook !== undefined).map((a) => a.lineId);
      if (frozen.length) await m.InventoryCountLine.updateMany({ _id: { $in: frozen } }, { $unset: { countedQty: '', bookQty: '', countedAt: '' } }).catch(() => {});
      await release().catch(() => {});
      return fail(d, 'failed');
    }
  } catch (e) {
    logError('inventory.apply failed', e, { user: user.username, dbName: user.dbName });
    await release().catch(() => {});
    return fail(d, 'failed');
  }
}

/* ───────────── hisobot ───────────── */

/** «Inventarizatsiya natijalari»: davrda yakunlangan sanoqlar (muzlatilgan akt) va jami */
export async function reportCounts(
  ctx: InventoryCtx,
  opts: { from: Date; to: Date; limit?: number },
): Promise<InvResult<{ items: CountSummary[]; sum: AktTotals; canViewCost: boolean }>> {
  const g = guard(ctx, 'inventory.view');
  if (g) return g;
  const rows = await ctx.m.InventoryCount.find({
    ...scopedFilter(ctx), status: 'completed', completedAt: { $gte: opts.from, $lt: opts.to },
  }).sort({ completedAt: -1 }).limit(Math.min(1000, opts.limit ?? 500)).lean<InventoryCountDoc[]>();
  const names = await branchNames(ctx, rows.map((r) => String(r.branchId)));
  const show = canViewCost(ctx);
  const items = rows.map((r) => summaryOf(r, names.get(String(r.branchId)) ?? '', show));
  const sum = aktTotals([]);
  for (const it of items) {
    const t = it.totals;
    if (!t) continue;
    sum.lines += t.lines; sum.counted += t.counted; sum.diffLines += t.diffLines;
    sum.shortageQty = roundQty(sum.shortageQty + t.shortageQty); sum.surplusQty = roundQty(sum.surplusQty + t.surplusQty);
    sum.shortageCost += t.shortageCost; sum.surplusCost += t.surplusCost;
    sum.shortageSale += t.shortageSale; sum.surplusSale += t.surplusSale;
  }
  return ok({ items, sum, canViewCost: show });
}
