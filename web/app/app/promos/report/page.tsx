import Link from 'next/link';
import BackLink from '@/components/ui/BackLink';
import PeriodSeg from '@/components/tenant/PeriodSeg';
import { getTenantSession } from '@/lib/tenantSession';
import { isBranchScoped, MATCH_NOTHING, branchAggMatch } from '@/lib/branchScope';
import { parsePeriod, tashkentDayKey, tashkentPeriodRange } from '@/lib/period';
import { promoEffectivenessReport, type PromoMetrics, type PromoChange } from '@/lib/promos/report';
import { fmtMoney } from '@/lib/format';
import { tr } from '@/lib/i18n/fmt';
import { getDict } from '@/lib/i18n/server';
import '@/components/tenant/styles/reports.css';

export async function generateMetadata() {
  return { title: (await getDict()).promos.reportMeta };
}

const DAY_MS = 86_400_000;
const dmy = (d: Date) => tashkentDayKey(d).split('-').reverse().join('.');

function Delta({ v, prev, money, neutral }: { v: number | null | undefined; prev?: number; money?: boolean; neutral?: boolean }) {
  if (v === undefined) return null;
  const cls = v == null || v === 0 || neutral ? 'flat' : v > 0 ? 'up' : 'down';
  const pct = v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('ru-RU')}%`;
  return (
    <small className={`pr-delta pr-delta--${cls}`} title={prev != null ? (money ? fmtMoney(prev) : String(prev)) : undefined}>{pct}</small>
  );
}

function Cells({ m, prev, ch }: { m: PromoMetrics; prev: PromoMetrics | null; ch: PromoChange | null }) {
  return (
    <>
      <td className="num">{fmtMoney(m.revenue)}{ch && <Delta v={ch.revenue} prev={prev?.revenue} money />}</td>
      <td className="num">{fmtMoney(m.discount)}{ch && <Delta v={ch.discount} prev={prev?.discount} money neutral />}</td>
      <td className="num">{m.checks}{ch && <Delta v={ch.checks} prev={prev?.checks} />}</td>
      <td className="num">{fmtMoney(m.avgCheck)}{ch && <Delta v={ch.avgCheck} prev={prev?.avgCheck} money />}</td>
    </>
  );
}

/** «Aksiya samaradorligi»: davr bo'yicha har aksiya tushumi, chegirmasi, cheklari va o'rtacha chek — oldingi teng davr bilan */
export default async function PromoReportPage({ searchParams }: { searchParams: Promise<{ p?: string; b?: string }> }) {
  const sp = await searchParams;
  const s = await getTenantSession();
  const d = await getDict();
  const k = d.promos;
  const r = k.report;
  const period = parsePeriod(sp?.p, 'month');
  const { start, end } = tashkentPeriodRange(period);
  const compare = period !== 'all';

  // Filial login — faqat o'z filiali (fail-closed); egasi — filial tanlashi mumkin
  const scoped = isBranchScoped(s.user);
  const blocked = branchAggMatch(s.user) === MATCH_NOTHING;
  const branches = scoped ? [] : await s.Branch.find({ active: true }).select('name isMain').sort({ isMain: -1, name: 1 }).lean<{ _id: unknown; name: string }[]>();
  const pickedBranch = scoped ? s.user.branchId! : branches.some((b) => String(b._id) === sp?.b) ? String(sp?.b) : null;

  const report = blocked ? null : await promoEffectivenessReport(s, { from: start, to: end, branchId: pickedBranch, compare });
  const base = `/app/promos/report${pickedBranch && !scoped ? `?b=${pickedBranch}` : ''}`;

  return (
    <>
      <BackLink href="/app/promos" className="btn btn-plain btn-sm">{r.back}</BackLink>
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{r.title}</h1>
          <p className="t-page-sub">{r.sub}</p>
        </div>
        <PeriodSeg basePath={base} current={period} defaultKey="month" />
      </div>
      {!scoped && branches.length > 1 && (
        <nav className="t-period-seg pr-rp-filters" aria-label={r.branch}>
          <Link href={`/app/promos/report${period !== 'month' ? `?p=${period}` : ''}`} aria-current={!pickedBranch ? 'page' : undefined}>{r.allBranches}</Link>
          {branches.map((b) => (
            <Link key={String(b._id)} href={`/app/promos/report?b=${String(b._id)}${period !== 'month' ? `&p=${period}` : ''}`} aria-current={pickedBranch === String(b._id) ? 'page' : undefined}>{b.name}</Link>
          ))}
        </nav>
      )}
      <p className="pr-rp-note">
        {report?.prevFrom && report.prevTo
          ? tr(r.prevPeriod, { from: dmy(report.prevFrom), to: dmy(new Date(report.prevTo.getTime() - DAY_MS)) })
          : r.noCompare}
      </p>
      {!report || report.rows.length === 0 ? (
        <div className="rp-empty">{r.empty}</div>
      ) : (
        <div className="table-wrap rp-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{r.colPromo}</th>
                <th className="num">{r.colRevenue}</th>
                <th className="num">{r.colDiscount}</th>
                <th className="num">{r.colChecks}</th>
                <th className="num">{r.colAvg}</th>
              </tr>
            </thead>
            <tbody>
              {report.rows.map((x) => (
                <tr key={x.promoId}>
                  <td className="cell-main">
                    <Link href={`/app/promos/${x.promoId}`} className="pr-link"><b>{x.name}</b></Link>
                    <small className="pr-sub">
                      {[x.type ? k.types[x.type] : '', x.code ?? '', x.active === false ? r.archivedBadge : ''].filter(Boolean).join(' · ')}
                    </small>
                  </td>
                  <Cells m={x.cur} prev={x.prev} ch={x.change} />
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th title={r.totalHint}>{r.total}</th>
                <Cells m={report.total.cur} prev={report.total.prev} ch={report.total.change} />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </>
  );
}
