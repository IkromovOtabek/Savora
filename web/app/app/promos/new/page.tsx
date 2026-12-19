import BackLink from '@/components/ui/BackLink';
import PromoForm from '@/components/tenant/promos/PromoForm';
import { loadPromoFormOptions } from '@/components/tenant/promos/formData';
import { getTenantSession } from '@/lib/tenantSession';
import { getDict } from '@/lib/i18n/server';

export async function generateMetadata() {
  return { title: (await getDict()).promos.newMeta };
}

export default async function NewPromoPage() {
  const s = await getTenantSession();
  const k = (await getDict()).promos;
  const options = await loadPromoFormOptions(s);
  return (
    <>
      <BackLink href="/app/promos" className="btn btn-plain btn-sm">{k.title}</BackLink>
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{k.form.newTitle}</h1>
          <p className="t-page-sub">{k.form.newSub}</p>
        </div>
      </div>
      <PromoForm options={options} />
    </>
  );
}
