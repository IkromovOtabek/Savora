import { Schema, Types } from 'mongoose';

/**
 * Do'kon mijozining Telegram sodiqlik kartasi bog'lanishi (lib/loyaltyCard.ts):
 *  1. Mijoz `t.me/<bot>?start=lc_<orgId>` ni ochadi → yozuv `pending` (15 daqiqa, TTL).
 *  2. O'z raqamini yuboradi → tenant'da mijoz topiladi/yaratiladi → `linked` (`expiresAt` o'chiriladi — doimiy).
 *  3. Mini App (/tg/card) shu Telegram foydalanuvchisining `linked` yozuvlari bo'yicha kartalarni ko'rsatadi.
 * Bitta Telegram foydalanuvchisi — bitta do'konda bitta yozuv (unique).
 */
export interface ITgLoyaltyLink {
  telegramUserId: string;
  orgId: Types.ObjectId;
  /** Tenant bazasidagi Customer _id (linked bo'lganda) */
  customerId?: Types.ObjectId;
  status: 'pending' | 'linked';
  chatId?: string;
  /** Kanonik telefon (+998 90 123 45 67) — Telegram kontakti, foydalanuvchining o'z raqami */
  phone?: string;
  /** Faqat `pending` uchun — TTL indeks bilan o'chadi */
  expiresAt?: Date;
  linkedAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export const tgLoyaltyLinkSchema = new Schema<ITgLoyaltyLink>(
  {
    telegramUserId: { type: String, required: true },
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    customerId: { type: Schema.Types.ObjectId },
    status: { type: String, enum: ['pending', 'linked'], default: 'pending' },
    chatId: { type: String },
    phone: { type: String },
    expiresAt: { type: Date, index: { expireAfterSeconds: 0 } },
    linkedAt: { type: Date },
  },
  { timestamps: true, collection: 'tg_loyalty_links' },
);

tgLoyaltyLinkSchema.index({ telegramUserId: 1, orgId: 1 }, { unique: true });
tgLoyaltyLinkSchema.index({ telegramUserId: 1, status: 1 });
