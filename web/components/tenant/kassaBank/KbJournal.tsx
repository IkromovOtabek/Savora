'use client';

import { useActionState, useEffect, useMemo, useRef, useState } from 'react';
import { cancelKbEntryAction } from '@/app/actions/kassaBank';
import Icon from '@/components/icons/Icon';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';
import { fmtDateTime, fmtMoney } from '@/lib/format';
import { buildXlsx, type XCell } from '@/lib/xlsxWrite';
import { useToastOnState } from '@/lib/useToastOnState';
import type { KbRow } from '@/lib/kassaBank';

type Acc = { id: string; name: string; kind: 'cash' | 'card' | 'bank' };
type TypeFilter = 'all' | 'income' | 'expense' | 'transfer';

/**
 * Kassa jurnali: hisob (bir nechta), tur va matn bo'yicha filtr; bekor qilish (sabab bilan); Excel.
 * Ma'lumot serverdan tanlangan davr bo'yicha keladi, filtrlar — brauzerda.
 */
export default function KbJournal({ rows, accounts, branchNames, fileName }: {
  rows: KbRow[];
  accounts: Acc[];
  branchNames: Record<string, string>;
  fileName: string;
}) {
  const d = useDict();
  const k = d.sales.kb;
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [type, setType] = useState<TypeFilter>('all');
  const [q, setQ] = useState('');
  const [cancelId, setCancelId] = useState<string | null>(null);
  const dlg = useRef<HTMLDialogElement>(null);
  const [state, action, pending] = useActionState(cancelKbEntryAction, null);
  useToastOnState(state);
  useEffect(() => { if (state?.success) dlg.current?.close(); }, [state]);

  const accById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const bankIds = accounts.filter((a) => a.kind !== 'cash').map((a) => a.id);
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const srcLabel = (r: KbRow) => {
    if (r.transfer) return k.src.transfer;
    if (r.source !== 'manual') return k.src[r.source];
    return r.category;
  };
  const noteOf = (r: KbRow) => (r.source === 'sales' ? k.salesNote : r.note);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (sel.size && !sel.has(r.accountId)) return false;
      if (type === 'transfer' && !r.transfer) return false;
      if ((type === 'income' || type === 'expense') && (r.transfer || r.type !== type)) return false;
      if (needle) {
        const hay = `${r.counterparty} ${r.note} ${r.category} ${r.subCategory} ${srcLabel(r)} ${r.recordedBy}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    // srcLabel — lug'atga bog'liq, rows/sel/type/q o'zgarganda qayta hisoblanadi
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sel, type, q]);

  function exportXlsx() {
    const head: XCell[] = [k.colNo, k.colDate, k.colAccount, k.colPayKind, k.colIn, k.colOut, k.colSource, k.colSub, k.colParty, k.colNote, k.cancelled];
    const body: XCell[][] = shown.map((r, i) => {
      const acc = accById.get(r.accountId);
      return [
        i + 1, fmtDateTime(r.at), acc?.name ?? '', acc ? k.kind[acc.kind] : '',
        r.type === 'income' ? r.amount : null, r.type === 'expense' ? r.amount : null,
        srcLabel(r), r.subCategory, r.counterparty, noteOf(r),
        r.cancelled ? `${r.cancelled.reason} (${r.cancelled.by})` : '',
      ];
    });
    const live = shown.filter((r) => !r.cancelled && !r.transfer);
    const tin = live.reduce((s, r) => s + (r.type === 'income' ? r.amount : 0), 0);
    const tout = live.reduce((s, r) => s + (r.type === 'expense' ? r.amount : 0), 0);
    const data = buildXlsx([{
      name: k.journal,
      rows: [head, ...body, [], [k.total, null, null, null, tin, tout]],
      widths: [5, 18, 16, 10, 14, 14, 22, 18, 24, 36, 28],
      boldRows: [body.length + 2],
    }]);
    const blob = new Blob([data as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `${fileName}.xlsx`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const cancelRow = rows.find((r) => r.id === cancelId);

  return (
    <section className="kb-page" aria-labelledby="kb-journal">
      <div className="kb-jhead">
        <h2 id="kb-journal" className="kb-jtitle">
          {k.journal}<small>· {tr(k.journalCount, { n: shown.length })}</small>
          <span className="kb-hint" title={k.journalHint}><Icon name="alert" size={14} /></span>
        </h2>
        <button type="button" className="kb-pill-btn" onClick={exportXlsx} disabled={!shown.length}>
          <Icon name="download" size={15} /> {k.excel}
        </button>
      </div>

      <div className="kb-card kb-filters">
        <div className="kb-frow">
          <b>{k.colAccount}</b>
          <button type="button" className="kb-chip" aria-pressed={sel.size === 0} onClick={() => setSel(new Set())}>{k.allAccounts}</button>
          {accounts.map((a) => (
            <label key={a.id} className={`kb-check${sel.has(a.id) ? ' kb-check--on' : ''}`}>
              <input type="checkbox" checked={sel.has(a.id)} onChange={() => toggle(a.id)} />
              {a.kind === 'cash' ? <Icon name="wallet" size={14} /> : a.kind === 'card' ? <Icon name="qr" size={14} /> : <Icon name="building" size={14} />}
              {a.name}
            </label>
          ))}
          {bankIds.length > 1 && (
            <button type="button" className="kb-chip" onClick={() => setSel(new Set(bankIds))}>
              <Icon name="building" size={13} /> {k.allBanks}
            </button>
          )}
        </div>
        <div className="kb-frow">
          <b>{k.typeLabel}</b>
          <div className="kb-tseg">
            {(['all', 'income', 'expense', 'transfer'] as const).map((t) => (
              <button key={t} type="button" aria-pressed={type === t} onClick={() => setType(t)}>
                {t === 'all' ? k.all : t === 'income' ? k.income : t === 'expense' ? k.expense : k.transfer}
              </button>
            ))}
          </div>
          <input className="kb-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={k.search} aria-label={k.search} />
        </div>
      </div>

      <div className="kb-card kb-table-wrap">
        {shown.length === 0 ? (
          <div className="kb-empty">{k.empty}</div>
        ) : (
          <table className="kb-table">
            <thead>
              <tr>
                <th>{k.colNo}</th>
                <th>{k.colDate} ↓</th>
                <th>{k.colAccount}</th>
                <th>{k.colPayKind}</th>
                <th className="kb-c-in">{k.colIn}</th>
                <th className="kb-c-out">{k.colOut}</th>
                <th>{k.colSource}</th>
                <th>{k.colSub}</th>
                <th>{k.colParty}</th>
                <th>{k.colNote}</th>
                <th aria-label={k.cancelBtn} />
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => {
                const acc = accById.get(r.accountId);
                const cls = r.cancelled ? 'kb-row--cancel' : r.source !== 'manual' ? 'kb-row--auto' : '';
                const branch = r.branchId ? branchNames[r.branchId] : '';
                return (
                  <tr key={r.id} className={cls}>
                    <td className="kb-c-no">{i + 1}</td>
                    <td className="kb-num">{fmtDateTime(r.at)}</td>
                    <td>{acc?.name ?? '—'}{branch ? <small className="kb-mut"> · {branch}</small> : null}</td>
                    <td>{acc && <span className={`kb-badge kb-badge--${acc.kind}`}>{k.kind[acc.kind]}</span>}</td>
                    <td className="kb-c-in">{r.type === 'income' && <span className="kb-amt kb-num kb-in">{fmtMoney(r.amount)} {d.common.sum}</span>}</td>
                    <td className="kb-c-out">{r.type === 'expense' && <span className="kb-amt kb-num kb-out">{fmtMoney(r.amount)} {d.common.sum}</span>}</td>
                    <td>
                      {srcLabel(r)}
                      {r.cancelled && <div><span className="kb-badge kb-badge--cancel">{k.cancelled}</span></div>}
                    </td>
                    <td>{r.subCategory}</td>
                    <td>{r.counterparty}</td>
                    <td className="kb-note">
                      {noteOf(r)}
                      {r.cancelled && (
                        <span className="kb-note-cancel">
                          {tr(k.cancelledNote, { reason: r.cancelled.reason || '—', by: r.cancelled.by, at: fmtDateTime(r.cancelled.at) })}
                        </span>
                      )}
                    </td>
                    <td>
                      {!r.locked && (
                        <button type="button" className="kb-act" title={k.cancelBtn} aria-label={k.cancelBtn}
                          onClick={() => { setCancelId(r.id); dlg.current?.showModal(); }}>
                          <Icon name="close" size={15} />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <dialog ref={dlg} className="kb-dialog" aria-labelledby="kb-cancel-t">
        <form action={action}>
          <b id="kb-cancel-t">{k.cancelTitle}</b>
          {cancelRow && (
            <p>{fmtDateTime(cancelRow.at)} · {srcLabel(cancelRow)} · {fmtMoney(cancelRow.amount)} {d.common.sum}</p>
          )}
          <input type="hidden" name="entryId" value={cancelId ?? ''} />
          <div className="kb-field">
            <label htmlFor="kb-reason">{k.cancelReason}</label>
            <textarea id="kb-reason" name="reason" rows={3} required maxLength={300} />
          </div>
          <p>{k.cancelHint}</p>
          {state?.error && <span className="kb-msg kb-msg--err" role="alert">{state.error}</span>}
          <div className="kb-toggles">
            <button type="submit" className="kb-save" disabled={pending}>{k.cancelConfirm}</button>
            <button type="button" className="kb-btn" onClick={() => dlg.current?.close()}>{k.back}</button>
          </div>
        </form>
      </dialog>
    </section>
  );
}
