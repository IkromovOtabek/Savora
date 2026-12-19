import { Schema, Types } from 'mongoose';

/**
 * Instagram Direct xabari (do'kon bazasi). `mid` — Instagram xabar id: webhook qayta yuborsa yoki o'zimiz yuborgan
 * xabarning «echo»si kelsa ikkinchi marta yozilmaydi (noyob).
 *
 * by: customer — mijoz; ai — AI sotuvchi; staff — Savora'dan xodim; app — egasi Instagram ilovasining o'zidan yozgan.
 */
export const IG_MESSAGE_AUTHORS = ['customer', 'ai', 'staff', 'app'] as const;
export type IgMessageAuthor = (typeof IG_MESSAGE_AUTHORS)[number];

export interface IIgMessage {
  conversationId: Types.ObjectId;
  mid?: string;
  by: IgMessageAuthor;
  text: string;
  /** Rasm/video/ulashilgan post — faqat turi va havolasi */
  attachments: { type: string; url?: string }[];
  /** Xodim yozgan bo'lsa — kim */
  staff?: string;
  /** Mijoz izohidan boshlangan suhbat: izoh matni (AI javobi kontekstida ko'rinadi) */
  fromComment?: boolean;
  at: Date;
  createdAt?: Date;
}

// Alohida schema: maydon nomi `type` — Mongoose kalit so'zi bilan to'qnashmasin
const attachmentSchema = new Schema<{ type: string; url?: string }>(
  { type: { type: String, required: true }, url: { type: String } },
  { _id: false },
);

export const igMessageSchema = new Schema<IIgMessage>(
  {
    conversationId: { type: Schema.Types.ObjectId, required: true },
    mid: { type: String },
    by: { type: String, enum: IG_MESSAGE_AUTHORS, required: true },
    text: { type: String, default: '', maxlength: 4000 },
    attachments: { type: [attachmentSchema], default: [] },
    staff: { type: String },
    fromComment: { type: Boolean },
    at: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'ig_messages' },
);

igMessageSchema.index({ conversationId: 1, at: -1 });
igMessageSchema.index({ mid: 1 }, { unique: true, partialFilterExpression: { mid: { $type: 'string' } } });

export type IgMessageDoc = IIgMessage & { _id: Types.ObjectId };
