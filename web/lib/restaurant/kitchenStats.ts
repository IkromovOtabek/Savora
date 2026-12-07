/**
 * Oshxona ekrani (KDS) uchun bugungi tezlik: tayyorlanish vaqti (yuborildi → tayyor) va eng sekin taomlar.
 * KDS har necha soniyada o'zgarishlarni so'raydi — bu esa alohida, daqiqada bir marta (GET /api/restaurant/kitchen/stats).
 * Huquq — `kitchen.view` (oshpazda `reports.view` bo'lmasligi mumkin). Filial — resolveBranchId (KDS bilan bir xil).
 */
import { Types } from 'mongoose';
import { needFeature, needPerm, ok, type OpResult, type RestaurantCtx } from './context';
import { resolveBranchId } from './ops';
import { durationStats, type DurationStats } from './timings';

/** «Sekin» ro'yxati: kamida shuncha marta tayyorlangan taomlar, eng ko'pi 3 ta */
const SLOW_MIN_COUNT = 2;
const SLOW_TOP = 3;

export interface KitchenToday {
  prep: DurationStats;
  /** O'rtacha eng uzun tayyorlanayotgan taomlar */
  slow: { name: string; avgMs: number; count: number }[];
}

/** Sof: taom bo'yicha guruhlardan umumiy statistika va sekinlar */
export function summarizeKitchenToday(groups: readonly { name: string; prep: number[] }[]): KitchenToday {
  const all: number[] = [];
  for (const g of groups) for (const v of g.prep) all.push(v);
  const slow = groups
    .map((g) => ({ name: g.name, s: durationStats(g.prep) }))
    .filter((x) => x.s.count >= SLOW_MIN_COUNT && x.s.avgMs !== null)
    .sort((a, b) => (b.s.avgMs ?? 0) - (a.s.avgMs ?? 0))
    .slice(0, SLOW_TOP)
    .map((x) => ({ name: x.name, avgMs: x.s.avgMs ?? 0, count: x.s.count }));
  return { prep: durationStats(all), slow };
}

export async function kitchenToday(ctx: RestaurantCtx, input: { branchId?: string; stationId?: string } = {}, now = new Date()): Promise<OpResult<KitchenToday>> {
  const denied = needFeature(ctx, 'kitchen') ?? needPerm(ctx, 'kitchen.view');
  if (denied) return denied;
  const br = await resolveBranchId(ctx, input.branchId);
  if (!br.ok) return br;
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const station = input.stationId && /^[a-f0-9]{24}$/i.test(input.stationId) ? new Types.ObjectId(input.stationId) : null;
  const itemMatch = { 'items.sentAt': { $gte: start }, 'items.readyAt': { $type: 'date' }, 'items.status': { $in: ['ready', 'served'] }, ...(station ? { 'items.stationId': station } : {}) };
  const groups = await ctx.m.Order.aggregate<{ name: string; prep: number[] }>([
    { $match: { branchId: new Types.ObjectId(br.data), updatedAt: { $gte: start }, items: { $elemMatch: { sentAt: { $gte: start }, readyAt: { $type: 'date' } } } } },
    { $project: { 'items.productId': 1, 'items.name': 1, 'items.status': 1, 'items.sentAt': 1, 'items.readyAt': 1, 'items.stationId': 1 } },
    { $unwind: '$items' },
    { $match: itemMatch },
    { $project: { p: '$items.productId', name: '$items.name', ms: { $subtract: ['$items.readyAt', '$items.sentAt'] } } },
    { $match: { ms: { $gte: 0 } } },
    { $group: { _id: '$p', name: { $first: '$name' }, prep: { $push: '$ms' } } },
  ]);
  return ok(summarizeKitchenToday(groups));
}
