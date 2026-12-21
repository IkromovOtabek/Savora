'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import Icon from '@/components/icons/Icon';

/**
 * Bosh sahifa: do'kon (filial) tanlash — faqat do'kon egasiga. Tanlov ?b= orqali server'da qo'llanadi
 * (tushum, sotuvlar, pul holati shu filial bo'yicha). Escape va tashqariga bosish yopadi.
 */
export default function DashBranchPicker({ current, allLabel, items, hrefFor, label }: {
  /** Tanlangan filial id ('' — barchasi) */
  current: string;
  allLabel: string;
  items: { id: string; name: string }[];
  /** Har variant uchun tayyor havola (server'da davr saqlangan holda) */
  hrefFor: Record<string, string>;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus(); } };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const options = [{ id: '', name: allLabel }, ...items];
  const currentName = options.find((o) => o.id === current)?.name ?? allLabel;
  return (
    <div className="t-bpick" ref={box}>
      <button
        ref={btn}
        type="button"
        className={`t-bpick-btn${open ? ' is-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        aria-label={`${label}: ${currentName}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{currentName}</span>
        <Icon name="chevron" size={18} />
      </button>
      {open && (
        <div className="t-bpick-menu" role="menu" id={id}>
          {options.map((o) => (
            <Link
              key={o.id || 'all'}
              href={hrefFor[o.id]}
              scroll={false}
              role="menuitemradio"
              aria-checked={o.id === current}
              className="t-bpick-item"
              onClick={() => setOpen(false)}
            >
              <span>{o.name}</span>
              {o.id === current && <Icon name="check" size={18} />}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
