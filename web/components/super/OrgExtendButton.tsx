'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { extendSubscriptionAction } from '@/app/actions/orgSettings';
import { addMonthsClamped } from '@/lib/dates';
import { fmtPlanPrice, prepayAmount, type PlanTier } from '@/lib/plans';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';
import Icon from '@/components/icons/Icon';
import { Alert } from './ui';

const QUICK_MONTHS = [1, 3, 6, 12] as const;

/**
 * Super Admin — «Muddatni uzaytirish»: bitta oynada muddat (oy) va tarif tanlanadi.
 * Saqlanganda: muddat uzayadi, holat «faol», sinov belgisi olinadi, tarif (limit/narx/modullar) yangilanadi.
 */
export default function OrgExtendButton({
  orgId,
  currentTier,
  expiresAt,
  expired,
  tiers,
}: {
  orgId: string;
  currentTier: string;
  /** ISO sana — joriy tugash muddati */
  expiresAt: string;
  expired: boolean;
  /** Tanlanadigan tariflar (Kelishuv'siz) va oylik narxi — Super Admin «Tariflar» sozlamalaridan */
  tiers: { tier: Exclude<PlanTier, 'custom'>; monthlyPrice: number }[];
}) {
  const d = useDict();
  const x = d.superPanel.extend;
  const ref = useRef<HTMLDialogElement>(null);
  const [state, formAction, isPending] = useActionState(extendSubscriptionAction, null);
  const initialTier = tiers.some((t) => t.tier === currentTier) ? currentTier : 'pro';
  const [tier, setTier] = useState(initialTier);
  const [months, setMonths] = useState(1);

  // Muvaffaqiyatli saqlangach oyna yopiladi (natija sahifadagi Alert'da)
  useEffect(() => {
    if (state?.success) ref.current?.close();
  }, [state]);

  const exp = new Date(expiresAt);
  const base = exp.getTime() > Date.now() ? exp : new Date();
  const newDate = addMonthsClamped(base, months || 0);
  const price = tiers.find((t) => t.tier === tier)?.monthlyPrice ?? 0;
  const total = prepayAmount(price, months || 0);
  const priceLabels = { free: d.superPanel.free, sum: d.common.sum };

  return (
    <>
      {state?.success && <Alert tone="ok">{state.success}</Alert>}
      <button
        type="button"
        className={`sa-btn ${expired ? 'sa-btn--filled' : 'sa-btn--tinted'}`}
        onClick={() => ref.current?.showModal()}
      >
        <Icon name="clock" size={16} /> {x.button}
      </button>

      <dialog ref={ref} className="sa-dialog" aria-labelledby="extend-title">
        <form action={formAction} className="sa-form">
          <input type="hidden" name="orgId" value={orgId} />
          <input type="hidden" name="months" value={months} />
          <input type="hidden" name="planTier" value={tier} />
          <div className="sa-dialog-h">
            <b id="extend-title">{x.title}</b>
            <small>{x.sub}</small>
          </div>
          {state?.error && <Alert tone="error">{state.error}</Alert>}

          <div className="sa-field">
            <label>{x.months}</label>
            <div className="sa-chips">
              {QUICK_MONTHS.map((m) => (
                <button key={m} type="button" className="sa-chip" aria-pressed={months === m} onClick={() => setMonths(m)} disabled={isPending}>
                  {tr(x.monthsN, { n: m })}
                </button>
              ))}
              <label className="sa-chip sa-chip--input">
                <span>{x.customMonths}</span>
                <input
                  type="number"
                  min={1}
                  max={24}
                  inputMode="numeric"
                  value={QUICK_MONTHS.includes(months as 1) ? '' : months || ''}
                  onChange={(e) => setMonths(Math.max(0, Math.min(24, Math.floor(Number(e.target.value) || 0))))}
                  disabled={isPending}
                />
              </label>
            </div>
          </div>

          <div className="sa-field">
            <label>{x.plan}</label>
            <div className="sa-chips">
              {tiers.map((t) => (
                <button key={t.tier} type="button" className="sa-chip" aria-pressed={tier === t.tier} onClick={() => setTier(t.tier)} disabled={isPending}>
                  {d.catalog.planTiers[t.tier]}
                  <small>{fmtPlanPrice(t.monthlyPrice, priceLabels)}{t.monthlyPrice > 0 ? d.superPanel.perMonth : ''}</small>
                </button>
              ))}
            </div>
          </div>

          <dl className="sa-facts sa-facts--2">
            <div><dt>{x.newDate}</dt><dd>{months > 0 ? newDate.toLocaleDateString('uz-UZ') : '—'}</dd></div>
            <div><dt>{x.price}</dt><dd>{fmtPlanPrice(total, priceLabels)}</dd></div>
          </dl>
          <p className="sa-hint">{x.note}</p>

          <div className="sa-form-actions">
            <button type="submit" className="sa-btn sa-btn--filled" disabled={isPending || months < 1}>
              {isPending ? x.saving : x.submit}
            </button>
            <button type="button" className="sa-btn sa-btn--gray" onClick={() => ref.current?.close()} disabled={isPending}>
              {x.cancel}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
