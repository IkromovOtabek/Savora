import { Schema, Types } from 'mongoose';
import { WEBHOOK_EVENTS, type WebhookEvent } from '../../api/scopes';

/**
 * Webhook navbati (outbox) va yetkazish jurnali — bitta hujjat = bitta hodisa × bitta manzil.
 * Sotuv tranzaksiyasi faqat shu yerga yozadi (navbatga qo'yadi); yuborishni cron (/api/cron/webhooks) bajaradi.
 *   pending → sending → delivered | (pending, keyingi urinish) → failed
 */
/** Hodisalar + «ping» (sozlamalardagi «Sinov yuborish») */
export const DELIVERY_EVENTS = [...WEBHOOK_EVENTS, 'ping'] as const;
export type DeliveryEvent = WebhookEvent | 'ping';

export const DELIVERY_STATUSES = ['pending', 'sending', 'delivered', 'failed'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export interface IWebhookDelivery {
  endpointId: Types.ObjectId;
  orgId: Types.ObjectId;
  /** Hodisa id — qabul qiluvchi takrorni shu bilan aniqlaydi (bir hodisa bir necha marta kelishi mumkin) */
  eventId: string;
  event: DeliveryEvent;
  /** Yuboriladigan JSON (imzo shu matndan) */
  body: string;
  status: DeliveryStatus;
  attempts: number;
  nextAttemptAt: Date;
  /** «sending» qulfi: jarayon uzilsa shu vaqtdan keyin qayta olinadi */
  lockedUntil?: Date;
  lastStatusCode?: number;
  lastError?: string;
  deliveredAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export const webhookDeliverySchema = new Schema<IWebhookDelivery>(
  {
    endpointId: { type: Schema.Types.ObjectId, required: true },
    orgId: { type: Schema.Types.ObjectId, required: true },
    eventId: { type: String, required: true },
    event: { type: String, enum: DELIVERY_EVENTS, required: true },
    body: { type: String, required: true },
    status: { type: String, enum: DELIVERY_STATUSES, default: 'pending' },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, required: true },
    lockedUntil: { type: Date },
    lastStatusCode: { type: Number },
    lastError: { type: String, maxlength: 300 },
    deliveredAt: { type: Date },
  },
  { timestamps: true, collection: 'webhook_deliveries' },
);

// Navbat: yuborilishi kerak bo'lganlar
webhookDeliverySchema.index({ status: 1, nextAttemptAt: 1 });
// UI jurnali: manzil bo'yicha oxirgilari
webhookDeliverySchema.index({ endpointId: 1, createdAt: -1 });
webhookDeliverySchema.index({ orgId: 1, createdAt: -1 });
// 30 kun saqlanadi
webhookDeliverySchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });
