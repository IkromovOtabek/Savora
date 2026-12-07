/**
 * Restoran egasiga ertalabki hisobot (cron `restaurant-digest`, 08:00) — KECHAGI kun yakuni:
 * tushum va o'tgan haftaning shu kuni bilan solishtirish, cheklar, kanallar, ko'p sotilgan taomlar,
 * oshxona tezligi (eng sekin stansiya), chegirmalar va bekor qilinganlar.
 *
 * Raqamlar «Restoran hisobotlari» sahifasi bilan bir xil manbadan (reports.ts → restaurantReport, closedOrdersData) —
 * hisobotdagi «Kecha» va Telegram'dagi raqam farq qilmasin. Kim oladi: `tables` moduli yoqiq, sozlamada
 * `notify.restaurantDigest` yoqiq va Telegram ulangan yoki ilova o'rnatilgan do'kon. Kecha buyurtma bo'lmasa — yuborilmaydi.
 * Matn — sof funksiya (tests/restaurantDigest.test.ts), lug'at — d.restaurant.digest.
 */
import { getMasterModels } from '../masterDb';
import { getTenantModels } from '../tenantDb';
import { getShopSettings } from '../shopSettings';
import { isOrganizationActive } from '../models/master/Organization';
import { resolveOrgFeatures, type OrgFeatures } from '../features';
import { sendTelegramTo, tgEscape } from '../telegram';
import { pushToShop, orgIdsWithPush, type PushMessage } from '../push';
import { getDictionary, type Dict } from '../i18n/dict';
import { tr } from '../i18n/fmt';
import { logError } from '../logger';
import type { PermissionKey } from '../permissions';
import type { RestaurantCtx, TenantModels } from './context';
import { closedOrdersData, parseReportRange, reportScope, restaurantReport, type ChannelRow, type DishSold, type VoidTotals } from './reports';
import type { DurationStats } from './timings';

const WEEK = 7 * 24 * 60 * 60 * 1000;
/** Telegram'dagi «ko'p sotilgan» ro'yxati */
const TOP_N = 3;

export interface RestaurantDigest {
  revenue: number;
  orders: number;
  avgCheck: number;
  /** Mehmon soni kiritilgan buyurtmalar bo'yicha (0 — kiritilmagan) */
  guests: number;
  /** O'tgan haftaning shu kunidagi tushum; null — taqqoslab bo'lmaydi (o'sha kuni savdo yo'q) */
  prevRevenue: number | null;
  channels: ChannelRow[];
  topDishes: DishSold[];
  prep: DurationStats;
  /** O'rtacha eng uzun tayyorlanadigan stansiya (kamida 2 ta stansiya bo'lsa) */
  slowest: { name: string; avgMs: number } | null;
  discount: number;
  voids: VoidTotals;
}

/* ───────────────────────────── sof matn ───────────────────────────── */

function money(n: number, d: Dict): string {
  return tr(d.restaurant.digest.sum, { n: new Intl.NumberFormat('uz-UZ').format(Math.round(n || 0)) });
}

function minutes(ms: number | null, d: Dict): string {
  return tr(d.restaurant.digest.minutes, { n: ms === null ? '—' : Math.max(1, Math.round(ms / 60_000)) });
}

/** ▲ 12% / ▼ 5% / = 0%; taqqoslab bo'lmasa — null */
export function changePct(cur: number, prev: number | null): string | null {
  if (prev === null || prev <= 0) return null;
  const pct = Math.round(((cur - prev) / prev) * 100);
  return pct > 0 ? `▲ ${pct}%` : pct < 0 ? `▼ ${Math.abs(pct)}%` : '= 0%';
}

