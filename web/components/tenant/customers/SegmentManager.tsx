'use client';

import { useActionState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { deleteSegmentAction, saveSegmentAction } from '@/app/actions/customerSegments';
import { useToastOnState } from '@/lib/useToastOnState';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';
import Icon from '@/components/icons/Icon';

export interface SegmentRowData {
  id: string;
  name: string;
  color?: string;
  cashbackPercent?: number;
  noTierDiscount?: boolean;
  count: number;
}

type Kind = 'group' | 'tag';
const DEFAULT_COLOR: Record<Kind, string> = { group: '#2563eb', tag: '#64748b' };

/** Guruh/teg maydonlari (yangi va tahrir formasi uchun bir xil) */
function Fields({ kind, row, disabled }: { kind: Kind; row?: SegmentRowData; disabled: boolean }) {
  const t = useDict().customerCrm.segments;
  const p = row ? row.id : `new-${kind}`;
  return (
    <>
      <input type="hidden" name="kind" value={kind} />
      {row && <input type="hidden" name="id" value={row.id} />}
      <input type="color" name="color" defaultValue={row?.color ?? DEFAULT_COLOR[kind]} aria-label={t.color} disabled={disabled} />
      <input type="text" name="name" required maxLength={60} defaultValue={row?.name} placeholder={t.namePh} aria-label={t.name} disabled={disabled} />
      {kind === 'group' && (
        <>
          <input
            type="text"
            name="cashbackPercent"
            inputMode="decimal"
            defaultValue={row?.cashbackPercent ?? ''}
            placeholder={t.cashbackPh}
            aria-label={t.cashback}
            title={t.cashbackHint}
            disabled={disabled}
            id={`${p}-cb`}
          />
          <label className="cc-check">
            <input type="checkbox" name="noTierDiscount" defaultChecked={!!row?.noTierDiscount} disabled={disabled} />
            {t.noTierDiscount}
          </label>
        </>
      )}
    </>
  );
}

function NewSegment({ kind }: { kind: Kind }) {
  const [state, action, pending] = useActionState(saveSegmentAction, null);
  useToastOnState(state);
  const t = useDict().customerCrm.segments;
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.success) ref.current?.reset();
  }, [state]);
  return (
    <div className="cc-seg-new">
      <form action={action} ref={ref} className="cc-seg-form" aria-label={kind === 'group' ? t.newGroup : t.newTag}>
        <Fields kind={kind} disabled={pending} />
        <button type="submit" className="btn btn-primary btn-sm btn-with-icon" disabled={pending}>
          <Icon name="plus" size={15} /> {t.add}
        </button>
      </form>
      {state?.error && <div className="auth-alert auth-alert--error" role="alert">{state.error}</div>}
      {kind === 'group' && <p className="cc-hint">{t.cashbackHint}</p>}
    </div>
  );
}

function DeleteSegment({ row }: { row: SegmentRowData }) {
  const [state, action, pending] = useActionState(deleteSegmentAction, null);
  useToastOnState(state);
  const t = useDict().customerCrm.segments;
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm(tr(t.deleteConfirm, { name: row.name, n: row.count }))) e.preventDefault();
      }}
    >
      <input type="hidden" name="id" value={row.id} />
      <button type="submit" className="btn btn-ghost btn-sm cl-del" disabled={pending} aria-label={`${t.delete}: ${row.name}`} title={t.delete}>
        <Icon name="trash" size={15} />
      </button>
    </form>
  );
}

function SegmentRow({ kind, row }: { kind: Kind; row: SegmentRowData }) {
  const [state, action, pending] = useActionState(saveSegmentAction, null);
  useToastOnState(state);
  const d = useDict();
  const t = d.customerCrm.segments;
  const param = kind === 'group' ? 'group' : 'tag';
  return (
    <li className="cc-seg-row">
      <div className="cc-seg-form">
        <form action={action} className="cc-seg-form" style={{ flex: 1 }}>
          <Fields kind={kind} row={row} disabled={pending} />
          <button type="submit" className="btn btn-tinted btn-sm" disabled={pending}>{pending ? '…' : t.save}</button>
        </form>
        <DeleteSegment row={row} />
      </div>
      {state?.error && <div className="auth-alert auth-alert--error" role="alert">{state.error}</div>}
      <div className="cc-seg-meta">
        <span>{tr(t.customersN, { n: row.count })}</span>
        {row.count > 0 && <Link href={`/app/customers?${param}=${row.id}`}>{t.showCustomers}</Link>}
        {kind === 'group' && (
          <span>
            {t.cashback}: {row.cashbackPercent != null ? `${row.cashbackPercent}%` : t.shopRate}
            {row.noTierDiscount ? ` · ${t.noTier}` : ''}
          </span>
        )}
      </div>
    </li>
  );
}

function Column({ kind, rows }: { kind: Kind; rows: SegmentRowData[] }) {
  const t = useDict().customerCrm.segments;
  return (
    <section className="cl-card cl-pdaftar" aria-labelledby={`cc-${kind}-h`}>
      <header className="cl-pdaftar-h">
        <div>
          <h2 id={`cc-${kind}-h`}>{kind === 'group' ? t.groups : t.tags}</h2>
          <small>{kind === 'group' ? t.groupsSub : t.tagsSub}</small>
        </div>
      </header>
      <NewSegment kind={kind} />
      {rows.length === 0 ? (
        <p className="cl-phist-empty">{kind === 'group' ? t.emptyGroups : t.emptyTags}</p>
      ) : (
        <ul className="cc-seg-list">
          {rows.map((r) => <SegmentRow key={r.id} kind={kind} row={r} />)}
        </ul>
      )}
    </section>
  );
}

export default function SegmentManager({ groups, tags }: { groups: SegmentRowData[]; tags: SegmentRowData[] }) {
  return (
    <div className="cc-seg-grid">
      <Column kind="group" rows={groups} />
      <Column kind="tag" rows={tags} />
    </div>
  );
}
