/**
 * Aksiya ro'yxati uchun sof yordamchilar (server va client): holat, qiymat va jadval matni.
 */
import { tr } from '@/lib/i18n/fmt';
import { fmtMoney } from '@/lib/format';
import { tashkentDayKey } from '@/lib/period';
import type { PromoListItem } from '@/app/actions/promos';
import type { uz } from '@/lib/i18n/dict/promos';

export type PromoStatus = 'active' | 'scheduled' | 'expired' | 'usedUp' | 'archived';
type K = typeof uz;

const DAY_MS = 86_400_000;

export function promoStatus(p: Pick<PromoListItem, 'active' | 'startAt' | 'endAt' | 'maxUses' | 'usedCount'>, now = new Date()): PromoStatus {
  if (!p.active) return 'archived';
  const t = now.getTime();
  if (p.endAt && new Date(p.endAt).getTime() <= t) return 'expired';
  if (p.maxUses != null && p.usedCount >= p.maxUses) return 'usedUp';
  if (p.startAt && new Date(p.startAt).getTime() > t) return 'scheduled';
  return 'active';
}

export function promoValueSummary(p: PromoListItem, k: K): string {
  const s = k.summary;
  switch (p.type) {
    case 'percent': return tr(s.percent, { value: p.value ?? 0 });
    case 'amount': return tr(s.amount, { value: fmtMoney(p.value ?? 0) });
    case 'nm': return tr(s.nm, { n: p.n ?? 0, m: p.m ?? 0 });
    case 'bundle': return tr(s.bundle, { count: p.bundleCount ?? 0, price: fmtMoney(p.bundlePrice ?? 0) });
    case 'check': return tr(p.valueKind === 'amount' ? s.checkAmount : s.checkPercent, {
      threshold: fmtMoney(p.threshold ?? 0), value: p.valueKind === 'amount' ? fmtMoney(p.value ?? 0) : p.value ?? 0,
    });
  }
}

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
/** YYYY-MM-DD → DD.MM.YYYY */
const dmy = (key: string) => key.split('-').reverse().join('.');

/** Jadval: sanalar (tugash — kiritilgan oxirgi kun), hafta kunlari, soatlar */
export function promoScheduleText(p: PromoListItem, k: K): string {
  const parts: string[] = [];
  const start = p.startAt ? dmy(tashkentDayKey(new Date(p.startAt))) : '';
  const end = p.endAt ? dmy(tashkentDayKey(new Date(new Date(p.endAt).getTime() - DAY_MS))) : '';
  if (start && end) parts.push(`${start} — ${end}`);
  else if (start) parts.push(tr(k.fromDate, { date: start }));
  else if (end) parts.push(tr(k.toDate, { date: end }));
  if (p.weekdays?.length) parts.push(p.weekdays.map((w) => k.weekdaysShort[w - 1]).join(', '));
  if (p.minuteFrom != null && p.minuteTo != null) parts.push(`${hhmm(p.minuteFrom)}–${hhmm(p.minuteTo)}`);
  return parts.length ? parts.join(' · ') : k.always;
}
