import { NextResponse } from 'next/server';
import { authenticateMobile } from '@/lib/mobileAuth';
import { getTenantModels } from '@/lib/tenantDb';
import { kirimChiqimDenied } from '@/lib/mobileOrg';
import { monthRange } from '@/lib/monitoring';
import { loadPeriodProfit } from '@/lib/moneyState';

/**
 * Oylik foyda hisobi — web «Hisobot → Foyda hisobi» bilan bir formula:
 * sof foyda = (sotuv − tannarx) + boshqa kirimlar − xarajatlar (faqat foydaga kiruvchi toifalar).
 * Bank krediti: bank ulushi sotuvda foydaga kirmaydi — bankdan pul olingan kuni (BankReceipt.receivedAt) kiradi.
 * Nasiya: tannarx to'lanmaguncha foyda yo'q, undan oshgan to'lovlar to'lov kuni (lib/saleProfit.ts).
 * `?month=YYYY-MM` (standart — joriy oy). Faqat biznes egasi.
 */
export async function GET(req: Request) {
  const auth = await authenticateMobile(req);
  if (auth instanceof NextResponse) return auth;
  const user = auth;
  if (!user || !user.dbName) return NextResponse.json({ error: 'Avtorizatsiya kerak.' }, { status: 401 });
  const denied = await kirimChiqimDenied(user);
  if (denied) return denied;

  const now = new Date();
  const raw = new URL(req.url).searchParams.get('month') ?? '';
  const match = /^(\d{4})-(\d{2})$/.exec(raw);
  const y = match ? Number(match[1]) : now.getFullYear();
  const m = match && Number(match[2]) >= 1 && Number(match[2]) <= 12 ? Number(match[2]) : now.getMonth() + 1;
  const { start, end } = monthRange(y, m);
  // Formula va yuklash — lib/moneyState.loadPeriodProfit (web bosh sahifa «Pul holati» bilan bir xil)
  const report = await loadPeriodProfit(await getTenantModels(user.dbName), start, end);

  return NextResponse.json({
    month: `${y}-${String(m).padStart(2, '0')}`,
    ...report,
  });
}
