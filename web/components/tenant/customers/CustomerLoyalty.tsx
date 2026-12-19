'use client';

import { useActionState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { adjustBonusAction, assignSegmentsAction, ensureCardNoAction } from '@/app/actions/customerSegments';
import { useToastOnState } from '@/lib/useToastOnState';
import { useDict } from '@/lib/i18n/client';
import Icon from '@/components/icons/Icon';
import SegmentFields from './SegmentFields';
import type { SegmentOption } from './types';

/** Mijoz kartochkasi: guruh va teglarni biriktirish (`loyalty.manage`) */
export function SegmentAssign({ customerId, groups, tags, groupId, tagIds }: {
  customerId: string;
  groups: SegmentOption[];
  tags: SegmentOption[];
  groupId?: string;
  tagIds: string[];
}) {
  const [state, action, pending] = useActionState(assignSegmentsAction, null);
  useToastOnState(state);
  const t = useDict().customerCrm.assign;
  return (
    <form action={action} className="cc-loy-box">
      <h3>{t.title}</h3>
      <input type="hidden" name="customerId" value={customerId} />
      {state?.error && <div className="auth-alert auth-alert--error" role="alert">{state.error}</div>}
      <SegmentFields groups={groups} tags={tags} groupId={groupId} tagIds={tagIds} disabled={pending} idPrefix="ca" />
      <div className="cl-form-bar" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Link href="/app/customers/segments" className="btn btn-ghost btn-sm">{t.manageLink}</Link>
        <button type="submit" className="btn btn-primary btn-sm" disabled={pending}>{pending ? '…' : t.save}</button>
      </div>
    </form>
  );
}

/** «Karta raqamini yaratish» */
export function CardNoButton({ customerId }: { customerId: string }) {
  const [state, action, pending] = useActionState(ensureCardNoAction, null);
  useToastOnState(state);
  const t = useDict().customerCrm.loyalty;
  return (
    <form action={action}>
      <input type="hidden" name="customerId" value={customerId} />
      <button type="submit" className="btn btn-tinted btn-sm btn-with-icon" disabled={pending}>
        <Icon name="qr" size={15} /> {pending ? '…' : t.createCard}
      </button>
    </form>
  );
}

/** Bonusni qo'lda tuzatish (`loyalty.adjust`) — summa ± va sabab */
export function BonusAdjustForm({ customerId }: { customerId: string }) {
  const [state, action, pending] = useActionState(adjustBonusAction, null);
  useToastOnState(state);
  const t = useDict().customerCrm.loyalty;
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.success) formRef.current?.reset();
  }, [state]);
  return (
    <div className="cc-loy-box">
      <h3>{t.adjustTitle}</h3>
      <p className="cc-hint">{t.adjustSub}</p>
      <form action={action} ref={formRef}>
        <input type="hidden" name="customerId" value={customerId} />
        {state?.error && <div className="auth-alert auth-alert--error" role="alert">{state.error}</div>}
        <div className="auth-field">
          <label htmlFor="adj-amount">{t.amount}</label>
          <input id="adj-amount" name="amount" type="text" inputMode="numeric" required disabled={pending} placeholder="5000 / -5000" autoComplete="off" pattern="\s*[+\-−]?[\d\s]+\s*" />
          <small className="cc-hint">{t.amountHint}</small>
        </div>
        <div className="auth-field">
          <label htmlFor="adj-note">{t.reason}</label>
          <input id="adj-note" name="note" type="text" required minLength={3} maxLength={300} disabled={pending} placeholder={t.reasonPh} />
        </div>
        <div className="cl-form-bar">
          <button type="submit" className="btn btn-primary btn-sm" disabled={pending}>{pending ? '…' : t.adjustSubmit}</button>
        </div>
      </form>
    </div>
  );
}
