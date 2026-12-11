import { Schema, Types } from 'mongoose';

/**
 * Pul hisobi (Moliya → Kassa / bank): Naqd, Plastik (karta/terminal) va do'kon qo'shgan bank hisoblari.
 *
 * - `system: 'cash'` — Naqd. Qoldig'i Naqd kassa formulasidan (lib/branchCash): sotuvdagi naqd + kirim − chiqim.
 *   Naqd yozuvlari CashFlow'da `accountId` SIZ saqlanadi (eski yozuvlar bilan bir xil) — mavjud kassa hisoblari buzilmaydi.
 * - `system: 'card'` — Plastik: sotuvdagi karta/QR to'lovlari + shu hisobga yozilgan kirim/chiqim.
 * - Qolganlari — bank hisoblari: boshlang'ich qoldiq + shu hisobga yozilgan kirim/chiqim (CashFlow.accountId).
 */
export type MoneyAccountKind = 'cash' | 'card' | 'bank';

export interface IMoneyAccount {
  name: string;
  kind: MoneyAccountKind;
  /** Tizim hisobi (o'chirib bo'lmaydi): cash — Naqd, card — Plastik */
  system?: 'cash' | 'card';
  /** Hisob ochilgandagi qoldiq (Naqd'da ishlatilmaydi) */
  openingBalance: number;
  active: boolean;
  /** Jadvaldagi tartib */
  order: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export const moneyAccountSchema = new Schema<IMoneyAccount>(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    kind: { type: String, enum: ['cash', 'card', 'bank'], required: true },
    system: { type: String, enum: ['cash', 'card'] },
    openingBalance: { type: Number, default: 0 },
    active: { type: Boolean, default: true },
    order: { type: Number, default: 100 },
  },
  { timestamps: true, collection: 'money_accounts' }
);

moneyAccountSchema.index({ name: 1 }, { unique: true });
moneyAccountSchema.index({ system: 1 }, { unique: true, partialFilterExpression: { system: { $exists: true } } });

export type MoneyAccountDoc = IMoneyAccount & { _id: Types.ObjectId };
