'use client';

import { useActionState, useEffect, useState } from 'react';
import { useToastOnState } from '@/lib/useToastOnState';
import { editSalePaymentAction } from '@/app/actions/sales';
import { fmtMoney } from '@/lib/format';
import PriceInput from '@/components/ui/PriceInput';
import Icon from '@/components/icons/Icon';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';
import type { InstallmentUnit } from '@/lib/installment';

interface Props {
  saleId: string;
  paymentId: string;
  amount: number;
  /** To'lov nomi va sanasi — qaysi to'lov tuzatilayotgani ko'rinsin */
  label: string;
  when: string;
  /** To'lov kuni va ruxsat etilgan oraliq (YYYY-MM-DD) — lib/sales/editPayment paymentDateRange */
  day: string;
  minDay: string;
  maxDay: string;
  remaining: number;
  /** Nasiya oylik to'lovi: oy summalari va oylarga tushgan pul — navbatdagi oy qoldig'i uchun; boshqa hollarda null */
  months: { unit: InstallmentUnit; amounts: number[]; paid: number } | null;
}

/** Navbatdagi (birinchi yopilmagan) oy va unga qolgan summa */
function nextMonth(amounts: number[], paid: number): { n: number; left: number } | null {
  let pool = paid;
  for (let i = 0; i < amounts.length; i++) {
    if (pool < amounts[i]) return { n: i + 1, left: amounts[i] - pool };
    pool -= amounts[i];
  }
  return null;
}

/** YYYY-MM-DD → DD.MM.YYYY */
const dayText = (v: string) => v.split('-').reverse().join('.');

/** Xato kiritilgan to'lov summasi va sanasini tuzatish (lib/sales/editPayment) — to'lovlar tarixidagi qalam tugmasi */
export default function EditPaymentButton(p: Props) {
  const [state, formAction, isPending] = useActionState(editSalePaymentAction, null);
  useToastOnState(state);
  const d = useDict();
  const t = d.sales.payEdit;
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(String(p.amount));
  const [day, setDay] = useState(p.day);

  const show = () => { setAmount(String(p.amount)); setDay(p.day); setOpen(true); };
  useEffect(() => { if (state?.success) setOpen(false); }, [state]);
  // Ochiqda: sahifa aylanmaydi, Esc — yopish
  useEffect(() => {
    if (!open) return;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !isPending) setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = ''; window.removeEventListener('keydown', onKey); };
  }, [open, isPending]);

  const n = Number(amount);
  const delta = n - p.amount;
  const max = p.amount + p.remaining;
  const tooMuch = n > max;
  const dayBad = day < p.minDay || day > p.maxDay;
  const amountOk = amount !== '' && n >= 1 && !tooMuch;
  const valid = amountOk && !dayBad && (delta !== 0 || day !== p.day);
  const showDiff = amountOk && delta !== 0;
  const next = showDiff && p.months ? nextMonth(p.months.amounts, p.months.paid + delta) : null;

  return (
    <>
      <button type="button" className="sl-pay-rc" onClick={show} aria-label={`${t.title}: ${p.label}`} title={t.title}>
        <Icon name="edit" size={15} />
      </button>
      {open && (
        <div className="u-modal-overlay" onClick={() => !isPending && setOpen(false)}>
          <div className="u-modal sl-edit-modal" role="dialog" aria-modal="true" aria-labelledby="sl-payedit-h" onClick={(e) => e.stopPropagation()}>
            <div className="u-modal-head">
              <h3 id="sl-payedit-h">{t.title}</h3>
              <button type="button" className="u-icon-btn" onClick={() => setOpen(false)} disabled={isPending} aria-label={d.sales.editForm.close}>
                <Icon name="close" size={18} />
              </button>
            </div>
            <form action={formAction}>
              <input type="hidden" name="saleId" value={p.saleId} />
              <input type="hidden" name="paymentId" value={p.paymentId} />
              {state?.error && <div className="auth-alert auth-alert--error">{state.error}</div>}
              <p className="sl-return-text"><b>{p.label}</b> · {p.when}</p>
              <div className="auth-field">
                <label htmlFor="payedit-amount">{t.amount}</label>
                <PriceInput id="payedit-amount" name="amount" required disabled={isPending} value={amount} onValueChange={setAmount} />
                <small className="sl-edit-hint">{t.hint}</small>
              </div>
              <div className="auth-field">
                <label htmlFor="payedit-day">{t.date}</label>
                <input id="payedit-day" name="paidOn" type="date" required min={p.minDay} max={p.maxDay} value={day} onChange={(e) => setDay(e.target.value)} disabled={isPending} aria-invalid={dayBad || undefined} />
                <small className="sl-edit-hint">{tr(t.dateHint, { from: dayText(p.minDay), to: dayText(p.maxDay) })}</small>
              </div>
              {tooMuch && <div className="auth-alert auth-alert--error">{tr(d.sales.actions.payEditTooMuch, { sum: fmtMoney(max) })}</div>}
              {showDiff && (
                <div className="sl-remain-box sl-swap-box" role="status">
                  <ul className="sl-swap-rows">
                    <li><span>{t.was}</span><b>{fmtMoney(p.amount)}</b></li>
                    <li><span>{t.diff}</span><b>{delta > 0 ? '+' : '−'}{fmtMoney(Math.abs(delta))}</b></li>
                    {next && p.months && <li><span>{tr(d.sales.periods[p.months.unit].leftOf, { n: next.n })}</span><b>{fmtMoney(next.left)}</b></li>}
                  </ul>
                  <strong>{tr(t.remaining, { sum: fmtMoney(p.remaining - delta) })}</strong>
                </div>
              )}
              <div className="u-modal-actions">
                <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)} disabled={isPending}>{d.sales.editForm.close}</button>
                <button type="submit" className="btn btn-primary" disabled={isPending || !valid}>
                  {isPending ? d.sales.editForm.pending : d.sales.editForm.save}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
