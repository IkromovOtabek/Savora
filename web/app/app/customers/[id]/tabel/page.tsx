import { notFound } from 'next/navigation';
import { headers } from 'next/headers';
import { Types } from 'mongoose';
import { toString as qrSvg } from 'qrcode';
import { getTenantSession } from '@/lib/tenantSession';
import { branchFilter } from '@/lib/branchScope';
import { computeInstallmentPlan } from '@/lib/installment';
import { newCheckoutId, receiptPath } from '@/lib/receiptLink';
import { fmtDate, fmtMoney } from '@/lib/format';
import BackLink from '@/components/ui/BackLink';
import PrintButton from '@/components/ui/PrintButton';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import '@/components/tenant/styles/clients.css';

export async function generateMetadata() {
  return { title: (await getDict()).crm.customers.tabel.metaTitle };
}

/** Qarz/nasiyada qo'lda to'ldiriladigan bo'sh qatorlar soni (jadvalsiz sotuv) */
const BLANK_ROWS = 6;

/** Sahifa ochilgan manzil (QR — mijoz telefonida ochiladigan ommaviy chek) */
async function requestOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3000';
  const proto = h.get('x-forwarded-proto') ?? (/^(localhost|127\.|\[::1\])/.test(host) ? 'http' : 'https');
  return `${proto}://${host}`;
}

/**
 * Mijoz to'lov tabeli (chop etish uchun): har bir faol nasiya / qarz / kredit sotuvi —
 * har oy qaysi sanada qancha to'lanadi, to'langani, qo'lda yoziladigan bo'sh ustunlar va QR
 * (skanerlansa — shu sotuvning ommaviy cheki: qoldiq va jadval jonli ko'rinadi).
 */
