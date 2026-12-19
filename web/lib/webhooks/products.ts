import { Types } from 'mongoose';
import { getTenantModels } from '../tenantDb';
import { getStockQty } from '../productQuantity';
import { logError } from '../logger';
import type { IProduct } from '../models/tenant/Product';
import { enqueueEvent, hasSubscribers } from './outbox';

/**
 * Mahsulot ilgaklaridan yig'ilgan o'zgarishlar → `product.updated` (har mahsulot) va `stock.changed`
 * (qoldiq maydonlari tegilganlar). Obunachi bo'lmasa — bazaga umuman so'rov yuborilmaydi (kesh).
 */
type ProductLean = IProduct & { _id: Types.ObjectId; updatedAt?: Date; deletedAt?: Date | null };

export async function flushProductEvents(dbName: string, ids: Map<string, boolean>): Promise<{ product: number; stock: number }> {
  const out = { product: 0, stock: 0 };
  try {
    const wantProduct = await hasSubscribers(dbName, ['product.updated']);
    const wantStock = await hasSubscribers(dbName, ['stock.changed']);
    if (!wantProduct && !wantStock) return out;
    const { Product } = await getTenantModels(dbName);
    const list = await Product.find(
      { _id: { $in: [...ids.keys()].map((id) => new Types.ObjectId(id)) }, systemKey: { $exists: false } },
      {
        name: 1, itemCode: 1, branchId: 1, unit: 1, salePrice: 1, oldPrice: 1, trackQuantity: 1, quantity: 1, soldQuantity: 1,
        status: 1, kind: 1, barcode: 1, category: 1, variantGroupId: 1, variantName: 1, updatedAt: 1, deletedAt: 1,
      },
    ).setOptions({ withDeleted: true }).lean<ProductLean[]>();
    for (const p of list) {
      const available = getStockQty(p);
      if (wantProduct) {
        out.product += await enqueueEvent(dbName, 'product.updated', {
          id: String(p._id), itemCode: p.itemCode ?? null, name: p.name, branchId: String(p.branchId), unit: p.unit ?? 'dona',
          prices: { sale: p.salePrice, old: p.oldPrice ?? null, currency: 'UZS' }, barcode: p.barcode ?? null,
          category: p.category ?? null, variant: p.variantGroupId ? { groupId: p.variantGroupId, name: p.variantName ?? null } : null,
          available, status: p.status, deleted: !!p.deletedAt, updatedAt: p.updatedAt ? new Date(p.updatedAt).toISOString() : null,
        });
      }
      if (wantStock && ids.get(String(p._id)) && p.kind !== 'service' && p.kind !== 'bundle') {
        out.stock += await enqueueEvent(dbName, 'stock.changed', {
          productId: String(p._id), itemCode: p.itemCode ?? null, name: p.name, branchId: String(p.branchId), unit: p.unit ?? 'dona',
          trackQuantity: !!p.trackQuantity, available, status: p.status, deleted: !!p.deletedAt,
        });
      }
    }
  } catch (e) {
    logError('webhook.products', e, { dbName });
  }
  return out;
}