function dayLabel(day: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(day.getDate())}.${p(day.getMonth() + 1)}.${day.getFullYear()}`;
}

/** Hisobot qatorlari (HTML'siz); `html` — Telegram uchun qalin tushum */
function digestLines(g: RestaurantDigest, d: Dict, html: boolean): string[] {
  const t = d.restaurant.digest;
  const esc = (s: string) => (html ? tgEscape(s) : s);
  const lines: string[] = [];
  const rev = money(g.revenue, d);
  lines.push(tr(t.revenue, { sum: html ? `<b>${rev}</b>` : rev }));
  const pct = changePct(g.revenue, g.prevRevenue);
  if (pct) lines.push(tr(t.vsLastWeek, { pct }));
  let checks = tr(t.checks, { n: g.orders, avg: money(g.avgCheck, d) });
  if (g.guests > 0) checks += ` · ${tr(t.guests, { n: g.guests })}`;
  lines.push(checks);
  const used = g.channels.filter((c) => c.orders > 0);
  if (used.length > 1) {
    lines.push(tr(t.channels, { list: used.map((c) => `${d.restaurant.common.orderTypes[c.type]} ${c.share}%`).join(' · ') }));
  }
  if (g.topDishes.length) {
    lines.push(tr(t.top, { list: g.topDishes.slice(0, TOP_N).map((x) => `${esc(x.name)} — ${x.qty}`).join(' · ') }));
  }
  if (g.prep.count > 0) {
    let k = tr(t.kitchen, { avg: minutes(g.prep.avgMs, d), p90: minutes(g.prep.p90Ms, d) });
    if (g.slowest) k += ` · ${tr(t.slowest, { name: esc(g.slowest.name), avg: minutes(g.slowest.avgMs, d) })}`;
    lines.push(k);
  }
  if (g.discount > 0) lines.push(tr(t.discounts, { sum: money(g.discount, d) }));
  if (g.voids.count > 0) {
    let v = tr(t.voids, { n: g.voids.count, sum: money(g.voids.amount, d) });
    if (g.voids.lossCount > 0) v += ` (${tr(t.voidsLoss, { n: g.voids.lossCount, sum: money(g.voids.lossAmount, d) })})`;
    lines.push(v);
  }
  return lines;
}

/** Telegram (HTML) */
export function digestText(shop: string, day: Date, g: RestaurantDigest, d: Dict): string {
  return [`🍽 <b>${tgEscape(tr(d.restaurant.digest.title, { shop, date: dayLabel(day) }))}</b>`, '', ...digestLines(g, d, true)].join('\n');
}

/** Ilova push'i — qisqa: tushum, solishtirish, cheklar */
export function digestPush(shop: string, g: RestaurantDigest, d: Dict): PushMessage {
  return {
    title: tr(d.restaurant.digest.pushTitle, { shop }),
    body: digestLines(g, d, false).slice(0, 3).join('\n'),
    url: '/',
  };
}

/* ───────────────────────────── DB ───────────────────────────── */

/** Cron uchun tizim konteksti: egasi huquqi bilan (barcha filiallar), faqat hisobot o'qish */
export function systemCtx(org: { _id: unknown; dbName: string; slug?: string }, m: TenantModels, features: OrgFeatures, d: Dict): RestaurantCtx {
  const orgId = String(org._id);
  return {
    user: { id: 'system', username: 'system', role: 'admin', tokenVersion: 0, organizationId: orgId, dbName: org.dbName },
    orgId,
    orgSlug: org.slug ?? '',
    m,
    perms: new Set<PermissionKey>(['reports.view']),
    features,
    d,
  };
}

/** Davrda yopilgan buyurtmalarga berilgan chegirmalar yig'indisi (Order.payments[].discount) */
async function discountSum(ctx: RestaurantCtx, match: Record<string, unknown>, from: Date, to: Date): Promise<number> {
  const [row] = await ctx.m.Order.aggregate<{ total: number }>([
    { $match: { ...match, status: 'paid', paidAt: { $type: 'date', $gte: from, $lt: to } } },
    { $unwind: '$payments' },
    { $group: { _id: null, total: { $sum: { $ifNull: ['$payments.discount', 0] } } } },
  ]);
  return Math.round(row?.total ?? 0);
}

/** Kechagi kun hisoboti; buyurtma bo'lmasa — null */
export async function buildDigest(ctx: RestaurantCtx, now = new Date()): Promise<RestaurantDigest | null> {
  const { from, to } = parseReportRange({ p: 'yesterday' }, now);
  const rep = await restaurantReport(ctx, { from, to });
  if (!rep.ok) return null;
  const r = rep.data;
  if (r.sales.totals.orders === 0) return null;
  const scope = await reportScope(ctx, null);
  if (!scope.ok) return null;
  const { match } = scope.data;
  const [prev, discount] = await Promise.all([
    closedOrdersData(ctx, match, new Date(from.getTime() - WEEK), new Date(to.getTime() - WEEK), undefined, false),
    discountSum(ctx, match, from, to),
  ]);
  let prevRevenue = 0;
  for (const m of prev.money.values()) prevRevenue += m.revenue;
  const stations = r.kitchen.byStation.filter((s) => s.prep.avgMs !== null && s.prep.count > 0);
  const slow = stations.length > 1 ? [...stations].sort((a, b) => (b.prep.avgMs ?? 0) - (a.prep.avgMs ?? 0))[0] : null;
  return {
    revenue: r.sales.totals.revenue,
    orders: r.sales.totals.orders,
    avgCheck: r.sales.totals.avgCheck,
    guests: r.sales.totals.guests,
    prevRevenue: prev.orders.length ? prevRevenue : null,
    channels: r.sales.byChannel,
    topDishes: r.sales.topDishes,
    prep: r.kitchen.prep,
    slowest: slow ? { name: slow.name ?? ctx.d.restaurant.digest.noStation, avgMs: slow.prep.avgMs ?? 0 } : null,
    discount,
    voids: r.voids.totals,
  };
}

/** Cron: restoran egalariga kechagi kun hisoboti */
export async function sendRestaurantDigests(now = new Date()): Promise<{ orgs: number; sent: number; push: number }> {
  const { Organization } = await getMasterModels();
  const pushOrgs = [...(await orgIdsWithPush())];
  const orgs = await Organization.find({
    status: 'active',
    $or: [{ telegramChatId: { $exists: true, $ne: '' } }, { _id: { $in: pushOrgs } }],
  }).select('name slug dbName status expiresAt telegramChatId plan features businessType').lean();
  const d = getDictionary('uz');
  const day = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  let checked = 0, sent = 0, push = 0;

  for (const org of orgs) {
    if (!isOrganizationActive(org)) continue;
    const features = resolveOrgFeatures(org);
    if (!features.tables) continue;
    try {
      const m = await getTenantModels(org.dbName);
      if (!(await getShopSettings(m.ShopSettings)).notify.restaurantDigest) continue;
      const g = await buildDigest(systemCtx(org, m, features, d), now);
      if (!g) continue;
      checked++;
      if (org.telegramChatId && await sendTelegramTo(String(org.telegramChatId), digestText(org.name, day, g, d))) sent++;
      push += await pushToShop(org.dbName, { admins: true }, digestPush(org.name, g, d));
    } catch (e) {
      logError('sendRestaurantDigests', e, { dbName: org.dbName });
    }
  }
  return { orgs: checked, sent, push };
}
