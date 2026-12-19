import { Schema, Types } from 'mongoose';

/**
 * Ombor hujjati turi: narxni qayta baholash, hisobdan chiqarish yoki ortiqcha (inventarizatsiyada topilgan
 * hisobdan ortiq tovar — omborga kirim; faqat inventarizatsiya akti yozadi, lib/inventoryCount).
 */
export type StockAdjustmentType = 'revaluation' | 'writeoff' | 'surplus';
/**
 * production_scrap — ishlab chiqarish brak (akt bilan avtomatik), offcut — bichim qoldig'i/chiqindi,
 * inventory — inventarizatsiya kamomadi (faqat sanoq akti yozadi; bekor qilinmaydi — akt bilan boshqariladi)
 */
export const WRITE_OFF_REASONS = ['defective', 'lost', 'expired', 'other', 'production_scrap', 'offcut', 'inventory'] as const;
export type WriteOffReason = (typeof WRITE_OFF_REASONS)[number];

export interface IStockAdjustmentItem {
  productId: Types.ObjectId;
  name: string;
  /** Qayta baholash: eski/yangi narxlar */
  oldSalePrice?: number;
  newSalePrice?: number;
  oldWholesalePrice?: number;
  newWholesalePrice?: number;
  /** Hisobdan chiqarish: soni va kelish narxi (zarar = qty × purchasePrice) */
  qty?: number;
  purchasePrice?: number;
}

/**
 * Ombor hujjati — bitta amalda bir nechta mahsulot. Mahsulot tarixiga ham yoziladi
 * (revalued / writtenOff); hujjat esa umumiy tarix va zarar hisobi uchun.
 */
export interface IStockAdjustment {
  /** QB-0001 (qayta baholash) / HC-0001 (hisobdan chiqarish) / OR-0001 (ortiqcha) */
  docNo: string;
  type: StockAdjustmentType;
  reason?: WriteOffReason;
  note?: string;
  items: IStockAdjustmentItem[];
  /** Hisobdan chiqarishda umumiy zarar (kelish narxida) */
  totalCost: number;
  by: string;
  /** Filial login bajargan bo'lsa — uning filiali (inventarizatsiya hujjatida — doim sanoq filiali) */
  branchId?: Types.ObjectId;
  /** Inventarizatsiya akti (reason 'inventory' yoki type 'surplus') */
  inventoryCountId?: Types.ObjectId;
  /** Bekor qilingan: ombor/narx avvalgi holatiga qaytarilgan (hujjat tarixda qoladi) */
  cancelledAt?: Date;
  cancelledBy?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

const itemSchema = new Schema<IStockAdjustmentItem>(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true, trim: true },
    oldSalePrice: { type: Number, min: 0 },
    newSalePrice: { type: Number, min: 0 },
    oldWholesalePrice: { type: Number, min: 0 },
    newWholesalePrice: { type: Number, min: 0 },
    qty: { type: Number, min: 0.001 },
    purchasePrice: { type: Number, min: 0 },
  },
  { _id: false }
);

export const stockAdjustmentSchema = new Schema<IStockAdjustment>(
  {
    docNo: { type: String, required: true, trim: true },
    type: { type: String, enum: ['revaluation', 'writeoff', 'surplus'], required: true },
    reason: { type: String, enum: WRITE_OFF_REASONS },
    note: { type: String, trim: true, maxlength: 300 },
    items: { type: [itemSchema], required: true },
    totalCost: { type: Number, default: 0, min: 0 },
    by: { type: String, required: true, trim: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    inventoryCountId: { type: Schema.Types.ObjectId, ref: 'InventoryCount' },
    cancelledAt: { type: Date },
    cancelledBy: { type: String, trim: true },
  },
  { timestamps: true, collection: 'stock_adjustments' }
);

stockAdjustmentSchema.index({ docNo: 1 }, { unique: true });
stockAdjustmentSchema.index({ type: 1, createdAt: -1 });
stockAdjustmentSchema.index({ branchId: 1, createdAt: -1 });

export type StockAdjustmentDoc = IStockAdjustment & { _id: Types.ObjectId };
