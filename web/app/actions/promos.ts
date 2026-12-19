'use server';

import { revalidatePath } from 'next/cache';
import { Types } from 'mongoose';
import { getTenantSession } from '@/lib/tenantSession';
import { checkPermission } from '@/lib/permissionGuard';
import { recordAudit } from '@/lib/audit';
import { logError } from '@/lib/logger';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import { searchPattern } from '@/lib/security';
import { tashkentDayStart } from '@/lib/period';
import { PROMO_TYPES, normCode, type PromoType } from '@/lib/promos/engine';
import type { IPromo, PromoDoc } from '@/lib/models/tenant/Promo';

/**
 * Aksiyalar (admin): ro'yxat, yaratish/tahrirlash, yoqish/o'chirish, o'chirish (ishlatilgan bo'lsa — arxiv).
 * Huquq: promo.manage. Hisob — lib/promos/engine.ts, kassaga yuklash — lib/promos/ops.ts.
 */

const DAY_MS = 86_400_000;
const MAX_MONEY = 1e12;
const MAX_LIST = 500;
const CODE_RE = /^[A-Z0-9_-]{3,40}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^(\d{2}):(\d{2})$/;

/** Formadan keladigan aksiya (client → server). Sonlar satr yoki son bo'lishi mumkin */
export interface PromoInput {
  name: string;
  type: PromoType;
  active?: boolean;
  value?: string | number | null;
  valueKind?: 'percent' | 'amount' | null;
  n?: string | number | null;
  m?: string | number | null;
  bundle?: { productId: string; qty: string | number }[];
  bundlePrice?: string | number | null;
  threshold?: string | number | null;
  productIds?: string[];
  categoryIds?: string[];
  brands?: string[];
  priority?: string | number | null;
  allowBelowCost?: boolean;
  code?: string | null;
  maxUses?: string | number | null;
  perCustomerLimit?: string | number | null;
  minCheck?: string | number | null;
  customerGroupIds?: string[];
  /** YYYY-MM-DD (Toshkent), ikkalasi ham kiritilgan kun bilan (end — shu kun oxirigacha) */
  start?: string | null;
  end?: string | null;
  weekdays?: number[];
  /** "HH:MM" */
  timeFrom?: string | null;
  timeTo?: string | null;
  branchIds?: string[];
}

export type PromoActionResult<T = undefined> = { ok: true; success?: string; data: T } | { ok: false; error: string };

export interface PromoListItem {
  id: string;
  name: string;
  type: PromoType;
  active: boolean;
  value?: number;
  valueKind?: 'percent' | 'amount';
  n?: number;
  m?: number;
  bundlePrice?: number;
  bundleCount?: number;
  threshold?: number;
  code?: string;
  usedCount: number;
  maxUses?: number;
  startAt?: string;
  endAt?: string;
  weekdays?: number[];
  minuteFrom?: number;
  minuteTo?: number;
  branchCount: number;
  priority: number;
  targetCount: number;
}

export interface PromoProductHit {
  /** Bir xil tovarning barcha filiallardagi nusxalari (kassa qatori shu id bo'yicha mos keladi) */
  copies: { id: string; branch: string | null }[];
  name: string;
  code: string | null;
  price: number;
}

/* ───────────── ichki yordamchilar ───────────── */

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v)).replace(/[\s\u00a0]/g, '');

