import CustomerForm from '@/components/tenant/CustomerForm';
import BackLink from '@/components/ui/BackLink';
import { getTenantSession } from '@/lib/tenantSession';
import { requirePermission, userCan } from '@/lib/permissionGuard';
import { SEGMENT_COLLATION } from '@/app/app/customers/segments/segmentRefs';
import { getDict } from '@/lib/i18n/server';
import '@/components/tenant/styles/clients.css';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.crm.customers.newMetaTitle };
}

export default async function NewCustomerPage({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string }>;
}) {
  const sp = await searchParams;
  await requirePermission('customers.manage');
  const { features, user, CustomerSegment } = await getTenantSession();
  // Guruh/teg tanlovi — faqat `loyalty.manage` bilan
  const segs = (await userCan(user, 'loyalty.manage'))
    ? await CustomerSegment.find({}, { kind: 1, name: 1, color: 1 }).collation(SEGMENT_COLLATION).sort({ name: 1 }).lean()
    : [];
  const opt = (x: (typeof segs)[number]) => ({ id: String(x._id), name: x.name, ...(x.color ? { color: x.color } : {}) });
  const segments = segs.length ? { groups: segs.filter((x) => x.kind === 'group').map(opt), tags: segs.filter((x) => x.kind === 'tag').map(opt) } : undefined;
  const d = await getDict();
  const c = d.crm.customers;
  return (
    <div className="cl-page cl-narrow">
      <BackLink href={sp?.returnTo === 'sale' ? '/app/sales/new' : '/app/customers'}>
        {sp?.returnTo === 'sale' ? c.backToSale : c.title}
      </BackLink>
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{c.newTitle}</h1>
          <p className="t-page-sub">{c.newSub}</p>
        </div>
      </div>
      <CustomerForm mode="create" returnTo={sp?.returnTo} mediaEnabled={features.mediaUpload} segments={segments} />
    </div>
  );
}
