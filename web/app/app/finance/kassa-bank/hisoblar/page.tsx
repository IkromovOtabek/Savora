import { getTenantSession } from '@/lib/tenantSession';
import { ensureMoneyAccounts, loadAccounts } from '@/lib/kassaBank';
import BackLink from '@/components/ui/BackLink';
import { KbAddAccount, KbEditAccount } from '@/components/tenant/kassaBank/KbAccountForms';
import { getDict } from '@/lib/i18n/server';
import '@/components/tenant/styles/kassaBank.css';

export async function generateMetadata() {
  return { title: (await getDict()).sales.kb.accounts.title };
}

/** Kassa / bank → Hisoblar: Naqd va Plastik (tizim) + do'kon bank hisoblari */
export default async function KbAccountsPage() {
  const { MoneyAccount } = await getTenantSession();
  const d = await getDict();
  const a = d.sales.kb.accounts;
  await ensureMoneyAccounts(MoneyAccount);
  const accounts = await loadAccounts(MoneyAccount);

  return (
    <div className="kb-page">
      <div>
        <BackLink href="/app/finance/kassa-bank" className="btn btn-plain btn-sm">{d.sales.kb.title}</BackLink>
      </div>
      <div className="t-page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="t-page-title">{a.title}</h1>
          <p className="t-page-sub">{a.sub}</p>
        </div>
      </div>
      <div className="kb-card kb-acc-list">
        {accounts.map((acc) => <KbEditAccount key={acc.id} acc={acc} />)}
      </div>
      <div className="kb-card kb-acc-list">
        <KbAddAccount />
      </div>
    </div>
  );
}
