'use client';

import { useActionState } from 'react';
import { addMoneyAccountAction, updateMoneyAccountAction } from '@/app/actions/kassaBank';
import PriceInput from '@/components/ui/PriceInput';
import { useDict } from '@/lib/i18n/client';
import { useToastOnState } from '@/lib/useToastOnState';

/** Yangi bank hisobi */
export function KbAddAccount() {
  const a = useDict().sales.kb.accounts;
  const [state, action, pending] = useActionState(addMoneyAccountAction, null);
  useToastOnState(state);
  return (
    <form action={action} className="kb-acc" key={state?.success ?? 'new'}>
      <div className="kb-field">
        <label htmlFor="acc-new-name">{a.name}</label>
        <input id="acc-new-name" name="name" required maxLength={60} placeholder="Aloqa Bank" />
      </div>
      <div className="kb-field">
        <label htmlFor="acc-new-open">{a.opening}</label>
        <PriceInput id="acc-new-open" name="openingBalance" placeholder="0" />
      </div>
      <span />
      <button type="submit" className="kb-save" data-k="income" disabled={pending}>{a.add}</button>
    </form>
  );
}

/** Mavjud hisob: nomi, boshlang'ich qoldiq, faol/nofaol */
export function KbEditAccount({ acc }: { acc: { id: string; name: string; system?: 'cash' | 'card'; openingBalance: number; active: boolean } }) {
  const a = useDict().sales.kb.accounts;
  const [state, action, pending] = useActionState(updateMoneyAccountAction, null);
  useToastOnState(state);
  const isCash = acc.system === 'cash';
  return (
    <form action={action} className="kb-acc">
      <input type="hidden" name="accountId" value={acc.id} />
      <div className="kb-field">
        <label htmlFor={`acc-${acc.id}`}>
          <span>{a.name}{acc.system && <span className="kb-tag">{a.system}</span>}{!acc.active && <span className="kb-tag">{a.inactive}</span>}</span>
        </label>
        <input id={`acc-${acc.id}`} name="name" required maxLength={60} defaultValue={acc.name} />
      </div>
      <div className="kb-field">
        <label htmlFor={`acc-o-${acc.id}`}>{a.opening}</label>
        {isCash ? (
          <input id={`acc-o-${acc.id}`} disabled value="—" title={a.openingHint} />
        ) : (
          <PriceInput id={`acc-o-${acc.id}`} name="openingBalance" defaultValue={acc.openingBalance} />
        )}
      </div>
      {isCash ? <span /> : (
        <div className="kb-field">
          <label htmlFor={`acc-a-${acc.id}`}>{a.status}</label>
          <select id={`acc-a-${acc.id}`} name="active" defaultValue={acc.active ? '1' : '0'}>
            <option value="1">{a.active}</option>
            <option value="0">{a.inactive}</option>
          </select>
        </div>
      )}
      <button type="submit" className="kb-btn" disabled={pending}>{a.save}</button>
    </form>
  );
}
