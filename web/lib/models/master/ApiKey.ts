import { Schema, Types } from 'mongoose';
import { API_SCOPES, type ApiScope } from '../../api/scopes';

/**
 * Ochiq REST API kaliti (master baza — so'rovda kalit prefiksidan do'kon topiladi).
 * Kalitning o'zi HECH QACHON saqlanmaydi: faqat SHA-256 xeshi (`hash`) va qidiruv uchun prefiks.
 * Kalit faqat yaratilganda bir marta ko'rsatiladi (lib/api/keys.ts).
 */
export interface IApiKey {
  orgId: Types.ObjectId;
  dbName: string;
  name: string;
  /** Ochiq qism (kalit boshida ham bor): qidiruv indeksi, UI'da «sav_ab12cd34…» */
  prefix: string;
  /** sha256(to'liq kalit) hex */
  hash: string;
  scopes: ApiScope[];
  /** Daqiqasiga so'rov limiti */
  ratePerMin: number;
  createdBy: string;
  lastUsedAt?: Date;
  revokedAt?: Date;
  revokedBy?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export const apiKeySchema = new Schema<IApiKey>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true, index: true },
    dbName: { type: String, required: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    prefix: { type: String, required: true, unique: true },
    hash: { type: String, required: true },
    scopes: { type: [{ type: String, enum: API_SCOPES }], default: [] },
    ratePerMin: { type: Number, default: 120, min: 1, max: 600 },
    createdBy: { type: String, required: true, trim: true },
    lastUsedAt: { type: Date },
    revokedAt: { type: Date },
    revokedBy: { type: String, trim: true },
  },
  { timestamps: true, collection: 'api_keys' },
);
