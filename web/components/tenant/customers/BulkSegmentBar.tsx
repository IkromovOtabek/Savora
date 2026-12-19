'use client';

import { useActionState, useEffect, useState } from 'react';
import { bulkSegmentAction } from '@/app/actions/customerSegments';
import { useToastOnState } from '@/lib/useToastOnState';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';
import { BULK_FORM_ID, type SegmentOption } from './types';

type Op = 'setGroup' | 'clearGroup' | 'addTag' | 'removeTag';

/**
 * Ro'yxatdagi tanlangan mijozlarga ommaviy amal. Kartochkalardagi checkbox'lar `form="cc-bulk"` bilan shu formaga
 * bog'langan (ro'yxat server komponenti bo'lib qoladi).
 */
export default function BulkSegmentBar({ groups, tags }: { groups: SegmentOption[]; tags: SegmentOption[] }) {
  const [state, action, pending] = useActionState(bulkSegmentAction, null);
  useToastOnState(state);
  const t = useDict().customerCrm.list;
  const [op, setOp] = useState<Op>('setGroup');
  const [count, setCount] = useState(0);
  const [total, setTotal] = useState(0);

  const boxes = () => Array.from(document.querySelectorAll<HTMLInputElement>(`input[form="${BULK_FORM_ID}"][name="customerIds"]`));
  useEffect(() => {
    setTotal(boxes().length);
    const onChange = (e: Event) => {
      const el = e.target as HTMLInputElement | null;
      if (el?.getAttribute('form') === BULK_FORM_ID) setCount(boxes().filter((b) => b.checked).length);
    };
    document.addEventListener('change', onChange);
    return () => document.removeEventListener('change', onChange);
  }, []);
  useEffect(() => {
    if (!state?.success) return;
    for (const b of boxes()) b.checked = false;
    setCount(0);
  }, [state]);

  const all = count > 0 && count === total;
  const options = op === 'setGroup' ? groups : op === 'clearGroup' ? [] : tags;

  return (
    <form id={BULK_FORM_ID} action={action} className="cc-bulk" aria-label={t.opLabel}>
      <label>
        <input
          type="checkbox"
          checked={all}
          onChange={(e) => {
            for (const b of boxes()) b.checked = e.target.checked;
            setCount(e.target.checked ? boxes().length : 0);
          }}
        />
        {t.selectAll}
      </label>
      <span className="cc-bulk-n" aria-live="polite">{tr(t.selected, { n: count })}</span>
      <select name="op" value={op} onChange={(e) => setOp(e.target.value as Op)} aria-label={t.opLabel} disabled={pending}>
        <option value="setGroup">{t.opSetGroup}</option>
        <option value="clearGroup">{t.opClearGroup}</option>
        <option value="addTag">{t.opAddTag}</option>
        <option value="removeTag">{t.opRemoveTag}</option>
      </select>
      {op !== 'clearGroup' && (
        <select key={op} name="segmentId" defaultValue="" aria-label={t.segmentLabel} disabled={pending} required>
          <option value="" disabled>{t.pick}</option>
          {options.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      )}
      <button type="submit" className="btn btn-primary btn-sm" disabled={pending || count === 0}>{pending ? '…' : t.apply}</button>
    </form>
  );
}
