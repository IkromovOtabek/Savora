import { Schema, Types } from 'mongoose';

/**
 * Sotuv targeti (oylik reja) — sof tushum (bekor qilinmagan sotuvlar Σ totalAmount) bo'yicha, lib/reports/targets.ts.
 * Doira: `branchId` null — butun do'kon; `seller` null — filial/do'kon umumiy, berilsa — shu sotuvchi (Sale.soldBy login).
 * Bir oy + doira uchun bitta yozuv (unikal indeks; null'lar ham aniq yoziladi).
 */
export interface ISalesTarget {
  /** YYYY-MM (Toshkent oyi) */
  month: string;
  branchId: Types.ObjectId | null;
  seller: string | null;
  /** Reja summasi (so'm) */
  amount: number;
  createdBy: string;
  updatedBy?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export const salesTargetSchema = new Schema<ISalesTarget>(
  {
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null },
    seller: { type: String, trim: true, lowercase: true, default: null, maxlength: 64 },
    amount: { type: Number, required: true, min: 0 },
    createdBy: { type: String, required: true, trim: true },
    updatedBy: { type: String, trim: true },
  },
  { timestamps: true, collection: 'sales_targets' },
);

salesTargetSchema.index({ month: 1, branchId: 1, seller: 1 }, { unique: true });

export type SalesTargetDoc = ISalesTarget & { _id: Types.ObjectId };
