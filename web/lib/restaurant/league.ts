/**
 * «Smena ligasi»: bugungi (Toshkent kuni) filial tushumi va kunlik maqsad (sozlama `restaurant.dailyGoal`),
 * ofitsantlar reytingi — tushum bo'yicha. Hisob restoran hisobotlari bilan BIR XIL (reports.ts → closedOrdersData,
 * summarizeSales): davrda yopilgan hisoblar, pul — Sale qatorlaridan.
 * Kim ko'radi: `order.create` (ofitsant kabineti) yoki `reports.view`. Filial: xodim — o'z filiali; egasi — barcha
 * (maqsad × filiallar soni) yoki tanlangan. Sof qism — `buildLeague` (tests/restaurantLeague.test.ts).
 */
import { needAnyPerm, needFeature, ok, type OpResult, type RestaurantCtx } from './context';
import { restaurantSettings, staffNamesFor } from './ops';
import { closedOrdersData, reportScope, summarizeSales, type WaiterKpi } from './reports';
import { waiterDayRange } from './waiterDay';

/** Reytingda ko'rsatiladigan ofitsantlar */
const LEAGUE_TOP = 10;

export interface LeagueRow { key: string; name: string; revenue: number; orders: number; avgCheck: number; me: boolean }

export interface ShiftLeague {
  /** 0 — maqsad qo'yilmagan */
  goal: number;
  /** Filialning bugungi tushumi (ofitsantsiz — kassa, QR — ham) */
  revenue: number;
  /** Maqsadning necha foizi (butun, 100 dan oshishi mumkin); maqsad yo'q — null */
  pct: number | null;
  /** Maqsadgacha qolgan (0 — bajarildi); maqsad yo'q — null */
  left: number | null;
  rows: LeagueRow[];
  /** Joriy foydalanuvchining o'rni (1 dan); reytingda yo'q — null */
  myRank: number | null;
}

/** Sof: ofitsantlar KPI (tushum tartibida) + jami → liga */
export function buildLeague(byWaiter: readonly WaiterKpi[], revenue: number, goal: number, myId: string): ShiftLeague {
  const ranked = byWaiter.filter((w) => w.key && w.orders > 0).sort((a, b) => b.revenue - a.revenue || b.orders - a.orders);
  const idx = ranked.findIndex((w) => w.key === myId);
  const rows = ranked.slice(0, LEAGUE_TOP).map((w) => ({ key: w.key, name: w.name, revenue: w.revenue, orders: w.orders, avgCheck: w.avgCheck, me: w.key === myId }));
  // O'zi 10 talikdan tashqarida bo'lsa — oxirida ko'rsatiladi (o'z o'rni bilan)
  if (idx >= LEAGUE_TOP) {
    const w = ranked[idx];
    rows.push({ key: w.key, name: w.name, revenue: w.revenue, orders: w.orders, avgCheck: w.avgCheck, me: true });
  }
  return {
    goal,
    revenue,
    pct: goal > 0 ? Math.floor((revenue / goal) * 100) : null,
    left: goal > 0 ? Math.max(0, goal - revenue) : null,
    rows,
    myRank: idx >= 0 ? idx + 1 : null,
  };
}

export async function shiftLeague(ctx: RestaurantCtx, input: { branchId?: string | null; now?: Date } = {}): Promise<OpResult<ShiftLeague>> {
  const denied = needFeature(ctx, 'tables') ?? needAnyPerm(ctx, ['order.create', 'reports.view']);
  if (denied) return denied;
  const scope = await reportScope(ctx, input.branchId);
  if (!scope.ok) return scope;
  const range = waiterDayRange('today', input.now ?? new Date());
  const [settings, names] = await Promise.all([restaurantSettings(ctx.m), staffNamesFor(ctx)]);
  const { orders, money } = await closedOrdersData(ctx, scope.data.match, range.from, range.to, names, false);
  const s = summarizeSales(orders, money);
  // Egasi barcha filiallarni ko'rsa — maqsad har filial uchun, jami — filiallar soniga ko'paytiriladi
  const branchCount = ctx.user.role === 'admin' && !scope.data.branchId ? Math.max(1, scope.data.branches.length) : 1;
  return ok(buildLeague(s.byWaiter, s.totals.revenue, (settings.dailyGoal ?? 0) * branchCount, ctx.user.id));
}
