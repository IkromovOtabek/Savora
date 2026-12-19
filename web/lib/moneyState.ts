import { Types } from 'mongoose';
import type { getTenantModels } from './tenantDb';
import { profitReport, type ProfitReport, type ProfitSaleLine } from './monitoring';
import { bankFinancedFilter, saleProfitRevenue } from './bankCredit';
import { earlierNasiyaFilter, loadCostFallback, saleCost, saleProfitParts } from './saleProfit';
import { loadBranchCash } from './branchCash';

type M = Pick<Awaited<ReturnType<typeof getTenantModels>>, 'Sale' | 'Product' | 'Branch' | 'CashFlow' | 'FinanceCategory' | 'BankReceipt'>;

const PROFIT_SALE_FIELDS = 'branchId productId totalAmount paidAmount remainingAmount paymentType bankName bankParts productSnapshot createdAt payments.amount payments.paidAt returns.refundAmount returns.returnedAt';

/**
 * Davr foydasi — web «Hisobot», mobil «Foyda hisobi» va bosh sahifa «Pul holati» uchun bitta formula (lib/monitoring.profitReport).
 * `branchIds` — filial login: faqat o'z filiali sotuvi, bank puli va kirim-chiqimi.
 */
export async function loadPeriodProfit(m: M, start: Date, end: Date, branchIds?: string[]): Promise<ProfitReport> {
  const range = { createdAt: { $gte: start, $lt: end } };
  const bMatch = branchIds ? { branchId: { $in: branchIds.map((id) => new Types.ObjectId(id)) } } : {};
  const [branches, sales, flows, categories, receipts] = await Promise.all([
    m.Branch.find({ active: true, ...(branchIds ? { _id: { $in: branchIds } } : {}) }).select('name').sort({ createdAt: 1 }).lean(),
    // Shu davr sotuvlari + oldin sotilgan nasiyalarning shu davrdagi to'lovlari
    m.Sale.find({ ...bMatch, $or: [{ ...range, status: { $ne: 'cancelled' } }, earlierNasiyaFilter(start, end)] }).select(PROFIT_SALE_FIELDS).lean(),
    m.CashFlow.find({ ...bMatch, ...range, category: { $nin: [null, ''] } }).select('type amount category branchId createdAt').lean(),
    m.FinanceCategory.find().select('name type system inProfit').lean(),
    m.BankReceipt.find({ ...bMatch, receivedAt: { $gte: start, $lt: end } }).select('amount branchId receivedAt').lean(),
  ]);
  // Tannarx — sotuv vaqtidagi snapshot; eski sotuvlarda yo'q bo'lsa mahsulotning joriy xarid narxi
  const fallback = await loadCostFallback(m.Product, sales);
  const lines: ProfitSaleLine[] = sales.map((s) => {
    const cost = saleCost(s, fallback);
    return { branchId: String(s.branchId), revenue: saleProfitRevenue(s), cost, at: s.createdAt ?? start, parts: saleProfitParts(s, cost) };
  });
  return profitReport({
    lines,
    flows,
    categories,
    branches: branches.map((b) => ({ id: String(b._id), name: b.name })),
    receipts: receipts.map((r) => ({ amount: r.amount, branchId: r.branchId, at: r.receivedAt })),
    start,
    end,
  });
}

export interface MoneyState {
  /** Kassadagi naqd (Naqd kassa formulasi: naqd sotuv + bankdan olingan + kirim − chiqim) */
  cash: number;
  /** Banklardan hali olinmagan pul (bank krediti ulushi) */
  bank: number;
  /** Mijozlar qarzi (qarz + nasiya qoldig'i) */
  debtors: number;
  /** Ombordagi tovar tannarxda — `withStock` bo'lsa */
  stock: number | null;
  /** Jami = naqd + bank + mijozlar qarzi (+ ombor) */
  total: number;
  /** Shu oy foydasi: yalpi (sotuv − tannarx, nasiya/bank qoidalari bilan) va sof (kirim − xarajat bilan) */
  gross: number;
  net: number;
}

/**
 * «Pul holati» — biznesda hozir qancha pul bor va qayerda: kassada, bankda, mijozlarda, omborda; shu oy foydasi.
 * Filial login — faqat o'z filiali bo'yicha.
 */
export async function loadMoneyState(m: M, opts: { branchId?: string; withStock: boolean; monthStart: Date; monthEnd: Date }): Promise<MoneyState> {
  const ids = opts.branchId ? [opts.branchId] : undefined;
  const bMatch = ids ? { branchId: new Types.ObjectId(opts.branchId) } : {};
  const [cashRes, debtAgg, bankAgg, stockAgg, profit] = await Promise.all([
    loadBranchCash(m, ids),
    m.Sale.aggregate<{ total: number }>([
      { $match: { ...bMatch, status: 'partial', paymentType: { $in: ['debt', 'installment'] } } },
      { $group: { _id: null, total: { $sum: '$remainingAmount' } } },
    ]),
    // «Hisoblar holati» bilan bir xil: bank krediti — bank qoldig'i, bank + nasiya — bank qismlari
    m.Sale.aggregate<{ total: number }>([
      { $match: { ...bMatch, status: { $ne: 'cancelled' }, ...bankFinancedFilter() } },
      { $group: { _id: null, total: { $sum: { $cond: [
        { $eq: ['$paymentType', 'bank_credit'] },
        { $subtract: ['$totalAmount', '$paidAmount'] },
        { $sum: '$bankParts.amount' },
      ] } } } },
    ]),
    opts.withStock
      ? m.Product.aggregate<{ total: number }>([
          { $match: { ...bMatch, status: 'in_stock', deletedAt: null } },
          { $group: { _id: null, total: { $sum: { $multiply: [
            { $ifNull: ['$purchasePrice', 0] },
            { $cond: ['$trackQuantity', { $max: [0, { $subtract: [{ $ifNull: ['$quantity', 0] }, { $ifNull: ['$soldQuantity', 0] }] }] }, 1] },
          ] } } } },
        ])
      : Promise.resolve([] as { total: number }[]),
    loadPeriodProfit(m, opts.monthStart, opts.monthEnd, ids),
  ]);

  let cash = 0;
  let bankIn = 0;
  for (const r of cashRes.byBranch.values()) { cash += r.cash; bankIn += r.bankIn; }
  if (!ids) {
    // Filialsiz (eski) kirim-chiqim va bank puli ham biznes pulida
    cash += cashRes.unbranched.income + cashRes.unbranched.bankIn - cashRes.unbranched.expense;
    bankIn += cashRes.unbranched.bankIn;
  }
  const debtors = debtAgg[0]?.total ?? 0;
  const bank = Math.max(0, (bankAgg[0]?.total ?? 0) - bankIn);
  const stock = opts.withStock ? Math.round(stockAgg[0]?.total ?? 0) : null;
  return { cash, bank, debtors, stock, total: cash + bank + debtors + (stock ?? 0), gross: profit.gross, net: profit.net };
}
