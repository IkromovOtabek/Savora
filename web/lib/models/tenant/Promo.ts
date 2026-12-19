import { Schema, Types } from 'mongoose';
import { PROMO_TYPES, type PromoType } from '../../promos/engine';

/**
 * Aksiya (BILLZ: «Акции»): turi, nishon tovarlar, jadval, filiallar, ustuvorlik, promokod.
 * Hisob — lib/promos/engine.ts (sof), yuklash/limit — lib/promos/ops.ts. Kassa avtomatik qo'llaydi.
 */
export interface IPromo {
  name: string;
  type: PromoType;
  active: boolean;
  value?: number;
  valueKind?: 'percent' | 'amount';
  n?: number;
  m?: number;
  bundle?: { productId: Types.ObjectId; qty: number }[];
  bundlePrice?: number;
  threshold?: number;
  productIds?: Types.ObjectId[];
  categoryIds?: Types.ObjectId[];
  brands?: string[];
  priority: number;
  allowBelowCost?: boolean;
  /** Promokod (katta harflarda saqlanadi) — bo'lsa aksiya faqat kod kiritilganda */
  code?: string;
  /** Kod necha marta ishlatilishi mumkin (jami cheklar); yo'q — cheklanmagan. 1 — bir martalik */
  maxUses?: number;
  /** Bir mijozga necha marta (chek); yo'q — cheklanmagan. Belgilansa mijoz majburiy */
  perCustomerLimit?: number;
  /** Ishlatilgan cheklar soni (kod limiti uchun, atomik) */
  usedCount?: number;
  minCheck?: number;
  customerGroupIds?: Types.ObjectId[];
  startAt?: Date;
  endAt?: Date;
  weekdays?: number[];
  minuteFrom?: number;
  minuteTo?: number;
  branchIds?: Types.ObjectId[];
  createdBy?: string;
  updatedBy?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export const promoSchema = new Schema<IPromo>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    type: { type: String, enum: PROMO_TYPES, required: true },
    active: { type: Boolean, default: true },
    value: { type: Number, min: 0 },
    valueKind: { type: String, enum: ['percent', 'amount'] },
    n: { type: Number, min: 1, max: 100 },
    m: { type: Number, min: 1, max: 100 },
    bundle: {
      type: [{ _id: false, productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true }, qty: { type: Number, min: 1, max: 1000, required: true } }],
      default: undefined,
    },
    bundlePrice: { type: Number, min: 0 },
    threshold: { type: Number, min: 0 },
    productIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Product' }], default: undefined },
    categoryIds: { type: [{ type: Schema.Types.ObjectId, ref: 'ProductCategory' }], default: undefined },
    brands: { type: [{ type: String, trim: true, maxlength: 80 }], default: undefined },
    priority: { type: Number, default: 0, min: -1000, max: 1000 },
    allowBelowCost: { type: Boolean },
    code: { type: String, trim: true, uppercase: true, maxlength: 40 },
    maxUses: { type: Number, min: 1 },
    perCustomerLimit: { type: Number, min: 1 },
    usedCount: { type: Number, default: 0, min: 0 },
    minCheck: { type: Number, min: 0 },
    customerGroupIds: { type: [{ type: Schema.Types.ObjectId, ref: 'CustomerSegment' }], default: undefined },
    startAt: { type: Date },
    endAt: { type: Date },
    weekdays: { type: [{ type: Number, min: 1, max: 7 }], default: undefined },
    minuteFrom: { type: Number, min: 0, max: 1440 },
    minuteTo: { type: Number, min: 0, max: 1440 },
    branchIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Branch' }], default: undefined },
    createdBy: { type: String, trim: true },
    updatedBy: { type: String, trim: true },
  },
  { timestamps: true, collection: 'promos' }
);

promoSchema.index({ active: 1, endAt: 1 });
promoSchema.index({ code: 1 }, { unique: true, partialFilterExpression: { code: { $type: 'string' } } });

export type PromoDoc = IPromo & { _id: Types.ObjectId };
