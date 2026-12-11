import { getTenantSession } from '@/lib/tenantSession';
import { loadMonthEnds } from '@/lib/kassaBank';
import { amtTone, fmtMoney } from '@/lib/format';
import BackLink from '@/components/ui/BackLink';
import { getDict, getI18n } from '@/lib/i18n/server';
import { MONTHS } from '@/lib/i18n/fmt';
import '@/components/tenant/styles/kassaBank.css';

export async function generateMetadata() {
  return { title: (await getDict()).sales.kb.monthEnds.title };
}

/** Kassa / bank → Oy oxiri qoldiqlari (oxirgi 12 oy) */
export default async function KbMonthEndsPage() {
  const m = await getTenantSession();
  const { locale, d } = await getI18n();
  const t = d.sales.kb.monthEnds;
  const { accounts, rows } = await loadMonthEnds(m, 12);
  const shown = accounts.filter((a) => a.active || rows.some((r) => Math.round(r.values.get(a.id) ?? 0) !== 0));
  const label = (ym: string) => {
    const [y, mo] = ym.split('-').map(Number);
    const name = MONTHS[locale][mo - 1];
    return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${y}`;
  };

  return (
    <div className="kb-page">
      <div>
        <BackLink href="/app/finance/kassa-bank" className="btn btn-plain btn-sm">{d.sales.kb.title}</BackLink>
      </div>
      <div className="t-page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="t-page-title">{t.title}</h1>
          <p className="t-page-sub">{t.sub}</p>
        </div>
      </div>
      <div className="kb-card kb-bal">
        <table>
          <thead>
            <tr>
              <th>{t.month}</th>
              {shown.map((a) => <th key={a.id}>{a.name}</th>)}
              <th>{d.sales.kb.total}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const total = shown.reduce((s, a) => s + (r.values.get(a.id) ?? 0), 0);
              return (
                <tr key={r.ym}>
                  <td>{label(r.ym)}</td>
                  {shown.map((a) => <td key={a.id} className={`kb-num ${amtTone(Math.min(0, r.values.get(a.id) ?? 0))}`}>{fmtMoney(r.values.get(a.id) ?? 0)}</td>)}
                  <td className="kb-num kb-bal-total">{fmtMoney(total)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