/** Bo'sh → undefined; butun son [min, max] — aks holda null (xato) */
function optInt(v: unknown, min: number, max: number): number | undefined | null {
  const s = str(v);
  if (s === '') return undefined;
  if (!/^-?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

function validDay(s: string): boolean {
  if (!DAY_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && y >= 2000 && y <= 2100;
}

/** "HH:MM" → daqiqa (0–1440); `allow24` — "24:00" (kun oxiri) */
function parseTime(s: string, allow24: boolean): number | null {
  const mt = TIME_RE.exec(s);
  if (!mt) return null;
  const h = Number(mt[1]);
  const mi = Number(mt[2]);
  if (mi > 59) return null;
  if (h === 24 && mi === 0 && allow24) return 1440;
  if (h > 23) return null;
  return h * 60 + mi;
}

function uniqIds(list: unknown, max: number): string[] | null {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > max) return null;
  const out = new Set<string>();
  for (const v of list) {
    const s = String(v ?? '').trim();
    if (!/^[a-f0-9]{24}$/i.test(s)) return null;
    out.add(s.toLowerCase());
  }
  return [...out];
}

type Built = { set: Partial<IPromo>; unset: (keyof IPromo)[] };

const OPTIONAL_KEYS: (keyof IPromo)[] = [
  'value', 'valueKind', 'n', 'm', 'bundle', 'bundlePrice', 'threshold', 'productIds', 'categoryIds', 'brands',
  'allowBelowCost', 'code', 'maxUses', 'perCustomerLimit', 'minCheck', 'customerGroupIds', 'startAt', 'endAt',
  'weekdays', 'minuteFrom', 'minuteTo', 'branchIds',
];

type Models = Awaited<ReturnType<typeof getTenantSession>>;
type PromoDict = Awaited<ReturnType<typeof getDict>>['promos'];

/** Kiritilgan aksiyani tekshiradi va baza hujjatiga aylantiradi (xato — lug'atdagi matn) */
async function buildPromo(m: Models, input: PromoInput, k: PromoDict, selfId: string | null): Promise<{ ok: true; built: Built } | { ok: false; error: string }> {
  const e = k.err;
  if (!input || typeof input !== 'object') return { ok: false, error: e.invalid };
  const set: Partial<IPromo> = {};
  const fail = (error: string) => ({ ok: false as const, error });

  const name = String(input.name ?? '').trim();
  if (!name) return fail(e.nameRequired);
  if (name.length > 120) return fail(e.nameTooLong);
  set.name = name;

  if (!(PROMO_TYPES as readonly string[]).includes(input.type)) return fail(e.badType);
  const type = input.type;
  set.type = type;
  set.active = input.active !== false;

  // ── turiga xos maydonlar
  if (type === 'percent') {
    const v = optInt(input.value, 1, 100);
    if (v == null) return fail(e.badPercent);
    set.value = v;
  } else if (type === 'amount') {
    const v = optInt(input.value, 1, MAX_MONEY);
    if (v == null) return fail(e.badAmount);
    set.value = v;
  } else if (type === 'nm') {
    const n = optInt(input.n, 1, 100);
    const mm = optInt(input.m, 1, 100);
    if (n == null || mm == null) return fail(e.badNm);
    set.n = n;
    set.m = mm;
  } else if (type === 'bundle') {
    const items = Array.isArray(input.bundle) ? input.bundle : [];
    if (!items.length) return fail(e.bundleEmpty);
    if (items.length > 20) return fail(e.bundleTooMany);
    const merged = new Map<string, number>();
    for (const it of items) {
      const id = String(it?.productId ?? '').trim().toLowerCase();
      if (!/^[a-f0-9]{24}$/.test(id)) return fail(e.badProduct);
      const qty = optInt(it?.qty, 1, 1000);
      if (qty == null) return fail(e.badBundleQty);
      merged.set(id, (merged.get(id) ?? 0) + qty);
    }
    if ([...merged.values()].some((q) => q > 1000)) return fail(e.badBundleQty);
    const found = await m.Product.countDocuments({ _id: { $in: [...merged.keys()].map((x) => new Types.ObjectId(x)) } });
    if (found !== merged.size) return fail(e.badProduct);
    set.bundle = [...merged].map(([productId, qty]) => ({ productId: new Types.ObjectId(productId), qty }));
    const price = optInt(input.bundlePrice, 0, MAX_MONEY);
    if (price == null) return fail(e.badBundlePrice);
    set.bundlePrice = price;
  } else if (type === 'check') {
    const kind = input.valueKind;
    if (kind !== 'percent' && kind !== 'amount') return fail(e.badValueKind);
    set.valueKind = kind;
    const v = kind === 'percent' ? optInt(input.value, 1, 100) : optInt(input.value, 1, MAX_MONEY);
    if (v == null) return fail(kind === 'percent' ? e.badPercent : e.badAmount);
    set.value = v;
    const th = optInt(input.threshold, 0, MAX_MONEY);
    if (th == null) return fail(e.badThreshold);
    set.threshold = th;
  }

  // ── nishon tovarlar (faqat qator aksiyalari: percent/amount/nm)
  if (type === 'percent' || type === 'amount' || type === 'nm') {
    const productIds = uniqIds(input.productIds, 2000);
    if (!productIds) return fail(e.badProduct);
    if (productIds.length) {
      const found = await m.Product.countDocuments({ _id: { $in: productIds.map((x) => new Types.ObjectId(x)) } });
      if (found !== productIds.length) return fail(e.badProduct);
      set.productIds = productIds.map((x) => new Types.ObjectId(x));
    }
    const categoryIds = uniqIds(input.categoryIds, 300);
    if (!categoryIds) return fail(e.badCategory);
    if (categoryIds.length) {
      const found = await m.ProductCategory.countDocuments({ _id: { $in: categoryIds.map((x) => new Types.ObjectId(x)) } });
      if (found !== categoryIds.length) return fail(e.badCategory);
      set.categoryIds = categoryIds.map((x) => new Types.ObjectId(x));
    }
    if (input.brands != null && !Array.isArray(input.brands)) return fail(e.badBrand);
    const brands = [...new Set((input.brands ?? []).map((b) => String(b ?? '').trim()).filter(Boolean))];
    if (brands.length > 100 || brands.some((b) => b.length > 80)) return fail(e.badBrand);
    if (brands.length) set.brands = brands;
  }

  const priority = optInt(input.priority, -1000, 1000);
  if (priority === null) return fail(e.badPriority);
  set.priority = priority ?? 0;
  if (input.allowBelowCost) set.allowBelowCost = true;

  // ── promokod va limitlar
  const code = normCode(input.code);
  if (code) {
    if (!CODE_RE.test(code)) return fail(e.badCode);
    const dup = await m.Promo.findOne({ code, ...(selfId ? { _id: { $ne: new Types.ObjectId(selfId) } } : {}) }).select('_id').lean();
    if (dup) return fail(tr(e.codeTaken, { code }));
    set.code = code;
  }
  const maxUses = optInt(input.maxUses, 1, 1_000_000);
  if (maxUses === null) return fail(e.badMaxUses);
  if (maxUses !== undefined) set.maxUses = maxUses;
  const perCustomer = optInt(input.perCustomerLimit, 1, 10_000);
  if (perCustomer === null) return fail(e.badPerCustomer);
  if (perCustomer !== undefined) set.perCustomerLimit = perCustomer;
  const minCheck = optInt(input.minCheck, 0, MAX_MONEY);
  if (minCheck === null) return fail(e.badMinCheck);
  if (minCheck) set.minCheck = minCheck;

  // ── mijoz guruhlari
  const groups = uniqIds(input.customerGroupIds, 100);
  if (!groups) return fail(e.badGroup);
  if (groups.length) {
    const found = await m.CustomerSegment.countDocuments({ kind: 'group', _id: { $in: groups.map((x) => new Types.ObjectId(x)) } });
    if (found !== groups.length) return fail(e.badGroup);
    set.customerGroupIds = groups.map((x) => new Types.ObjectId(x));
  }

  // ── jadval: sanalar Toshkent kuni bo'yicha, tugash kuni ham kiradi
  const start = String(input.start ?? '').trim();
  const end = String(input.end ?? '').trim();
  if (start && !validDay(start)) return fail(e.badDate);
  if (end && !validDay(end)) return fail(e.badDate);
  if (start && end && end < start) return fail(e.endBeforeStart);
  if (start) set.startAt = tashkentDayStart(start);
  if (end) set.endAt = new Date(tashkentDayStart(end).getTime() + DAY_MS);

  if (input.weekdays != null && !Array.isArray(input.weekdays)) return fail(e.badWeekdays);
  const wd = [...new Set((input.weekdays ?? []).map(Number))].sort((a, b) => a - b);
  if (wd.some((x) => !Number.isInteger(x) || x < 1 || x > 7)) return fail(e.badWeekdays);
  if (wd.length && wd.length < 7) set.weekdays = wd;

  const tf = String(input.timeFrom ?? '').trim();
  const tt = String(input.timeTo ?? '').trim();
  if (tf || tt) {
    if (!tf || !tt) return fail(e.badTime);
    const from = parseTime(tf, false);
    const to = parseTime(tt, true);
    if (from == null || to == null || from === to) return fail(e.badTime);
    if (!(from === 0 && to === 1440)) { set.minuteFrom = from; set.minuteTo = to; }
  }

  // ── filiallar
  const branchIds = uniqIds(input.branchIds, 200);
  if (!branchIds) return fail(e.badBranch);
  if (branchIds.length) {
    const found = await m.Branch.countDocuments({ _id: { $in: branchIds.map((x) => new Types.ObjectId(x)) } });
    if (found !== branchIds.length) return fail(e.badBranch);
    set.branchIds = branchIds.map((x) => new Types.ObjectId(x));
  }

  const unset = OPTIONAL_KEYS.filter((key) => set[key] === undefined);
  return { ok: true, built: { set, unset } };
}

function revalidate(id?: string) {
  revalidatePath('/app/promos');
  if (id) revalidatePath(`/app/promos/${id}`);
  revalidatePath('/app/pos');
}

const isDupKey = (err: unknown) => (err as { code?: number })?.code === 11000;

function toListItem(p: PromoDoc): PromoListItem {
  return {
    id: String(p._id),
    name: p.name,
    type: p.type,
    active: !!p.active,
    value: p.value,
    valueKind: p.valueKind,
    n: p.n,
    m: p.m,
    bundlePrice: p.bundlePrice,
    bundleCount: p.bundle?.reduce((a, b) => a + b.qty, 0),
    threshold: p.threshold,
    code: p.code,
    usedCount: p.usedCount ?? 0,
    maxUses: p.maxUses,
    startAt: p.startAt ? new Date(p.startAt).toISOString() : undefined,
    endAt: p.endAt ? new Date(p.endAt).toISOString() : undefined,
    weekdays: p.weekdays?.length ? p.weekdays : undefined,
    minuteFrom: p.minuteFrom ?? undefined,
    minuteTo: p.minuteTo ?? undefined,
    branchCount: p.branchIds?.length ?? 0,
    priority: p.priority ?? 0,
    targetCount: (p.productIds?.length ?? 0) + (p.categoryIds?.length ?? 0) + (p.brands?.length ?? 0),
  };
}

/* ───────────── server action'lar ───────────── */

/** Ro'yxat: faol (sukut) yoki arxiv (o'chirilgan) aksiyalar */
export async function listPromosAction(filter: 'active' | 'archived' = 'active'): Promise<PromoActionResult<PromoListItem[]>> {
  const s = await getTenantSession();
  { const denied = await checkPermission(s.user, 'promo.manage'); if (denied) return { ok: false, error: denied.error }; }
  const docs = await s.Promo.find({ active: filter !== 'archived' })
    .sort({ priority: -1, createdAt: -1 })
    .limit(MAX_LIST)
    .lean<PromoDoc[]>();
  return { ok: true, data: docs.map(toListItem) };
}

/** Yaratish (id yo'q) yoki tahrirlash */
export async function savePromoAction(input: PromoInput, id?: string | null): Promise<PromoActionResult<{ id: string }>> {
  const s = await getTenantSession();
  { const denied = await checkPermission(s.user, 'promo.manage'); if (denied) return { ok: false, error: denied.error }; }
  const k = (await getDict()).promos;
  const selfId = id ? String(id) : null;
  if (selfId && !Types.ObjectId.isValid(selfId)) return { ok: false, error: k.err.notFound };
  if (selfId && !(await s.Promo.exists({ _id: selfId }))) return { ok: false, error: k.err.notFound };

  const r = await buildPromo(s, input, k, selfId);
  if (!r.ok) return r;
  const { set, unset } = r.built;
  try {
    let promoId: string;
    if (selfId) {
      const upd: Record<string, unknown> = { $set: { ...set, updatedBy: s.user.username } };
      if (unset.length) upd.$unset = Object.fromEntries(unset.map((key) => [key, 1]));
      await s.Promo.updateOne({ _id: selfId }, upd, { runValidators: true });
      promoId = selfId;
    } else {
      const doc = await s.Promo.create({ ...set, usedCount: 0, createdBy: s.user.username });
      promoId = String(doc._id);
    }
    await recordAudit(s.user, {
      action: selfId ? 'promo.update' : 'promo.create', entity: 'promo', entityId: promoId,
      summary: `${selfId ? 'Aksiya tahrirlandi' : 'Aksiya yaratildi'}: ${set.name} (${set.type}${set.code ? `, kod ${set.code}` : ''})`,
    });
    revalidate(promoId);
    return { ok: true, success: selfId ? k.saved : k.created, data: { id: promoId } };
  } catch (err) {
    if (isDupKey(err)) return { ok: false, error: tr(k.err.codeTaken, { code: set.code ?? '' }) };
    logError('savePromoAction failed', err, { user: s.user.username, dbName: s.user.dbName });
    return { ok: false, error: k.err.failed };
  }
}

/** Faol ↔ arxiv */
export async function togglePromoAction(id: string, active: boolean): Promise<PromoActionResult> {
  const s = await getTenantSession();
  { const denied = await checkPermission(s.user, 'promo.manage'); if (denied) return { ok: false, error: denied.error }; }
  const k = (await getDict()).promos;
  if (!Types.ObjectId.isValid(String(id))) return { ok: false, error: k.err.notFound };
  const doc = await s.Promo.findById(id).select('name code').lean();
  if (!doc) return { ok: false, error: k.err.notFound };
  try {
    // Arxivdan qaytarishda kod boshqa aksiyada band bo'lishi mumkin emas (kod unikal indeks — doim bitta)
    await s.Promo.updateOne({ _id: id }, { $set: { active: !!active, updatedBy: s.user.username } });
    await recordAudit(s.user, {
      action: 'promo.toggle', entity: 'promo', entityId: String(id),
      summary: `Aksiya ${active ? 'yoqildi' : "o'chirildi (arxiv)"}: ${doc.name}`,
    });
  } catch (err) {
    logError('togglePromoAction failed', err, { user: s.user.username, dbName: s.user.dbName });
    return { ok: false, error: k.err.failed };
  }
  revalidate(String(id));
  return { ok: true, success: active ? k.enabled : k.archived, data: undefined };
}

/**
 * O'chirish: hech qachon ishlatilmagan (sotuvda yo'q va usedCount 0) — butunlay; aks holda arxivga
 * (active=false), hisobot va sotuv tarixidagi bog'lanish saqlanadi.
 */
export async function deletePromoAction(id: string): Promise<PromoActionResult<{ removed: boolean }>> {
  const s = await getTenantSession();
  { const denied = await checkPermission(s.user, 'promo.manage'); if (denied) return { ok: false, error: denied.error }; }
  const k = (await getDict()).promos;
  if (!Types.ObjectId.isValid(String(id))) return { ok: false, error: k.err.notFound };
  const doc = await s.Promo.findById(id).select('name usedCount').lean();
  if (!doc) return { ok: false, error: k.err.notFound };
  try {
    const used = (doc.usedCount ?? 0) > 0 || !!(await s.Sale.exists({ 'promos.promoId': doc._id }));
    if (used) {
      await s.Promo.updateOne({ _id: doc._id }, { $set: { active: false, updatedBy: s.user.username } });
    } else {
      await s.Promo.deleteOne({ _id: doc._id, $or: [{ usedCount: { $exists: false } }, { usedCount: { $lte: 0 } }] });
    }
    await recordAudit(s.user, {
      action: 'promo.delete', entity: 'promo', entityId: String(doc._id),
      summary: used ? `Aksiya arxivlandi (ishlatilgan): ${doc.name}` : `Aksiya o'chirildi: ${doc.name}`,
    });
    revalidate(String(doc._id));
    return { ok: true, success: used ? k.archivedUsed : k.deleted, data: { removed: !used } };
  } catch (err) {
    logError('deletePromoAction failed', err, { user: s.user.username, dbName: s.user.dbName });
    return { ok: false, error: k.err.failed };
  }
}

/**
 * Tovar qidiruvi (nom, shtrix-kod, SKU): bir xil tovarning filiallardagi nusxalari bitta natijaga
 * birlashtiriladi — aksiya hamma filialda shu tovarga tushadi.
 */
export async function searchPromoProductsAction(q: string): Promise<PromoActionResult<PromoProductHit[]>> {
  const s = await getTenantSession();
  { const denied = await checkPermission(s.user, 'promo.manage'); if (denied) return { ok: false, error: denied.error }; }
  const pat = searchPattern(q, 50);
  if (pat.length < 2) return { ok: true, data: [] };
  const rx = { $regex: pat, $options: 'i' };
  const rows = await s.Product.find({ $or: [{ name: rx }, { barcode: rx }, { barcodes: rx }, { productId: rx }, { variantName: rx }] })
    .select('name variantName barcode productId salePrice branchId')
    .sort({ name: 1 })
    .limit(120)
    .lean<{ _id: Types.ObjectId; name: string; variantName?: string; barcode?: string; productId?: string; salePrice?: number; branchId?: Types.ObjectId }[]>();
  const branches = new Map(
    (await s.Branch.find({}).select('name').lean<{ _id: Types.ObjectId; name: string }[]>()).map((b) => [String(b._id), b.name]),
  );
  const groups = new Map<string, PromoProductHit>();
  for (const p of rows) {
    const name = p.variantName ? `${p.name} · ${p.variantName}` : p.name;
    const key = `${name.trim().toLowerCase()}|${(p.barcode ?? '').trim()}`;
    const g = groups.get(key) ?? { copies: [], name, code: p.barcode || p.productId || null, price: p.salePrice ?? 0 };
    g.copies.push({ id: String(p._id), branch: p.branchId ? branches.get(String(p.branchId)) ?? null : null });
    groups.set(key, g);
  }
  return { ok: true, data: [...groups.values()].slice(0, 20) };
}
