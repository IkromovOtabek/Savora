/**
 * Restoran og'ish signallari (cron `restaurant-alerts`, har 15 daqiqada) — har filial uchun:
 *  - chegirma: bugun «00:00 → hozir» odatdagidan ≥ 2 barobar (va kamida ALERT_RULES.discountMinExtra ortiq);
 *  - bekor qilish: oshxonaga yuborilgandan keyin bekor qilinganlar ≥ max(3, 2 × odatdagi);
 *  - tushum: 13:00 dan keyin shu vaqtgacha tushum odatdagidan ≥ 30% past (odatdagi ≥ revenueMinUsual bo'lsa);
 *  - oshxona: hozir `kdsAlertMinutes` dan uzoq tayyor bo'lmagan taomlar ≥ 3 ta.
 * «Odatdagi» — o'tgan 4 haftaning SHU kunida xuddi shu vaqt oralig'i (savdo bo'lgan kunlar, kamida 2 kun; o'rtacha).
 *
 * Kim oladi: `tables` moduli + sozlamada `notify.restaurantAlerts`. Ilova ichida (lib/notify.ts — egasi va `reports.view`
 * huquqli xodimlar, push), kunlik signallar egasining Telegram'iga ham. Takrorlanmaslik — `dedupeKey` (tur:filial:kun).
 * Qoidalar — sof funksiya `evaluateSignals` (tests/restaurantAlerts.test.ts).
 */
import { Types } from 'mongoose';
import { getMasterModels } from '../masterDb';
import { getTenantModels } from '../tenantDb';
import { getShopSettings } from '../shopSettings';
import { isOrganizationActive } from '../models/master/Organization';
import { resolveOrgFeatures } from '../features';
import { createNotification, type NotifyInput, type NotifyKind } from '../notify';
import { notifyText } from '../notifyView';
import { sendTelegramTo, tgEscape } from '../telegram';
import { getDictionary } from '../i18n/dict';
import { logError } from '../logger';
import type { TenantModels } from './context';

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;

export const ALERT_RULES = {
  /** Necha hafta orqaga qaraladi (shu hafta kuni) */
  baselineWeeks: 4,
  /** Taqqoslash uchun kamida shuncha savdoli kun */
  baselineMinDays: 2,
  discountFactor: 2,
  /** Chegirma odatdagidan kamida shuncha so'm ortiq bo'lsin (kichik summalarda shovqin bo'lmasin) */
  discountMinExtra: 100_000,
  voidFactor: 2,
  voidMinCount: 3,
  /** Tushum signali shu soatdan keyin (ertalab raqamlar kichik) */
  revenueFromHour: 13,
  /** Tushum odatdagidan shuncha ulush past bo'lsa */
  revenueDrop: 0.3,
  revenueMinUsual: 500_000,
  kitchenMinLate: 3,
} as const;

/** Bir vaqt oralig'idagi ko'rsatkichlar */
export interface WindowStats { revenue: number; orders: number; discount: number; voids: number; voidAmount: number }

export interface Signal { kind: Extract<NotifyKind, 'discountHigh' | 'voidsHigh' | 'revenueLow'>; params: Record<string, number | string> }

/** O'rtacha (savdo bo'lgan kunlar); kunlar yetmasa — null */
export function baselineOf(days: WindowStats[]): WindowStats | null {
  const used = days.filter((x) => x.orders > 0);
  if (used.length < ALERT_RULES.baselineMinDays) return null;
  const avg = (f: (x: WindowStats) => number) => used.reduce((s, x) => s + f(x), 0) / used.length;
  return { revenue: avg((x) => x.revenue), orders: avg((x) => x.orders), discount: avg((x) => x.discount), voids: avg((x) => x.voids), voidAmount: avg((x) => x.voidAmount) };
}

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** Qoidalar: bugungi oraliq va odatdagi → signallar */
export function evaluateSignals(cur: WindowStats, usual: WindowStats | null, now: Date): Signal[] {
  if (!usual) return [];
  const R = ALERT_RULES;
  const out: Signal[] = [];
  if (cur.discount >= usual.discount * R.discountFactor && cur.discount - usual.discount >= R.discountMinExtra) {
    out.push({ kind: 'discountHigh', params: { sum: Math.round(cur.discount), usual: Math.round(usual.discount) } });
  }
  if (cur.voids >= Math.max(R.voidMinCount, usual.voids * R.voidFactor)) {
    out.push({ kind: 'voidsHigh', params: { n: cur.voids, sum: Math.round(cur.voidAmount), usual: Math.round(usual.voids) } });
  }
  if (now.getHours() >= R.revenueFromHour && usual.revenue >= R.revenueMinUsual && cur.revenue < usual.revenue * (1 - R.revenueDrop)) {
    const pct = Math.round((1 - cur.revenue / usual.revenue) * 100);
    out.push({ kind: 'revenueLow', params: { pct, sum: Math.round(cur.revenue), usual: Math.round(usual.revenue), time: hhmm(now) } });
  }
  return out;
}

/* ───────────────────────────── DB ───────────────────────────── */

