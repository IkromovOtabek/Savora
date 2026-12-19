import { notFound } from 'next/navigation';
import { loadUserPermissions } from '@/lib/permissionGuard';
import { fmtMoney } from '@/lib/format';
import { fmtQty } from '@/lib/qty';
import BackLink from '@/components/ui/BackLink';
import ReportFilters, { reportHref } from '@/components/tenant/ReportFilters';
import { getDict } from '@/lib/i18n/server';
import { qtyByUnits } from '@/lib/i18n/fmt';
import { reportContext, type ReportSearch } from '@/lib/reports/context';
import { loadSuppliers } from '@/lib/reports/queries';
import '@/components/tenant/styles/reports.css';

export async function generateMetadata() {
  return { title: (await getDict()).analytics.suppliers.meta };
}

export default async function SuppliersSalesReport({ searchParams }: { searchParams: Promise<ReportSearch> }) {
  const sp = await searchParams;
  const { user, features, Sale, Product, Supplier, period, start, end, branches, branchSel, match } = await reportContext(sp);
  const perms = await loadUserPermissions(user);
  if (!features.sales || !perms.has('suppliers.view')) notFound();
  const d = await getDict();
  const a = d.analytics;
  const t = a.suppliers;
  const r = d.shell.reports;
  const canViewCost = perms.has('product.viewCost');
  const canExport = features.export && perms.has('export.data');
  const { rows, totals } = await loadSuppliers(Sale, Product, Supplier, match, start, end);
  const units = d.stock.fields.units;

  return (
    <>
      <BackLink href="/app/reports" className="btn btn-plain btn-sm">{r.back}</BackLink>
      <div className="t-page-head">
        <div><h1 className="t-page-title">{t.title}</h1></div>
      </div>
      <ReportFilters
        path="/app/reports/suppliers"
        period={period}
        params={{ b: branchSel || undefined }}
        branches={branches}
        branchSel={branchSel}
        labels={{ period: a.filterPeriod, branch: a.filterBranch, all: a.branchAll, exportCsv: a.exportCsv, exportAria: a.exportAria }}
        exportHref={canExport && rows.length ? reportHref('/api/export/reports', { r: 'suppliers', p: period, b: branchSel }) : null}
      />
      {rows.length === 0 ? (
        <div className="rp-empty">{r.empty}</div>
      ) : (
        <div className="table-wrap rp-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t.colSupplier}</th>
                <th className="num">{t.colProducts}</th>
                <th className="num">{t.colCount}</th>
                <th className="num">{r.colQty}</th>
                <th className="num">{r.colRevenue}</th>
                {canViewCost && <th className="num">{r.colProfit}</th>}
                <th className="num">{r.colShare}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.supplierId ?? '-'}>
                  <td className="cell-main">{x.supplierId ? x.name : <i>{t.none}</i>}</td>
                  <td className="num">{x.products}</td>
                  <td className="num">{x.count}</td>
                  <td className="num">{qtyByUnits(x.qty, units)}</td>
                  <td className="num">{fmtMoney(x.revenue)}</td>
                  {canViewCost && <td className={`num${x.profit < 0 ? ' text-warn' : ''}`}>{fmtMoney(x.profit)}</td>}
                  <td className="num"><span className="rp-share"><span style={{ width: `${Math.min(100, Math.max(0, x.share))}%` }} /></span>{fmtQty(x.share)}%</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>{r.total}</th>
                <th />
                <th className="num">{totals.count}</th>
                <th className="num">{qtyByUnits(totals.qty, units)}</th>
                <th className="num">{fmtMoney(totals.revenue)}</th>
                {canViewCost && <th className="num">{fmtMoney(totals.revenue - totals.cost)}</th>}
                <th className="num">100%</th>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <details className="rp-method">
        <summary>{a.method}</summary>
        <p>{t.methodText}</p>
        <p>{a.netNote}</p>
      </details>
    </>
  );
}
