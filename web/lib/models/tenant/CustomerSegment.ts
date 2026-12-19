import { Schema, Types } from 'mongoose';

/**
 * Mijoz guruhlari va teglari (BILLZ: «Группы клиентов», «Теги»). Guruh — mijozda bittadan (narx/bonus qoidasi:
 * guruh keshbek stavkasi do'kon stavkasidan ustun), teg — bir nechta (filtr, aksiya nishoni).
 */
export const SEGMENT_KINDS = ['group', 'tag'] as const;
export type SegmentKind = (typeof SEGMENT_KINDS)[number];

export interface ICustomerSegment {
  kind: SegmentKind;
  name: string;
  /** Rang (#rrggbb) — ro'yxatda belgi */
  color?: string;
  /** Faqat guruh: keshbek stavkasi (%), yo'q — do'kon stavkasi (lib/loyalty/calc → effectiveRate) */
  cashbackPercent?: number;
  /** Faqat guruh: jamg'arma (daraja) chegirmasi qo'llanmaydi (masalan, ulgurji mijozlar) */
  noTierDiscount?: boolean;
  createdBy?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export const customerSegmentSchema = new Schema<ICustomerSegment>(
  {
    kind: { type: String, enum: SEGMENT_KINDS, required: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    color: { type: String, trim: true, maxlength: 7 },
    cashbackPercent: { type: Number, min: 0, max: 50 },
    noTierDiscount: { type: Boolean },
    createdBy: { type: String, trim: true },
  },
  { timestamps: true, collection: 'customer_segments' }
);

customerSegmentSchema.index({ kind: 1, name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

export type CustomerSegmentDoc = ICustomerSegment & { _id: Types.ObjectId };
