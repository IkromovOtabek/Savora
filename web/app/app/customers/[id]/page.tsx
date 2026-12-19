import Link from 'next/link';
import { customerPhotos } from '@/lib/customerPhotos';
import { rateCustomer, RATING_SALE_FIELDS } from '@/lib/customerRating';
import { notFound } from 'next/navigation';
import { Types } from 'mongoose';
import CustomerForm from '@/components/tenant/CustomerForm';
import DeleteCustomerBox from '@/components/tenant/DeleteCustomerBox';
import { userCan } from '@/lib/permissionGuard';
import BackLink from '@/components/ui/BackLink';
import Icon from '@/components/icons/Icon';
import { Avatar, Pill, Progress, RATING_TONE } from '@/components/tenant/ClientsUi';
import SegmentBadges from '@/components/tenant/customers/SegmentBadges';
import { BonusAdjustForm, CardNoButton, SegmentAssign } from '@/components/tenant/customers/CustomerLoyalty';
import type { SegmentOption } from '@/components/tenant/customers/types';
import { customerLoyaltyView, loadLoyaltySettings } from '@/lib/loyalty/ops';
import { SEGMENT_COLLATION } from '@/app/app/customers/segments/segmentRefs';
import { getTenantSession } from '@/lib/tenantSession';
import { branchAggMatch, branchFilter } from '@/lib/branchScope';
import { normalizePhone } from '@/lib/sms';
import { ledgerRemaining } from '@/lib/models/tenant/LedgerEntry';
import { fmtDate, fmtDateTime, fmtMoney } from '@/lib/format';
import { getDict } from '@/lib/i18n/server';
import { plural, qtyWithUnit, tr } from '@/lib/i18n/fmt';
import { bankPartsTotal } from '@/lib/bankCredit';
import '@/components/tenant/styles/clients.css';
import '@/components/tenant/customers/customersCrm.css';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.crm.customers.detailMetaTitle };
}

/** Xaridlar tarixi: avval oxirgilari, «Hammasini ko'rsatish» bilan — ko'pi bilan HISTORY_MAX */
const HISTORY_LIMIT = 30;
const HISTORY_MAX = 500;
/** Bonus tarixi — oxirgi yozuvlar */
const LOYALTY_HISTORY = 50;

