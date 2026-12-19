import { Schema, Types } from 'mongoose';

/**
 * Inventarizatsiya qatori — bitta mahsulot hujjati (variant — o'z Product hujjati, shuning uchun alohida qator).
 *
 * Farq qoidasi (lib/inventoryCount/calc.ts → lineDiff):
 *   diff = countedQty − bookQty, bunda bookQty — qator OXIRGI marta sanalgan paytdagi hisobdagi qoldiq.
 * Sanoq paytidan keyingi sotuv/kirim jismoniy va hisobdagi qoldiqni bir xil o'zgartiradi, shuning uchun
 * qo'llashda omborga aynan shu farq (delta) qo'shiladi/ayriladi — «sanalgan − qo'llash paytidagi qoldiq» emas.
 * expectedQty — sanoq boshlangandagi «surat» (ma'lumot uchun: shu orada qoldiq o'zgargani ogohlantiriladi).
 */
export interface IInventoryCountLine {
  countId: Types.ObjectId;
  productId: Types.ObjectId;
  name: string;
  /** Shtrix-kod / IMEI / mahsulot ID (ko'rsatish va qidiruv uchun) */
  code?: string;
  barcode?: string;
  variantName?: string;
  categoryId?: Types.ObjectId;
  unit?: string;
  /** Son yuritilmaydigan (IMEI, 1 dona) mahsulot — sanoq faqat 0 yoki 1 */
  trackQuantity: boolean;
  /** Boshlanishdagi hisobdagi qoldiq (yoki qator keyin qo'shilgan bo'lsa — o'sha paytdagi) */
  expectedQty: number;
  /** Oxirgi sanoq paytidagi hisobdagi qoldiq; sanalmagan — undefined */
  bookQty?: number;
  /** Sanalgan miqdor; null/undefined — hali sanalmagan */
  countedQty?: number | null;
  countedAt?: Date;
  countedBy?: string;
  /** Narxlar «surati» (qator yaratilgan payt) — akt qiymati shu bo'yicha */
  costPrice: number;
  salePrice: number;
  /** Qo'llangandan keyin: omborga haqiqatda qo'llangan farq (manfiy — kamomad) */
  appliedQty?: number;
  /** Qo'llashda hisobdagi qoldiq yetmagani uchun kamomad qisqartirildi */
  clamped?: boolean;
  /**
   * «add» (+1) amallarining mijoz kalitlari (opId) — oxirgi OPS_KEEP tasi. Javob kelmay qayta yuborilgan
   * so'rov shu ro'yxatda bo'lsa no-op (ikki marta qo'shilmaydi). Qo'shish va kalitni yozish — bitta atomik update.
   */
  ops?: string[];
  createdAt?: Date;
  updatedAt?: Date;
}

export const inventoryCountLineSchema = new Schema<IInventoryCountLine>(
  {
    countId: { type: Schema.Types.ObjectId, ref: 'InventoryCount', required: true },
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true, trim: true },
    code: { type: String, trim: true },
    barcode: { type: String, trim: true },
    variantName: { type: String, trim: true },
    categoryId: { type: Schema.Types.ObjectId, ref: 'ProductCategory' },
    unit: { type: String, trim: true },
    trackQuantity: { type: Boolean, default: false },
    expectedQty: { type: Number, default: 0, min: 0 },
    bookQty: { type: Number, min: 0 },
    countedQty: { type: Number, min: 0 },
    countedAt: { type: Date },
    countedBy: { type: String, trim: true },
    costPrice: { type: Number, default: 0, min: 0 },
    salePrice: { type: Number, default: 0, min: 0 },
    appliedQty: { type: Number },
    clamped: { type: Boolean },
    ops: { type: [String], default: undefined, select: false },
  },
  { timestamps: true, collection: 'inventory_count_lines' }
);

inventoryCountLineSchema.index({ countId: 1, productId: 1 }, { unique: true });
inventoryCountLineSchema.index({ countId: 1, name: 1 });

/** Qatorda saqlanadigan oxirgi opId'lar soni (qayta yuborish odatda soniyalar ichida) */
export const OPS_KEEP = 500;

export type InventoryCountLineDoc = IInventoryCountLine & { _id: Types.ObjectId };
