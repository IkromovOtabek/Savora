/**
 * «Aksiya samaradorligi» hisoboti (server, sof so'rov — testlanadi).
 *
 * Davr [from, to) bo'yicha har aksiya:
 *   revenue  — aksiya qo'llangan qatorlar puli (Σ totalAmount; bekor qilinganlar kirmaydi, qisman qaytarish
 *              totalAmount ni allaqachon kamaytirgan);
 *   discount — aksiya bergan chegirma (Σ promos[].amount shu aksiya uchun);
 *   checks   — aksiya qatnashgan cheklar soni (checkoutId bo'yicha; checkoutId'siz qator — alohida chek);
 *   avgCheck — o'sha cheklarning TO'LIQ summasi (chekdagi barcha bekor qilinmagan qatorlar) / cheklar soni.
 * Jami qator — takrorsiz: bir qatorda ikki aksiya (qator + chek aksiyasi) bo'lsa, tushum bir marta hisoblanadi.
 * Taqqoslash — oldingi teng uzunlikdagi davr [from − (to − from), from).
 */
import { Types, type Model, type PipelineStage } from 'mongoose';
import type { ISale } from '../models/tenant/Sale';
import type { IPromo } from '../models/tenant/Promo';
import type { PromoType } from './engine';

export interface PromoReportModels {
  Sale: Model<ISale>;
  Promo: Model<IPromo>;
}

export interface PromoReportOpts {
  from: Date;
  to: Date;
  /** Filial (filial login — majburan o'z filiali) */
  branchId?: string | null;
  /** Oldingi davr bilan taqqoslash (sukut: ha) */
  compare?: boolean;
}

export interface PromoMetrics {
  revenue: number;
  discount: number;
  checks: number;
  avgCheck: number;
  /** Cheklar to'liq summasi (o'rtacha chek shundan) */
  checkRevenue: number;
}

export interface PromoChange {
  revenue: number | null;
  discount: number | null;
  checks: number | null;
  avgCheck: number | null;
}

export interface PromoReportRow {
  promoId: string;
  name: string;
  type?: PromoType;
  active?: boolean;
  code?: string;
  cur: PromoMetrics;
  prev: PromoMetrics | null;
  change: PromoChange | null;
}

export interface PromoReport {
  from: Date;
  to: Date;
  prevFrom: Date | null;
  prevTo: Date | null;
  rows: PromoReportRow[];
  total: { cur: PromoMetrics; prev: PromoMetrics | null; change: PromoChange | null };
}

const EMPTY: PromoMetrics = { revenue: 0, discount: 0, checks: 0, avgCheck: 0, checkRevenue: 0 };

/** O'zgarish foizi (bitta kasr); oldingi 0 bo'lsa — null (taqqoslab bo'lmaydi) */
export function pctChange(cur: number, prev: number): number | null {
  if (!prev) return null;
  return Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10;
}

function changeOf(cur: PromoMetrics, prev: PromoMetrics): PromoChange {
  return {
    revenue: pctChange(cur.revenue, prev.revenue),
    discount: pctChange(cur.discount, prev.discount),
    checks: pctChange(cur.checks, prev.checks),
    avgCheck: pctChange(cur.avgCheck, prev.avgCheck),
  };
}

type Agg = { revenue: number; discount: number; checks: number; checkRevenue: number };
const finish = (a: Agg | undefined): PromoMetrics => (a
  ? { revenue: a.revenue, discount: a.discount, checks: a.checks, checkRevenue: a.checkRevenue, avgCheck: a.checks ? Math.round(a.checkRevenue / a.checks) : 0 }
  : { ...EMPTY });

/** Chek kaliti: checkoutId, bo'lmasa qatorning o'zi */
const CK_EXPR = { $ifNull: ['$checkoutId', { $concat: ['line:', { $toString: '$_id' }] }] };

/** Chekning to'liq summasi: checkoutId bor — shu chekdagi barcha bekor qilinmagan qatorlar; yo'q — qatorning o'zi */
function checkTotalStages(collection: string): PipelineStage[] {
  return [
    {
      $lookup: {
        from: collection,
        let: { cid: '$cid' },
        pipeline: [
          { $match: { $expr: { $and: [{ $ne: ['$$cid', null] }, { $eq: ['$checkoutId', '$$cid'] }, { $ne: ['$status', 'cancelled'] }] } } },
          { $group: { _id: null, t: { $sum: '$totalAmount' } } },
        ],
        as: 'whole',
      },
    },
    { $addFields: { checkTotal: { $cond: [{ $ne: ['$cid', null] }, { $ifNull: [{ $first: '$whole.t' }, 0] }, '$revenue'] } } },
  ];
}

