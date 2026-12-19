import { Schema, Types } from 'mongoose';
import { WEBHOOK_EVENTS, type WebhookEvent } from '../../api/scopes';

/**
 * Do'kon egasi ro'yxatdan o'tkazgan webhook manzili (master baza — cron barcha do'konlar navbatini bir joyda ishlaydi).
 * `secretEnc` — imzo siri AES-256-GCM bilan shifrlangan (lib/webhooks/secret.ts); ochiq holda faqat yaratilganda ko'rsatiladi.
 */
export interface IWebhookEndpoint {
  orgId: Types.ObjectId;
  dbName: string;
  url: string;
  events: WebhookEvent[];
  secretEnc: string;
  /** UI uchun: siri oxirgi 4 belgisi */
  secretHint: string;
  active: boolean;
  /** Ketma-ket yakuniy muvaffaqiyatsiz yetkazishlar; chegaradan oshsa manzil o'chiriladi */
  failureCount: number;
  disabledAt?: Date;
  lastDeliveryAt?: Date;
  lastStatus?: number;
  createdBy: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export const webhookEndpointSchema = new Schema<IWebhookEndpoint>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true, index: true },
    dbName: { type: String, required: true, index: true },
    url: { type: String, required: true, trim: true, maxlength: 500 },
    events: { type: [{ type: String, enum: WEBHOOK_EVENTS }], default: [] },
    secretEnc: { type: String, required: true },
    secretHint: { type: String, required: true },
    active: { type: Boolean, default: true },
    failureCount: { type: Number, default: 0 },
    disabledAt: { type: Date },
    lastDeliveryAt: { type: Date },
    lastStatus: { type: Number },
    createdBy: { type: String, required: true, trim: true },
  },
  { timestamps: true, collection: 'webhook_endpoints' },
);
