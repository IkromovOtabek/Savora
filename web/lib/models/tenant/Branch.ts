import { Schema, Types } from 'mongoose';

export interface IBranch {
  name: string;
  address?: string;
  phone?: string;
  active: boolean;
  /** Biznes egasi (admin) ombori — login yo'q, Filiallar ro'yxatida ko'rsatilmaydi.
   *  Admin qo'shgan mahsulotlar shu yerda turadi, "Filialga berish" orqali filiallarga o'tkaziladi. */
  isMain?: boolean;
  /**
   * Chek printeri — filial sukuti (lib/escpos/config.ts → cleanBranchDefaults). Har qurilma o'zida ustidan
   * yozishi mumkin (localStorage). Tarmoq printeri: host:port (mahalliy ko'prik orqali).
   */
  printer?: {
    transport?: 'browser' | 'usb' | 'serial' | 'network';
    host?: string;
    port?: number;
    copies?: number;
    drawerKick?: boolean;
  };
  createdAt?: Date;
  updatedAt?: Date;
}

export const branchSchema = new Schema<IBranch>(
  {
    name: { type: String, required: true, trim: true },
    address: { type: String, trim: true },
    phone: { type: String, trim: true },
    active: { type: Boolean, default: true },
    isMain: { type: Boolean, default: false },
    printer: {
      transport: { type: String, enum: ['browser', 'usb', 'serial', 'network'] },
      host: { type: String, trim: true, maxlength: 64 },
      port: { type: Number, min: 1, max: 65535 },
      copies: { type: Number, min: 1, max: 5 },
      drawerKick: { type: Boolean },
    },
  },
  { timestamps: true, collection: 'branches' }
);

export type BranchDoc = IBranch & { _id: Types.ObjectId };
