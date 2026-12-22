'use client';

import { useEffect, useState } from 'react';
import { localDateKey } from '@/lib/gs1';
import { SALE_DAY_MIN } from '@/lib/sales/saleDay';
import { fmtDate } from '@/lib/format';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';

/**
 * Sotuv sanasi (telefon do'kon egasi): standart — bugun, o'tgan kun tanlansa sotuv shu kunga yoziladi.
 * `value` — bo'sh (bugun) yoki YYYY-MM-DD; `name` berilsa forma bilan ketadi.
 */
export default function SaleDayField({ id, value, onChange, name, disabled }: {
  id: string; value: string; onChange: (v: string) => void; name?: string; disabled?: boolean;
}) {
  const t = useDict().sales.saleDay;
  // Bugungi sana faqat brauzerda (server/klient vaqti farqi hydration xatosiga olib kelmasin)
  const [today, setToday] = useState('');
  useEffect(() => { setToday(localDateKey()); }, []);
  const past = !!value && value >= SALE_DAY_MIN && value < today;

  return (
    <div className="auth-field sale-day" style={{ margin: 0 }}>
      <label htmlFor={id}>{t.label}</label>
      <input
        id={id}
        type="date"
        className="input"
        value={value || today}
        min={SALE_DAY_MIN}
        max={today || undefined}
        onChange={(e) => onChange(e.target.value === today ? '' : e.target.value)}
        disabled={disabled || !today}
        aria-describedby={`${id}-hint`}
      />
      <small id={`${id}-hint`} className="field-hint" aria-live="polite">
        {past ? tr(t.pastHint, { date: fmtDate(`${value}T00:00:00`) }) : t.todayHint}
      </small>
      {name && <input type="hidden" name={name} value={value} />}
    </div>
  );
}