async function periodMetrics(
  m: PromoReportModels,
  from: Date,
  to: Date,
  branchId: Types.ObjectId | null,
): Promise<{ byPromo: Map<string, Agg & { name: string }>; total: Agg | undefined }> {
  const match: Record<string, unknown> = {
    createdAt: { $gte: from, $lt: to },
    status: { $ne: 'cancelled' },
    'promos.0': { $exists: true },
  };
  if (branchId) match.branchId = branchId;
  const coll = m.Sale.collection.name;
  const base: PipelineStage[] = [
    { $match: match },
    { $project: { totalAmount: 1, promos: 1, ck: CK_EXPR, cid: { $ifNull: ['$checkoutId', null] } } },
  ];

  const [perPromo, total] = await Promise.all([
    m.Sale.aggregate<{ _id: Types.ObjectId; name: string } & Agg>([
      ...base,
      { $unwind: '$promos' },
      // Bir qatorda bir aksiya takrorlansa ham qator bir marta
      { $group: { _id: { line: '$_id', promo: '$promos.promoId' }, ck: { $first: '$ck' }, cid: { $first: '$cid' }, total: { $first: '$totalAmount' }, disc: { $sum: '$promos.amount' }, name: { $last: '$promos.name' } } },
      { $group: { _id: { promo: '$_id.promo', ck: '$ck' }, cid: { $first: '$cid' }, revenue: { $sum: '$total' }, discount: { $sum: '$disc' }, name: { $last: '$name' } } },
      ...checkTotalStages(coll),
      { $group: { _id: '$_id.promo', revenue: { $sum: '$revenue' }, discount: { $sum: '$discount' }, checks: { $sum: 1 }, checkRevenue: { $sum: '$checkTotal' }, name: { $last: '$name' } } },
    ]),
    m.Sale.aggregate<{ _id: null } & Agg>([
      ...base,
      { $addFields: { disc: { $sum: '$promos.amount' } } },
      { $group: { _id: '$ck', cid: { $first: '$cid' }, revenue: { $sum: '$totalAmount' }, discount: { $sum: '$disc' } } },
      ...checkTotalStages(coll),
      { $group: { _id: null, revenue: { $sum: '$revenue' }, discount: { $sum: '$discount' }, checks: { $sum: 1 }, checkRevenue: { $sum: '$checkTotal' } } },
    ]),
  ]);
  return {
    byPromo: new Map(perPromo.map((r) => [String(r._id), { revenue: r.revenue, discount: r.discount, checks: r.checks, checkRevenue: r.checkRevenue, name: r.name }])),
    total: total[0],
  };
}

export async function promoEffectivenessReport(m: PromoReportModels, opts: PromoReportOpts): Promise<PromoReport> {
  const { from, to } = opts;
  const compare = opts.compare !== false;
  const branchId = opts.branchId && Types.ObjectId.isValid(opts.branchId) ? new Types.ObjectId(opts.branchId) : null;
  const len = to.getTime() - from.getTime();
  const prevFrom = compare ? new Date(from.getTime() - len) : null;
  const prevTo = compare ? from : null;

  const [cur, prev] = await Promise.all([
    periodMetrics(m, from, to, branchId),
    compare && prevFrom && prevTo ? periodMetrics(m, prevFrom, prevTo, branchId) : Promise.resolve(null),
  ]);

  const ids = new Set([...cur.byPromo.keys(), ...(prev ? prev.byPromo.keys() : [])]);
  const docs = ids.size
    ? await m.Promo.find({ _id: { $in: [...ids].map((x) => new Types.ObjectId(x)) } }).select('name type active code').lean<{ _id: Types.ObjectId; name: string; type: PromoType; active: boolean; code?: string }[]>()
    : [];
  const byId = new Map(docs.map((d) => [String(d._id), d]));

  const rows: PromoReportRow[] = [...ids].map((id) => {
    const c = cur.byPromo.get(id);
    const p = prev?.byPromo.get(id);
    const doc = byId.get(id);
    const curM = finish(c);
    const prevM = prev ? finish(p) : null;
    return {
      promoId: id,
      name: doc?.name ?? c?.name ?? p?.name ?? '—',
      type: doc?.type,
      active: doc?.active,
      code: doc?.code,
      cur: curM,
      prev: prevM,
      change: prevM ? changeOf(curM, prevM) : null,
    };
  });
  rows.sort((a, b) => b.cur.revenue - a.cur.revenue || b.cur.discount - a.cur.discount || (b.prev?.revenue ?? 0) - (a.prev?.revenue ?? 0) || a.name.localeCompare(b.name));

  const totalCur = finish(cur.total);
  const totalPrev = prev ? finish(prev.total) : null;
  return {
    from, to, prevFrom, prevTo, rows,
    total: { cur: totalCur, prev: totalPrev, change: totalPrev ? changeOf(totalCur, totalPrev) : null },
  };
}
