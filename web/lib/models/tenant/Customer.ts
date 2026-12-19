import { Schema, Types } from 'mongoose';

export interface ICustomer {
  fullName: string;
  phone: string;
  address?: string;
  notes?: string;
  /** Asosiy rasm (avatar) — `photoUrls[0]` bilan bir xil; eski yozuvlarda faqat shu */
  photoUrl?: string;
  /** Mijoz guruhi (CustomerSegment kind 'group') — bittadan ko'p emas */
  groupId?: Types.ObjectId;
  /** Teglar (CustomerSegment kind 'tag') */
  tagIds?: Types.ObjectId[];
  /**
   * Bonus balansi (so'm) — LoyaltyEntry yozuvlari yig'indisining nusxasi (atomik $inc bilan, lib/loyalty/ops).
   * Manfiy bo'lishi mumkin (qaytarishdan keyin) — sarflab bo'lmaydi. Yo'q — 0.
   */
  bonusBalance?: number;
  /** Sodiqlik kartasi raqami (LC + 10 raqam) — kassada skanerlanadi (Telegram karta QR/shtrix-kodi) */
  cardNo?: string;
  /** Mijoz rasmlari (yuz, pasport, hujjat…) — ko'pi bilan CUSTOMER_PHOTOS_MAX (lib/customerPhotos) */
  photoUrls?: string[];
  createdAt?: Date;
  updatedAt?: Date;
}

export const customerSchema = new Schema<ICustomer>(
  {
    fullName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    address: { type: String, trim: true },
    notes: { type: String, trim: true },
    photoUrl: { type: String, trim: true },
    groupId: { type: Schema.Types.ObjectId, ref: 'CustomerSegment' },
    tagIds: { type: [{ type: Schema.Types.ObjectId, ref: 'CustomerSegment' }], default: undefined },
    bonusBalance: { type: Number },
    cardNo: { type: String, trim: true, maxlength: 20 },
    photoUrls: { type: [String], default: undefined },
  },
  { timestamps: true, collection: 'customers' }
);

customerSchema.index({ phone: 1 });
customerSchema.index({ fullName: 'text', phone: 'text' });
customerSchema.index({ groupId: 1 }, { sparse: true });
customerSchema.index({ tagIds: 1 }, { sparse: true });
customerSchema.index({ cardNo: 1 }, { unique: true, partialFilterExpression: { cardNo: { $type: 'string' } } });

export type CustomerDoc = ICustomer & { _id: Types.ObjectId };
