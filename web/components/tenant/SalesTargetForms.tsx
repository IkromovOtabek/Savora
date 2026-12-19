'use client';

import { useActionState } from 'react';
import { saveSalesTargetAction, deleteSalesTargetAction } from '@/app/actions/salesTargets';
import { useToastOnState } from '@/lib/useToastOnState';
import { useDict } from '@/lib/i18n/client';
import Icon from '@/components/icons/Icon';

/**
 * Target qo'shish/o'zgartirish formasi. `branches` null — filial login (filial tanlanmaydi, server o'z filialini qo'yadi).
 */
export function SalesTargetForm({ month, branches, sellers }: {
  month: string;
  branches: { id: string; name: string }[] | null;
  sellers: { username: string; name: string }[];
}) {
  const [state, formAction, pending] = useActionState(saveSalesTargetAction, null);
  useToastOnState(state);
  const t = useDict().analytics.targets;
  return (
    <form action={formAction} className="rp-tg-form" aria-label={t.formTitle}>
      <input type="hidden" name="month" value={month} />
      {branches && (
        <label>
          {t.colScope}
          <select className="input" name="branchId" defaultValue="" disabled={pending}>
            <option value="">{t.scopeShop}</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}
      <label>
        {t.seller}
        <select className="input" name="seller" defaultValue="" disabled={pending}>
          <option value="">{t.sellerAny}</option>
          {sellers.map((s) => <option key={s.username} value={s.username}>{s.name}</option>)}
        </select>
      </label>
      <label>
        {t.amount}
        <input className="input" name="amount" inputMode="numeric" pattern="[0-9 ]*" required maxLength={20} disabled={pending} />
      </label>
      <button type="submit" className="btn btn-primary btn-sm" disabled={pending}>{t.save}</button>
      <small className="rp-tg-item-s">{t.formHint}</small>
    </form>
  );
}

export function SalesTargetDelete({ id }: { id: string }) {
  const [state, formAction, pending] = useActionState(deleteSalesTargetAction, null);
  useToastOnState(state);
  const t = useDict().analytics.targets;
  return (
    <form action={formAction}>
      <input type="hidden" name="id" value={id} />
      <button
        type="submit"
        className="btn btn-plain btn-sm btn-with-icon"
        disabled={pending}
        aria-label={t.remove}
        title={t.remove}
        onClick={(e) => { if (!confirm(t.removeConfirm)) e.preventDefault(); }}
      >
        <Icon name="trash" size={14} />
      </button>
    </form>
  );
}
