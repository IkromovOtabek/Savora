import { Schema, Types } from 'mongoose';
import { softDeletePlugin } from '../../softDelete';

export type CashFlowType = 'income' | 'expense';

export interface ICashFlow {
  type: CashFlowType;
  amount: number;
  description: string;
  recordedBy: string;
  /** Admin pul olgan filial (ixtiyoriy) */
  branchId?: Types.ObjectId;
  /** Moliyaviy toifa nomi (FinanceCategory.name) — ixtiyoriy */
  category?: string;
  /** Kassa smenasi ichidagi operatsiya (pul kiritish/olish) bo'lsa — smena */
  shiftId?: Types.ObjectId;
  /** Daftar yozuvi orqali yaratilgan bo'lsa (qarz berish/olish yoki qaytarish) */
  ledgerEntryId?: Types.ObjectId;
  /** Sotuv bekor qilinganda mijozga qaytarilgan pul — qaysi sotuv */
  saleId?: Types.ObjectId;
  /**
   * Pul hisobi (Moliya → Kassa / bank, MoneyAccount). Yo'q — Naqd (eski yozuvlar ham).
   * Naqd bo'lmagan hisob yozuvi naqd kassa, smena va filial kassasiga KIRMAYDI (lib/branchCash: accountId null).
   */
  accountId?: Types.ObjectId;
  /** Sub manba — toifa ichidagi kichik bo'lim (FinanceCategory.subs) */
  subCategory?: string;
  /** Kontragent: kimga / kimdan (F.I.O. yoki yetkazib beruvchi nomi) */
  counterparty?: string;
  supplierId?: Types.ObjectId;
  /** Bog'langan kirim hujjati (GoodsReceipt) */
  goodsReceiptId?: Types.ObjectId;
  /** Hisoblar o'rtasida o'tkazma (perekit) — ikki yozuv bir xil transferId bilan */
  transferId?: Types.ObjectId;
  /** Bekor qilish sababi (yozuv soft-delete qilinadi, jurnalda «Bekor qilingan» bo'lib qoladi) */
  cancelReason?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export const cashFlowSchema = new Schema<ICashFlow>(
  {
    type: { type: String, enum: ['income', 'expense'], required: true },
    amount: { type: Number, required: true, min: 0 },
    description: { type: String, required: true, trim: true },
    recordedBy: { type: String, required: true, trim: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    category: { type: String, trim: true, maxlength: 60 },
    shiftId: { type: Schema.Types.ObjectId, ref: 'CashShift' },
    ledgerEntryId: { type: Schema.Types.ObjectId, ref: 'LedgerEntry' },
    saleId: { type: Schema.Types.ObjectId, ref: 'Sale' },
    accountId: { type: Schema.Types.ObjectId, ref: 'MoneyAccount' },
    subCategory: { type: String, trim: true, maxlength: 60 },
    counterparty: { type: String, trim: true, maxlength: 120 },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier' },
    goodsReceiptId: { type: Schema.Types.ObjectId, ref: 'GoodsReceipt' },
    transferId: { type: Schema.Types.ObjectId },
    cancelReason: { type: String, trim: true, maxlength: 300 },
  },
  { timestamps: true, collection: 'cash_flows' }
);

// O'chirish — soft-delete (deletedAt); o'chirilganlar so'rovlardan avtomatik yashiriladi
cashFlowSchema.plugin(softDeletePlugin);

cashFlowSchema.index({ createdAt: -1 });
cashFlowSchema.index({ type: 1, createdAt: -1 });
cashFlowSchema.index({ branchId: 1, createdAt: -1 });
cashFlowSchema.index({ shiftId: 1 }, { sparse: true });
cashFlowSchema.index({ ledgerEntryId: 1 }, { sparse: true });
cashFlowSchema.index({ saleId: 1 }, { sparse: true });
cashFlowSchema.index({ accountId: 1, createdAt: -1 }, { sparse: true });
cashFlowSchema.index({ transferId: 1 }, { sparse: true });

export const CASH_FLOW_TYPE_LABELS: Record<CashFlowType, string> = {
  income: 'Kirim',
  expense: 'Chiqim',
};

export type CashFlowDoc = ICashFlow & { _id: Types.ObjectId };
