import { NextResponse } from 'next/server';
import { inventoryCtxFromMobile, toResponse } from '@/lib/inventoryCount/session';
import { listCounts } from '@/lib/inventoryCount/ops';

/**
 * Inventarizatsiya sanoqlari (mobil). GET ?open=1 — ochiq (qoralama/sanalmoqda) sanoqlar; ?status= &page=.
 * Filial xodimi — faqat o'z filiali. Yaratish va omborga qo'llash — web (farq aktini ko'rib chiqish uchun).
 */
export async function GET(req: Request) {
  const ctx = await inventoryCtxFromMobile(req);
  if (ctx instanceof NextResponse) return ctx;
  const sp = new URL(req.url).searchParams;
  const page = Math.max(1, parseInt(sp.get('page') || '1', 10) || 1);
  return toResponse(await listCounts(ctx, { open: sp.get('open') === '1', status: sp.get('status') || undefined, page, limit: 30 }));
}
