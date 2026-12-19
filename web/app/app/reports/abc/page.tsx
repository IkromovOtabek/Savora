import Link from 'next/link';
import { notFound } from 'next/navigation';
import { loadUserPermissions } from '@/lib/permissionGuard';
import { fmtMoney } from '@/lib/format';
import { fmtQty } from '@/lib/qty';
import BackLink from '@/components/ui/BackLink';
import ReportFilters, { reportHref } from '@/components/tenant/ReportFilters';
import { getDict } from '@/lib/i18n/server';
import { qtyByUnits, qtyWithUnit, tr } from '@/lib/i18n/fmt';
import { reportContext, type ReportSearch } from '@/lib/reports/context';
import { ABC_METRICS, loadAbc, type AbcMetric } from '@/lib/reports/queries';
import { XYZ_MIN_WEEKS } from '@/lib/reports/abc';
import '@/components/tenant/styles/reports.css';

export async function generateMetadata() {
  return { title: (await getDict()).analytics.abc.meta };
}

const SHOW = 500;

export default async function AbcReport({ searchParams }: { searchParams: Promise<ReportSearch> }) {
  const sp = await searchParams;
  const ctx = await reportContext(sp);
  const { user, features, Sale, period, start, end, branches, branchSel, match } = ctx;
  if (!features.sales) notFound();
  const d = await getDict();
  const a = d.analytics;
  const t = a.abc;
  const r = d.shell.reports;
  const perms = await loadUserPermissions(user);
  const canViewCost = perms.has('product.viewCost');
  const reqMetric = (ABC_METRICS as readonly string[]).includes(sp?.m ?? '') ? (sp!.m as AbcMetric) : 'revenue';
  // Foyda — tannarx huquqisiz ko'rsatilmaydi (tushumga qaytadi)
  const metric: AbcMetric = reqMetric === 'profit' && !canViewCost ? 'revenue' : reqMetric;
  const rep = await loadAbc(Sale, match, start, end, metric);
  const units = d.stock.fields.units;
  const path = '/app/reports/abc';
  const params = { m: metric === 'revenue' ? undefined : metric, b: branchSel || undefined };
  const canExport = features.export && perms.has('export.data');
  const valueText = (x: (typeof rep.rows)[number]) =>
    metric === 'qty' ? qtyWithUnit(x.qty, x.unit, units) : fmtMoney(metric === 'profit' ? x.profit : x.revenue);

  return (
    <>
      <BackLink href="/app/reports" className="btn btn-plain btn-sm">{r.back}</BackLink>
      <div className="t-page-head">
        <div><h1 className="t-page-title">{t.title}</h1></div>
      </div>
      <ReportFilters
        path={path}
        period={period}
        params={params}
        branches={branches}
        branchSel={branchSel}
        labels={{ period: a.filterPeriod, branch: a.filterBranch, all: a.branchAll, exportCsv: a.exportCsv, exportAria: a.exportAria }}
        exportHref={canExport && rep.rows.length ? reportHref('/api/export/reports', { r: 'abc', p: period, b: branchSel, m: metric }) : null}
      >
        <div className="t-filter-row">
          <span className="t-filter-l">{t.metric}</span>
          <nav className="t-period-seg" aria-label={t.metric}>
            {ABC_METRICS.filter((m) => m !== 'profit' || canViewCost).map((m) => (
              <Link key={m} href={reportHref(path, { ...params, m: m === 'revenue' ? undefined : m, p: period === 'month' ? undefined : period })} scroll={false} aria-current={metric === m ? 'page' : undefined}>
                {t.metrics[m]}
              </Link>
            ))}
          </nav>
        </div>
      </ReportFilters>

      {rep.rows.length === 0 ? (
        <div className="rp-empty">{r.empty}</div>
      ) : (
        <>
          <div className="rp-stats">
            {(['A', 'B', 'C'] as const).map((c) => (
              <div key={c} className="rp-stat">
                <small>{c === 'A' ? t.classA : c === 'B' ? t.classB : t.classC}</small>
                <b className="t-num">{tr(t.classCount, { n: rep.counts[c] })}</b>
              </div>
            ))}
          </div>
          {metric === 'qty' && <p className="rp-note">{t.qtyNote}</p>}
          <p className="rp-note">
            {rep.weeks >= XYZ_MIN_WEEKS ? `${tr(t.xyzWeeks, { n: rep.weeks })}: ${t.xyzX} · ${t.xyzY} · ${t.xyzZ}` : tr(t.xyzOff, { n: rep.weeks, min: XYZ_MIN_WEEKS })}
          </p>
          <div className="table-wrap rp-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{r.colProduct}</th>
                  <th className="num">{t.metrics[metric]}</th>
                  <th className="num">{r.colShare}</th>
                  <th className="num">{t.colCum}</th>
                  <th className="num">{t.colClass}</th>
                  <th className="num">{t.colCv}</th>
                  <th className="num">{t.colXyz}</th>
                  {metric !== 'qty' && <th className="num">{r.colQty}</th>}
                  {metric !== 'revenue' && <th className="num">{r.colRevenue}</th>}
                </tr>
              </thead>
              <tbody>
                {rep.rows.slice(0, SHOW).map((x) => (
                  <tr key={`${x.name}|${x.unit}`}>
                    <td className="cell-main">{x.name}</td>
                    <td className={`num${metric === 'profit' && x.profit < 0 ? ' text-warn' : ''}`}>{valueText(x)}</td>
                    <td className="num">{fmtQty(x.share)}%</td>
                    <td className="num">{fmtQty(x.cumShare)}%</td>
                    <td className="num"><span className={`rp-cls rp-cls--${x.cls}`}>{x.cls}</span></td>
                    <td className="num">{x.xyz ? `${fmtQty(x.xyz.cv)}%` : '—'}</td>
                    <td className="num">{x.xyz ? <span className={`rp-cls rp-cls--${x.xyz.cls}`}>{x.xyz.cls}</span> : '—'}</td>
                    {metric !== 'qty' && <td className="num">{qtyWithUnit(x.qty, x.unit, units)}</td>}
                    {metric !== 'revenue' && <td className="num">{fmtMoney(x.revenue)}</td>}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th>{r.total}</th>
                  <th className="num">
                    {metric === 'qty' ? qtyByUnits(rep.totals.qty, units) : fmtMoney(metric === 'profit' ? rep.totals.revenue - rep.totals.cost : rep.totals.revenue)}
                  </th>
                  {/* Foydada ulush musbat jami bo'yicha — manfiy qatorlar bo'lsa jami 100% emas */}
                  <th className="num">{metric === 'profit' ? '' : '100%'}</th>
                  <th colSpan={4} />
                  {metric !== 'qty' && <th className="num">{qtyByUnits(rep.totals.qty, units)}</th>}
                  {metric !== 'revenue' && <th className="num">{fmtMoney(rep.totals.revenue)}</th>}
                </tr>
              </tfoot>
            </table>
          </div>
          {rep.rows.length > SHOW && <p className="rp-note">{tr(a.shownFirst, { n: SHOW })}</p>}
        </>
      )}
      <details className="rp-method">
        <summary>{a.method}</summary>
        <p>{t.methodText}</p>
        <p>{a.netNote}</p>
      </details>
    </>
  );
}
