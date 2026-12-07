import { NextResponse } from 'next/server';
import { kitchenToday } from '@/lib/restaurant/kitchenStats';
import { toResponse } from '@/lib/restaurant/session';
import { apiCtx, noStore } from '../../_shared';

/** Oshxona ekrani: bugungi tayyorlanish vaqti va eng sekin taomlar (?branchId= &stationId=) — daqiqada bir marta */
export async function GET(req: Request) {
  const a = await apiCtx(req);
  if (a instanceof NextResponse) return a;
  return noStore(toResponse(await kitchenToday(a.ctx, a.q)));
}
