'use client';

import { useDict } from '@/lib/i18n/client';
import type { SegmentOption } from './types';

/** Guruh (bitta) va teglar (bir nechta) tanlovi — formaga `segmentsField=1`, `groupId`, `tagIds` qo'shadi */
export default function SegmentFields({
  groups,
  tags,
  groupId,
  tagIds,
  disabled,
  idPrefix = 'seg',
}: {
  groups: SegmentOption[];
  tags: SegmentOption[];
  groupId?: string;
  tagIds?: string[];
  disabled?: boolean;
  idPrefix?: string;
}) {
  const t = useDict().customerCrm.assign;
  const selected = new Set(tagIds ?? []);
  return (
    <>
      <input type="hidden" name="segmentsField" value="1" />
      <div className="auth-field">
        <label htmlFor={`${idPrefix}-group`}>{t.group}</label>
        <select id={`${idPrefix}-group`} name="groupId" defaultValue={groupId ?? ''} disabled={disabled}>
          <option value="">{t.noGroup}</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      </div>
      <div className="auth-field">
        <span className="cc-field-l">{t.tags}</span>
        {tags.length === 0 ? (
          <p className="cc-hint">{t.noTags}</p>
        ) : (
          <div className="cc-tagpick" role="group" aria-label={t.tags}>
            {tags.map((tg) => (
              <label key={tg.id}>
                <input type="checkbox" name="tagIds" value={tg.id} defaultChecked={selected.has(tg.id)} disabled={disabled} />
                {tg.name}
              </label>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
