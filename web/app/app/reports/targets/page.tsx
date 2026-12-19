import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTenantSession } from '@/lib/tenantSession';
import { loadUserPermissions } from '@/lib/permissionGuard';
import { displayNameOf } from '@/lib/staffNames';
import { MATCH_NOTHING } from '@/lib/branchScope';
import { fmtMoney } from '@/lib/format';
import { fmtQty } from '@/lib/qty';
import BackLink from '@/components/ui/BackLink';
import Icon from '@/components/icons/Icon';
import { SalesTargetForm, SalesTargetDelete } from '@/components/tenant/SalesTargetForms';
import { getI18n } from '@/lib/i18n/server';
import { fmtMonthYear } from '@/lib/i18n/fmt';
import { currentMonthKey, isMonthKey, shiftMonth } from '@/lib/reports/targets';
import { loadTargetViews } from '@/lib/reports/queries';
import '@/components/tenant/styles/reports.css';

export async function generateMetadata() {
  return { title: (await getI18n()).d.analytics.targets.meta };
}

export default async function SalesTargetsPage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const sp = await searchParams;
  const { user, features, Sale, SalesTarget, Branch, User } = await getTenantSession();
  if (!features.sales) notFound();
  const perms = await loadUserPermissions(user);
  const { locale, d } = await getI18n();
  const t = d.analytics.targets;
  const r = d.shell.reports;
  const month = isMonthKey(sp?.m) ? sp!.m : currentMonthKey();
  const canManage = perms.has('targets.manage');
  const isAdmin = user.role === 'admin';

  // Filial login — faqat o'z filiali va uning xodimlari (filialsiz bo'lsa — hech narsa, fail-closed)
  const own = user.branchId ? { branchId: user.branchId } : MATCH_NOTHING;
  const [views, branchDocs, userDocs] = await Promise.all([
    loadTargetViews(SalesTarget, Sale, user, month, 'page'),
    Branch.find(isAdmin ? { active: true } : user.branchId ? { _id: user.branchId } : MATCH_NOTHING).select('name').sort({ createdAt: 1 }).lean(),
    User.find(isAdmin ? { active: true } : { active: true, ...own }).select('username fullName').sort({ username: 1 }).lean(),
  ]);
  const branchName = new Map(branchDocs.map((b) => [String(b._id), b.name]));
  const staff = new Map(userDocs.map((u) => [u.username, displayNameOf(u)]));
  const [y, m] = month.split('-').map(Number);
  const monthLabel = fmtMonthYear(new Date(y, m - 1, 15), locale);
  const scopeLabel = (v: (typeof views)[number]) =>
    [v.branchId ? (branchName.get(v.branchId) ?? t.scopeBranch) : t.scopeShop, v.seller ? (staff.get(v.seller) ?? v.seller) : null].filter(Boolean).join(' · ');

  return (
    <>
      <BackLink href="/app/reports" className="btn btn-plain btn-sm">{r.back}</BackLink>
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{t.title}</h1>
          <p className="t-page-sub">{t.sub}</p>
        </div>
      </div>
      <div className="rp-filters">
        <nav className="t-period-seg" aria-label={t.month}>
          <Link href={`/app/reports/targets?m=${shiftMonth(month, -1)}`} scroll={false} aria-label={t.prevMonth}><Icon name="chevron" size={14} className="rp-flip" /></Link>
          <Link href={`/app/reports/targets?m=${month}`} scroll={false} aria-current="page">{monthLabel}</Link>
          <Link href={`/app/reports/targets?m=${shiftMonth(month, 1)}`} scroll={false} aria-label={t.nextMonth}><Icon name="chevron" size={14} /></Link>
        </nav>
      </div>

      {canManage ? (
        <SalesTargetForm
          month={month}
          branches={isAdmin ? branchDocs.map((b) => ({ id: String(b._id), name: b.name })) : null}
          sellers={userDocs.map((u) => ({ username: u.username, name: displayNameOf(u) }))}
        />
      ) : (
        <p className="rp-note">{t.noManage}</p>
      )}

      {views.length === 0 ? (
        <div className="rp-empty">{t.empty}</div>
      ) : (
        <div className="table-wrap rp-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t.colScope}</th>
                <th className="num">{t.colTarget}</th>
                <th className="num">{t.colFact}</th>
                <th className="num">{t.colPct}</th>
                <th className="num">{t.colPlanToDate}</th>
                <th className="num">{t.colForecast}</th>
                <th className="num">{t.colLeft}</th>
                {canManage && <th />}
              </tr>
            </thead>
            <tbody>
              {views.map((v) => {
                const p = v.progress;
                return (
                  <tr key={v.id}>
                    <td className="cell-main">{scopeLabel(v)}</td>
                    <td className="num">{fmtMoney(p.target)}</td>
                    <td className="num">{fmtMoney(p.fact)}</td>
                    <td className="num">
                      <span className="rp-share"><span style={{ width: `${Math.min(100, p.pct ?? 0)}%` }} /></span>
                      {p.pct == null ? '—' : `${fmtQty(p.pct)}%`}
                    </td>
                    <td className="num">{fmtMoney(p.planToDate)}</td>
                    <td className={`num${p.forecast < p.target ? ' text-warn' : ''}`}>
                      {fmtMoney(p.forecast)}{p.forecastPct == null ? '' : ` (${fmtQty(p.forecastPct)}%)`}
                    </td>
                    <td className="num">{fmtMoney(p.left)}</td>
                    {canManage && <td><SalesTargetDelete id={v.id} /></td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <details className="rp-method">
        <summary>{d.analytics.method}</summary>
        <p>{t.methodText}</p>
      </details>
    </>
  );
}
