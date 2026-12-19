import Link from 'next/link';
import { rateCustomer, RATING_SALE_FIELDS, type CustomerGrade } from '@/lib/customerRating';
import { branchFilter } from '@/lib/branchScope';
import { Types } from 'mongoose';
import { getTenantSession } from '@/lib/tenantSession';
import { userCan } from '@/lib/permissionGuard';
import { customerSearchFilter } from '@/lib/customerSearch';
import { SEGMENT_COLLATION } from '@/app/app/customers/segments/segmentRefs';
import { fmtDate, fmtMoney } from '@/lib/format';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import Icon from '@/components/icons/Icon';
import { Avatar, EmptyState, Pill, RATING_TONE } from '@/components/tenant/ClientsUi';
import SegmentBadges from '@/components/tenant/customers/SegmentBadges';
import BulkSegmentBar from '@/components/tenant/customers/BulkSegmentBar';
import { BULK_FORM_ID, type SegmentOption } from '@/components/tenant/customers/types';
import '@/components/tenant/styles/clients.css';
import '@/components/tenant/customers/customersCrm.css';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.crm.customers.metaTitle };
}

const PAGE_SIZE = 50;

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string; created?: string; group?: string; tag?: string }>;
}) {
  const sp = await searchParams;
  const { Customer, Sale, CustomerSegment, user } = await getTenantSession();
  const [canManage, canSegments] = await Promise.all([userCan(user, 'customers.manage'), userCan(user, 'loyalty.manage')]);
  const d = await getDict();
  const cs = d.crm.customers;
  const cc = d.customerCrm.list;

  // Guruh/teg: filtr, belgilar va ommaviy amal uchun (odatda bir necha o'nta)
  const segs = await CustomerSegment.find({}, { kind: 1, name: 1, color: 1 }).collation(SEGMENT_COLLATION).sort({ name: 1 }).lean();
  const segOf = new Map<string, SegmentOption>(segs.map((x) => [String(x._id), { id: String(x._id), name: x.name, ...(x.color ? { color: x.color } : {}) }]));
  const groups = segs.filter((x) => x.kind === 'group').map((x) => segOf.get(String(x._id))!);
  const tags = segs.filter((x) => x.kind === 'tag').map((x) => segOf.get(String(x._id))!);
  const isId = (v?: string) => !!v && /^[a-f0-9]{24}$/i.test(v);
  const group = sp.group === 'none' || (isId(sp.group) && groups.some((g) => g.id === sp.group)) ? sp.group! : '';
  const tag = isId(sp.tag) && tags.some((x) => x.id === sp.tag) ? sp.tag! : '';

  const q = (sp.q ?? '').trim();
  const page = Math.max(1, parseInt(sp.page ?? '1', 10) || 1);
  const skip = (page - 1) * PAGE_SIZE;

  // Qidiruv: ism, telefon (istalgan qismi), manzil, izoh va xaridlari (mahsulot, IMEI, sotuv raqami)
  const filter: Record<string, unknown> = (await customerSearchFilter({ Customer, Sale }, q)) ?? {};
  if (group === 'none') filter.groupId = null; // yo'q yoki null
  else if (group) filter.groupId = new Types.ObjectId(group);
  if (tag) filter.tagIds = new Types.ObjectId(tag);
  const filtered = !!(q || group || tag);

  const [customers, total] = await Promise.all([
    Customer.find(filter).sort({ createdAt: -1 }).skip(skip).limit(PAGE_SIZE).lean(),
    Customer.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / PAGE_SIZE);

  // Savora bahosi — shu sahifadagi mijozlar sotuvlaridan (bitta so'rov)
  const pageSales = customers.length
    ? await Sale.find({ customerId: { $in: customers.map((c) => c._id) }, ...branchFilter(user), paymentType: { $in: ['debt', 'installment', 'bank_credit'] } })
      .select(RATING_SALE_FIELDS).limit(3000).lean()
    : [];
  const byCustomer = new Map<string, typeof pageSales>();
  for (const s of pageSales) {
    const k = String(s.customerId);
    byCustomer.set(k, [...(byCustomer.get(k) ?? []), s]);
  }
  const ratings = new Map<string, CustomerGrade>(customers.map((c) => [String(c._id), rateCustomer(byCustomer.get(String(c._id)) ?? []).grade]));

  function pageUrl(p: number) {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (group) params.set('group', group);
    if (tag) params.set('tag', tag);
    if (p > 1) params.set('page', String(p));
    const s = params.toString();
    return `/app/customers${s ? `?${s}` : ''}`;
  }

  return (
    <div className="cl-page">
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{cs.title}</h1>
          <p className="t-page-sub">
            <strong>{tr(cs.count, { n: total })}</strong>
            {totalPages > 1 ? ` · ${tr(cs.pageN, { n: page })}` : ''}
          </p>
        </div>
        {canManage && (
          <div className="t-page-actions ux-hide-mobile">
            <Link href="/app/customers/import" className="btn btn-tinted btn-with-icon"><Icon name="download" size={16} /> {d.importer.customers.menuLink}</Link>
            <Link href="/app/customers/new" className="btn btn-primary btn-with-icon"><Icon name="plus" size={16} /> {cs.addBtn}</Link>
          </div>
        )}
      </div>
      {canManage && <Link href="/app/customers/new" className="ux-fab" aria-label={cs.addAria}><Icon name="plus" size={18} /> {cs.addBtn}</Link>}

      <form method="get" className="cl-search" role="search">
        <label htmlFor="cl-q" className="cl-search-field">
          <Icon name="search" size={17} />
          <span className="sr-only">{cs.searchLabel}</span>
          <input id="cl-q" name="q" type="search" defaultValue={q} placeholder={cs.searchPlaceholder} autoComplete="off" />
        </label>
        {group && <input type="hidden" name="group" value={group} />}
        {tag && <input type="hidden" name="tag" value={tag} />}
        <button type="submit" className="btn btn-primary">{d.common.search}</button>
        {filtered && <Link href="/app/customers" className="btn btn-ghost">{d.common.reset}</Link>}
      </form>
      {(groups.length > 0 || tags.length > 0) && (
        <form method="get" className="cc-filters" aria-label={cc.filterGroup}>
          {q && <input type="hidden" name="q" value={q} />}
          {groups.length > 0 && (
            <select name="group" defaultValue={group} aria-label={cc.filterGroup}>
              <option value="">{cc.allGroups}</option>
              <option value="none">{cc.noGroup}</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          )}
          {tags.length > 0 && (
            <select name="tag" defaultValue={tag} aria-label={cc.filterTag}>
              <option value="">{cc.allTags}</option>
              {tags.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          )}
          <button type="submit" className="btn btn-tinted btn-sm">{d.common.search}</button>
        </form>
      )}

      {customers.length === 0 ? (
        <div className="cl-card">
          {filtered ? (
            <EmptyState icon="search" title={cs.notFoundTitle} text={tr(cs.notFoundText, { q: q || [group === 'none' ? cc.noGroup : segOf.get(group)?.name, segOf.get(tag)?.name].filter(Boolean).join(', ') })} action={{ href: '/app/customers', label: cs.clearSearch }} />
          ) : (
            <EmptyState icon="users" title={cs.emptyTitle} text={cs.emptyText} action={canManage ? { href: '/app/customers/new', label: cs.firstCustomer } : undefined} />
          )}
        </div>
      ) : (
        <>
          {canSegments && segs.length > 0 && <BulkSegmentBar key={pageUrl(page)} groups={groups} tags={tags} />}
          <ul className="cl-cgrid" aria-label={cs.listAria}>
            {customers.map((c) => (
              <li key={String(c._id)} className={canSegments && segs.length > 0 ? 'cc-pick' : undefined}>
                {canSegments && segs.length > 0 && (
                  <input type="checkbox" name="customerIds" value={String(c._id)} form={BULK_FORM_ID} aria-label={tr(cc.selectAria, { name: c.fullName })} />
                )}
                <Link href={`/app/customers/${c._id}`} className="cl-ccard">
                  <Avatar name={c.fullName} photoUrl={c.photoUrl} />
                  <span className="cl-ccard-body">
                    <b className="cl-row-name">{c.fullName}{ratings.get(String(c._id)) && ratings.get(String(c._id)) !== 'none' && <> <Pill tone={RATING_TONE[ratings.get(String(c._id))!]}>{cs.rating.grades[ratings.get(String(c._id))!]}</Pill></>}</b>
                    <small className="cl-row-sub t-num">{c.phone}</small>
                    <small className="cl-ccard-meta">
                      {c.address ? <><Icon name="map" size={12} /> {c.address}</> : c.createdAt ? tr(d.crm.customers.addedAt, { date: fmtDate(c.createdAt) }) : ''}
                    </small>
                    <SegmentBadges
                      group={c.groupId ? segOf.get(String(c.groupId)) : null}
                      tags={(c.tagIds ?? []).map((x) => segOf.get(String(x))).filter((x): x is SegmentOption => !!x)}
                    />
                    {(c.bonusBalance ?? 0) !== 0 && <small className="cc-bonus t-num">{tr(cc.bonus, { sum: fmtMoney(Math.round(c.bonusBalance ?? 0)) })}</small>}
                  </span>
                  <Icon name="chevron" size={16} className="cl-chev" />
                </Link>
              </li>
            ))}
          </ul>

          {totalPages > 1 && (
            <nav className="cl-pager" aria-label={cs.pagesAria}>
              {page > 1 ? (
                <Link href={pageUrl(page - 1)} className="btn btn-ghost btn-with-icon"><Icon name="arrowLeft" size={15} /> {d.common.prev}</Link>
              ) : <span />}
              <span className="t-num">{page} / {totalPages}</span>
              {page < totalPages ? (
                <Link href={pageUrl(page + 1)} className="btn btn-ghost btn-with-icon">{d.common.next} <Icon name="arrowRight" size={15} /></Link>
              ) : <span />}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
