import Link from 'next/link';
import Icon from '@/components/icons/Icon';
import StockOverview from '@/components/tenant/inventory/StockOverview';
import { inventoryCtxFromSession } from '@/lib/inventoryCount/session';
import { listCounts } from '@/lib/inventoryCount/ops';
import { fmtDateTime, fmtMoney } from '@/lib/format';
import { tr } from '@/lib/i18n/fmt';
import { netTotals } from '@/lib/inventoryCount/calc';
import { getDict } from '@/lib/i18n/server';

export async function generateMetadata() {
  return { title: (await getDict()).inventoryCount.metaTitle };
}

/** Inventarizatsiya: «Sanoqlar» (sukut) va «Qoldiqlar» (filiallar bo'yicha qoldiq) tablari */
export default async function InventoryPage({ searchParams }: { searchParams: Promise<{ tab?: string; page?: string }> }) {
  const sp = await searchParams;
  const tab = sp?.tab === 'stock' ? 'stock' : 'counts';
  const d = await getDict();
  const k = d.inventoryCount;
  const ctx = await inventoryCtxFromSession();
  const canCount = ctx.perms.has('inventory.count');

  const head = (
    <>
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{d.stock.inventory.title}</h1>
          <p className="t-page-sub">{tab === 'stock' ? d.stock.inventory.subtitle : k.subtitle}</p>
        </div>
        <div className="t-page-actions">
          {tab === 'counts' && canCount && (
            <Link href="/app/inventory/new" className="btn btn-primary btn-with-icon">
              <Icon name="plus" size={18} /> {k.newCount}
            </Link>
          )}
          {tab === 'stock' && (
            <Link href="/app/products" className="btn btn-ghost btn-with-icon ux-hide-mobile">
              <Icon name="box" size={18} /> {d.stock.inventory.goToStock}
            </Link>
          )}
        </div>
      </div>
      <nav className="t-period-seg ic-tabs" aria-label={d.stock.inventory.title}>
        <Link href="/app/inventory" aria-current={tab === 'counts' ? 'page' : undefined}>{k.tabCounts}</Link>
        <Link href="/app/inventory?tab=stock" aria-current={tab === 'stock' ? 'page' : undefined}>{k.tabStock}</Link>
      </nav>
    </>
  );

  if (tab === 'stock') return <StockOverview head={head} />;

  const page = Math.max(1, parseInt(sp?.page ?? '1', 10) || 1);
  const r = await listCounts(ctx, { page, limit: 30 });
  const items = r.ok ? r.data.items : [];
  const pages = r.ok ? r.data.pages : 1;

  return (
    <>
      {head}
      {!r.ok ? (
        <div className="ux-empty"><b>{r.error}</b></div>
      ) : items.length === 0 ? (
        <div className="st-group st-section">
          <div className="ux-empty">
            <span className="ux-empty-ic"><Icon name="clipboard" size={26} /></span>
            <b>{k.listEmpty}</b>
            <p>{k.listEmptyHint}</p>
            {canCount && <Link href="/app/inventory/new" className="btn btn-tinted">{k.newCount}</Link>}
          </div>
        </div>
      ) : (
        <div className="table-wrap ic-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{k.colNo}</th>
                <th>{k.colBranch}</th>
                <th>{k.colType}</th>
                <th>{k.colStatus}</th>
                <th>{k.colDate}</th>
                <th className="num">{k.colProgress}</th>
                <th className="num">{k.colResult}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((c) => {
                const net = c.status === 'completed' && c.totals ? netTotals(c.totals).sale : null;
                return (
                  <tr key={c.id}>
                    <td><Link href={`/app/inventory/counts/${c.id}`} className="ic-link"><b>{c.docNo}</b></Link>{c.note ? <small className="ic-sub">{c.note}</small> : null}</td>
                    <td>{c.branchName}</td>
                    <td>{k.types[c.type]}</td>
                    <td><span className={`badge-status ic-st ic-st--${c.status}`}>{c.applying ? k.applyingBadge : k.status[c.status]}</span></td>
                    <td>{c.createdAt ? fmtDateTime(c.createdAt) : ''}<small className="ic-sub">{c.createdBy}</small></td>
                    <td className="num">{c.totals ? tr(k.progress, { counted: c.totals.counted, lines: c.totals.lines }) : '—'}</td>
                    <td className={`num${net !== null && net < 0 ? ' ic-neg' : net ? ' ic-pos' : ''}`}>
                      {net === null ? '—' : `${net > 0 ? '+' : net < 0 ? '−' : ''}${fmtMoney(Math.abs(net))} ${d.common.sum}`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <nav className="t-period-seg ic-pages" aria-label={k.pagesAria}>
          {Array.from({ length: Math.min(pages, 20) }, (_, i) => i + 1).map((n) => (
            <Link key={n} href={n === 1 ? '/app/inventory' : `/app/inventory?page=${n}`} aria-current={n === page ? 'page' : undefined}>{n}</Link>
          ))}
        </nav>
      )}
    </>
  );
}