export default async function CustomerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ all?: string }>;
}) {
  const { id } = await params;
  const showAll = (await searchParams).all === '1';
  if (!Types.ObjectId.isValid(id)) notFound();
  const { Customer, Sale, Branch, LedgerEntry, Reservation, CustomerSegment, LoyaltyEntry, ShopSettings, user, features } = await getTenantSession();
  const [canManage, canSegments, canAdjust] = await Promise.all([
    userCan(user, 'customers.manage'),
    userCan(user, 'loyalty.manage'),
    userCan(user, 'loyalty.adjust'),
  ]);
  const canDaftar = !!features.daftar && (await userCan(user, 'daftar.manage'));
  const customer = await Customer.findById(id).lean();
  if (!customer) notFound();
  const d = await getDict();
  const c = d.crm.customers;
  const lt = d.customerCrm.loyalty;

  // Sodiqlik: holat (muddati o'tgan bonus avval ayiriladi), bonus tarixi, guruh/teglar
  const loySettings = await loadLoyaltySettings({ ShopSettings });
  const loy = await customerLoyaltyView({ Sale, Customer, CustomerSegment, LoyaltyEntry, ShopSettings }, id, { settings: loySettings, by: user.username });
  const [loyEntries, segs] = await Promise.all([
    LoyaltyEntry.find({ customerId: customer._id }).sort({ createdAt: -1, _id: -1 }).limit(LOYALTY_HISTORY).lean(),
    CustomerSegment.find({}, { kind: 1, name: 1, color: 1 }).collation(SEGMENT_COLLATION).sort({ name: 1 }).lean(),
  ]);
  const segOpt = (x: (typeof segs)[number]): SegmentOption => ({ id: String(x._id), name: x.name, ...(x.color ? { color: x.color } : {}) });
  const segGroups = segs.filter((x) => x.kind === 'group').map(segOpt);
  const segTags = segs.filter((x) => x.kind === 'tag').map(segOpt);
  const custGroup = customer.groupId ? segGroups.find((g) => g.id === String(customer.groupId)) : undefined;
  const custTagIds = (customer.tagIds ?? []).map(String);
  const custTags = segTags.filter((x) => custTagIds.includes(x.id));
  const balance = loy?.balance ?? Math.round(customer.bonusBalance ?? 0);
  const cardNo = loy?.cardNo ?? customer.cardNo;

  // 360° xulosa — bitta aggregate (filial login faqat o'z filiali bo'yicha)
  const [stats] = await Sale.aggregate<{ count: number; total: number; remaining: number; last?: Date }>([
    { $match: { customerId: new Types.ObjectId(String(customer._id)), status: { $ne: 'cancelled' }, ...branchAggMatch(user) } },
    { $group: { _id: null, count: { $sum: 1 }, total: { $sum: '$totalAmount' }, remaining: { $sum: { $cond: [{ $eq: ['$paymentType', 'bank_credit'] }, 0, '$remainingAmount'] } }, last: { $max: '$createdAt' } } },
  ]);

  // Xaridlar tarixi: nima, qachon, qaysi filialdan (filial login — faqat o'z filiali)
  const historyLimit = showAll ? HISTORY_MAX : HISTORY_LIMIT;
  const purchases = await Sale.find({ customerId: customer._id, ...branchFilter(user) })
    .sort({ createdAt: -1 })
    .limit(historyLimit + 1)
    .select('saleNo productSnapshot.name productSnapshot.imei productSnapshot.saleQuantity productSnapshot.unit branchId paymentType bankParts totalAmount remainingAmount status createdAt soldBy')
    .lean();
  const historyMore = purchases.length > historyLimit;
  // O'chirish faqat tarixsiz mijozda (filialdan qat'i nazar): sotuv, daftar yozuvi, bron
  const hasHistory = user.role === 'admin'
    ? !!(await Sale.exists({ customerId: customer._id })) || !!(await LedgerEntry.exists({ customerId: customer._id })) || !!(await Reservation.exists({ customerId: customer._id }))
    : true;
  const history = purchases.slice(0, historyLimit);
  const branchIds = [...new Set(history.map((s) => String(s.branchId)))];
  const branchName = new Map(
    (await Branch.find({ _id: { $in: branchIds } }).select('name').lean()).map((b) => [String(b._id), b.name]),
  );
  const h = c.history;

  // Daftar: mijozga bog'langan yoki shu telefon raqami bilan yozilgan qarzlar (eski yozuvlar ham)
  const ledger = canDaftar
    ? await LedgerEntry.find({
        ...branchFilter(user),
        $or: [{ customerId: customer._id }, { personPhone: normalizePhone(customer.phone) }],
      }).sort({ status: 1, dueDate: 1 }).limit(20).lean()
    : [];
  const k = d.sales.daftar;
  const photos = customerPhotos(customer);
  // Savora bahosi — qarz/nasiya/kredit tarixidan (filial login — o'z filiali)
  const rating = rateCustomer(await Sale.find({ customerId: customer._id, ...branchFilter(user) }).select(RATING_SALE_FIELDS).limit(500).lean());
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);

  return (
    <div className="cl-page">
      <BackLink href="/app/customers">{c.title}</BackLink>

      <div className="cl-profile">
        <aside className="cl-card cl-pcard" aria-label={c.profileAria}>
          <Avatar name={customer.fullName} photoUrl={customer.photoUrl} size="lg" />
          <h1 className="cl-pcard-name">{customer.fullName}</h1>
          {/* Savora bahosi — bosilsa sabablari (faktlar) ochiladi */}
          <details className={`cl-rate cl-rate--${rating.grade}`} id="rating">
            <summary><Pill tone={RATING_TONE[rating.grade]}>{c.rating.grades[rating.grade]}</Pill> <small>{c.rating.why}</small></summary>
            <ul>
              <li><span>{c.rating.lateNow}</span><b className="t-num">{rating.lateNow ? tr(c.rating.nDays, { n: rating.lateNow }) : c.rating.no}</b></li>
              <li><span>{c.rating.lateCount}</span><b className="t-num">{rating.lateCount ? tr(c.rating.nTimes, { n: rating.lateCount, max: rating.maxLate }) : c.rating.no}</b></li>
              <li><span>{c.rating.debt}</span><b className="t-num">{fmtMoney(rating.debt)} {d.common.sum}</b></li>
              <li><span>{c.rating.bought}</span><b className="t-num">{fmtMoney(rating.bought)} {d.common.sum}</b></li>
              <li><span>{c.rating.paid}</span><b className="t-num">{fmtMoney(rating.paid)} {d.common.sum}</b></li>
              <li><span>{c.rating.creditSales}</span><b className="t-num">{rating.creditSales}</b></li>
            </ul>
            <p>{c.rating.rule}</p>
          </details>
          {customer.createdAt && <small className="cl-pcard-since">{tr(c.since, { date: fmtDate(customer.createdAt) })}</small>}
          <SegmentBadges group={custGroup} tags={custTags} />

          <div className="cl-pcard-acts">
            <a href={`tel:${customer.phone}`} className="btn btn-tinted btn-with-icon"><Icon name="phone" size={16} /> {c.call}</a>
            <a href={`sms:${customer.phone}`} className="btn btn-tinted btn-with-icon"><Icon name="send" size={16} /> {c.sms}</a>
          </div>
          <Link href={`/app/customers/${String(customer._id)}/act`} className="btn btn-ghost btn-with-icon btn-full"><Icon name="clipboard" size={16} /> {c.act.open}</Link>
          {(stats?.remaining ?? 0) > 0 && (
            <Link href={`/app/customers/${String(customer._id)}/tabel`} className="btn btn-ghost btn-with-icon btn-full"><Icon name="qr" size={16} /> {c.tabel.open}</Link>
          )}

          <dl className="cl-plist">
            <div><dt><Icon name="phone" size={15} /> {d.common.phone}</dt><dd className="t-num">{customer.phone}</dd></div>
            <div><dt><Icon name="map" size={15} /> {c.address}</dt><dd>{customer.address || '—'}</dd></div>
            {customer.notes && <div><dt><Icon name="edit" size={15} /> {d.common.note}</dt><dd>{customer.notes}</dd></div>}
          </dl>

          <div className="cl-ptotals">
            <div><span>{c.salesCount}</span><b className="t-num">{stats?.count ?? 0}</b></div>
            <div><span>{c.totalAmount}</span><b className="t-num">{fmtMoney(stats?.total ?? 0)}</b></div>
            <div className={(stats?.remaining ?? 0) > 0 ? 'cl-ptotals--gold' : ''}><span>{c.remainingDebt}</span><b className="t-num">{fmtMoney(stats?.remaining ?? 0)}</b></div>
          </div>
          {stats?.last && <small className="cl-pcard-since">{tr(c.lastPurchase, { date: fmtDate(stats.last) })}</small>}
          {/* Mijoz rasmlari (yuz, pasport, hujjat) — bosilsa to'liq ochiladi */}
          {photos.length > 1 && (
            <ul className="cl-pphotos" aria-label={c.photosAria}>
              {photos.map((u, i) => (
                <li key={u}>
                  <a href={u} target="_blank" rel="noreferrer">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={u} alt={`${customer.fullName} — ${i + 1}`} loading="lazy" />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </aside>

        {canManage && <CustomerForm
          mode="edit"
          mediaEnabled={features.mediaUpload}
          initial={{
            id: String(customer._id),
            fullName: customer.fullName,
            phone: customer.phone,
            address: customer.address ?? '',
            notes: customer.notes ?? '',
            photoUrl: customer.photoUrl,
            photoUrls: customerPhotos(customer),
          }}
        />}
      </div>

      <section className="cl-card cl-pdaftar" aria-labelledby="cc-loy-h">
        <header className="cl-pdaftar-h">
          <div>
            <h2 id="cc-loy-h">{lt.title}</h2>
            {!loySettings.enabled && <small>{lt.programOff}</small>}
          </div>
        </header>
        <div className="cc-loy-body">
          <div className="cc-loy-kpis">
            <div className="cc-loy-kpi">
              <span>{lt.balance}</span>
              <b className={`t-num${balance < 0 ? ' cc-neg' : ''}`}>{fmtMoney(balance)}</b>
              {balance < 0 && <small>{lt.negativeHint}</small>}
            </div>
            <div className="cc-loy-kpi">
              <span>{lt.tier}</span>
              <b>{loy?.tier ? (loy.tierPercent > 0 ? tr(lt.tierValue, { pct: loy.tier.percent }) : tr(lt.tierOffByGroup, { pct: loy.tier.percent })) : lt.noTier}</b>
              {loy?.nextTier && (
                <>
                  <Progress value={loy.nextTier.minSpend > 0 ? loy.lifetimeSpend / loy.nextTier.minSpend : 0} tone="gold" label={lt.lifetime} />
                  <small>{tr(lt.nextTier, { pct: loy.nextTier.percent, sum: fmtMoney(Math.max(0, loy.nextTier.minSpend - loy.lifetimeSpend)) })}</small>
                </>
              )}
              {loySettings.tiers.length > 0 && <small>{lt.lifetime}: <span className="t-num">{fmtMoney(loy?.lifetimeSpend ?? 0)}</span></small>}
            </div>
            <div className="cc-loy-kpi">
              <span>{lt.cashback}</span>
              <b className="t-num">{loy?.cashbackPercent ?? 0}%</b>
              {loy?.groupName && <small>{lt.group}: {loy.groupName}</small>}
            </div>
            <div className="cc-loy-kpi">
              <span>{lt.cardNo}</span>
              <b className="t-num">{cardNo ?? lt.noCard}</b>
              {!cardNo && (canManage || canSegments) && <CardNoButton customerId={String(customer._id)} />}
            </div>
          </div>

          {(canSegments || canAdjust) && (
            <div className="cc-loy-cols">
              {canSegments && (
                <SegmentAssign customerId={String(customer._id)} groups={segGroups} tags={segTags} groupId={custGroup?.id} tagIds={custTags.map((x) => x.id)} />
              )}
              {canAdjust && <BonusAdjustForm customerId={String(customer._id)} />}
            </div>
          )}

          <div>
            <h3 className="cl-fsec-h" style={{ paddingTop: 4 }}>{lt.historyTitle}{loyEntries.length >= LOYALTY_HISTORY ? ` · ${tr(lt.historySub, { n: LOYALTY_HISTORY })}` : ''}</h3>
            {loyEntries.length === 0 ? (
              <p className="cl-phist-empty">{lt.historyEmpty}</p>
            ) : (
              <div className="cc-table-wrap">
                <table className="cc-table">
                  <thead>
                    <tr>
                      <th>{lt.colDate}</th>
                      <th>{lt.colKind}</th>
                      <th className="t-num">{lt.colAmount}</th>
                      <th>{lt.colSale}</th>
                      <th>{lt.colNote}</th>
                      <th>{lt.colBy}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loyEntries.map((e) => (
                      <tr key={String(e._id)}>
                        <td className="t-num">{e.createdAt ? fmtDateTime(e.createdAt) : '—'}</td>
                        <td>{lt.kinds[e.kind] ?? e.kind}</td>
                        <td className={`t-num ${e.amount < 0 ? 'cc-neg' : 'cc-pos'}`}>{e.amount > 0 ? '+' : '−'}{fmtMoney(Math.abs(e.amount))}</td>
                        <td>{e.saleId ? <Link href={`/app/sales/${String(e.saleId)}`}>№ {e.saleNo ?? '—'}</Link> : '—'}</td>
                        <td>{e.note || '—'}</td>
                        <td>{e.by}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="cl-card cl-pdaftar" aria-labelledby="cl-phist-h">
        <header className="cl-pdaftar-h">
          <div>
            <h2 id="cl-phist-h">{h.title}</h2>
            <small>{h.sub}</small>
          </div>
        </header>
        {history.length === 0 ? (
          <p className="cl-phist-empty">{h.empty}</p>
        ) : (
          <ul className="cl-lcol-list" aria-label={h.listAria}>
            {history.map((s) => {
              const cancelled = s.status === 'cancelled';
              // Bank krediti: qoldiq — bank zimmasida (mijoz qarzi emas); bank + nasiya/qarz — faqat mijoz qismi
              const rest = s.paymentType === 'bank_credit' ? 0 : s.remainingAmount;
              const qty = s.productSnapshot?.saleQuantity;
              const bankPay = s.paymentType !== 'bank_credit' && bankPartsTotal(s.bankParts) > 0;
              return (
                <li key={String(s._id)} className={`cl-lentry${cancelled ? ' cl-lentry--done' : ''}`}>
                  <div className="cl-lentry-main">
                    <b className="cl-row-name">
                      <Link href={`/app/sales/${String(s._id)}`}>{s.productSnapshot?.name ?? '—'}</Link>
                      {qty && qty !== 1 ? <span className="cl-phist-qty"> × {qtyWithUnit(qty, s.productSnapshot?.unit, d.stock.fields.units)}</span> : null}
                    </b>
                    <small className="cl-row-sub">
                      <span className="t-num">{s.createdAt ? fmtDateTime(s.createdAt) : '—'}</span>
                      {' · '}<Icon name="building" size={12} /> {branchName.get(String(s.branchId)) ?? '—'}
                    </small>
                    <div className="cl-lentry-tags">
                      <small>{bankPay ? (s.paymentType === 'debt' ? d.sales.bankDebtShort : d.sales.bankNasiyaShort) : d.sales.paymentTypes[s.paymentType]}</small>
                      <small className="t-num">№ {s.saleNo}</small>
                      {s.soldBy && <small>{tr(h.by, { name: s.soldBy })}</small>}
                    </div>
                  </div>
                  <div className="cl-lentry-side">
                    <b className="cl-row-amt t-num">{fmtMoney(s.totalAmount)}</b>
                    {cancelled
                      ? <Pill tone="mut">{d.sales.saleStatus.cancelled}</Pill>
                      : rest > 0
                        ? <Pill tone="warn">{tr(h.rest, { sum: fmtMoney(rest) })}</Pill>
                        : <Pill tone="ok">{d.sales.saleStatus.paid}</Pill>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {(historyMore || showAll) && history.length > 0 && (
          <footer className="cl-phist-foot">
            <small>{tr(h.shownLast, { n: history.length })}</small>
            {historyMore && !showAll && (
              <Link href={`/app/customers/${String(customer._id)}?all=1`} className="btn btn-ghost btn-sm" scroll={false}>{h.showAll}</Link>
            )}
          </footer>
        )}
      </section>

      {ledger.length > 0 && (
        <section className="cl-card cl-pdaftar" aria-labelledby="cl-pdaftar-h">
          <header className="cl-pdaftar-h">
            <div>
              <h2 id="cl-pdaftar-h">{k.custTitle}</h2>
              <small>{k.custSub}</small>
            </div>
            <Link href="/app/daftar" className="btn btn-ghost btn-sm">{k.title} <Icon name="chevron" size={14} className="cl-pdaftar-go" /></Link>
          </header>
          <ul className="cl-lcol-list">
            {ledger.map((e) => {
              const open = e.status === 'open';
              const due = new Date(e.dueDate); due.setHours(0, 0, 0, 0);
              const lateDays = open ? Math.round((todayStart.getTime() - due.getTime()) / 86400000) : 0;
              return (
                <li key={String(e._id)} className={`cl-lentry${open ? '' : ' cl-lentry--done'}`}>
                  <div className="cl-lentry-main">
                    <b className="cl-row-name">{e.type === 'given' ? k.iGave : k.iTook}</b>
                    <small className="cl-row-sub">
                      {tr(k.returnDate, { date: fmtDate(e.dueDate) })}
                      {e.note ? ` · ${e.note}` : ''}
                    </small>
                  </div>
                  <div className="cl-lentry-side">
                    <b className="cl-row-amt t-num">{fmtMoney(open ? ledgerRemaining(e) : e.amount)}</b>
                    {open
                      ? lateDays > 0
                        ? <Pill tone="bad">{tr(plural(lateDays, d.sales.nDaysLate), { n: lateDays })}</Pill>
                        : <Pill tone={e.type === 'given' ? 'ok' : 'warn'}>{e.type === 'given' ? k.collect : k.giveBack}</Pill>
                      : <Pill tone="mut">{k.closed}</Pill>}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* O'chirish — faqat egasi; tarixi bor mijoz o'chirilmaydi (server ham tekshiradi) */}
      {user.role === 'admin' && canManage && (
        <DeleteCustomerBox customerId={String(customer._id)} name={customer.fullName} blocked={hasHistory} />
      )}
    </div>
  );
}
