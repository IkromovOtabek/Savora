import { Types } from 'mongoose';
import { getTenantSession } from '@/lib/tenantSession';
import { tashkentDayKey } from '@/lib/period';
import type { PromoDoc } from '@/lib/models/tenant/Promo';
import type { PromoFormInitial, PromoFormOptions, PickedProduct } from './PromoForm';

/**
 * Aksiya formasi uchun ma'lumot (server): tanlov ro'yxatlari (filial, turkum, brend, mijoz guruhi)
 * va tahrirlashda — boshlang'ich qiymatlar (tanlangan tovarlar nomi bilan).
 */

const DAY_MS = 86_400_000;
type Session = Awaited<ReturnType<typeof getTenantSession>>;
type ProductRow = { _id: Types.ObjectId; name: string; variantName?: string; barcode?: string; branchId?: Types.ObjectId };

export async function loadPromoFormOptions(s: Session): Promise<PromoFormOptions> {
  const [branches, cats, brands, groups] = await Promise.all([
    s.Branch.find({ active: true }).select('name isMain').sort({ isMain: -1, name: 1 }).lean<{ _id: Types.ObjectId; name: string }[]>(),
    s.ProductCategory.find({}).select('name parentId').sort({ name: 1 }).lean<{ _id: Types.ObjectId; name: string; parentId?: Types.ObjectId | null }[]>(),
    s.Brand.find({}).select('name').sort({ name: 1 }).limit(500).lean<{ _id: Types.ObjectId; name: string }[]>(),
    s.CustomerSegment.find({ kind: 'group' }).select('name').sort({ name: 1 }).lean<{ _id: Types.ObjectId; name: string }[]>(),
  ]);
  return {
    branches: branches.map((b) => ({ id: String(b._id), name: b.name })),
    categories: cats.map((c) => ({ id: String(c._id), name: c.name, parentId: c.parentId ? String(c.parentId) : null })),
    brands: brands.map((b) => b.name),
    groups: groups.map((g) => ({ id: String(g._id), name: g.name })),
  };
}

const label = (p: ProductRow) => (p.variantName ? `${p.name} · ${p.variantName}` : p.name);
const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const num = (v: number | undefined | null) => (v == null ? '' : String(v));

export async function loadPromoInitial(s: Session, id: string): Promise<PromoFormInitial | null> {
  if (!Types.ObjectId.isValid(id)) return null;
  const p = await s.Promo.findById(id).lean<PromoDoc>();
  if (!p) return null;
  const allIds = [...(p.productIds ?? []), ...(p.bundle ?? []).map((b) => b.productId)];
  const [rows, branches] = await Promise.all([
    allIds.length
      ? s.Product.find({ _id: { $in: allIds } }).select('name variantName barcode branchId').lean<ProductRow[]>()
      : Promise.resolve([] as ProductRow[]),
    s.Branch.find({}).select('name').lean<{ _id: Types.ObjectId; name: string }[]>(),
  ]);
  const byId = new Map(rows.map((r) => [String(r._id), r]));
  const bname = new Map(branches.map((b) => [String(b._id), b.name]));
  const branchOf = (r?: ProductRow) => (r?.branchId ? bname.get(String(r.branchId)) ?? null : null);

  // Nishon tovarlar — formadagi kabi filial nusxalari bitta tanlovga guruhlanadi
  const picked = new Map<string, PickedProduct>();
  for (const pid of p.productIds ?? []) {
    const r = byId.get(String(pid));
    const name = r ? label(r) : String(pid);
    const key = r ? `${name.trim().toLowerCase()}|${(r.barcode ?? '').trim()}` : String(pid);
    const g = picked.get(key) ?? { key, name, copies: [] };
    g.copies.push({ id: String(pid), branch: branchOf(r) });
    picked.set(key, g);
  }

  return {
    id: String(p._id),
    name: p.name,
    type: p.type,
    active: !!p.active,
    value: num(p.value),
    valueKind: p.valueKind ?? 'percent',
    n: num(p.n),
    m: num(p.m),
    bundle: (p.bundle ?? []).map((b) => {
      const r = byId.get(String(b.productId));
      return { productId: String(b.productId), name: r ? label(r) : String(b.productId), branch: branchOf(r), qty: String(b.qty) };
    }),
    bundlePrice: num(p.bundlePrice),
    threshold: num(p.threshold),
    products: [...picked.values()],
    categoryIds: (p.categoryIds ?? []).map(String),
    brands: p.brands ?? [],
    priority: num(p.priority ?? 0),
    allowBelowCost: !!p.allowBelowCost,
    code: p.code ?? '',
    maxUses: num(p.maxUses),
    perCustomerLimit: num(p.perCustomerLimit),
    minCheck: p.minCheck ? String(p.minCheck) : '',
    customerGroupIds: (p.customerGroupIds ?? []).map(String),
    start: p.startAt ? tashkentDayKey(new Date(p.startAt)) : '',
    // Bazada tugash — keyingi kun boshi (exclusive); formada kiritilgan oxirgi kun
    end: p.endAt ? tashkentDayKey(new Date(new Date(p.endAt).getTime() - DAY_MS)) : '',
    weekdays: p.weekdays ?? [],
    timeFrom: p.minuteFrom != null && p.minuteTo != null ? hhmm(p.minuteFrom) : '',
    timeTo: p.minuteFrom != null && p.minuteTo != null ? hhmm(p.minuteTo) : '',
    branchIds: (p.branchIds ?? []).map(String),
    usedCount: p.usedCount ?? 0,
  };
}
