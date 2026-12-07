/**
 * Food cost (tannarx ulushi) davr bo'yicha: sotilgan porsiyalar × bir porsiya tannarxi ÷ tushum.
 * Bir porsiya tannarxi — JORIY kelish narxlarida (menyudagi «Tannarx» bilan bir xil: taom — texkarta
 * `recipeLineCost` yig'indisi, tovar — kelish narxi). Sotuv paytidagi tannarx saqlanmaydi, shuning uchun
 * o'tgan davr ham bugungi narxlarda hisoblanadi — sahifada shunday yoziladi.
 *
 * Manba: davrdagi restoran sotuvlari (Sale, `orderId` bor, bekor qilinmagan; xizmat haqi va qadoq kirmaydi;
 * qaytarish totalAmount/saleQuantity ni kamaytirgan). Filial doirasi — reportScope (hisobot sahifasi bilan bir xil).
 * Huquq: `reports.view` + `product.viewCost`. Sof jamlash — `summarizeFoodCost` (tests/restaurantFoodCost.test.ts).
 */
import { Types } from 'mongoose';
import { needFeature, needPerm, ok, type OpResult, type RestaurantCtx } from './context';
import { reportScope } from './reports';
import { recipeLineCost } from './recipeUnits';

/** Shu foizdan yuqori — «yuqori tannarx» belgisi (restoranlarda odatiy chegara ~30–35%) */
export const FOOD_COST_HIGH_PCT = 40;
/** Jadvaldagi taomlar soni (eng muammolisi yuqorida) */
const MAX_ROWS = 60;

export interface FoodCostRow {
  productId: string;
  name: string;
  category: string | null;
  qty: number;
  revenue: number;
  /** Bir porsiya tannarxi; null — texkarta ham, kelish narxi ham yo'q */
  unitCost: number | null;
  cost: number | null;
  /** Tannarx / tushum, % (bir xona aniqlik); null — tannarx noma'lum yoki tushum 0 */
  pct: number | null;
  /** loss — tushumdan qimmat; high — FOOD_COST_HIGH_PCT dan yuqori */
  flag: 'loss' | 'high' | null;
}

export interface FoodCostCategory { name: string | null; revenue: number; cost: number; pct: number | null }

export interface FoodCostReport {
  /** Tannarxi ma'lum taomlar tushumi (foiz shu bo'yicha) */
  revenue: number;
  cost: number;
  pct: number | null;
  /** Tannarxi noma'lum (texkarta yo'q) taomlar tushumi */
  unknownRevenue: number;
  unknownCount: number;
  byCategory: FoodCostCategory[];
  rows: FoodCostRow[];
}

export interface SoldLine { productId: string; name: string; category: string | null; qty: number; revenue: number; unitCost: number | null }

const pctOf = (cost: number, revenue: number): number | null => (revenue > 0 ? Math.round((cost / revenue) * 1000) / 10 : null);

/** Sof jamlash: qatorlar, kategoriyalar, jami */
export function summarizeFoodCost(lines: readonly SoldLine[]): FoodCostReport {
  let revenue = 0, cost = 0, unknownRevenue = 0, unknownCount = 0;
  const cats = new Map<string, FoodCostCategory>();
  const rows: FoodCostRow[] = lines.map((l) => {
    const c = l.unitCost === null ? null : Math.round(l.unitCost * l.qty);
    const pct = c === null ? null : pctOf(c, l.revenue);
    if (c === null) { unknownRevenue += l.revenue; unknownCount++; }
    else {
      revenue += l.revenue; cost += c;
      const key = l.category ?? '';
      const cat = cats.get(key) ?? { name: l.category, revenue: 0, cost: 0, pct: null };
      cat.revenue += l.revenue; cat.cost += c;
      cats.set(key, cat);
    }
    const flag = c === null ? null : c > l.revenue ? 'loss' : pct !== null && pct > FOOD_COST_HIGH_PCT ? 'high' : null;
    return { productId: l.productId, name: l.name, category: l.category, qty: l.qty, revenue: l.revenue, unitCost: l.unitCost === null ? null : Math.round(l.unitCost), cost: c, pct, flag };
  });
  // Muammolilar (zarar, yuqori) — yuqorida, keyin foiz kamayishi, noma'lum — oxirida
  const rank = (r: FoodCostRow) => (r.flag === 'loss' ? 0 : r.flag === 'high' ? 1 : r.pct === null ? 3 : 2);
  rows.sort((a, b) => rank(a) - rank(b) || (b.pct ?? -1) - (a.pct ?? -1) || b.revenue - a.revenue);
  return {
    revenue, cost, pct: pctOf(cost, revenue), unknownRevenue, unknownCount,
    byCategory: [...cats.values()].map((c) => ({ ...c, pct: pctOf(c.cost, c.revenue) })).sort((a, b) => b.revenue - a.revenue),
    rows: rows.slice(0, MAX_ROWS),
  };
}

