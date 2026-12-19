/**
 * Mijozlar hisoboti — sof funksiyalar (tests/reportsPure.test.ts).
 *
 * Faqat mijozi biriktirilgan, bekor qilinmagan sotuvlar. Tushum = Σ totalAmount (qisman qaytarishdan keyingi
 * qiymat — boshqa hisobotlar bilan bir qoida). Xarid (chek) = bitta kassa savatchasi (checkoutId), u yo'q eski/yakka
 * sotuv — o'zi bitta chek. O'rtacha chek = tushum / cheklar soni.
 * Yangi mijoz — do'kondagi (barcha filiallar) BIRINCHI bekor qilinmagan xaridi shu davrda bo'lgan; qolgani — qaytgan.
 */

export interface CustomerAgg {
  customerId: string;
  checks: number;
  spent: number;
  /** Davrdagi birinchi va oxirgi xarid */
  first: Date;
  last: Date;
}

export interface CustomerRow extends CustomerAgg {
  isNew: boolean;
  avgCheck: number;
}

export interface CustomerGroup {
  customers: number;
  checks: number;
  spent: number;
  avgCheck: number;
}

export interface CustomersSummary {
  rows: CustomerRow[];
  all: CustomerGroup;
  fresh: CustomerGroup;
  returning: CustomerGroup;
}

const avg = (sum: number, n: number) => (n > 0 ? Math.round(sum / n) : 0);

function group(rows: readonly CustomerRow[]): CustomerGroup {
  const checks = rows.reduce((s, r) => s + r.checks, 0);
  const spent = rows.reduce((s, r) => s + r.spent, 0);
  return { customers: rows.length, checks, spent, avgCheck: avg(spent, checks) };
}

/**
 * `firstEver` — mijoz → do'kondagi birinchi xarid lahzasi. Topilmasa (ma'lumot nomuvofiq) — davrdagi birinchisi olinadi,
 * ya'ni mijoz yangi hisoblanadi.
 */
export function summarizeCustomers(aggs: readonly CustomerAgg[], firstEver: ReadonlyMap<string, Date>, start: Date): CustomersSummary {
  const rows: CustomerRow[] = aggs
    .map((a) => {
      const first = firstEver.get(a.customerId) ?? a.first;
      return { ...a, isNew: first.getTime() >= start.getTime(), avgCheck: avg(a.spent, a.checks) };
    })
    .sort((a, b) => b.spent - a.spent || b.checks - a.checks || a.customerId.localeCompare(b.customerId));
  return { rows, all: group(rows), fresh: group(rows.filter((r) => r.isNew)), returning: group(rows.filter((r) => !r.isNew)) };
}
