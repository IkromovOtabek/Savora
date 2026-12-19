import { NextResponse } from 'next/server';
import { inventoryCtxFromMobile, toResponse } from '@/lib/inventoryCount/session';
import { getCount, type LineFilter } from '@/lib/inventoryCount/ops';

const FILTERS: readonly LineFilter[] = ['all', 'counted', 'uncounted', 'diff', 'shortage', 'surplus'];

/**
 * Sanoq va qatorlari (mobil): ?q= (nom/kod) &filter=all|counted|uncounted|diff &offset= &limit= (≤200).
 * Javob: sanoq + `lines` (sahifa), `total` (filtrdagi jami), `akt` (barcha qatorlar bo'yicha).
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await inventoryCtxFromMobile(req);
  if (ctx instanceof NextResponse) return ctx;
  const { id } = await params;
  const sp = new URL(req.url).searchParams;
  const f = sp.get('filter') as LineFilter | null;
  const num = (k: string, def: number, max: number) => Math.min(max, Math.max(0, parseInt(sp.get(k) || String(def), 10) || 0));
  return toResponse(await getCount(ctx, id, {
    q: sp.get('q') || undefined,
    filter: f && FILTERS.includes(f) ? f : 'all',
    offset: num('offset', 0, 1_000_000),
    limit: Math.max(1, num('limit', 50, 200)),
  }));
}