type Lean = { _id: Types.ObjectId; name: string; category?: string; kind?: string; purchasePrice?: number; bundleItems?: { productId: Types.ObjectId; qty: number }[] };

export async function foodCostReport(ctx: RestaurantCtx, input: { from: Date; to: Date; branchId?: string | null }): Promise<OpResult<FoodCostReport>> {
  const denied = needFeature(ctx, 'tables') ?? needPerm(ctx, 'reports.view') ?? needPerm(ctx, 'product.viewCost');
  if (denied) return denied;
  const scope = await reportScope(ctx, input.branchId);
  if (!scope.ok) return scope;
  const sold = await ctx.m.Sale.aggregate<{ _id: Types.ObjectId; qty: number; revenue: number; name: string }>([
    // indeks {branchId, createdAt}; restoran sotuvi — orderId bor
    { $match: { ...scope.data.match, createdAt: { $gte: input.from, $lt: input.to }, orderId: { $type: 'objectId' }, status: { $ne: 'cancelled' }, 'productSnapshot.imei': { $nin: ['XIZMAT', 'QADOQ'] } } },
    { $group: { _id: '$productId', qty: { $sum: { $ifNull: ['$productSnapshot.saleQuantity', 1] } }, revenue: { $sum: '$totalAmount' }, name: { $first: '$productSnapshot.name' } } },
  ]);
  if (!sold.length) return ok(summarizeFoodCost([]));
  const products = await ctx.m.Product.find({ _id: { $in: sold.map((s) => s._id) } })
    .setOptions({ withDeleted: true }).select('name category kind purchasePrice bundleItems').lean<Lean[]>();
  const pById = new Map(products.map((p) => [String(p._id), p]));
  const ingIds = [...new Set(products.flatMap((p) => (p.kind === 'bundle' ? (p.bundleItems ?? []).map((i) => String(i.productId)) : [])))];
  const ings = ingIds.length
    ? await ctx.m.Product.find({ _id: { $in: ingIds } }).setOptions({ withDeleted: true }).select('purchasePrice').lean<Pick<Lean, '_id' | 'purchasePrice'>[]>()
    : [];
  const price = new Map(ings.map((i) => [String(i._id), i.purchasePrice ?? 0]));
  const unitCostOf = (p: Lean | undefined): number | null => {
    if (!p) return null;
    if (p.kind === 'bundle' && p.bundleItems?.length) {
      return p.bundleItems.reduce((s, it) => s + recipeLineCost(price.get(String(it.productId)) ?? 0, it.qty), 0);
    }
    return p.purchasePrice && p.purchasePrice > 0 ? p.purchasePrice : null;
  };
  return ok(summarizeFoodCost(sold.filter((s) => s.qty > 0).map((s) => {
    const p = pById.get(String(s._id));
    return { productId: String(s._id), name: p?.name ?? s.name, category: p?.category ?? null, qty: Math.round(s.qty * 1000) / 1000, revenue: s.revenue, unitCost: unitCostOf(p) };
  })));
}
