import { getTenantSession } from '../tenantSession';
import { parsePeriod, periodRange, type PeriodKey } from '../period';
import { reportScope } from './queries';

export type ReportSearch = { p?: string; b?: string; m?: string };

/**
 * Tahliliy hisobot sahifasi konteksti: sessiya, davr (boshqa hisobotlar kabi `periodRange` — server vaqt zonasi,
 * prod'da Asia/Tashkent), filiallar ro'yxati (faqat egasiga) va filial doirasi ($match).
 */
export async function reportContext(sp: ReportSearch | undefined, defaultPeriod: PeriodKey = 'month') {
  const session = await getTenantSession();
  const { user, Branch } = session;
  const branches = user.role === 'admin'
    ? (await Branch.find({ active: true }).select('name').sort({ createdAt: 1 }).lean()).map((b) => ({ id: String(b._id), name: b.name }))
    : null;
  const period = parsePeriod(sp?.p, defaultPeriod);
  const { start, end } = periodRange(period);
  const scope = reportScope(user, sp?.b, branches?.map((b) => b.id) ?? []);
  return { ...session, period, start, end, branches, ...scope };
}
