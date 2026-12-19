import { Schema, Types } from 'mongoose';
import { LEDGER_KINDS, type LedgerKind } from '../../loyalty/calc';

/**
 * Bonus hisobi (ledger) — mijoz bonus balansining YAGONA manbasi: `Customer.bonusBalance` = Σ amount.
 *   accrue  — to'langan pul uchun hisoblandi (+); reverse — qaytarish/bekor/tahrirda qaytarib olindi (−);
 *   redeem  — chekda bonus bilan to'landi (−); refund — qaytarishda sarflangan bonus qaytdi (+);
 *   expire  — muddati o'tdi (−); adjust — qo'lda tuzatish (±, `loyalty.adjust` huquqi, sabab majburiy, auditga).
 * Mantiq — lib/loyalty/ops.ts; hisob qoidalari — lib/loyalty/calc.ts.
 */
export interface ILoyaltyEntry {
  customerId: Types.ObjectId;
  kind: LedgerKind;
  /** Ishorali, butun so'm */
  amount: number;
  /** Ijobiy yozuvda — amal qilish muddati (yo'q — muddatsiz) */
  expiresAt?: Date;
  saleId?: Types.ObjectId;
  saleNo?: string;
  checkoutId?: string;
  branchId?: Types.ObjectId;
  note?: string;
  by: string;
  /** Takroriy yozuvdan himoya (masalan, `redeem:<checkoutId>`) — unikal */
  opKey?: string;
  createdAt?: Date;
}

export const loyaltyEntrySchema = new Schema<ILoyaltyEntry>(
  {
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    kind: { type: String, enum: LEDGER_KINDS, required: true },
    amount: { type: Number, required: true },
    expiresAt: { type: Date },
    saleId: { type: Schema.Types.ObjectId, ref: 'Sale' },
    saleNo: { type: String, trim: true },
    checkoutId: { type: String, trim: true, maxlength: 32 },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    note: { type: String, trim: true, maxlength: 300 },
    by: { type: String, required: true, trim: true },
    opKey: { type: String, trim: true, maxlength: 80 },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'loyalty_entries' }
);

loyaltyEntrySchema.index({ customerId: 1, createdAt: 1 });
loyaltyEntrySchema.index({ saleId: 1 }, { sparse: true });
loyaltyEntrySchema.index({ opKey: 1 }, { unique: true, partialFilterExpression: { opKey: { $type: 'string' } } });

export type LoyaltyEntryDoc = ILoyaltyEntry & { _id: Types.ObjectId };
