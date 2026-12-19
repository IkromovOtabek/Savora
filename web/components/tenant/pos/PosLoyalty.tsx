'use client';

import { useEffect, useRef, useState } from 'react';
import Icon from '@/components/icons/Icon';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';
import { fmtMoney } from '@/lib/format';
import { toast } from '@/lib/toast';
import { posCustomerLookupAction, type PosLinkedCustomer } from '@/app/actions/posLoyalty';
import './loyalty.css';

/**
 * Kassa (PosScreen) sodiqlik bloklari: biriktirilgan mijoz chipi (bonus balansi, daraja, bonus ishlatish),
 * mijozni qidirish (karta kodi / ism / telefon) va promokod. Narx — server (posPricePreviewAction).
 */

/** Biriktirilgan mijoz: ism, bonus, daraja; bonus summasi kiritish («Hammasi» — ruxsat etilgan eng ko'pi) */
export function PosCustomerChip({ c, bonusText, onBonus, bonusMax, onUnlink }: {
  c: PosLinkedCustomer;
  bonusText: string;
  onBonus: (v: string) => void;
  /** Server hisobidagi bonus chegarasi (balans va chek foizi); noma'lum — balans */
  bonusMax: number | null;
  onUnlink: () => void;
}) {
  const d = useDict();
  const lk = d.loyalty.pos;
  const money = (n: number) => `${fmtMoney(n)} ${d.common.sum}`;
  const max = Math.max(0, Math.min(c.balance, bonusMax ?? c.balance));
  const canBonus = c.loyalty && c.balance > 0;
  return (
    <div className="pos-loy-chip" role="group" aria-label={lk.customerCard}>
      <div className="pos-loy-chip-row">
        <Icon name="user" size={16} />
        <span className="pos-loy-chip-name">
          <b>{c.name}</b>
          <small>
            {c.phone}
            {c.loyalty && <> · {tr(lk.bonusBalance, { sum: fmtMoney(c.balance) })}</>}
            {c.tierPercent > 0 && <span className="pos-tag pos-loy-tier">{tr(lk.tierBadge, { pct: c.tierPercent })}</span>}
            {c.groupName && <span className="pos-tag">{c.groupName}</span>}
          </small>
        </span>
        <button type="button" className="pos-check-x" onClick={onUnlink} aria-label={lk.unlinkCustomer} title={lk.unlinkCustomer}>
          <Icon name="close" size={12} />
        </button>
      </div>
      {canBonus && (
        <div className="pos-loy-bonus">
          <label htmlFor="pos-loy-bonus">{lk.bonusUse}</label>
          <input
            id="pos-loy-bonus"
            className="input"
            inputMode="numeric"
            value={bonusText ? fmtMoney(Number(bonusText)) : ''}
            onChange={(e) => onBonus(e.target.value.replace(/\D/g, '').slice(0, 12))}
            placeholder="0"
            aria-describedby="pos-loy-bonus-max"
          />
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onBonus(max > 0 ? String(max) : '')} disabled={max <= 0}>{lk.bonusAll}</button>
          <small id="pos-loy-bonus-max">{tr(lk.bonusMax, { sum: money(max) })}</small>
        </div>
      )}
    </div>
  );
}

/** Mijozni qidirish: karta kodi (LC…) yoki ism/telefon — natijadan tanlanganda sodiqlik holati bilan biriktiriladi */
export function PosCustomerFinder({ onPick }: { onPick: (c: PosLinkedCustomer) => void }) {
  const d = useDict();
  const lk = d.loyalty.pos;
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<{ id: string; name: string; phone: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const v = q.trim();
    if (v.length < 2) { setHits(null); return; }
    const id = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const r = await posCustomerLookupAction(v);
        if (seq.current !== id) return;
        if (!r.ok) { setHits([]); return; }
        if (r.customer) { onPick(r.customer); setQ(''); setHits(null); return; } // karta kodi — darhol
        setHits(r.hits);
      } catch {
        if (seq.current === id) setHits([]);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [q, onPick]);

  async function pick(id: string) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await posCustomerLookupAction(id);
      if (r.ok && r.customer) { onPick(r.customer); setQ(''); setHits(null); }
      else toast(r.ok ? lk.noCustomers : r.error, 'error');
    } catch {
      toast(lk.lookupFailed, 'error');
    } finally { setBusy(false); }
  }

  return (
    <div className="pos-loy-find">
      <input
        className="input"
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={lk.customerFindPh}
        aria-label={lk.searchCustomer}
        autoComplete="off"
        maxLength={60}
      />
      {hits && (
        hits.length === 0 ? <p className="pos-muted pos-small">{lk.noCustomers}</p> : (
          <ul className="pos-loy-hits">
            {hits.map((h) => (
              <li key={h.id}>
                <button type="button" onClick={() => void pick(h.id)} disabled={busy}>
                  <b>{h.name}</b><small>{h.phone}</small>
                </button>
              </li>
            ))}
          </ul>
        )
      )}
      <p className="pos-muted pos-small">{lk.cardHint}</p>
    </div>
  );
}

/** Promokod: kiritish → «Qo'llash»; qo'llangan — «Olib tashlash». Tekshiruv — server narxida */
export function PosPromoCode({ code, onApply, inputRef }: { code: string; onApply: (code: string) => void; inputRef?: React.Ref<HTMLInputElement> }) {
  const d = useDict();
  const lk = d.loyalty.pos;
  const [draft, setDraft] = useState(code);
  useEffect(() => { setDraft(code); }, [code]);
  const norm = draft.trim().toUpperCase();
  return (
    <form className="pos-loy-code" onSubmit={(e) => { e.preventDefault(); if (norm) onApply(norm); }}>
      <label className="pos-label" htmlFor="pos-loy-code">{lk.promoCode}</label>
      <div className="pos-loy-code-row">
        <input
          id="pos-loy-code"
          ref={inputRef}
          className="input"
          value={draft}
          onChange={(e) => setDraft(e.target.value.replace(/\s/g, '').slice(0, 40))}
          placeholder={lk.promoCodePh}
          autoComplete="off"
          readOnly={!!code}
        />
        {code ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => { onApply(''); setDraft(''); }}>{lk.promoCodeClear}</button>
        ) : (
          <button type="submit" className="btn btn-primary btn-sm" disabled={!norm}>{lk.promoCodeApply}</button>
        )}
      </div>
    </form>
  );
}
