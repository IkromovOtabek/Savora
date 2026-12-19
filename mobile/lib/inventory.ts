/** Inventarizatsiya API turlari (server: web/lib/inventoryCount/ops.ts → CountSummary, CountView, CountLineView) */
export type CountStatus = 'draft' | 'counting' | 'completed' | 'cancelled';

export interface AktTotals {
  lines: number;
  counted: number;
  diffLines: number;
  shortageQty: number;
  surplusQty: number;
  shortageCost: number;
  surplusCost: number;
  shortageSale: number;
  surplusSale: number;
}

export interface CountSummary {
  id: string;
  docNo: string;
  branchName: string;
  type: 'full' | 'partial';
  status: CountStatus;
  note: string | null;
  createdAt: string | null;
  startedAt: string | null;
  totals: AktTotals | null;
  applying: boolean;
}

export interface CountLine {
  id: string;
  productId: string;
  name: string;
  code: string | null;
  variantName: string | null;
  unit: string | null;
  trackQuantity: boolean;
  bookQty: number | null;
  countedQty: number | null;
  liveQty: number;
  diff: number | null;
  moved: boolean;
}

export interface CountView extends CountSummary {
  lines: CountLine[];
  total: number;
  akt: AktTotals;
}

export interface Candidate { id: string; name: string; variantName: string | null; code: string | null; stock: number }

export type LineFilter = 'all' | 'uncounted' | 'counted' | 'diff';

/** Farq ishorasi bilan: +2, −1,5 */
export function signedQty(n: number, fmt: (x: number) => string): string {
  return n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(-n)}` : '0';
}
