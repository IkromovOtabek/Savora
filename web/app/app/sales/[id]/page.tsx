import { notFound, redirect } from 'next/navigation';
import { percentOff, saleListPrice } from '@/lib/posCart';
import { methodOf } from '@/lib/payMethods';
import Link from 'next/link';
import BackLink from '@/components/ui/BackLink';
import Icon from '@/components/icons/Icon';
import { getTenantSession } from '@/lib/tenantSession';
import { isImeiEnabled } from '@/lib/features';
import { fmtDate, fmtDateTime, fmtMoney } from '@/lib/format';
import { computeDebtInfo } from '@/lib/debts';
import { bankPartsTotal, isBankDebt, isBankNasiya, saleBankParts } from '@/lib/bankCredit';
import { computeInstallmentPlan, normInstallmentUnit, type InstallmentUnit } from '@/lib/installment';
import InstallmentPlan from '@/components/tenant/InstallmentPlan';
import SalePaymentForm from '@/components/tenant/SalePaymentForm';
import CancelSaleButton from '@/components/tenant/CancelSaleButton';
import ReturnSaleForm from '@/components/tenant/ReturnSaleForm';
import EditPaymentButton from '@/components/tenant/EditPaymentButton';
import { localDateKey } from '@/lib/gs1';
import { canEditPayments, isDownPayment, paymentDateRange } from '@/lib/sales/editPayment';
import EditSaleForm from '@/components/tenant/EditSaleForm';
import type { ISaleEditChange } from '@/lib/models/tenant/Sale';
import { qtyStep } from '@/lib/qty';
import { sellableInfo } from '@/lib/productKinds';
import SaleReviewTrigger from '@/components/tenant/SaleReviewTrigger';
import Tilt from '@/components/ui/Tilt';
import { Types } from 'mongoose';
import { branchFilter } from '@/lib/branchScope';
import { loadUserPermissions, saleViewScope } from '@/lib/permissionGuard';
import { getDict } from '@/lib/i18n/server';
import { plural, tr, qtyWithUnit } from '@/lib/i18n/fmt';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.sales.detail.metaTitle };
}

/** Tahrir tarixi qiymati: narx — so'm, sana — kun, bo'sh — «yo'q» */
function editValueOf(c: ISaleEditChange, side: 'from' | 'to', none: string, sum: string, types: Record<string, string>, units: Record<InstallmentUnit, { name: string }>): string {
  const v = c[side] ?? '';
  if (!v) return none;
  if (c.field === 'paymentType') return types[v] ?? v;
  if (c.field === 'totalAmount' || c.field === 'payment') return `${fmtMoney(Number(v))} ${sum}`;
  if (c.field === 'installmentUnit') return units[normInstallmentUnit(v)].name;
  // Kun kaliti (YYYY-MM-DD) — vaqt mintaqasi surmasin
  if (c.field === 'firstPay' || c.field === 'paymentDate') return v.split('-').reverse().join('.');
  if (c.field === 'dueDate') return fmtDate(new Date(v));
  return c.field === 'notes' ? `«${v}»` : v;
}

const RING_R = 40;
const RING_C = 2 * Math.PI * RING_R;

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase();
}

