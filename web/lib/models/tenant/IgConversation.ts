import { Schema, Types } from 'mongoose';

/**
 * Instagram Direct suhbati (do'kon bazasi) — bitta mijoz (IGSID) bilan bitta suhbat. Mantiq — lib/instagram/inbox.ts.
 *
 * 24 soat qoidasi (Meta): mijoz oxirgi yozganidan (`lastInboundAt`) 24 soat o'tgach erkin xabar yuborib bo'lmaydi.
 * AI: do'kon darajasida yoqilgan bo'lsa ham shu suhbatda `aiPaused` bo'lsa javob bermaydi (xodim o'zi yozdi yoki AI
 * operatorga o'tkazdi). `aiLockAt` — bir vaqtda ikki javob yozilmasin (eskirgan qulf ochiq hisoblanadi).
 */
export interface IIgConversation {
  /** Mijozning Instagram-scoped id (IGSID) */
  igsid: string;
  username?: string;
  name?: string;
  pictureUrl?: string;
  lastText: string;
  lastMessageAt: Date;
  lastInboundAt?: Date;
  /** Do'kon hali ko'rmagan kiruvchi xabarlar */
  unread: number;
  aiPaused: boolean;
  /** Nega to'xtadi: staff — xodim yozdi, handoff — AI operatorga o'tkazdi */
  aiPausedReason?: 'staff' | 'handoff';
  aiLockAt?: Date | null;
  /** AI yaratgan buyurtmalar (MarketOrder orderNo) */
  orderNos: string[];
  /** Buyurtmada bergan telefoni (keyingi buyurtmada qayta so'ralmaydi) */
  phone?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export const igConversationSchema = new Schema<IIgConversation>(
  {
    igsid: { type: String, required: true, unique: true },
    username: { type: String, trim: true },
    name: { type: String, trim: true },
    pictureUrl: { type: String },
    lastText: { type: String, default: '', maxlength: 300 },
    lastMessageAt: { type: Date, required: true },
    lastInboundAt: { type: Date },
    unread: { type: Number, default: 0 },
    aiPaused: { type: Boolean, default: false },
    aiPausedReason: { type: String, enum: ['staff', 'handoff'] },
    aiLockAt: { type: Date, default: null },
    orderNos: { type: [String], default: [] },
    phone: { type: String, trim: true },
  },
  { timestamps: true, collection: 'ig_conversations' },
);

igConversationSchema.index({ lastMessageAt: -1 });

export type IgConversationDoc = IIgConversation & { _id: Types.ObjectId };
