import { Schema, Types } from 'mongoose';

/**
 * Do'konga ulangan Instagram professional akkaunti (master baza) — lib/instagram.
 * Webhook `entry[].id` (Instagram akkaunt id) bo'yicha qaysi do'kon ekanini shu yozuvdan topadi.
 *
 * Token ochiq saqlanmaydi: `tokenEnc` — AES-256-GCM (lib/instagram/crypto.ts). Uzoq muddatli token 60 kun yashaydi,
 * foydalanilganda muddati yaqinlashsa o'zi yangilanadi (lib/instagram/account.ts → accountToken).
 *
 * Bitta do'kon — bitta akkaunt; bitta Instagram — bitta do'kon (boshqa do'kon ulasa — u yerga ko'chadi).
 */
export interface IInstagramAccount {
  /** Instagram professional akkaunt id (`/me?fields=user_id`) — webhook entry.id bilan bir xil */
  igUserId: string;
  username: string;
  name?: string;
  pictureUrl?: string;
  orgId: Types.ObjectId;
  dbName: string;
  orgSlug: string;
  orgName: string;
  tokenEnc: string;
  tokenExpiresAt: Date;
  tokenRefreshedAt: Date;
  /** Direct'ga AI sotuvchi javob beradi */
  aiEnabled: boolean;
  /** Izohdagi «narxi?» ga Direct'da javob */
  commentReply: boolean;
  /** Oxirgi API xatosi (ko'rsatish uchun; muvaffaqiyatli so'rovda tozalanadi) */
  lastError?: string;
  connectedBy: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export const instagramAccountSchema = new Schema<IInstagramAccount>(
  {
    igUserId: { type: String, required: true, unique: true },
    username: { type: String, required: true, trim: true },
    name: { type: String, trim: true },
    pictureUrl: { type: String },
    orgId: { type: Schema.Types.ObjectId, required: true, unique: true },
    dbName: { type: String, required: true },
    orgSlug: { type: String, required: true },
    orgName: { type: String, required: true, trim: true },
    tokenEnc: { type: String, required: true },
    tokenExpiresAt: { type: Date, required: true },
    tokenRefreshedAt: { type: Date, required: true },
    aiEnabled: { type: Boolean, default: false },
    commentReply: { type: Boolean, default: false },
    lastError: { type: String, maxlength: 300 },
    connectedBy: { type: String, required: true },
  },
  { timestamps: true, collection: 'instagram_accounts' },
);

export type InstagramAccountDoc = IInstagramAccount & { _id: Types.ObjectId };