export default async function SaleDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const { user, Sale, Product, CreditBank, org, features } = await getTenantSession();
  const d = await getDict();
  const k = d.sales.detail;
  if (!Types.ObjectId.isValid(id)) notFound();

  const perms = await loadUserPermissions(user);
  // «Sotuvlarni ko'rish» yo'q bo'lsa — faqat o'zi qilgan sotuv (sotuvdan keyingi chek uchun)
  const scope = saleViewScope(user, perms);
  if (!scope) redirect(`/app/locked?p=${encodeURIComponent('sales.view')}`);
  // Filial login faqat o'z filiali sotuvini ko'radi
  const sale = await Sale.findOne({ _id: id, ...branchFilter(user), ...scope }).lean();
  if (!sale) notFound();

  // Bitta xariddagi boshqa tovarlar (kassa savatchasi yoki bir nechta tovarli kredit/qarz sotuvi)
  const siblings = sale.checkoutId
    ? await Sale.find({ checkoutId: sale.checkoutId, ...branchFilter(user), ...scope })
        .select('saleNo productSnapshot.name productSnapshot.imei totalAmount status')
        .sort({ saleNo: 1 })
        .limit(50)
        .lean()
    : [];

  const isBank = sale.paymentType === 'bank_credit';
  // Bank krediti: pulni bank o'tkazadi — Kredit kassada bank bo'yicha yoziladi, sotuvga to'lov qo'shilmaydi
  const canPay = sale.status === 'partial' && !isBank && perms.has('payment.accept');
  const bankParts = saleBankParts(sale);
  // Bank krediti + nasiya: banklar qismi Kredit kassada, sotuv qoldig'i — faqat mijoz nasiyasi
  const bankNasiya = isBankNasiya(sale);
  // Bank krediti + qarz: banklar qismi Kredit kassada, sotuv qoldig'i — mijozning bir martalik qarzi
  const bankDebt = isBankDebt(sale);
  const bankSplit = bankNasiya || bankDebt;
  // Chegirma bazasi: mijoz to'lagan pul + bonus bilan to'langan qism, yaxlitlashsiz — bonus va yaxlitlash chegirma emas
  const discBase = sale.totalAmount + (sale.bonusRedeemed ?? 0) - (sale.roundingAdjustment ?? 0);
  const listPrice = saleListPrice({ totalAmount: discBase, discount: sale.discount, listTotal: sale.listTotal });
  const customerTotal = bankSplit ? Math.max(0, sale.totalAmount - bankPartsTotal(bankParts)) : sale.totalAmount;
  const payLabel = bankNasiya ? d.sales.bankNasiya : bankDebt ? d.sales.bankDebt : d.sales.paymentTypesFull[sale.paymentType];
  const canCancel = perms.has('sale.cancel') && sale.status !== 'cancelled';
  // Qisman qaytarish — bir nechta dona sotilganda (bank kreditida emas)
  // Qisman qaytarish: qaytarishdan keyin ham nimadir qolishi kerak (dona — 2+, kg — 0,001 dan ko'p)
  const canReturn = perms.has('sale.return') && sale.status !== 'cancelled' && sale.paymentType !== 'bank_credit' && !bankSplit && (sale.productSnapshot.saleQuantity ?? 1) > qtyStep(sale.productSnapshot.unit);
  const returns = sale.returns ?? [];
  // Tahrirlash (modal): barcha turlarda mijoz, tovar, summa, muddatlar, izoh — «sale.edit»; summani qo'lda — «sale.editPrice»
  const canEdit = perms.has('sale.edit') && sale.status !== 'cancelled';
  // To'lov summasini tuzatish — pul bilan bog'liq, narx huquqi ham kerak (lib/sales/editPayment)
  const canEditPay = canEdit && perms.has('sale.editPrice') && canEditPayments(sale);
  const edits = [...(sale.edits ?? [])].reverse();
  // Tovarni almashtirish: sotuv filialidagi omborda bor tovarlar (markirovkali sotuvda — yo'q)
  const swapBlocked = (sale.markingKeys?.length ?? 0) > 0;
  const swapSource = canEdit && !swapBlocked
    ? await Product.find({ ...branchFilter(user), branchId: sale.branchId, status: 'in_stock', _id: { $ne: sale.productId } })
        .select('name imei barcode salePrice trackQuantity quantity soldQuantity unit kind bundleItems status')
        .sort({ name: 1 })
        .limit(3000)
        .lean()
    : [];
  const sellOf = await sellableInfo(Product, swapSource);
  const swapProducts = swapSource.map((x) => ({
    id: String(x._id), name: x.name, imei: x.imei || undefined, barcode: x.barcode || undefined, salePrice: x.salePrice,
    tracked: sellOf(x).tracked, available: sellOf(x).available, unit: x.unit ?? null,
  }));
  const payDayRange = (i: number) => {
    const r = paymentDateRange(sale, i);
    return { minDay: localDateKey(r.from), maxDay: localDateKey(r.to) };
  };
  const editValue = (c: ISaleEditChange, side: 'from' | 'to') => editValueOf(c, side, d.sales.editForm.none, d.common.sum, d.sales.editForm.typeCodes, d.sales.periods);
  // Turni almashtirish (lib/saleTypeChange): «sale.editPrice» bilan; dona qaytarilgan sotuvda — yo'q
  const typeChangeOn = canEdit && perms.has('sale.editPrice') && !returns.some((r) => r.kind !== 'price');
  const typeKinds = (['cash', 'debt', 'installment', 'bank_credit'] as const).filter((k) =>
    k === 'installment' ? !!(features.nasiya || features.variant) : k === 'bank_credit' ? !!features.creditKassa : true);
  const typeBanks = typeChangeOn && features.creditKassa
    ? (await CreditBank.find({ active: true }).select('name').sort({ name: 1 }).lean()).map((b) => b.name)
    : [];

  // Nasiya (variant) sotuvi bo'lsa — oylik to'lov jadvali
  // Bekor qilingan sotuvda jadval (navbatdagi oy, keyingi to'lov) ko'rsatilmaydi — to'lov kutilmaydi
  const plan = sale.paymentType === 'installment' && sale.status !== 'cancelled' ? computeInstallmentPlan(sale) : null;

  const cancelled = sale.status === 'cancelled';
  const pct = customerTotal > 0 ? Math.min(100, Math.round((sale.paidAmount / customerTotal) * 100)) : 100;
  const debtInfo = !isBank && (sale.dueDate || sale.installmentMonths) && sale.remainingAmount > 0 ? computeDebtInfo(sale) : null;
  const customerName = sale.customerSnapshot?.fullName;
  const customerPhone = sale.customerSnapshot?.phone;
  const qty = sale.productSnapshot.saleQuantity ?? 1;
  // Qarz muddati yorlig'i — lib/debts holatidan joriy tilda
  const debtLabel = !debtInfo ? '' : debtInfo.daysLeft === null ? d.sales.debtLabel.noDate
    : debtInfo.daysLeft < 0 ? tr(plural(-debtInfo.daysLeft, d.sales.nDaysLate), { n: -debtInfo.daysLeft })
    : debtInfo.daysLeft === 0 ? d.sales.debtLabel.dueToday
    : tr(plural(debtInfo.daysLeft, d.sales.nDaysLeft), { n: debtInfo.daysLeft });
  /** Avtomatik to'lov izohlari (DB'da o'zbekcha) — joriy tilda ko'rsatiladi */
  const payNote = (note?: string) => note === "Naqd to'lov" ? d.sales.paymentNotes.cash
    : note === "Boshlang'ich to'lov" ? d.sales.paymentNotes.down
    : note || d.common.payment;
  const heroCls = cancelled ? ' sl-hero--cancelled' : sale.paymentType === 'installment' ? ' sl-hero--installment' : '';

  return (
    <>
      <div className="t-page-head">
        <div>
          <BackLink href="/app/sales">{k.allSales}</BackLink>
          <h1 className="t-page-title">{sale.saleNo}</h1>
          <p className="t-page-sub">
            {fmtDateTime(sale.createdAt!)} · {sale.soldBy}
            {sale.seller ? ` · ${d.sales.rules.seller}: ${sale.seller}` : ''}
            {sale.roundingAdjustment ? ` · ${d.sales.rules.rounding}: ${sale.roundingAdjustment > 0 ? '+' : '−'}${Math.abs(sale.roundingAdjustment).toLocaleString('uz-UZ')}` : ''}
          </p>
          <div className="sl-head-pills">
            <span className={`sl-pill sl-pill--${sale.status}`}><span className="sl-dot" />{d.sales.saleStatus[sale.status]}</span>
            <span className={`sl-pill sl-pill--${sale.paymentType}`}>{payLabel}</span>
          </div>
        </div>
        <div className="t-page-actions sl-head-actions">
          {canPay && (
            <a href="#tolov" className="btn btn-primary btn-with-icon">
              <Icon name="wallet" size={16} />
              {k.acceptShort}
            </a>
          )}
          {canEdit && (
            <a href="#tahrir" className="btn btn-ghost btn-with-icon">
              <Icon name="edit" size={16} />
              {d.sales.editForm.open}
            </a>
          )}
          {!cancelled && (
            <Link href={`/app/sales/${id}/receipt`} className="btn btn-ghost btn-with-icon" target="_blank">
              <Icon name="clipboard" size={16} />
              {k.receipt}
            </Link>
          )}
        </div>
      </div>

      {sp?.created === '1' && (
        <>
          <div className="t-note t-note--info">{k.created}</div>
          <SaleReviewTrigger saleId={id} />
        </>
      )}

      <div className="sl-detail">
        <div className="sl-detail-main">
          <Tilt stack className={`sl-hero${heroCls}`} max={5}>
            <div className="sl-hero-in" role="group" aria-label={k.paymentStatusAria}>
              <div className="sl-hero-top">
                <div className="sl-hero-sum">
                  <span className="sl-hero-l">{k.totalSum}</span>
                  <span className="sl-hero-v ux-z">{fmtMoney(sale.totalAmount)} <small>{d.common.sum}</small></span>
                  <span className="sl-hero-sub">
                    {qty !== 1 ? `${qtyWithUnit(qty, sale.productSnapshot.unit, d.stock.fields.units)} × ${fmtMoney(Math.round(sale.totalAmount / qty))} ${d.common.sum}` : sale.productSnapshot.name}
                  </span>
                  {/* Asl narx → berilgan narx, chegirma foizi (qator narxi tushirilgan / kassa chegirmasi) */}
                  {listPrice > discBase && (
                    <span className="sl-hero-sub sl-hero-disc">
                      {tr(k.listPriceLine, { list: fmtMoney(listPrice), sum: fmtMoney(listPrice - discBase), pct: percentOff(listPrice, discBase) })}
                    </span>
                  )}
                </div>
                <div className="sl-ring ux-z" role="img" aria-label={tr(k.pctPaid, { pct })}>
                  <svg viewBox="0 0 100 100">
                    <circle className="sl-ring-track" cx="50" cy="50" r={RING_R} fill="none" strokeWidth="9" />
                    <circle
                      className="sl-ring-fill"
                      cx="50" cy="50" r={RING_R} fill="none" strokeWidth="9"
                      strokeDasharray={RING_C}
                      strokeDashoffset={RING_C * (1 - pct / 100)}
                    />
                  </svg>
                  <span className="sl-ring-txt"><span><b>{pct}%</b><small>{k.paidWord}</small></span></span>
                </div>
              </div>
              <div className="sl-hero-grid">
                <div className="sl-hero-cell">
                  <span>{d.common.paid}</span>
                  <strong>{fmtMoney(sale.paidAmount)}</strong>
                </div>
                <div className="sl-hero-cell">
                  <span>{isBank ? d.sales.newSale.viaBank : d.common.remaining}</span>
                  <strong>{fmtMoney(isBank ? bankParts.reduce((a, p) => a + p.amount, 0) : sale.remainingAmount)}</strong>
                </div>
                <div className="sl-hero-cell">
                  <span>{plan ? d.sales.periods[plan.unit].payment : k.term}</span>
                  <strong>
                    {plan ? fmtMoney(plan.monthly) : sale.dueDate ? fmtDate(sale.dueDate) : '—'}
                  </strong>
                </div>
              </div>
            </div>
          </Tilt>

          {cancelled && sale.cancelledAt && (
            <section className="sl-card sl-cancel" aria-label={d.sales.cancel.cancelledTitle}>
              <div className="sl-cancelled-box">
                <span className="sl-pay-ic sl-pay-ic--return" aria-hidden><Icon name="close" size={16} /></span>
                <div>
                  <b>{d.sales.cancel.cancelledTitle}</b>
                  <span>{tr(d.sales.cancel.cancelledLine, { date: fmtDateTime(sale.cancelledAt), by: sale.cancelledBy ?? '—' })}</span>
                  <strong>
                    {(sale.cancelRefund ?? 0) > 0
                      ? tr(d.sales.cancel.refundedLine, { sum: fmtMoney(sale.cancelRefund ?? 0) })
                      : d.sales.cancel.noRefundLine}
                  </strong>
                </div>
              </div>
            </section>
          )}

          {plan && (
            <div id="tolov">
              <InstallmentPlan plan={plan} saleId={String(sale._id)} canPay={canPay} />
            </div>
          )}

          <section className="sl-card" aria-labelledby="sl-pays-h">
            <div className="sl-card-head">
              <h2 id="sl-pays-h">{k.paymentsHistory}</h2>
              <small>{tr(d.common.nPcs, { n: sale.payments.length })}</small>
            </div>
            {sale.payments.length === 0 ? (
              <div className="sl-empty" style={{ padding: '20px 18px 26px' }}>
                <p>{k.noPayments}</p>
              </div>
            ) : (
              <ul className="sl-pays">
                {sale.payments.map((p, i) => {
                  const pid = (p as { _id?: unknown })._id;
                  return (
                    <li key={i} className="sl-pay">
                      <span className="sl-pay-ic" aria-hidden><Icon name="check" size={16} /></span>
                      <div className="sl-pay-main">
                        <b>{payNote(p.note)}</b>
                        <span>{fmtDateTime(p.paidAt)} · {d.sales.payMethods[methodOf(p)]}{p.recordedBy ? ` · ${p.recordedBy}` : ''}</span>
                      </div>
                      <span className="sl-pay-amt">+{fmtMoney(p.amount)}</span>
                      {/* To'lov cheki — nima uchun, qaysi oy, qoldiq (sotuv cheki alohida) */}
                      {pid != null && !cancelled && (
                        <div className="sl-pay-acts">
                          {canEditPay && (
                            <EditPaymentButton
                              saleId={id}
                              paymentId={String(pid)}
                              amount={p.amount}
                              label={payNote(p.note)}
                              when={fmtDateTime(p.paidAt)}
                              day={localDateKey(new Date(p.paidAt))}
                              {...payDayRange(i)}
                              remaining={sale.remainingAmount}
                              months={plan && !isDownPayment(sale, p) ? { unit: plan.unit, amounts: plan.schedule.map((x) => x.amount), paid: Math.max(0, plan.paid - plan.down) } : null}
                            />
                          )}
                          <Link
                            href={`/app/sales/${id}/payment/${String(pid)}`}
                            target="_blank"
                            className="sl-pay-rc"
                            aria-label={`${k.receipt}: ${payNote(p.note)}`}
                            title={k.receipt}
                          >
                            <Icon name="clipboard" size={15} />
                          </Link>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {returns.length > 0 && (
            <section className="sl-card" aria-labelledby="sl-returns-h">
              <div className="sl-card-head">
                <h2 id="sl-returns-h">{d.sales.returnForm.historyTitle}</h2>
                <small>{tr(d.common.nPcs, { n: returns.length })}</small>
              </div>
              <ul className="sl-pays">
                {returns.map((r, i) => (
                  <li key={i} className="sl-pay">
                    <span className="sl-pay-ic sl-pay-ic--return" aria-hidden><Icon name="repeat" size={16} /></span>
                    <div className="sl-pay-main">
                      <b>
                        {r.kind === 'price'
                          ? tr(d.sales.returnForm.priceLine, { sum: fmtMoney(r.amount) })
                          : tr(d.sales.returnForm.historyLine, { n: qtyWithUnit(r.qty, sale.productSnapshot.unit, d.stock.fields.units), sum: fmtMoney(r.amount) })}
                      </b>
                      <span>
                        {fmtDateTime(r.returnedAt)} · {r.by}
                        {r.refundAmount > 0 ? ` · ${tr(d.sales.returnForm.refundLine, { sum: fmtMoney(r.refundAmount) })}` : ''}
                        {r.debtReduced > 0 ? ` · ${tr(d.sales.returnForm.debtLine, { sum: fmtMoney(r.debtReduced) })}` : ''}
                        {r.reason ? ` · ${r.reason}` : ''}
                      </span>
                    </div>
                    <span className="sl-pay-amt sl-pay-amt--return">−{fmtMoney(r.amount)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {edits.length > 0 && (
            <section className="sl-card" aria-labelledby="sl-edits-h">
              <div className="sl-card-head">
                <h2 id="sl-edits-h">{d.sales.editForm.historyTitle}</h2>
                <small>{tr(d.common.nPcs, { n: edits.length })}</small>
              </div>
              <ul className="sl-edit-log">
                {edits.map((e, i) => (
                  <li key={i}>
                    <small>{fmtDateTime(e.at)} · {e.by}</small>
                    {e.changes.map((c, j) => <span key={j}><b>{d.sales.editForm.fields[c.field]}:</b> {editValue(c, 'from')} → {editValue(c, 'to')}</span>)}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <aside className="sl-detail-side">
          <section className="sl-card" aria-labelledby="sl-cust-h">
            <div className="sl-card-head"><h2 id="sl-cust-h">{d.common.customer}</h2></div>
            {customerName || customerPhone ? (
              <div className="sl-person">
                <span className="sl-av" aria-hidden>{initials(customerName ?? '')}</span>
                <div>
                  {/* Mijoz kartochkasi — xaridlar tarixi (nima, qachon, qaysi filialdan) */}
                  {sale.customerId && perms.has('customers.view')
                    ? <b><Link href={`/app/customers/${String(sale.customerId)}`} className="sl-person-link">{customerName ?? '—'}</Link></b>
                    : <b>{customerName ?? '—'}</b>}
                  {customerPhone ? <a href={`tel:${customerPhone}`}>{customerPhone}</a> : <small>{d.sales.noPhone}</small>}
                </div>
              </div>
            ) : (
              <div className="sl-person">
                <span className="sl-av sl-av--cancelled" aria-hidden><Icon name="user" size={18} /></span>
                <div><b>{k.unknownCustomer}</b><small>{k.cashNoCustomer}</small></div>
              </div>
            )}
          </section>

          <section className="sl-card" aria-labelledby="sl-prod-h">
            <div className="sl-card-head"><h2 id="sl-prod-h">{k.productAndPayment}</h2></div>
            <ul className="sl-kv">
              <li><span>{d.common.product}</span><Link href={`/app/products/${sale.productId}`}>{sale.productSnapshot.name}</Link></li>
              {sale.productSnapshot.imei && <li><span>{isImeiEnabled(org) ? k.imeiCode : d.stock.detail.code}</span><code>{sale.productSnapshot.imei}</code></li>}
              {qty !== 1 && <li><span>{k.qty}</span><span>{qtyWithUnit(qty, sale.productSnapshot.unit, d.stock.fields.units)}</span></li>}
              <li><span>{d.sales.paymentType}</span><span>{payLabel}</span></li>
              {/* Bank krediti: har bank o'z ulushi bilan (bir nechta bo'lishi mumkin) */}
              {bankParts.map((p) => (
                <li key={p.bankName}><span>{k.bank}</span><span>{p.bankName} · {fmtMoney(p.amount)} {d.common.sum}</span></li>
              ))}
              {(isBank || bankSplit) && !cancelled && (
                <li><span /><Link href="/app/kredit-kassa">{k.bankMoneyInKassa} →</Link></li>
              )}
              {bankNasiya && <li><span>{d.sales.newSale.restInstallment}</span><span>{fmtMoney(customerTotal - (sale.downPayment ?? 0))} {d.common.sum}</span></li>}
              {sale.installmentMonths && <li><span>{d.common.installment}</span><span>{tr(d.sales.periods[normInstallmentUnit(sale.installmentUnit)].count, { n: sale.installmentMonths })}</span></li>}
              {sale.payDay && <li><span>{d.sales.newSale.payDayLabel}</span><span>{tr(d.sales.newSale.payDayEvery, { n: sale.payDay })}</span></li>}
              {debtInfo?.dueDate && (
                <li>
                  <span>{d.sales.dueDate}</span>
                  <span className={debtInfo.state === 'overdue' ? 'sl-danger-txt' : undefined}>
                    {fmtDate(debtInfo.dueDate)} · {debtLabel}
                  </span>
                </li>
              )}
              {sale.notes && <li><span>{d.common.note}</span><span>{sale.notes}</span></li>}
            </ul>
          </section>

          {siblings.length > 1 && (
            <section className="sl-card" aria-labelledby="sl-checkout-h">
              <div className="sl-card-head">
                <h2 id="sl-checkout-h">{k.sameCheckout}</h2>
                <small>{tr(d.common.nPcs, { n: siblings.length })}</small>
              </div>
              <ul className="sl-kv">
                {siblings.map((x) => (
                  <li key={String(x._id)}>
                    {String(x._id) === id ? (
                      <b>{x.productSnapshot.name}</b>
                    ) : (
                      <Link href={`/app/sales/${x._id}`}>{x.productSnapshot.name}</Link>
                    )}
                    <span className={x.status === 'cancelled' ? 'sl-danger-txt' : undefined}>{fmtMoney(x.totalAmount)} {d.common.sum}</span>
                  </li>
                ))}
                <li>
                  <span>{k.checkoutTotal}</span>
                  <b>{fmtMoney(siblings.filter((x) => x.status !== 'cancelled').reduce((s, x) => s + x.totalAmount, 0))} {d.common.sum}</b>
                </li>
              </ul>
            </section>
          )}

          {/* Nasiya sotuvida to'lov oy kataklariga bosib qo'shiladi; boshqa qarzlarda esa forma orqali */}
          {canPay && !plan && (
            <div id="tolov">
              <SalePaymentForm saleId={String(sale._id)} remaining={sale.remainingAmount} />
            </div>
          )}
          {canEdit && (
            <EditSaleForm
              saleId={String(sale._id)}
              customer={{ id: sale.customerId ? String(sale.customerId) : '', name: customerName ?? '', phone: customerPhone ?? '' }}
              notes={sale.notes ?? ''}
              dueDate={sale.dueDate ? new Date(sale.dueDate).toISOString().slice(0, 10) : ''}
              totalAmount={sale.totalAmount}
              paidAmount={sale.paidAmount}
              remainingAmount={sale.remainingAmount}
              paymentType={sale.paymentType}
              canEditPrice={perms.has('sale.editPrice')}
              downPayment={sale.paymentType === 'installment' ? plan?.down ?? computeInstallmentPlan({ ...sale, installmentMonths: 1 })?.down ?? 0 : 0}
              installmentMonths={sale.installmentMonths ?? 0}
              installmentUnit={normInstallmentUnit(sale.installmentUnit)}
              firstPay={plan ? localDateKey(plan.schedule[0].dueDate) : ''}
              saleDay={localDateKey(new Date(sale.createdAt ?? Date.now()))}
              payDay={sale.payDay ?? 0}
              checkoutItems={Math.max(1, siblings.length)}
              swapProducts={swapProducts}
              swapBlocked={swapBlocked}
              saleQty={sale.productSnapshot.saleQuantity ?? 1}
              saleUnit={sale.productSnapshot.unit ?? null}
              bank={bankPartsTotal(saleBankParts(sale))}
              typeChange={typeChangeOn ? { kinds: [...typeKinds], banks: typeBanks } : null}
            />
          )}
          {canReturn && (
            <div id="qaytarish">
              <ReturnSaleForm saleId={String(sale._id)} qty={sale.productSnapshot.saleQuantity ?? 1} unit={sale.productSnapshot.unit ?? null} totalAmount={sale.totalAmount} />
            </div>
          )}
          {canCancel && (
            <div id="bekor">
              <CancelSaleButton saleId={String(sale._id)} saleNo={sale.saleNo} refund={Math.max(0, sale.paidAmount)} />
            </div>
          )}
        </aside>
      </div>
    </>
  );
}
