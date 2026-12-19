import Link from 'next/link';
import Icon from '@/components/icons/Icon';
import PromoRowActions from '@/components/tenant/promos/PromoRowActions';
import { promoScheduleText, promoStatus, promoValueSummary } from '@/components/tenant/promos/format';
import { listPromosAction } from '@/app/actions/promos';
import { tr } from '@/lib/i18n/fmt';
import { getDict } from '@/lib/i18n/server';

export async function generateMetadata() {
  return { title: (await getDict()).promos.metaTitle };
}

/** Aksiyalar ro'yxati: «Faol» (sukut) va «Arxiv» */
export default async function PromosPage({ searchParams }: { searchParams: Promise<{ f?: string }> }) {
  const sp = await searchParams;
  const filter = sp?.f === 'archived' ? 'archived' : 'active';
  const k = (await getDict()).promos;
  const r = await listPromosAction(filter);
  const items = r.ok ? r.data : [];
  const now = new Date();

  return (
    <>
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{k.title}</h1>
          <p className="t-page-sub">{k.subtitle}</p>
        </div>
        <div className="t-page-actions">
          <Link href="/app/promos/report" className="btn btn-ghost btn-with-icon">
            <Icon name="chart" size={18} /> {k.reportLink}
          </Link>
          <Link href="/app/promos/new" className="btn btn-primary btn-with-icon">
            <Icon name="plus" size={18} /> {k.newPromo}
          </Link>
        </div>
      </div>
      <nav className="t-period-seg pr-tabs" aria-label={k.tabsAria}>
        <Link href="/app/promos" aria-current={filter === 'active' ? 'page' : undefined}>{k.tabActive}</Link>
        <Link href="/app/promos?f=archived" aria-current={filter === 'archived' ? 'page' : undefined}>{k.tabArchived}</Link>
      </nav>
      {!r.ok ? (
        <div className="ux-empty"><b>{r.error}</b></div>
      ) : items.length === 0 ? (
        <div className="st-group st-section">
          <div className="ux-empty">
            <span className="ux-empty-ic"><Icon name="percent" size={26} /></span>
            <b>{filter === 'archived' ? k.archivedEmpty : k.listEmpty}</b>
            {filter === 'active' && <p>{k.listEmptyHint}</p>}
            {filter === 'active' && <Link href="/app/promos/new" className="btn btn-tinted">{k.newPromo}</Link>}
          </div>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{k.colName}</th>
                <th>{k.colType}</th>
                <th>{k.colValue}</th>
                <th>{k.colSchedule}</th>
                <th>{k.colStatus}</th>
                <th>{k.colCode}</th>
                <th className="num">{k.colUsed}</th>
                <th className="num">{k.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => {
                const st = promoStatus(p, now);
                const sub = [
                  p.type === 'percent' || p.type === 'amount' || p.type === 'nm' ? (p.targetCount ? tr(k.targetsN, { n: p.targetCount }) : k.targetsAll) : '',
                  p.branchCount ? tr(k.branchesN, { n: p.branchCount }) : '',
                  p.priority ? tr(k.priorityShort, { n: p.priority }) : '',
                ].filter(Boolean).join(' · ');
                return (
                  <tr key={p.id}>
                    <td className="cell-main">
                      <Link href={`/app/promos/${p.id}`} className="pr-link"><b>{p.name}</b></Link>
                      {sub && <small className="pr-sub">{sub}</small>}
                    </td>
                    <td>{k.types[p.type]}</td>
                    <td>{promoValueSummary(p, k)}</td>
                    <td>{promoScheduleText(p, k)}</td>
                    <td><span className={`badge-status pr-st--${st}`}>{k.status[st]}</span></td>
                    <td>{p.code ? <span className="pr-code">{p.code}</span> : '—'}</td>
                    <td className="num">{p.maxUses != null ? tr(k.usedOf, { used: p.usedCount, max: p.maxUses }) : p.usedCount}</td>
                    <td className="num"><PromoRowActions id={p.id} active={p.active} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
