// Mijoz guruh va teglari belgisi (server-safe)
import type { CSSProperties } from 'react';
import type { SegmentOption } from './types';

const dot = (color?: string) => (color ? ({ '--seg': color } as CSSProperties) : undefined);

export default function SegmentBadges({ group, tags }: { group?: SegmentOption | null; tags?: SegmentOption[] }) {
  if (!group && !tags?.length) return null;
  return (
    <span className="cc-segs">
      {group && <span className="cc-seg cc-seg--group" style={dot(group.color)}>{group.name}</span>}
      {tags?.map((t) => <span key={t.id} className="cc-seg" style={dot(t.color)}>{t.name}</span>)}
    </span>
  );
}