export default async function CustomerTabelPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!Types.ObjectId.isValid(id)) notFound();
  const { Customer, Sale, user, org } = await getTenantSession();
  const customer = await Customer.findById(id).lean();
  if (!customer) notFound();
  const d = await getDict();
  const t = d.crm.customers.tabel;

  const sales = await Sale.find({
    ...branchFilter(user),
    customerId: customer._id,
    status: 'partial',
    remainingAmount: { $gt: 0 },
    paymentType: { $in: ['installment', 'debt', 'bank_credit'] },
  }).sort({ createdAt: 1 }).limit(30).lean();

  // QR uchun ommaviy chek kaliti — eski sotuvlarda yo'q bo'lsa bir marta beriladi (tasodifiy, faqat havola uchun)
  const missing = sales.filter((s) => !s.checkoutId);
  for (const s of missing) {
    s.checkoutId = newCheckoutId();
    await Sale.updateOne({ _id: s._id, checkoutId: { $exists: false } }, { $set: { checkoutId: s.checkoutId } });
  }
  const origin = await requestOrigin();
  const qrs = await Promise.all(sales.map(async (s) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    await qrSvg(`${origin}${receiptPath(String(org._id), s.checkoutId!)}`, { type: 'svg', errorCorrectionLevel: 'M', margin: 0, color: { dark: '#000000', light: '#ffffff' } }),
  )}`));

  return (
    <div className="cl-page act-page">
      <div className="no-print act-top">
        <BackLink href={`/app/customers/${id}`}>{customer.fullName}</BackLink>
        {sales.length > 0 && <PrintButton label={t.print} />}
      </div>

      {sales.length === 0 ? (
        <article className="cl-card act-doc"><p className="act-empty">{t.empty}</p></article>
      ) : sales.map((s, i) => {
        const plan = s.paymentType === 'installment' ? computeInstallmentPlan(s) : null;
        const typeLabel = d.sales.paymentTypes[s.paymentType] ?? s.paymentType;
        const payDay = plan?.unit === 'month' ? plan.schedule[0]?.dueDate.getDate() : undefined;
        return (
          <article key={String(s._id)} className="cl-card act-doc tb-doc">
            <header className="act-head">
              <div>
                <h1>{t.title}</h1>
                <p>{tr(t.asOf, { date: fmtDate(new Date()) })}</p>
              </div>
              <figure className="tb-qr">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={qrs[i]} alt={t.qrAlt} width={92} height={92} />
                <figcaption>{t.qrHint}</figcaption>
              </figure>
            </header>

            <dl className="tb-meta">
              <div><dt>{t.shop}</dt><dd>{org.name}{org.phone ? ` · ${org.phone}` : ''}</dd></div>
              <div><dt>{t.customer}</dt><dd>{customer.fullName} · {customer.phone}</dd></div>
              <div><dt>{t.sale}</dt><dd>{s.saleNo} · {fmtDate(s.createdAt ?? new Date())} · {typeLabel}</dd></div>
              <div><dt>{t.product}</dt><dd>{s.productSnapshot?.name}{s.productSnapshot?.imei ? ` · ${s.productSnapshot.imei}` : ''}</dd></div>
              <div><dt>{t.total}</dt><dd>{fmtMoney(s.totalAmount)} {d.common.sum}</dd></div>
              {plan && plan.down > 0 && <div><dt>{t.down}</dt><dd>{fmtMoney(plan.down)} {d.common.sum}</dd></div>}
              {plan && <div><dt>{d.sales.periods[plan.unit].payment}</dt><dd>{fmtMoney(plan.monthly)} {d.common.sum} × {plan.months}</dd></div>}
              {payDay && <div><dt>{t.payDay}</dt><dd><b>{tr(t.payDayEvery, { n: payDay })}</b></dd></div>}
              {!plan && s.dueDate && <div><dt>{t.dueDate}</dt><dd>{fmtDate(s.dueDate)}</dd></div>}
              <div><dt>{t.remaining}</dt><dd><b>{fmtMoney(s.remainingAmount)} {d.common.sum}</b></dd></div>
            </dl>

            <div className="table-wrap">
              <table className="data-table act-table tb-table">
                <thead>
                  <tr>
                    <th>№</th>
                    <th>{t.colDate}</th>
                    <th className="num">{t.colAmount}</th>
                    <th className="num">{t.colPaid}</th>
                    <th className="num">{t.colLeft}</th>
                    <th className="tb-blank">{t.colPayment}</th>
                    <th className="tb-blank">{t.colPaidOn}</th>
                    <th className="tb-blank">{t.colSign}</th>
                  </tr>
                </thead>
                <tbody>
                  {plan
                    ? plan.schedule.map((m) => (
                      <tr key={m.month} className={m.paid ? 'tb-paid' : m.state === 'overdue' ? 'tb-over' : undefined}>
                        <td>{m.month}</td>
                        <td className="t-num">{fmtDate(m.dueDate)}</td>
                        <td className="num">{fmtMoney(m.amount)}</td>
                        <td className="num">{m.paidAmount ? fmtMoney(m.paidAmount) : ''}</td>
                        <td className="num">{m.left ? fmtMoney(m.left) : '✓'}</td>
                        <td className="tb-blank" />
                        <td className="tb-blank" />
                        <td className="tb-blank" />
                      </tr>
                    ))
                    : Array.from({ length: BLANK_ROWS }, (_, n) => (
                      <tr key={n}>
                        <td>{n + 1}</td>
                        <td className="t-num">{n === 0 && s.dueDate ? fmtDate(s.dueDate) : ''}</td>
                        <td className="num">{n === 0 ? fmtMoney(s.remainingAmount) : ''}</td>
                        <td className="num" />
                        <td className="num" />
                        <td className="tb-blank" />
                        <td className="tb-blank" />
                        <td className="tb-blank" />
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

            <p className="tb-note">{plan ? d.sales.periods[plan.unit].note : t.noteDebt}</p>
            <div className="act-signs">
              <div><span>{t.signShop}</span><i /></div>
              <div><span>{t.signCustomer}</span><i /></div>
            </div>
          </article>
        );
      })}
    </div>
  );
}
