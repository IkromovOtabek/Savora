import { Schema, Types } from 'mongoose';

/**
 * Inventarizatsiya (sanoq) hujjati — lib/inventoryCount. Qatorlar alohida kolleksiyada (InventoryCountLine):
 * minglab mahsulotli filialda hujjat 16 MB chegarasiga yetmasin va bir nechta qurilma bir vaqtda atomik
 * (`$inc`) skanerlay olsin.
 *
 * Holat: draft → counting → completed | cancelled.
 *   draft     — yaratilgan, hali boshlanmagan (qatorlar yo'q);
 *   counting  — sanoq ketmoqda: boshlanishda hisobdagi qoldiq qatorlarga «surat» qilib olinadi (expectedQty);
 *   completed — farq akti omborga qo'llangan (StockAdjustment hujjatlari bilan) — o'zgarmaydi;
 *   cancelled — bekor qilingan, omborga hech narsa yozilmagan.
 */
export const INVENTORY_COUNT_STATUSES = ['draft', 'counting', 'completed', 'cancelled'] as const;
export type InventoryCountStatus = (typeof INVENTORY_COUNT_STATUSES)[number];

/**
 * full    — filialdagi barcha jismoniy tovar; sanalmagan qator = 0 (kamomad).
 * partial — tanlangan turkumlar/mahsulotlar yoki faqat skanerlanganlar; FAQAT sanalgan qatorlar omborga ta'sir qiladi.
 */
export const INVENTORY_COUNT_TYPES = ['full', 'partial'] as const;
export type InventoryCountType = (typeof INVENTORY_COUNT_TYPES)[number];

export interface IInventoryCountTotals {
  /** Qatorlar soni (qamrovdagi) va sanalganlari */
  lines: number;
  counted: number;
  /** Farqi bor qatorlar */
  diffLines: number;
  shortageQty: number;
  surplusQty: number;
  /** Kamomad/ortiqcha qiymati — kelish narxida va sotuv narxida (butun so'm) */
  shortageCost: number;
  surplusCost: number;
  shortageSale: number;
  surplusSale: number;
}

export interface IInventoryCount {
  /** INV-0001 */
  docNo: string;
  branchId: Types.ObjectId;
  type: InventoryCountType;
  /** partial: tanlangan turkumlar / mahsulotlar (ikkalasi bo'sh — faqat skanerlanganlar) */
  categoryIds?: Types.ObjectId[];
  productIds?: Types.ObjectId[];
  status: InventoryCountStatus;
  note?: string;
  createdBy: string;
  startedAt?: Date;
  startedBy?: string;
  completedAt?: Date;
  completedBy?: string;
  cancelledAt?: Date;
  cancelledBy?: string;
  /**
   * Ochiq (draft/counting) hujjatda = branchId satri, yopilganda o'chiriladi. Noyob indeks — bitta filialda
   * bir vaqtda faqat bitta ochiq sanoq (ikki sanoq bir mahsulotni ikki marta tuzatmasin).
   */
  openKey?: string;
  /** Qo'llash qulfi (atomik «band qilish») — parallel bosishda akt ikki marta qo'llanmaydi */
  applyLock?: Date;
  /** Qo'llashda yozilgan ombor hujjatlari (kamomad — HC-…, ortiqcha — OR-…) */
  writeOffId?: Types.ObjectId;
  writeOffNo?: string;
  surplusId?: Types.ObjectId;
  surplusNo?: string;
  /** Yakuniy akt (qo'llangandan keyin muzlatiladi) */
  totals?: IInventoryCountTotals;
  createdAt?: Date;
  updatedAt?: Date;
}

const totalsSchema = new Schema<IInventoryCountTotals>(
  {
    lines: { type: Number, default: 0 },
    counted: { type: Number, default: 0 },
    diffLines: { type: Number, default: 0 },
    shortageQty: { type: Number, default: 0 },
    surplusQty: { type: Number, default: 0 },
    shortageCost: { type: Number, default: 0 },
    surplusCost: { type: Number, default: 0 },
    shortageSale: { type: Number, default: 0 },
    surplusSale: { type: Number, default: 0 },
  },
  { _id: false }
);

export const inventoryCountSchema = new Schema<IInventoryCount>(
  {
    docNo: { type: String, required: true, trim: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    type: { type: String, enum: INVENTORY_COUNT_TYPES, required: true },
    categoryIds: { type: [Schema.Types.ObjectId], default: undefined },
    productIds: { type: [Schema.Types.ObjectId], default: undefined },
    status: { type: String, enum: INVENTORY_COUNT_STATUSES, default: 'draft' },
    note: { type: String, trim: true, maxlength: 300 },
    createdBy: { type: String, required: true, trim: true },
    startedAt: { type: Date },
    startedBy: { type: String, trim: true },
    completedAt: { type: Date },
    completedBy: { type: String, trim: true },
    cancelledAt: { type: Date },
    cancelledBy: { type: String, trim: true },
    openKey: { type: String },
    applyLock: { type: Date },
    writeOffId: { type: Schema.Types.ObjectId, ref: 'StockAdjustment' },
    writeOffNo: { type: String, trim: true },
    surplusId: { type: Schema.Types.ObjectId, ref: 'StockAdjustment' },
    surplusNo: { type: String, trim: true },
    totals: { type: totalsSchema },
  },
  { timestamps: true, collection: 'inventory_counts' }
);

inventoryCountSchema.index({ docNo: 1 }, { unique: true });
inventoryCountSchema.index({ openKey: 1 }, { unique: true, sparse: true });
inventoryCountSchema.index({ branchId: 1, createdAt: -1 });
inventoryCountSchema.index({ status: 1, completedAt: -1 });

export type InventoryCountDoc = IInventoryCount & { _id: Types.ObjectId };
