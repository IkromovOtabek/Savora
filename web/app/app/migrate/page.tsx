import Link from 'next/link';
import '@/components/tenant/styles/import.css';
import Icon from '@/components/icons/Icon';
import BackLink from '@/components/ui/BackLink';
import { getTenantSession } from '@/lib/tenantSession';
import { userCan } from '@/lib/permissionGuard';
import { getDict } from '@/lib/i18n/server';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.importer.migrate.metaTitle };
}

/** BILLZ yoki boshqa dasturdan ko'chish — qadamlar va import sahifalariga havolalar (huquqqa qarab) */
export default async function MigratePage() {
  const { user, features } = await getTenantSession();
  const t = (await getDict()).importer.migrate;
  const canProducts = !!features.products && (await userCan(user, 'product.create'));
  const canCustomers = !!features.sales && (await userCan(user, 'customers.manage'));
  const steps = [
    { title: t.step1Title, items: t.step1Items, href: canProducts ? '/app/products/import' : null, btn: t.step1Btn },
    { title: t.step2Title, items: t.step2Items, href: canCustomers ? '/app/customers/import' : null, btn: t.step2Btn },
    { title: t.step3Title, items: t.step3Items, href: null, btn: '' },
  ];
  return (
    <div className="im-page">
      <div className="st-form-head im-head">
        <BackLink href="/app" className="btn btn-plain btn-sm st-form-back">{t.back}</BackLink>
        <div>
          <h1>{t.title}</h1>
          <p>{t.lead}</p>
        </div>
      </div>
      <div className="im-mig">
        {steps.map((s, i) => (
          <section key={s.title} className="st-group im-mig-step">
            <span className="im-mig-n" aria-hidden="true">{i + 1}</span>
            <div className="im-tpl-txt">
              <b>{s.title}</b>
              <ol>{s.items.map((x) => <li key={x}>{x}</li>)}</ol>
            </div>
            {s.href && (
              <Link href={s.href} className="btn btn-primary btn-sm btn-with-icon">
                <Icon name="download" size={16} /> {s.btn}
              </Link>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
