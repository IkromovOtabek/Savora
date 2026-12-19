'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { createInventoryCountAction } from '@/app/actions/inventoryCount';
import { toast } from '@/lib/toast';
import { useDict } from '@/lib/i18n/client';

interface Opt { id: string; name: string }
interface Cat extends Opt { parentId: string | null }

/** Yangi inventarizatsiya: filial, tur (to'liq / qisman: turkumlar yoki faqat skanerlanganlar), izoh → yaratish + boshlash */
export default function NewCountForm({ branches, categories, fixedBranch }: { branches: Opt[]; categories: Cat[]; fixedBranch: boolean }) {
  const d = useDict();
  const k = d.inventoryCount;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [branchId, setBranchId] = useState(branches[0]?.id ?? '');
  const [type, setType] = useState<'full' | 'partial'>('full');
  const [cats, setCats] = useState<Set<string>>(new Set());
  const [note, setNote] = useState('');

  // Ichma-ich turkumlar: ota turkum ostida chekinish bilan
  const tree = useMemo(() => {
    const kids = new Map<string | null, Cat[]>();
    for (const c of categories) {
      const p = c.parentId && categories.some((x) => x.id === c.parentId) ? c.parentId : null;
      kids.set(p, [...(kids.get(p) ?? []), c]);
    }
    const out: { c: Cat; depth: number }[] = [];
    const walk = (p: string | null, depth: number) => {
      for (const c of kids.get(p) ?? []) { out.push({ c, depth }); if (depth < 6) walk(c.id, depth + 1); }
    };
    walk(null, 0);
    return out;
  }, [categories]);

  function toggle(id: string) {
    setCats((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    start(async () => {
      const r = await createInventoryCountAction({
        branchId, type, note: note.trim() || undefined,
        ...(type === 'partial' ? { categoryIds: [...cats] } : {}),
      });
      if (r.ok) {
        if (r.success) toast(r.success, 'success');
        router.push(`/app/inventory/counts/${r.data.id}`);
        return;
      }
      toast(r.error, 'error');
      const id = typeof r.details?.id === 'string' ? r.details.id : null;
      if (id) router.push(`/app/inventory/counts/${id}`);
    });
  }

  return (
    <form className="ic-form" onSubmit={submit}>
      <label className="ic-field">
        <span>{k.new.branch}</span>
        <select className="input" value={branchId} onChange={(e) => setBranchId(e.target.value)} disabled={fixedBranch || branches.length < 2} required>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </label>

      <fieldset className="ic-field">
        <legend>{k.new.type}</legend>
        <div className="ic-types" role="radiogroup" aria-label={k.new.type}>
          {(['full', 'partial'] as const).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={type === t} className={`ic-type${type === t ? ' is-on' : ''}`} onClick={() => setType(t)}>
              <b>{k.types[t]}</b>
              <small>{k.typeHints[t]}</small>
            </button>
          ))}
        </div>
      </fieldset>

      {type === 'partial' && (
        <fieldset className="ic-field">
          <legend>{k.new.categories}</legend>
          {tree.length === 0 ? (
            <p className="ic-hint">{k.new.noCategories}</p>
          ) : (
            <>
              <p className="ic-hint">{k.new.categoriesHint}</p>
              <ul className="ic-cats">
                {tree.map(({ c, depth }) => (
                  <li key={c.id} style={{ paddingLeft: depth * 18 }}>
                    <label className="ic-check">
                      <input type="checkbox" checked={cats.has(c.id)} onChange={() => toggle(c.id)} />
                      <span>{c.name}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
        </fieldset>
      )}

      <label className="ic-field">
        <span>{k.new.note}</span>
        <input className="input" value={note} maxLength={300} placeholder={k.new.notePh} onChange={(e) => setNote(e.target.value)} />
      </label>

      <div>
        <button type="submit" className="btn btn-primary" disabled={pending || !branchId}>{k.new.submit}</button>
      </div>
    </form>
  );
}
