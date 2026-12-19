/**
 * Do'kon sotuv qoidalari — server (web/lib/sales/saleRules.ts) bilan AYNAN bir xil hisob.
 * Chek jamini yaxlitlash: farq serverga `roundingAdjustment` bo'lib yuboriladi, server tekshiradi va yozadi.
 */
import type { MeResponse } from './auth';

export type SaleRules = NonNullable<MeResponse['saleRules']>;

export const DEFAULT_SALE_RULES: SaleRules = {
  roundingStep: 0,
  roundingMode: 'down',
  allowPriceChange: true,
  forbidBelowCost: false,
  allowNegativeStock: false,
};

export function saleRulesOf(me: Pick<MeResponse, 'saleRules'> | null | undefined): SaleRules {
  return me?.saleRules ?? DEFAULT_SALE_RULES;
}

/** Yaxlitlash: pastga — qadamga, eng yaqini — yarmi yuqoriga; natija 0 bo'lsa yaxlitlanmaydi */
export function roundTotal(total: number, rules: Pick<SaleRules, 'roundingStep' | 'roundingMode'>): { total: number; adjustment: number } {
  const step = rules.roundingStep;
  const t = Math.round(total);
  if (!step || !(t > 0)) return { total: t, adjustment: 0 };
  const rounded = rules.roundingMode === 'nearest' ? Math.floor((t + step / 2) / step) * step : Math.floor(t / step) * step;
  if (!(rounded > 0)) return { total: t, adjustment: 0 };
  return { total: rounded, adjustment: rounded - t };
}
