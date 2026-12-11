'use client';

import { useActionState, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { demoRequestAction, type DemoRequestState } from '@/app/actions/demoRequest';
import { BUSINESS_TYPE_IDS } from '@/lib/businessTypes';
import { useDict } from '@/lib/i18n/client';
import './demoRequest.css';

/** 9 raqamni «(XX) XXX XX XX» ko'rinishiga keltiradi */
function maskPhone(v: string): string {
  const d = v.replace(/\D/g, '').slice(0, 9);
  let out = '';
  if (d.length > 0) out = `(${d.slice(0, 2)}`;
  if (d.length >= 2) out += ')';
  if (d.length > 2) out += ` ${d.slice(2, 5)}`;
  if (d.length > 5) out += ` ${d.slice(5, 7)}`;
  if (d.length > 7) out += ` ${d.slice(7, 9)}`;
  return out;
}

/**
 * «Demo olish» so'rov formasi (modal, body'ga portal). Faqat ochiq paytda render qilinadi —
 * har ochilishda forma toza holatda boshlanadi. Landing va SignupPromptModal ishlatadi.
 */
export function DemoRequestModal({ onClose }: { onClose: () => void }) {
  const d = useDict();
  const t = d.landing.demoForm;
  const types = BUSINESS_TYPE_IDS.map((id) => ({ id, label: d.catalog.businessTypes[id].label }));
  const [phone, setPhone] = useState('');
  const [state, action, pending] = useActionState<DemoRequestState, FormData>(demoRequestAction, null);

  // onClose har renderda yangi bo'lishi mumkin — effekt faqat bir marta ulanadi
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeRef.current(); };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, []);

  return createPortal(
    <div className="lp-dm" role="dialog" aria-modal="true" aria-labelledby="lp-dm-title" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="lp-dm-card">
        <button type="button" className="lp-dm-x" aria-label={t.close} onClick={() => onClose()}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
        {state?.ok ? (
          <div className="lp-dm-done">
            <span className="lp-dm-ok" aria-hidden="true">
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
            </span>
            <h3 id="lp-dm-title" className="lp-dm-h">{t.doneTitle}</h3>
            <p className="lp-dm-p">{t.doneText}</p>
            <button type="button" className="lp-dm-btn" onClick={() => onClose()}>{t.close}</button>
          </div>
        ) : (
          <>
            <h3 id="lp-dm-title" className="lp-dm-h"><span>{t.titleAccent}</span> {t.titleRest}</h3>
            <form action={action} className="lp-dm-form">
              <label className="lp-dm-f">
                <span>{t.name}</span>
                <input name="name" required minLength={2} maxLength={80} autoComplete="name" placeholder={t.namePh} />
              </label>
              <label className="lp-dm-f">
                <span>{t.phone}</span>
                <div className="lp-dm-tel">
                  <span className="lp-dm-cc">
                    <span aria-hidden="true">🇺🇿</span> +998
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                  </span>
                  <input
                    type="tel" data-no-prefix inputMode="numeric" autoComplete="tel-national" required placeholder="(XX) XXX XX XX"
                    value={phone} onChange={(e) => setPhone(maskPhone(e.target.value))}
                  />
                  <input type="hidden" name="phone" value={`998${phone.replace(/\D/g, '')}`} />
                </div>
              </label>
              <label className="lp-dm-f">
                <span>{t.shop}</span>
                <input name="shopName" required minLength={2} maxLength={100} autoComplete="organization" placeholder={t.shopPh} />
              </label>
              <label className="lp-dm-f">
                <span>{t.type}</span>
                <div className="lp-dm-sel">
                  <select name="businessType" required defaultValue="">
                    <option value="" disabled>{t.typePh}</option>
                    {types.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                </div>
              </label>
              {state?.error && <p className="lp-dm-err" role="alert">{state.error}</p>}
              <button type="submit" className="lp-dm-btn" disabled={pending}>{pending ? t.sending : t.submit}</button>
            </form>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** «Demo olish» tugmasi — bosilganda so'rov formasi ochiladi */
export default function DemoRequest({ className, label }: { className?: string; label?: string }) {
  const d = useDict();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>{label ?? d.landing.demoForm.button}</button>
      {open && <DemoRequestModal onClose={close} />}
    </>
  );
}
