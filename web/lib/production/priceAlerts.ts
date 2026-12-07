/**
 * Kirim (GoodsReceipt) tasdiqlanganda — xarid narxi oshgan mahsulotlar haqida egasiga xabar (lib/notify.ts, `priceUp`).
 * Taqqoslash asosiy birlik narxida (summa / asosiy miqdor): shu filialdagi oxirgi PRICE_HISTORY ta tasdiqlangan kirimdagi
 * o'rtacha narxdan ≥ PRICE_UP_PCT foiz qimmat bo'lsa. Bitta kirim — bitta xabar (eng ko'p oshgan mahsulot + «yana N ta»).
 * Tasdiqlashni to'xtatmaydi: fonda (notifyInBackground), xato faqat logga.
 */
import type { Types } from 'mongoose';
import type { GoodsReceiptDoc, IReceiptLine } from '../models/tenant/GoodsReceipt';
import { notify, type NotifyOrg } from '../notify';
import type { ProductionCtx } from './context';

/** Necha oldingi kirim bilan solishtiriladi (har mahsulot uchun) */
export const PRICE_HISTORY = 3;
/** Shuncha foiz va undan ko'p oshsa — xabar */
export const PRICE_UP_PCT = 10;
/** Tarixdan ko'rib chiqiladigan kirimlar (himoya) */
const SCAN_LIMIT = 200;

export interface PriceUp { code: string; name: string; unit?: string; prev: number; price: number; pct: number }

/** Asosiy birlik narxi; miqdor yoki summa yo'q — null */
export function unitPrice(l: Pick<IReceiptLine, 'amount' | 'baseQty'>): number | null {
  if (!(l.baseQty > 0) || typeof l.amount !== 'number' || !(l.amount > 0)) return null;
  return l.amount / l.baseQty;
}

/**
 * Qimmatlaganlar (eng ko'p oshgani birinchi). `history` — oldingi kirimlar, YANGISI BIRINCHI;
 * har mahsulot uchun undagi oxirgi PRICE_HISTORY ta narxning o'rtachasi bilan solishtiriladi.
 */
export function priceIncreases(lines: readonly IReceiptLine[], history: readonly Pick<GoodsReceiptDoc, 'lines'>[]): PriceUp[] {
  const out: PriceUp[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    if (seen.has(l.code)) continue;
    seen.add(l.code);
    const price = unitPrice(l);
    if (price === null) continue;
    const past: number[] = [];
    for (const r of history) {
      for (const h of r.lines ?? []) {
        if (h.code !== l.code) continue;
        const p = unitPrice(h);
        if (p !== null) { past.push(p); break; }
      }
      if (past.length >= PRICE_HISTORY) break;
    }
    if (!past.length) continue;
    const prev = past.reduce((s, x) => s + x, 0) / past.length;
    const pct = Math.round(((price - prev) / prev) * 100);
    if (pct >= PRICE_UP_PCT) out.push({ code: l.code, name: l.name, unit: l.baseUnit, prev: Math.round(prev), price: Math.round(price), pct });
  }
  return out.sort((a, b) => b.pct - a.pct);
}

/** Tasdiqlangan kirim bo'yicha tekshiruv va xabar (fonda chaqiriladi) */
export async function checkReceiptPrices(
  ctx: Pick<ProductionCtx, 'm' | 'orgId' | 'user'>,
  r: { _id: Types.ObjectId; docNo: string; branchId: Types.ObjectId; lines: readonly IReceiptLine[] },
): Promise<void> {
  if (!ctx.user.dbName) return;
  const codes = [...new Set(r.lines.map((l) => l.code))];
  if (!codes.length) return;
  const history = await ctx.m.GoodsReceipt.find({ _id: { $ne: r._id }, branchId: r.branchId, status: 'posted', 'lines.code': { $in: codes } })
    .select('lines.code lines.amount lines.baseQty')
    .sort({ createdAt: -1 })
    .limit(SCAN_LIMIT)
    .lean<Pick<GoodsReceiptDoc, 'lines'>[]>();
  const ups = priceIncreases(r.lines, history);
  if (!ups.length) return;
  const top = ups[0];
  const org: NotifyOrg = { id: ctx.orgId, dbName: ctx.user.dbName };
  await notify(org, {
    kind: 'priceUp',
    branchId: String(r.branchId),
    params: { product: top.name, pct: top.pct, prev: top.prev, price: top.price, unit: top.unit, more: ups.length - 1, doc: r.docNo },
    url: `/app/receipts/${String(r._id)}`,
    audience: { admins: true },
    dedupeKey: `priceUp:${String(r._id)}`,
  });
}