/** Filialning [from, to) oralig'idagi to'lovlar (Order.payments) va oshxonaga yuborilgandan keyingi bekorlar */
export async function windowStats(m: Pick<TenantModels, 'Order'>, branchId: Types.ObjectId, from: Date, to: Date): Promise<WindowStats> {
  const [pay, voids] = await Promise.all([
    m.Order.aggregate<{ revenue: number; discount: number; orders: number }>([
      // updatedAt ≥ from: to'lov buyurtmani o'zgartiradi — tarixdagi buyurtmalar ko'rib chiqilmaydi
      { $match: { branchId, updatedAt: { $gte: from }, payments: { $elemMatch: { paidAt: { $gte: from, $lt: to } } } } },
      { $unwind: '$payments' },
      { $match: { 'payments.paidAt': { $gte: from, $lt: to } } },
      { $group: { _id: '$_id', revenue: { $sum: '$payments.total' }, discount: { $sum: { $ifNull: ['$payments.discount', 0] } } } },
      { $group: { _id: null, revenue: { $sum: '$revenue' }, discount: { $sum: '$discount' }, orders: { $sum: 1 } } },
    ]),
    m.Order.aggregate<{ n: number; amount: number }>([
      { $match: { branchId, updatedAt: { $gte: from }, items: { $elemMatch: { status: 'voided', voidedAt: { $gte: from, $lt: to } } } } },
      { $unwind: '$items' },
      { $match: { 'items.status': 'voided', 'items.voidStage': { $in: ['beforeCook', 'afterCook'] }, 'items.voidedAt': { $gte: from, $lt: to } } },
      { $group: { _id: null, n: { $sum: 1 }, amount: { $sum: { $multiply: ['$items.price', '$items.qty'] } } } },
    ]),
  ]);
  return {
    revenue: pay[0]?.revenue ?? 0,
    orders: pay[0]?.orders ?? 0,
    discount: pay[0]?.discount ?? 0,
    voids: voids[0]?.n ?? 0,
    voidAmount: voids[0]?.amount ?? 0,
  };
}

/** Hozir `minutes` dan uzoq tayyor bo'lmagan (yuborilgan / tayyorlanmoqda) taomlar soni */
export async function lateItems(m: Pick<TenantModels, 'Order'>, branchId: Types.ObjectId, now: Date, minutes: number): Promise<number> {
  const before = new Date(now.getTime() - minutes * 60_000);
  const [row] = await m.Order.aggregate<{ n: number }>([
    { $match: { branchId, status: { $in: ['open', 'precheck'] }, items: { $elemMatch: { status: { $in: ['sent', 'cooking'] }, sentAt: { $lt: before } } } } },
    { $unwind: '$items' },
    // 12 soatdan eski — yopilmay qolgan buyurtma, kechikish emas
    { $match: { 'items.status': { $in: ['sent', 'cooking'] }, 'items.sentAt': { $lt: before, $gte: new Date(now.getTime() - 12 * 60 * 60_000) } } },
    { $count: 'n' },
  ]);
  return row?.n ?? 0;
}

/** Bugungi oraliq va o'tgan haftalarning shu oralig'i */
export async function branchSignals(m: Pick<TenantModels, 'Order'>, branchId: Types.ObjectId, now: Date): Promise<Signal[]> {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const weeks = Array.from({ length: ALERT_RULES.baselineWeeks }, (_, i) => (i + 1) * WEEK);
  const [cur, ...past] = await Promise.all([
    windowStats(m, branchId, start, now),
    ...weeks.map((w) => windowStats(m, branchId, new Date(start.getTime() - w), new Date(now.getTime() - w))),
  ]);
  return evaluateSignals(cur, baselineOf(past), now);
}

const dayKey = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

/** Cron: restoranlarga og'ish signallari */
export async function sendRestaurantAlerts(now = new Date()): Promise<{ orgs: number; created: number; telegram: number }> {
  const { Organization } = await getMasterModels();
  const orgs = await Organization.find({ status: 'active' })
    .select('name dbName status expiresAt telegramChatId plan features businessType').lean();
  const uz = getDictionary('uz');
  let checked = 0, created = 0, telegram = 0;

  for (const org of orgs) {
    if (!isOrganizationActive(org) || !resolveOrgFeatures(org).tables) continue;
    try {
      const m = await getTenantModels(org.dbName);
      const settings = await getShopSettings(m.ShopSettings);
      if (!settings.notify.restaurantAlerts) continue;
      checked++;
      const branches = await m.Branch.find({ active: { $ne: false } }).select('name').lean();
      const multi = branches.length > 1;
      const nOrg = { id: String(org._id), dbName: org.dbName };
      for (const b of branches) {
        const branch = multi ? b.name : undefined;
        const base = { branchId: String(b._id), audience: { admins: true, anyPermission: ['reports.view' as const] } };
        const inputs: (NotifyInput & { telegram: boolean })[] = (await branchSignals(m, b._id as Types.ObjectId, now)).map((s) => ({
          ...base, kind: s.kind, params: { ...s.params, branch }, url: '/app/restaurant/reports',
          dedupeKey: `${s.kind}:${String(b._id)}:${dayKey(now)}`, telegram: true,
        }));
        const late = await lateItems(m, b._id as Types.ObjectId, now, settings.restaurant.kdsAlertMinutes);
        if (late >= ALERT_RULES.kitchenMinLate) {
          inputs.push({
            ...base, kind: 'kitchenSlow', params: { n: late, minutes: settings.restaurant.kdsAlertMinutes, branch }, url: '/app/kitchen',
            dedupeKey: `kitchenSlow:${String(b._id)}`, telegram: false,
          });
        }
        for (const { telegram: tg, ...input } of inputs) {
          const res = await createNotification(nOrg, input, { now });
          if (!res.created) continue;
          created++;
          if (tg && org.telegramChatId) {
            const { title, body } = notifyText(uz, input.kind, input.params);
            if (await sendTelegramTo(String(org.telegramChatId), `⚠️ <b>${tgEscape(title)}</b>\n${tgEscape(body)}\n<i>${tgEscape(org.name)}</i>`)) telegram++;
          }
        }
      }
    } catch (e) {
      logError('sendRestaurantAlerts', e, { dbName: org.dbName });
    }
  }
  return { orgs: checked, created, telegram };
}
