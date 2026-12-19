import BackLink from '@/components/ui/BackLink';
import SegmentManager, { type SegmentRowData } from '@/components/tenant/customers/SegmentManager';
import { getTenantSession } from '@/lib/tenantSession';
import { requirePermission } from '@/lib/permissionGuard';
import { SEGMENT_COLLATION } from '@/app/app/customers/segments/segmentRefs';
import { getDict } from '@/lib/i18n/server';
import '@/components/tenant/styles/clients.css';
import '@/components/tenant/customers/customersCrm.css';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.customerCrm.metaTitle };
}

/** Mijoz guruhlari va teglari — `loyalty.manage` */
export default async function CustomerSegmentsPage() {
  await requirePermission('loyalty.manage');
  const { CustomerSegment, Customer } = await getTenantSession();
  const d = await getDict();
  const t = d.customerCrm.segments;

  const [segs, groupCounts, tagCounts] = await Promise.all([
    CustomerSegment.find({}).collation(SEGMENT_COLLATION).sort({ name: 1 }).lean(),
    Customer.aggregate<{ _id: unknown; n: number }>([
      { $match: { groupId: { $type: 'objectId' } } },
      { $group: { _id: '$groupId', n: { $sum: 1 } } },
    ]),
    Customer.aggregate<{ _id: unknown; n: number }>([
      { $match: { 'tagIds.0': { $exists: true } } },
      { $unwind: '$tagIds' },
      { $group: { _id: '$tagIds', n: { $sum: 1 } } },
    ]),
  ]);
  const counts = new Map<string, number>([...groupCounts, ...tagCounts].map((x) => [String(x._id), x.n]));
  const row = (s: (typeof segs)[number]): SegmentRowData => ({
    id: String(s._id),
    name: s.name,
    ...(s.color ? { color: s.color } : {}),
    ...(typeof s.cashbackPercent === 'number' ? { cashbackPercent: s.cashbackPercent } : {}),
    ...(s.noTierDiscount ? { noTierDiscount: true } : {}),
    count: counts.get(String(s._id)) ?? 0,
  });

  return (
    <div className="cl-page">
      <BackLink href="/app/customers">{d.crm.customers.title}</BackLink>
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{t.title}</h1>
          <p className="t-page-sub">{t.sub}</p>
        </div>
      </div>
      <SegmentManager
        groups={segs.filter((s) => s.kind === 'group').map(row)}
        tags={segs.filter((s) => s.kind === 'tag').map(row)}
      />
    </div>
  );
}
