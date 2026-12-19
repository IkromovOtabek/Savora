import Link from 'next/link';
import { notFound } from 'next/navigation';
import { loadUserPermissions } from '@/lib/permissionGuard';
import { RECEIPT_READ_PERMS } from '@/lib/production/receipts';
import { fmtDateTime, fmtMoney } from '@/lib/format';
import { fmtQty } from '@/lib/qty';
import BackLink from '@/components/ui/BackLink';
import ReportFilters, { reportHref } from '@/components/tenant/ReportFilters';
import { getDict } from '@/lib/i18n/server';
import { qtyWithUnit, tr } from '@/lib/i18n/fmt';
import { reportContext, type ReportSearch } from '@/lib/reports/context';
import { loadReceiptSellThrough, RECEIPTS_LIMIT } from '@/lib/reports/queries';
import '@/components/tenant/styles/reports.css';

export async function generateMetadata() {
  return { title: (await getDict()).analytics.receipts.meta };
}

export default async function ReceiptsSellReport({ searchParams }: { searchParams: Promise<ReportSearch> }) {
  const sp = await searchParams;
  const { user, features, Sale, GoodsReceipt, period, start, end, branches, branchSel, match } = await reportContext(sp);
  const perms = await loadUserPermissions(user);
  // Kirim aktlari sahifasi bilan bir xil ko'rish qoidasi
  if (!features.purchasing || !RECEIPT_READ_PERMS.some((p) => perms.has(p))) notFound();
  const d = await getDict();
  const a = d.analytics;
  const t = a.receipts;
  const r = d.shell.reports;
  const canViewCost = perms.has('product.viewCost');
  const canExport = features.export && perms.has('export.data');
  const rows = await loadReceiptSellThrough(GoodsReceipt, Sale, match, start, end);
  const units = d.stock.fields.units;
  const branchName = new Map((branches ?? []).map((b) => [b.id, b.name]));

  return (
    <>
      <BackLink href="/app/reports" className="btn btn-plain btn-sm">{r.back}</BackLink>
      <div className="t-page-head">
        <div><h1 className="t-page-title">{t.title}</h1></div>
      </div>
      <ReportFilters
        path="/app/reports/receipts"
        period={period}
        params={{ b: branchSel || undefined }}
        branches={branches}
        branchSel={branchSel}
        labels={{ period: a.filterPeriod, branch: a.filterBranch, all: a.branchAll, exportCsv: a.exportCsv, exportAria: a.exportAria }}
        exportHref={canExport && rows.length ? reportHref('/api/export/reports', { r: 'receipts', p: period, b: branchSel }) : null}
      />
      {rows.length === 0 ? (
        <div className="rp-empty">{t.empty}</div>
      ) : (
        <div className="table-wrap rp-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t.colDoc}</th>
                <th>{t.colDate}</th>
                <th>{t.colSupplier}</th>
                {canViewCost && <th className="num">{t.colValue}</th>}
                {canViewCost && <th className="num">{t.colSoldValue}</th>}
                <th className="num">{t.colPct}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.id}>
                  <td className="cell-main">
                    <Link href={`/app/receipts/${x.id}`}>{x.docNo}</Link>
                    {branchName.size > 1 && <small> · {branchName.get(x.branchId) ?? ''}</small>}
                    <details>
                      <summary>{tr(t.linesN, { n: x.lines.length })}</summary>
                      <table className="rp-lines">
                        <thead>
                          <tr>
                            <th>{t.colProduct}</th>
                            <th className="num">{t.colReceived}</th>
                            <th className="num">{t.colSold}</th>
                            <th className="num">{t.colLeft}</th>
                            <th className="num">%</th>
                          </tr>
                        </thead>
                        <tbody>
                          {x.lines.map((l, i) => (
                            <tr key={i}>
                              <td>{l.name}</td>
                              <td className="num">{qtyWithUnit(l.received, l.unit, units)}</td>
                              <td className="num">{qtyWithUnit(l.sold, l.unit, units)}</td>
                              <td className="num">{qtyWithUnit(l.left, l.unit, units)}</td>
                              <td className="num">{fmtQty(l.pct)}%</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </details>
                  </td>
                  <td>{fmtDateTime(x.postedAt)}</td>
                  <td>{x.supplierName || '—'}</td>
                  {canViewCost && <td className="num">{fmtMoney(x.value)}</td>}
                  {canViewCost && <td className="num">{fmtMoney(x.soldValue)}</td>}
                  <td className="num"><span className="rp-share"><span style={{ width: `${Math.min(100, x.pct)}%` }} /></span>{fmtQty(x.pct)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length >= RECEIPTS_LIMIT && <p className="rp-note">{tr(a.shownFirst, { n: RECEIPTS_LIMIT })}</p>}
      <details className="rp-method">
        <summary>{a.method}</summary>
        <p>{t.methodText}</p>
      </details>
    </>
  );
}
