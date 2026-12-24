/**
 * Nasiya to'lov tartibi: kunlik / haftalik / oylik (web lib/installment bilan bir xil qoidalar).
 * `installmentMonths` — to'lovlar soni shu birlikda; eski server birlikni bermaydi — oylik.
 */
export type InstallmentUnit = 'day' | 'week' | 'month';
export const INSTALLMENT_UNITS: readonly InstallmentUnit[] = ['day', 'week', 'month'];
export const INSTALLMENT_MAX: Record<InstallmentUnit, number> = { day: 365, week: 52, month: 60 };
/** Tez tanlovlar va tartib almashganda taklif qilinadigan son */
export const INSTALLMENT_PRESETS: Record<InstallmentUnit, number[]> = { day: [10, 30, 60, 90], week: [4, 8, 12, 24], month: [3, 6, 9, 12] };
export const INSTALLMENT_DEFAULT: Record<InstallmentUnit, string> = { day: '30', week: '12', month: '6' };
/** Birinchi to'lov eng kechi bilan sotuv kunidan shuncha oy keyin */
export const FIRST_PAY_MAX_MONTHS = 3;

/** Sana + N davr; oyda — oy oxiridan oshmaydi (31-yanvar + 1 oy = 28-fevral) */
export function addInstallmentUnits(d: Date, n: number, unit: InstallmentUnit): Date {
  if (unit !== 'month') return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n * (unit === 'week' ? 7 : 1));
  const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate();
  return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last));
}

const uzUnit = (w: string, adj: string, max: number) => ({
  name: adj,
  count: `{n} ${w}`,
  suffix: w,
  nth: `{n}-${w}`,
  partial: `{n}-${w} · {a} dan {v} to'landi`,
  one: `Bir ${w} · {v}`,
  meta: `{a}/{b} ${w}`,
  payment: `${adj} to'lov`,
  approx: `${adj} (taxminan)`,
  preview: `${adj} to'lov ≈ {v}`,
  bad: `1 dan ${max} gacha (${w})`,
});
export const uzInstallment = {
  day: uzUnit('kun', 'Kunlik', INSTALLMENT_MAX.day),
  week: uzUnit('hafta', 'Haftalik', INSTALLMENT_MAX.week),
  month: uzUnit('oy', 'Oylik', INSTALLMENT_MAX.month),
};

const ruUnit = (name: string, adj: string, abbr: string, nth: string, one: string, max: number) => ({
  name,
  count: `{n} ${abbr}`,
  suffix: abbr,
  nth: `{n}-${nth}`,
  partial: `{n}-${nth} · оплачено {v} из {a}`,
  one: `${one} · {v}`,
  meta: `{a}/{b} ${abbr}`,
  payment: `${adj} платёж`,
  approx: `${name} (примерно)`,
  preview: `${name} ≈ {v}`,
  bad: `От 1 до ${max} (${abbr})`,
});
export const ruInstallment: typeof uzInstallment = {
  day: ruUnit('Ежедневно', 'Ежедневный', 'дн.', 'й день', 'Один день', INSTALLMENT_MAX.day),
  week: ruUnit('Еженедельно', 'Еженедельный', 'нед.', 'я неделя', 'Одна неделя', INSTALLMENT_MAX.week),
  month: ruUnit('Ежемесячно', 'Ежемесячный', 'мес.', 'й месяц', 'Один месяц', INSTALLMENT_MAX.month),
};
