import { emitWebhook } from './emit';

/**
 * Sotuv hodisalari — sotuv yadrosidan (lib/sales/*, lib/posSync.ts) bitta qator bilan chaqiriladi.
 * Faqat navbatga qo'yadi (fon, await yo'q), xato chaqiruvchiga chiqmaydi. Ichki maydonlar (kelish narxi) yuborilmaydi.
 */
type SoldLine = {
  saleId: string; saleNo: string; qty: number; total: number; remaining: number; discount?: number;
  promoDiscount?: number; bonusRedeemed?: number;
  product: { _id: unknown; name: string; unit?: string | null; itemCode?: string | null; branchId?: unknown };
};

export function emitSaleCreated(
  dbName: string | undefined,
  sales: readonly SoldLine[],
  info: { paymentType: string; methods?: string[]; source: string; checkoutId?: string },
): void {
  if (!sales.length) return;
  emitWebhook(dbName, 'sale.created', {
    checkoutId: info.checkoutId ?? null,
    source: info.source,
    paymentType: info.paymentType,
    methods: info.methods ?? [],
    branchId: sales[0].product.branchId ? String(sales[0].product.branchId) : null,
    total: sales.reduce((s, r) => s + r.total, 0),
    // Aksiya chegirmasi (discount ichida) va bonus bilan to'langan qism (pul emas — total ga kirmaydi)
    promoDiscount: sales.reduce((s, r) => s + (r.promoDiscount ?? 0), 0),
    bonusRedeemed: sales.reduce((s, r) => s + (r.bonusRedeemed ?? 0), 0),
    remaining: sales.reduce((s, r) => s + r.remaining, 0),
    currency: 'UZS',
    items: sales.map((r) => ({
      saleId: r.saleId, saleNo: r.saleNo, productId: String(r.product._id), itemCode: r.product.itemCode ?? null,
      name: r.product.name, qty: r.qty, unit: r.product.unit ?? 'dona', total: r.total, discount: r.discount ?? 0,
      promoDiscount: r.promoDiscount ?? 0, bonusRedeemed: r.bonusRedeemed ?? 0,
    })),
  });
}

export function emitSaleReturned(
  dbName: string | undefined,
  r: { saleId: string; saleNo: string; type: 'partial' | 'cancel'; qty: number; amount: number; refund: number; bonusRefund?: number; reason?: string },
): void {
  // bonusRefund — mijoz bonus balansiga qaytgan bonus (pul emas; refund — faqat pul)
  emitWebhook(dbName, 'sale.returned', { ...r, bonusRefund: r.bonusRefund ?? 0, currency: 'UZS', reason: r.reason ?? null });
}
