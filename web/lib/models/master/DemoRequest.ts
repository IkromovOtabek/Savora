import { Schema } from 'mongoose';

/**
 * Landing'dagi «Demo olish» so'rovi (app/actions/demoRequest.ts).
 * Menejer qo'ng'iroq qilishi uchun saqlanadi va admin Telegram chatiga yuboriladi.
 */
export interface IDemoRequest {
  name: string;
  /** Kanonik telefon (+998XXXXXXXXX) */
  phone: string;
  shopName: string;
  /** lib/businessTypes.ts → BusinessType */
  businessType: string;
  ip?: string;
  locale?: string;
  /** new — yangi, contacted — bog'lanildi */
  status: 'new' | 'contacted';
  createdAt?: Date;
}

export const demoRequestSchema = new Schema<IDemoRequest>(
  {
    name: { type: String, trim: true, required: true },
    phone: { type: String, trim: true, required: true },
    shopName: { type: String, trim: true, required: true },
    businessType: { type: String, trim: true, required: true },
    ip: { type: String },
    locale: { type: String },
    status: { type: String, enum: ['new', 'contacted'], default: 'new', index: true },
  },
  { collection: 'demo_requests', versionKey: false, timestamps: { createdAt: true, updatedAt: false } },
);

demoRequestSchema.index({ createdAt: -1 });
