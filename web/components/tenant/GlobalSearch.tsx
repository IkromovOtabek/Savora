'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Icon from '@/components/icons/Icon';
import { useDict } from '@/lib/i18n/client';
import { fmtMoney } from '@/lib/format';
import { globalSearchAction, type GlobalHit } from '@/app/actions/search';

const KIND_ICON = { product: 'box', customer: 'user', sale: 'cart' } as const;

/**
 * Yuqori paneldagi umumiy qidiruv: tovar, mijoz, sotuv — bitta ro'yxatda.
 * Karta o'ng yuqorisida — qayerdan (bo'lim nomi); kartani bosish — tafsilot,
 * o'ngdagi strelka — shu bo'lim ro'yxati (shu so'rov bilan). Enter — ombor ro'yxati (eski xulq).
 */
export default function GlobalSearch({ fallbackAction }: { fallbackAction: string }) {
  const d = useDict();
  const t = d.shell.layout;
  const router = useRouter();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<GlobalHit[]>([]);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState('');
  const [pending, start] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLFormElement>(null);
  const seq = useRef(0);

  // So'rov — 250 ms kutib (har harfga emas)
  useEffect(() => {
    const v = q.trim();
    if (v.length < 2) { setHits([]); setDone(''); return; }
    const id = ++seq.current;
    const timer = setTimeout(() => {
      start(async () => {
        const res = await globalSearchAction(v).catch(() => [] as GlobalHit[]);
        if (id !== seq.current) return;
        setHits(res);
        setDone(v);
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  // ⌘K / Ctrl+K — qidiruvga o'tish; tashqariga bosish — yopish
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); inputRef.current?.focus(); setOpen(true); }
    };
    const onDown = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown); };
  }, []);

  function go(href: string) {
    setOpen(false);
    router.push(href);
  }

  const kindLabel: Record<GlobalHit['kind'], string> = { product: t.searchFromProducts, customer: t.searchFromCustomers, sale: t.searchFromSales };
  const show = open && q.trim().length >= 2;

  return (
    <form
      ref={boxRef}
      action={fallbackAction}
      method="get"
      role="search"
      className={`t-search${show ? ' is-open' : ''}`}
      onKeyDown={(e) => { if (e.key === 'Escape') { setOpen(false); inputRef.current?.blur(); } }}
    >
      <Icon name="search" size={16} />
      <input
        ref={inputRef}
        type="search"
        name="q"
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        placeholder={t.searchAll}
        aria-label={t.searchAll}
        aria-expanded={show}
        aria-controls="t-gsearch"
        autoComplete="off"
      />
      <kbd aria-hidden="true">⌘K</kbd>
      {show && (
        <div id="t-gsearch" className="t-gs" role="listbox" aria-label={t.searchAll} aria-busy={pending}>
          {hits.length === 0 ? (
            <p className="t-gs-empty">{pending || done !== q.trim() ? d.common.loading : t.searchNothing}</p>
          ) : (
            <ul>
              {hits.map((h) => (
                <li key={`${h.kind}-${h.id}`} className="t-gs-item">
                  {/* Karta — tafsilot oynasi */}
                  <button type="button" className="t-gs-card" onClick={() => go(h.href)} role="option" aria-selected="false">
                    <span className={`t-gs-ic t-gs-ic--${h.kind}`}><Icon name={KIND_ICON[h.kind]} size={16} /></span>
                    <span className="t-gs-text">
                      <b>{h.title}</b>
                      {(h.sub || h.amount) && (
                        <small>{[h.sub, h.amount ? `${fmtMoney(h.amount)} ${d.common.sum}` : ''].filter(Boolean).join(' · ')}</small>
                      )}
                    </span>
                    <span className="t-gs-src">{kindLabel[h.kind]}</span>
                  </button>
                  {/* Strelka — shu bo'lim (ro'yxat) oynasi */}
                  <Link href={h.listHref} className="t-gs-go" onClick={() => setOpen(false)} aria-label={`${t.searchOpenSection}: ${kindLabel[h.kind]}`} title={t.searchOpenSection}>
                    <Icon name="arrowRight" size={16} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </form>
  );
}
