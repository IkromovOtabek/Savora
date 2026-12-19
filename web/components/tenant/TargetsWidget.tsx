import Link from 'next/link';
import { fmtMoney } from '@/lib/format';
import { fmtQty } from '@/lib/qty';
import { tr } from '@/lib/i18n/fmt';
import type { Dict } from '@/lib/i18n/dict';
import type { TargetView } from '@/lib/reports/queries';

/** Bosh sahifa: joriy oy targetlari — bajarilish %, reja/fakt, «bugungacha reja» belgisi va prognoz */
export default function TargetsWidget({ views, label, t, meta }: {
  views: TargetView[];
  /** Doira nomi (do'kon / filial · sotuvchi) */
  label: (v: TargetView) => string;
  t: Dict['analytics']['targets'];
  meta: string;
}) {
  if (!views.length) return null;
  return (
    <section className="t-card t-panel" aria-labelledby="t-targets-h">
      <div className="t-card-head">
        <h2 id="t-targets-h">{t.widgetTitle}</h2>
        <span className="t-card-meta">{meta}</span>
      </div>
      <div className="rp-tg-list">
        {views.slice(0, 4).map((v) => {
          const p = v.progress;
          const status = p.fact >= p.target ? t.done : p.fact >= p.planToDate ? t.onTrack : t.behind;
          return (
            <div key={v.id} className="rp-tg-item">
              <div className="rp-tg-item-h">
                <b>{label(v)}</b>
                <span className="t-num">{p.pct == null ? '—' : `${fmtQty(p.pct)}%`}</span>
              </div>
              <div className="rp-bar" role="img" aria-label={`${fmtMoney(p.fact)} / ${fmtMoney(p.target)}`}>
                <span style={{ width: `${Math.min(100, p.pct ?? 0)}%` }} />
                {p.target > 0 && <i style={{ left: `${Math.min(100, (p.planToDate / p.target) * 100)}%` }} />}
              </div>
              <div className="rp-tg-item-s">
                <span className="t-num">{fmtMoney(p.fact)}</span> {tr(t.widgetOf, { n: fmtMoney(p.target) })} · {status}
                {' · '}{tr(t.widgetForecast, { f: fmtMoney(p.forecast), p: p.forecastPct == null ? '—' : `${fmtQty(p.forecastPct)}%` })}
              </div>
            </div>
          );
        })}
      </div>
      <Link href="/app/reports/targets" className="t-link">{t.widgetAll}</Link>
    </section>
  );
}
