'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import Icon from '@/components/icons/Icon';
import { useDict } from '@/lib/i18n/client';

const pad = (n: number) => String(n).padStart(2, '0');
const key = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const show = (k: string) => k.split('-').reverse().join('/');

/** Tez tanlovlar: Bugun · Kecha · Shu hafta (dushanbadan) · Shu oy · O'tgan oy */
function presetRange(p: 'today' | 'yesterday' | 'week' | 'month' | 'prevMonth', now = new Date()): [string, string] {
  const t = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (p === 'today') return [key(t), key(t)];
  if (p === 'yesterday') { const y = new Date(t); y.setDate(y.getDate() - 1); return [key(y), key(y)]; }
  if (p === 'week') { const w = new Date(t); w.setDate(w.getDate() - ((w.getDay() + 6) % 7)); return [key(w), key(t)]; }
  if (p === 'month') return [key(new Date(t.getFullYear(), t.getMonth(), 1)), key(t)];
  return [key(new Date(t.getFullYear(), t.getMonth() - 1, 1)), key(new Date(t.getFullYear(), t.getMonth(), 0))];
}

/** Davr: Sanadan / Sanagacha + tez tanlov. URL ?from=&to= (server qayta yuklaydi) */
export default function KbPeriodBar({ from, to, basePath }: { from: string; to: string; basePath: string }) {
  const k = useDict().sales.kb;
  const router = useRouter();
  const [a, setA] = useState(from);
  const [b, setB] = useState(to);
  const go = (x: string, y: string) => {
    setA(x); setB(y);
    router.push(`${basePath}?from=${x}&to=${y}`, { scroll: false });
  };
  const presets = (['today', 'yesterday', 'week', 'month', 'prevMonth'] as const);

  return (
    <div className="kb-card kb-period">
      <span className="kb-period-l"><Icon name="clock" size={16} /> {k.period}</span>
      <label>{k.from}<input type="date" value={a} max={b || undefined} onChange={(e) => setA(e.target.value)} /></label>
      <label>{k.to}<input type="date" value={b} min={a || undefined} onChange={(e) => setB(e.target.value)} /></label>
      <button type="button" className="kb-btn" onClick={() => a && b && go(a <= b ? a : b, a <= b ? b : a)}>{k.show}</button>
      {presets.map((p) => {
        const [x, y] = presetRange(p);
        return (
          <button key={p} type="button" className="kb-chip" aria-pressed={from === x && to === y} onClick={() => go(x, y)}>
            {k.presets[p]}
          </button>
        );
      })}
      <span className="kb-period-range">{show(from)} — {show(to)}</span>
    </div>
  );
}
