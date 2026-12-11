'use client';

import { useActionState, useEffect, useMemo, useState } from 'react';
import { addFinanceSubAction, createKbEntryAction, removeFinanceSubAction } from '@/app/actions/kassaBank';
import FinanceCategorySelect from '@/components/tenant/FinanceCategorySelect';
import SelectAdd from '@/components/ui/SelectAdd';
import PriceInput from '@/components/ui/PriceInput';
import Icon from '@/components/icons/Icon';
import { useDict } from '@/lib/i18n/client';
import { useToastOnState } from '@/lib/useToastOnState';

type Mode = 'income' | 'expense' | 'transfer';
type Acc = { id: string; name: string; system?: 'cash' | 'card' };
type Cat = { name: string; type: 'income' | 'expense'; subs: string[] };

/**
 * Yangi kirim / chiqim / perekit (Kassa / bank). Naqd — Naqd kassa (filial, smena); Bank — Plastik va bank hisoblari.
 * Toifa (manba) va sub manba shu yerning o'zida «+» bilan qo'shiladi.
 */
export default function KbEntryForm({ accounts, categories, suppliers, receipts, branches, today }: {
  accounts: Acc[];
  categories: Cat[];
  suppliers: string[];
  receipts: { id: string; label: string }[];
  branches: { id: string; name: string }[];
  today: string;
}) {
  const d = useDict();
  const k = d.sales.kb;
  const f = k.form;
  const [state, action, pending] = useActionState(createKbEntryAction, null);
  useToastOnState(state);

  const [mode, setMode] = useState<Mode>('expense');
  const [pay, setPay] = useState<'cash' | 'bank'>('cash');
  const cashAcc = accounts.filter((a) => a.system === 'cash');
  const bankAcc = accounts.filter((a) => a.system !== 'cash');
  const list = pay === 'cash' ? cashAcc : bankAcc;
  const [accountId, setAccountId] = useState(cashAcc[0]?.id ?? accounts[0]?.id ?? '');
  const [toAccountId, setToAccountId] = useState(accounts.find((a) => a.id !== (cashAcc[0]?.id ?? ''))?.id ?? '');
  const catType = mode === 'income' ? 'income' : 'expense';
  const names = useMemo(() => categories.filter((c) => c.type === catType).map((c) => c.name), [categories, catType]);
  const [category, setCategory] = useState(names[0] ?? '');
  const [subsAdded, setSubsAdded] = useState<Record<string, string[]>>({});
  const [subsRemoved, setSubsRemoved] = useState<Record<string, string[]>>({});
  const [sub, setSub] = useState('');
  const [formKey, setFormKey] = useState(0);

  const subKey = `${catType}:${category}`;
  const subs = [
    ...(categories.find((c) => c.type === catType && c.name === category)?.subs ?? []),
    ...(subsAdded[subKey] ?? []),
  ].filter((s, i, arr) => arr.indexOf(s) === i && !(subsRemoved[subKey] ?? []).includes(s));

  // Saqlangach — summa/izoh tozalanadi, tanlovlar qoladi (ketma-ket yozish qulay bo'lsin)
  useEffect(() => { if (state?.success) setFormKey((x) => x + 1); }, [state]);

  const switchMode = (m: Mode) => {
    setMode(m);
    const t = m === 'income' ? 'income' : 'expense';
    setCategory(categories.find((c) => c.type === t)?.name ?? '');
    setSub('');
  };
  const switchPay = (p: 'cash' | 'bank') => {
    setPay(p);
    setAccountId((p === 'cash' ? cashAcc : bankAcc)[0]?.id ?? '');
  };
  const isCash = accounts.find((a) => a.id === accountId)?.system === 'cash';
  const saveLabel = mode === 'income' ? f.saveIn : mode === 'transfer' ? f.saveTr : f.saveOut;

  return (
    <form action={action} className="kb-card kb-form" key={formKey}>
      <h2 className="kb-h">{f.title}</h2>
      <input type="hidden" name="mode" value={mode} />

      <div className="kb-toggles">
        <div className="kb-seg kb-seg--type" role="radiogroup" aria-label={k.typeLabel}>
          <button type="button" role="radio" data-k="income" aria-checked={mode === 'income'} onClick={() => switchMode('income')}>
            <Icon name="arrowLeft" size={14} /> {k.income}
          </button>
          <button type="button" role="radio" data-k="expense" aria-checked={mode === 'expense'} onClick={() => switchMode('expense')}>
            <Icon name="arrowRight" size={14} /> {k.expense}
          </button>
          <button type="button" role="radio" data-k="transfer" aria-checked={mode === 'transfer'} onClick={() => switchMode('transfer')}>
            <Icon name="repeat" size={14} /> {k.transfer}
          </button>
        </div>
        {mode !== 'transfer' && (
          <div className="kb-seg" role="radiogroup" aria-label={k.colPayKind}>
            <button type="button" role="radio" aria-checked={pay === 'cash'} onClick={() => switchPay('cash')}>
              <Icon name="wallet" size={14} /> {f.cash}
            </button>
            <button type="button" role="radio" aria-checked={pay === 'bank'} onClick={() => switchPay('bank')} disabled={!bankAcc.length}>
              <Icon name="building" size={14} /> {f.bank}
            </button>
          </div>
        )}
      </div>

      <div className="kb-grid">
        <div className="kb-field">
          <label htmlFor="kb-date">{f.date}</label>
          <input id="kb-date" name="date" type="date" defaultValue={today} max={today} required />
        </div>

        {mode === 'transfer' ? (
          <>
            <div className="kb-field">
              <label htmlFor="kb-from">{f.from}</label>
              <select id="kb-from" name="accountId" value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
            <div className="kb-field">
              <label htmlFor="kb-to">{f.to}</label>
              <select id="kb-to" name="toAccountId" value={toAccountId} onChange={(e) => setToAccountId(e.target.value)} required>
                {accounts.filter((a) => a.id !== accountId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
          </>
        ) : (
          <div className="kb-field">
            <label htmlFor="kb-acc">{f.account}</label>
            <select id="kb-acc" name="accountId" value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
              {list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>
        )}

        <div className="kb-field">
          <label htmlFor="kb-amount">{f.amount}</label>
          <div className="kb-sum">
            <PriceInput id="kb-amount" name="amount" required placeholder="0" />
            <span>{d.common.sum}</span>
          </div>
        </div>

        {mode !== 'transfer' && (
          <>
            <div className="kb-field">
              <label htmlFor="kb-cat">{f.category}</label>
              <FinanceCategorySelect
                key={catType}
                id="kb-cat"
                type={catType}
                categories={names}
                value={category}
                onChange={(v) => { setCategory(v); setSub(''); }}
                required
                disabled={pending}
              />
              <span className="kb-field-links"><a href="/app/finance/categories"><Icon name="edit" size={12} /> {f.editList}</a></span>
            </div>
            <div className="kb-field">
              <label htmlFor="kb-sub">{f.sub}{subs.length > 0 ? ' *' : ''}</label>
              <SelectAdd
                key={subKey}
                id="kb-sub"
                name="subCategory"
                value={sub}
                onChange={setSub}
                options={subs.map((s) => ({ value: s, label: s }))}
                placeholder={f.subNone}
                required={subs.length > 0}
                disabled={pending || !category}
                addLabel={f.addSub}
                addPlaceholder={f.newName}
                onAdd={category ? async (name) => {
                  const res = await addFinanceSubAction(category, catType, name);
                  if (!res.ok) return { error: res.error };
                  setSubsAdded((x) => ({ ...x, [subKey]: [...(x[subKey] ?? []), res.name] }));
                  setSubsRemoved((x) => ({ ...x, [subKey]: (x[subKey] ?? []).filter((s) => s !== res.name) }));
                  return { value: res.name, label: res.name };
                } : undefined}
                onRemove={async (name) => {
                  const res = await removeFinanceSubAction(category, catType, name);
                  if (res.ok) setSubsRemoved((x) => ({ ...x, [subKey]: [...(x[subKey] ?? []), name] }));
                  return res;
                }}
              />
              <small>{f.subHint}</small>
            </div>
            {mode === 'expense' ? (
              <div className="kb-field">
                <label htmlFor="kb-sup">{f.supplier}</label>
                <input id="kb-sup" name="supplier" list="kb-suppliers" placeholder={f.supplierPh} autoComplete="off" maxLength={120} />
                <datalist id="kb-suppliers">
                  {suppliers.map((s) => <option key={s} value={s} />)}
                </datalist>
              </div>
            ) : (
              <div className="kb-field">
                <label htmlFor="kb-party">{f.partyIn}</label>
                <input id="kb-party" name="counterparty" placeholder={f.partyPh} autoComplete="off" maxLength={120} />
              </div>
            )}

            {mode === 'expense' && (
              <>
                {receipts.length > 0 && (
                  <div className="kb-field kb-span2">
                    <label htmlFor="kb-rec">{f.receipt} <span title={f.receiptHint}><Icon name="alert" size={13} /></span></label>
                    <select id="kb-rec" name="goodsReceiptId" defaultValue="">
                      <option value="">{f.receiptNone}</option>
                      {receipts.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                    </select>
                  </div>
                )}
                <div className={`kb-field${receipts.length > 0 ? '' : ' kb-span3'}`}>
                  <label htmlFor="kb-party">{f.party}</label>
                  <input id="kb-party" name="counterparty" placeholder={f.partyPh} autoComplete="off" maxLength={120} />
                </div>
              </>
            )}
          </>
        )}

        {isCash && branches.length > 1 && (
          <div className="kb-field">
            <label htmlFor="kb-branch">{f.branch}</label>
            <select id="kb-branch" name="branchId" defaultValue="">
              <option value="">{f.branchNone}</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
        )}

        <div className="kb-field kb-span3">
          <label htmlFor="kb-note">{f.note}</label>
          <input id="kb-note" name="note" placeholder={f.notePh} autoComplete="off" maxLength={300} />
        </div>
      </div>

      <div className="kb-form-foot">
        <button type="submit" className="kb-save" data-k={mode} disabled={pending || !accountId}>
          {pending ? f.saving : saveLabel}
        </button>
        {state?.error && <span className="kb-msg kb-msg--err" role="alert">{state.error}</span>}
      </div>
    </form>
  );
}
