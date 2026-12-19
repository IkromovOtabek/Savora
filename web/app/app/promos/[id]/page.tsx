import { notFound } from 'next/navigation';
import BackLink from '@/components/ui/BackLink';
import PromoForm from '@/components/tenant/promos/PromoForm';
import { loadPromoFormOptions, loadPromoInitial } from '@/components/tenant/promos/formData';
import { getTenantSession } from '@/lib/tenantSession';
import { getDict } from '@/lib/i18n/server';

export async function generateMetadata() {
  return { title: (await getDict()).promos.editMeta };
}

export default async function EditPromoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await getTenantSession();
  const k = (await getDict()).promos;
  const [options, initial] = await Promise.all([loadPromoFormOptions(s), loadPromoInitial(s, id)]);
  if (!initial) notFound();
  return (
    <>
      <BackLink href="/app/promos" className="btn btn-plain btn-sm">{k.title}</BackLink>
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{k.form.editTitle}</h1>
          <p className="t-page-sub">{initial.name}</p>
        </div>
      </div>
      <PromoForm key={initial.id} options={options} initial={initial} />
    </>
  );
}
