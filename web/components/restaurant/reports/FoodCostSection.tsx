import Link from 'next/link';
import type { Dict } from '@/lib/i18n/dict';
import { tr } from '@/lib/i18n/fmt';
import { fmtMoney } from '@/lib/format';
import { FOOD_COST_HIGH_PCT, type FoodCostReport, type FoodCostRow } from '@/lib/restaurant/foodCost';
import { Empty, Panel, Section, fmtNum } from './ui';

const pctText = (p: number | null) => (p === null ? '—' : `${fmtNum(p)}%`);

function Flag({ r, d }: { r: FoodCostRow; d: Dict }) {
  const t = d.restaurant.reports.foodCost;
  if (r.flag === 'loss') return <span className="rr-fc-flag is-loss">{t.loss}</span>;
  if (r.flag === 'high') return <span className="rr-fc-flag is-high">{tr(t.high, { n: FOOD_COST_HIGH_PCT })}</span>;
  if (r.unitCost === null) return <span className="rr-fc-flag">{t.unknown}</span>;
  return null;
}

/** 3-bosqich: davr bo'yicha food cost — kategoriyalar va taomlar (zarariga / yuqori tannarx yuqorida) */
export default function FoodCostSection({ f, d }: { f: FoodCostReport; d: Dict }) {
  const t = d.restaurant.reports.foodCost;
  if (!f.rows.length) {
    return (
      <Section id="foodcost" title={t.title} sub={t.sub}>
        <div className="fn-panel"><Empty icon="chart" text={t.empty} /></div>
      </Section>
    );
  }
  return (
    <Section id="foodcost" title={t.title} sub={t.sub}>
      {f.unknownCount > 0 && (
        <div className="t-note t-note--warn">
          {tr(t.unknownNote, { n: f.unknownCount, sum: fmtMoney(f.unknownRevenue) })} <Link href="/app/restaurant/menu">{t.menuLink}</Link>
        </div>
      )}
      <div className="rr-two">
        <Panel id="foodcost-cat" title={t.byCategory} aside={pctText(f.pct)}>
          <ul className="rr-channels">
            {f.byCategory.map((c) => (
              <li key={c.name ?? ''} className="rr-channel">
                <span className="rr-channel-name">{c.name ?? t.noCategory}<small>{fmtMoney(c.cost)}</small></span>
                <span className="rr-channel-sum">{fmtMoney(c.revenue)}</span>
                <span className="rr-channel-bar">
                  <span className={`rp-share${c.pct !== null && c.pct > FOOD_COST_HIGH_PCT ? ' rr-fc-over' : ''}`} aria-hidden="true">
                    <span style={{ width: `${Math.min(100, c.pct ?? 0)}%` }} />
                  </span>
                  <span>{pctText(c.pct)}</span>
                </span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel id="foodcost-dish" title={t.dishes}>
          <div className="table-wrap">
            <table className="data-table rr-table">
              <thead>
                <tr>
                  <th>{t.colDish}</th>
                  <th className="num">{t.colQty}</th>
                  <th className="num">{t.colRevenue}</th>
                  <th className="num">{t.colUnit}</th>
                  <th className="num">{t.colPct}</th>
                </tr>
              </thead>
              <tbody>
                {f.rows.map((r) => (
                  <tr key={r.productId} className={r.flag ? `rr-fc-row is-${r.flag}` : undefined}>
                    <td data-label={t.colDish}><span className="cell-main">{r.name}</span> <Flag r={r} d={d} /></td>
                    <td data-label={t.colQty} className="num">{fmtNum(r.qty, 3)}</td>
                    <td data-label={t.colRevenue} className="num">{fmtMoney(r.revenue)}</td>
                    <td data-label={t.colUnit} className="num">{r.unitCost === null ? '—' : fmtMoney(r.unitCost)}</td>
                    <td data-label={t.colPct} className="num"><b>{pctText(r.pct)}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>
    </Section>
  );
}
