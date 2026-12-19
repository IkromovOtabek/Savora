import { Fragment } from 'react';
import type { ShopSettings } from '@/lib/shopSettings';
import type { Dict } from '@/lib/i18n/server';
import { fmtMoney } from '@/lib/format';
import { buildReceiptView, type ReceiptSale, type ReceiptView } from '@/lib/receipt/view';
import ReceiptCode from './ReceiptCode';

/**
 * Chek qog'ozi — bitta sotuv yoki kassadagi bir nechta qatorli sotuv (har qator — alohida Sale).
 * Hamma raqam va qator lib/receipt/view (buildReceiptView) dan — termal printer (ESC/POS) ham shu obyektni
 * chop etadi, shuning uchun ekran va qog'oz farq qilmaydi. `view` berilsa — tayyor obyekt (sahifa printer
 * tugmasiga ham uzatadi), aks holda sotuvlardan yasaladi. Qog'oz kengligi — PrintReceiptButton.
 */
export default function ReceiptPaper(props: {
  view: ReceiptView;
} | {
  sales: ReceiptSale[];
  org: { name: string; phone?: string };
  receipt: ShopSettings['receipt'];
  d: Dict;
  /** Ochiq havola (/r/…) — mijoz telefoni ko'rsatilmaydi */
  publicView?: boolean;
}) {
  const v = 'view' in props
    ? props.view
    : buildReceiptView({ sales: props.sales, org: props.org, receipt: props.receipt, d: props.d, publicView: props.publicView });
  const rows = (list: ReceiptView['summary']) => list.map((r) => (
    <div key={r.key} className={`sl-rc-line${r.tone === 'rem' ? ' sl-rc-rem' : ''}`}><span>{r.label}</span><span>{r.value}</span></div>
  ));

  return (
    <article className={`sl-receipt-paper${v.fontSize === 'large' ? ' sl-rc-large' : ''}`} aria-label={v.header.title}>
      <header className="sl-rc-head">
        {v.header.logoUrl
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={v.header.logoUrl} alt="" className="sl-rc-logo" />
          : <span className="sl-rc-mark" aria-hidden>{v.header.mark}</span>}
        <strong>{v.header.name}</strong>
        {v.header.lines.map((l, i) => <span key={i}>{l}</span>)}
        <span className="sl-rc-title">{v.header.title}</span>
      </header>

      <hr className="sl-rc-cut" />

      <dl className="sl-rc-meta">
        {v.meta.map((r) => (
          <Fragment key={r.key}><dt>{r.label}</dt><dd>{r.value}</dd></Fragment>
        ))}
      </dl>

      <hr className="sl-rc-cut" />

      <div className="sl-rc-items">
        {v.items.map((it) => (
          <div key={it.key} className="sl-rc-item">
            <div className="sl-rc-item-top">
              <b>{it.name}</b>
              <strong>{fmtMoney(it.sum)}</strong>
            </div>
            <small>{it.detail}</small>
            {it.extra.map((e, i) => <small key={i}>{e}</small>)}
          </div>
        ))}
      </div>

      <hr className="sl-rc-cut" />

      {rows(v.summary)}

      <div className="sl-rc-total">
        <span>{v.total.label}</span>
        <strong>{v.total.value}</strong>
      </div>
      {rows(v.payments)}

      <hr className="sl-rc-cut" />

      <footer className="sl-rc-foot">
        <b>{v.footer.text}</b>
        {v.footer.codeType !== 'none' && <ReceiptCode type={v.footer.codeType} value={v.footer.codeValue} />}
        <span className="sl-rc-code">{v.footer.code}</span>
        {/* Halollik: Savora cheki fiskal chek o'rnini bosmaydi (onlayn-NKM / virtual kassa — docs/SOLIQ.md) */}
        <span>{v.footer.notFiscal}</span>
      </footer>
    </article>
  );
}
