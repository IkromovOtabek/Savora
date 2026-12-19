import { Schema, Types } from 'mongoose';

/**
 * Kassa: «Kechiktirilgan» savatcha (BILLZ «Отложить») — kassir savatchani keyinga qoldiradi va keyin tiklaydi.
 * Serverda saqlanadi (sahifa yangilansa, boshqa brauzerda ham yo'qolmaydi), foydalanuvchi + filial bo'yicha.
 * Omborni BAND QILMAYDI va ayirmaydi — bu faqat savatcha nusxasi; sotuv tiklangandan keyin odatdagidek tekshiriladi.
 * Mantiq — app/actions/parkedCarts.ts; eskirganlari TTL indeks bilan o'zi o'chadi.
 */
export interface IParkedCartLine {
  productId: Types.ObjectId;
  qty: number;
  /** Qo'lda kiritilgan narx (bo'sh — katalog narxi) */
  price?: number;
}

export interface IParkedCart {
  /** Kassir logini */
  owner: string;
  /** Filial (do'kon egasi — null) */
  branchId: Types.ObjectId | null;
  lines: IParkedCartLine[];
  wholesale: boolean;
  discountKind: 'percent' | 'amount';
  discountValue: number;
  customerName?: string;
  customerPhone?: string;
  note?: string;
  /** Tanlangan sotuvchi (login) */
  seller?: string;
  /** Kechiktirilgan paytdagi jami (ro'yxatda ko'rsatish uchun; tiklashda qayta hisoblanadi) */
  total: number;
  createdAt?: Date;
  updatedAt?: Date;
}

/** Kechiktirilgan savatcha shuncha kundan keyin o'zi o'chadi */
export const PARKED_CART_TTL_DAYS = 14;
/** Bir kassir + filialda ko'pi bilan */
export const PARKED_CART_MAX = 30;
/** Savatchada ko'pi bilan qator (POS_MAX_LINES bilan bir xil) */
export const PARKED_CART_MAX_LINES = 100;

export const parkedCartSchema = new Schema<IParkedCart>(
  {
    owner: { type: String, required: true, trim: true, maxlength: 60 },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null },
    lines: {
      type: [{
        _id: false,
        productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
        qty: { type: Number, required: true, min: 0.001 },
        price: { type: Number, min: 0 },
      }],
      validate: [(v: unknown[]) => v.length >= 1 && v.length <= PARKED_CART_MAX_LINES, 'lines'],
    },
    wholesale: { type: Boolean, default: false },
    discountKind: { type: String, enum: ['percent', 'amount'], default: 'percent' },
    discountValue: { type: Number, min: 0, default: 0 },
    customerName: { type: String, trim: true, maxlength: 100 },
    customerPhone: { type: String, trim: true, maxlength: 30 },
    note: { type: String, trim: true, maxlength: 300 },
    seller: { type: String, trim: true, maxlength: 60 },
    total: { type: Number, min: 0, default: 0 },
  },
  { timestamps: true, collection: 'parked_carts' }
);

parkedCartSchema.index({ owner: 1, branchId: 1, createdAt: -1 });
parkedCartSchema.index({ createdAt: 1 }, { expireAfterSeconds: PARKED_CART_TTL_DAYS * 24 * 60 * 60 });
