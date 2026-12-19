import Link from 'next/link';
import { redirect } from 'next/navigation';
import BackLink from '@/components/ui/BackLink';
import PeriodSeg from '@/components/tenant/PeriodSeg';
import { inventoryCtxFromSession } from '@/lib/inventoryCount/session';
import { reportCounts } from '@/lib/inventoryCount/ops';
import { netTotals } from '@/lib/inventoryCount/calc';
import { parsePeriod, periodRange } from '@/lib/period';
import { fmtDateTime, fmtMoney } from '@/lib/format';
import { fmtQty } from '@/lib/qty';
import { getDict } from '@/lib/i18n/server';
import '@/components/tenant/styles/reports.css';
import '@/components/tenant/styles/inventoryCount.css';

export async function generateMetadata() {
  return { title: (await getDict()).inventoryCount.report.meta };
}

const signedMoney = (n: number) => (n > 0 ? `+${fmtMoney(n)}` : n < 0 ? `−${fmtMoney(-n)}` : '0');

/** Inventarizatsiya natijalari: yakunlangan sanoqlar bo'yicha kamomad/ortiqcha (muzlatilgan akt — omborga qo'llangani) */
export default async function InventoryReport({ searchParams }: { searchParams: Promise<{ p?: string }> }) {
  const sp = await searchParams;
  const ctx = await inventoryCtxFromSession();
  if (!ctx.features.inventory || !ctx.perms.has('inventory.view')) redirect('/app/reports');
  const d = await getDict();
  const k = d.inventoryCount;
  const r = d.shell.reports;
  const period = parsePeriod(sp?.p, 'month');
  const { start, end } = periodRange(period);
  const res = await reportCounts(ctx, { from: start, to: end });
  const items = res.ok ? res.data.items : [];
  const sum = res.ok ? res.data.sum : null;
  const show = res.ok && res.data.canViewCost;

  return (
    <>
      <BackLink href="/app/reports" className="btn btn-plain btn-sm">{r.back}</BackLink>
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{k.report.title}</h1>
          <p className="t-page-sub">{k.report.sub}</p>
        </div>
        <PeriodSeg basePath="/app/reports/inventory" current={period} defaultKey="month" />
      </div>
      {items.length === 0 || !sum ? (
        <div className="rp-empty">{res.ok ? k.report.empty : res.error}</div>
      ) : (
        <div className="table-wrap rp-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{k.colNo}</th>
                <th>{k.colBranch}</th>
                <th>{k.colDate}</th>
                <th className="num">{k.akt.shortage}</th>
                {show && <th className="num">{k.akt.shortage} · {k.akt.atCost}</th>}
                <th className="num">{k.akt.shortage} · {k.akt.atSale}</th>
                <th className="num">{k.akt.surplus}</th>
                {show && <th className="num">{k.akt.surplus} · {k.akt.atCost}</th>}
                <th className="num">{k.akt.surplus} · {k.akt.atSale}</th>
                <th className="num">{k.akt.net}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((c) => {
                const t = c.totals!;
                const net = netTotals(t);
                return (
                  <tr key={c.id}>
                    <td className="cell-main"><Link href={`/app/inventory/counts/${c.id}`} className="ic-link">{c.docNo}</Link><small className="ic-sub">{k.types[c.type]}</small></td>
                    <td>{c.branchName}</td>
                    <td>{c.completedAt ? fmtDateTime(c.completedAt) : ''}<small className="ic-sub">{c.completedBy ?? ''}</small></td>
                    <td className="num">{fmtQty(t.shortageQty)}</td>
                    {show && <td className="num ic-neg">{fmtMoney(t.shortageCost)}</td>}
                    <td className="num ic-neg">{fmtMoney(t.shortageSale)}</td>
                    <td className="num">{fmtQty(t.surplusQty)}</td>
                    {show && <td className="num ic-pos">{fmtMoney(t.surplusCost)}</td>}
                    <td className="num ic-pos">{fmtMoney(t.surplusSale)}</td>
                    <td className={`num ${net.sale < 0 ? 'ic-neg' : net.sale > 0 ? 'ic-pos' : ''}`}>{signedMoney(net.sale)}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th>{k.report.total}</th>
                <th>{items.length}</th>
                <th />
                <th className="num">{fmtQty(sum.shortageQty)}</th>
                {show && <th className="num">{fmtMoney(sum.shortageCost)}</th>}
                <th className="num">{fmtMoney(sum.shortageSale)}</th>
                <th className="num">{fmtQty(sum.surplusQty)}</th>
                {show && <th className="num">{fmtMoney(sum.surplusCost)}</th>}
                <th className="num">{fmtMoney(sum.surplusSale)}</th>
                <th className="num">{signedMoney(netTotals(sum).sale)}</th>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </>
  );
}
