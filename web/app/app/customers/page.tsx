import Link from 'next/link';
import { rateCustomer, RATING_SALE_FIELDS, type CustomerGrade } from '@/lib/customerRating';
import { branchFilter } from '@/lib/branchScope';
import { getTenantSession } from '@/lib/tenantSession';
import { userCan } from '@/lib/permissionGuard';
import { customerSearchFilter } from '@/lib/customerSearch';
import { fmtDate } from '@/lib/format';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import Icon from '@/components/icons/Icon';
import { Avatar, EmptyState, Pill, RATING_TONE } from '@/components/tenant/ClientsUi';
import '@/components/tenant/styles/clients.css';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.crm.customers.metaTitle };
}

const PAGE_SIZE = 50;

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string; created?: string }>;
}) {
  const sp = await searchParams;
  const { Customer, Sale, user } = await getTenantSession();
  const canManage = await userCan(user, 'customers.manage');
  const d = await getDict();
  const cs = d.crm.customers;

  const q = (sp.q ?? '').trim();
  const page = Math.max(1, parseInt(sp.page ?? '1', 10) || 1);
  const skip = (page - 1) * PAGE_SIZE;

  // Qidiruv: ism, telefon (istalgan qismi), manzil, izoh va xaridlari (mahsulot, IMEI, sotuv raqami)
  const filter: Record<string, unknown> = (await customerSearchFilter({ Customer, Sale }, q)) ?? {};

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
        <button type="submit" className="btn btn-primary">{d.common.search}</button>
        {q && <Link href="/app/customers" className="btn btn-ghost">{d.common.reset}</Link>}
      </form>

      {customers.length === 0 ? (
        <div className="cl-card">
          {q ? (
            <EmptyState icon="search" title={cs.notFoundTitle} text={tr(cs.notFoundText, { q })} action={{ href: '/app/customers', label: cs.clearSearch }} />
          ) : (
            <EmptyState icon="users" title={cs.emptyTitle} text={cs.emptyText} action={canManage ? { href: '/app/customers/new', label: cs.firstCustomer } : undefined} />
          )}
        </div>
      ) : (
        <>
          <ul className="cl-cgrid" aria-label={cs.listAria}>
            {customers.map((c) => (
              <li key={String(c._id)}>
                <Link href={`/app/customers/${c._id}`} className="cl-ccard">
                  <Avatar name={c.fullName} photoUrl={c.photoUrl} />
                  <span className="cl-ccard-body">
                    <b className="cl-row-name">{c.fullName}{ratings.get(String(c._id)) && ratings.get(String(c._id)) !== 'none' && <> <Pill tone={RATING_TONE[ratings.get(String(c._id))!]}>{cs.rating.grades[ratings.get(String(c._id))!]}</Pill></>}</b>
                    <small className="cl-row-sub t-num">{c.phone}</small>
                    <small className="cl-ccard-meta">
                      {c.address ? <><Icon name="map" size={12} /> {c.address}</> : c.createdAt ? tr(d.crm.customers.addedAt, { date: fmtDate(c.createdAt) }) : ''}
                    </small>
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
