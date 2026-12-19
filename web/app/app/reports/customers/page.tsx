import Link from 'next/link';
import { notFound } from 'next/navigation';
import { loadUserPermissions } from '@/lib/permissionGuard';
import { fmtDateTime, fmtMoney } from '@/lib/format';
import BackLink from '@/components/ui/BackLink';
import ReportFilters, { reportHref } from '@/components/tenant/ReportFilters';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import { reportContext, type ReportSearch } from '@/lib/reports/context';
import { loadCustomers } from '@/lib/reports/queries';
import type { CustomerGroup } from '@/lib/reports/customers';
import '@/components/tenant/styles/reports.css';

export async function generateMetadata() {
  return { title: (await getDict()).analytics.customers.meta };
}

const TOP = 100;

export default async function CustomersReport({ searchParams }: { searchParams: Promise<ReportSearch> }) {
  const sp = await searchParams;
  const { user, features, Sale, Customer, period, start, end, branches, branchSel, match } = await reportContext(sp);
  const perms = await loadUserPermissions(user);
  // Mijoz ismi va telefoni — «Mijozlarni ko'rish» huquqi bilan
  if (!features.sales || !perms.has('customers.view')) notFound();
  const d = await getDict();
  const a = d.analytics;
  const t = a.customers;
  const r = d.shell.reports;
  const rep = await loadCustomers(Sale, Customer, match, start, end, TOP);
  const canExport = features.export && perms.has('export.data');
  const stat = (label: string, g: CustomerGroup) => (
    <div className="rp-stat">
      <small>{label}</small>
      <b className="t-num">{g.customers}</b>
      <span>{tr(t.statSub, { c: g.checks, s: fmtMoney(g.spent), a: fmtMoney(g.avgCheck) })}</span>
    </div>
  );

  return (
    <>
      <BackLink href="/app/reports" className="btn btn-plain btn-sm">{r.back}</BackLink>
      <div className="t-page-head">
        <div><h1 className="t-page-title">{t.title}</h1></div>
      </div>
      <ReportFilters
        path="/app/reports/customers"
        period={period}
        params={{ b: branchSel || undefined }}
        branches={branches}
        branchSel={branchSel}
        labels={{ period: a.filterPeriod, branch: a.filterBranch, all: a.branchAll, exportCsv: a.exportCsv, exportAria: a.exportAria }}
        exportHref={canExport && rep.rows.length ? reportHref('/api/export/reports', { r: 'customers', p: period, b: branchSel }) : null}
      />
      {rep.rows.length === 0 ? (
        <div className="rp-empty">{t.empty}</div>
      ) : (
        <>
          <div className="rp-stats">
            {stat(t.statAll, rep.all)}
            {stat(t.statNew, rep.fresh)}
            {stat(t.statReturning, rep.returning)}
          </div>
          <h2 className="rp-note">{t.top}</h2>
          <div className="table-wrap rp-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t.colCustomer}</th>
                  <th>{t.colPhone}</th>
                  <th>{t.colType}</th>
                  <th className="num">{t.colChecks}</th>
                  <th className="num">{t.colSpent}</th>
                  <th className="num">{t.colAvg}</th>
                  <th className="num">{t.colLast}</th>
                </tr>
              </thead>
              <tbody>
                {rep.rows.slice(0, TOP).map((x) => {
                  const n = rep.names.get(x.customerId);
                  return (
                    <tr key={x.customerId}>
                      <td className="cell-main"><Link href={`/app/customers/${x.customerId}`}>{n?.name ?? '—'}</Link></td>
                      <td>{n?.phone ?? ''}</td>
                      <td><span className={`rp-cls rp-cls--${x.isNew ? 'A' : 'B'}`}>{x.isNew ? t.typeNew : t.typeReturning}</span></td>
                      <td className="num">{x.checks}</td>
                      <td className="num">{fmtMoney(x.spent)}</td>
                      <td className="num">{fmtMoney(x.avgCheck)}</td>
                      <td className="num">{fmtDateTime(x.last)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={3}>{r.total}</th>
                  <th className="num">{rep.all.checks}</th>
                  <th className="num">{fmtMoney(rep.all.spent)}</th>
                  <th className="num">{fmtMoney(rep.all.avgCheck)}</th>
                  <th />
                </tr>
              </tfoot>
            </table>
          </div>
          {rep.rows.length > TOP && <p className="rp-note">{tr(a.shownFirst, { n: TOP })}</p>}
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
