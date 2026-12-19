import { Types } from 'mongoose';
import { getMasterModels } from '../masterDb';
import { recordAudit } from '../audit';
import { MAX_WEBHOOKS, isWebhookEvent, WEBHOOK_EVENTS, type WebhookEvent } from '../api/scopes';
import type { ApiKeyActor } from '../api/keys';
import { checkWebhookUrl, resolvePublicAddresses, type UrlCheckError } from './ssrf';
import { encryptSecret, generateWebhookSecret } from './secret';
import { enqueueEvent, invalidateEndpointCache } from './outbox';

/** Webhook manzillarini boshqarish (faqat do'kon egasi — app/actions/developers.ts) */
export type WebhookError = UrlCheckError | 'unresolvable' | 'eventsRequired' | 'tooMany' | 'notFound';

type Org = { _id: Types.ObjectId | string; dbName: string };

function normalizeEvents(raw: unknown): WebhookEvent[] {
  const set = new Set((Array.isArray(raw) ? raw : []).filter(isWebhookEvent));
  return WEBHOOK_EVENTS.filter((e) => set.has(e));
}

/** URL: sintaksis + DNS (hamma manzillar ochiq bo'lishi kerak) */
export async function validateWebhookUrl(raw: string): Promise<{ ok: true; url: string } | { ok: false; error: WebhookError }> {
  const c = checkWebhookUrl(raw);
  if (!c.ok) return c;
  try {
    await resolvePublicAddresses(c.url.hostname);
  } catch (e) {
    return { ok: false, error: (e as { code?: string }).code === 'SSRF_BLOCKED' ? 'privateHost' : 'unresolvable' };
  }
  return { ok: true, url: c.url.toString() };
}

export async function createWebhook(
  org: Org, actor: ApiKeyActor, input: { url: unknown; events: unknown },
): Promise<{ ok: true; id: string; secret: string } | { ok: false; error: WebhookError }> {
  const events = normalizeEvents(input.events);
  if (!events.length) return { ok: false, error: 'eventsRequired' };
  const v = await validateWebhookUrl(String(input.url ?? ''));
  if (!v.ok) return v;
  const { WebhookEndpoint } = await getMasterModels();
  const orgId = new Types.ObjectId(String(org._id));
  if ((await WebhookEndpoint.countDocuments({ orgId })) >= MAX_WEBHOOKS) return { ok: false, error: 'tooMany' };
  const secret = generateWebhookSecret();
  const ep = await WebhookEndpoint.create({
    orgId, dbName: org.dbName, url: v.url, events, secretEnc: encryptSecret(secret), secretHint: secret.slice(-4),
    active: true, failureCount: 0, createdBy: actor.username,
  });
  invalidateEndpointCache(org.dbName);
  await recordAudit(actor, {
    action: 'api.webhook.create', entity: 'auth', entityId: String(ep._id),
    summary: `Webhook qo'shildi: ${new URL(v.url).host} · ${events.join(', ')}`,
    meta: { host: new URL(v.url).host, events },
  });
  return { ok: true, id: String(ep._id), secret };
}

export async function deleteWebhook(org: Org, actor: ApiKeyActor, id: string): Promise<boolean> {
  if (!Types.ObjectId.isValid(id)) return false;
  const { WebhookEndpoint, WebhookDelivery } = await getMasterModels();
  const ep = await WebhookEndpoint.findOneAndDelete({ _id: id, orgId: String(org._id) }).lean();
  if (!ep) return false;
  // Navbatda qolganlari endi yuborilmaydi
  await WebhookDelivery.updateMany({ endpointId: ep._id, status: { $in: ['pending', 'sending'] } }, { $set: { status: 'failed', lastError: 'endpoint deleted' } });
  invalidateEndpointCache(org.dbName);
  await recordAudit(actor, {
    action: 'api.webhook.delete', entity: 'auth', entityId: id,
    summary: `Webhook o'chirildi: ${new URL(ep.url).host}`,
  });
  return true;
}

/** Yoqish/o'chirish. Qayta yoqilganda xatolar hisobi nolga tushadi */
export async function setWebhookActive(org: Org, actor: ApiKeyActor, id: string, active: boolean): Promise<boolean> {
  if (!Types.ObjectId.isValid(id)) return false;
  const { WebhookEndpoint } = await getMasterModels();
  const ep = await WebhookEndpoint.findOneAndUpdate(
    { _id: id, orgId: String(org._id) },
    active ? { $set: { active: true, failureCount: 0 }, $unset: { disabledAt: '' } } : { $set: { active: false, disabledAt: new Date() } },
    { new: true },
  ).lean();
  if (!ep) return false;
  invalidateEndpointCache(org.dbName);
  await recordAudit(actor, {
    action: active ? 'api.webhook.enable' : 'api.webhook.disable', entity: 'auth', entityId: id,
    summary: `Webhook ${active ? 'yoqildi' : "o'chirildi (to'xtatildi)"}: ${new URL(ep.url).host}`,
  });
  return true;
}

/** Yangi imzo siri (eskisi darhol ishlamay qoladi) — bir marta ko'rsatiladi */
export async function rotateWebhookSecret(org: Org, actor: ApiKeyActor, id: string): Promise<string | null> {
  if (!Types.ObjectId.isValid(id)) return null;
  const secret = generateWebhookSecret();
  const { WebhookEndpoint } = await getMasterModels();
  const ep = await WebhookEndpoint.findOneAndUpdate(
    { _id: id, orgId: String(org._id) },
    { $set: { secretEnc: encryptSecret(secret), secretHint: secret.slice(-4) } },
    { new: true },
  ).lean();
  if (!ep) return null;
  await recordAudit(actor, {
    action: 'api.webhook.rotate', entity: 'auth', entityId: id, summary: `Webhook siri yangilandi: ${new URL(ep.url).host}`,
  });
  return secret;
}

/** Sinov: «ping» hodisasi navbatga (keyingi cron'da yuboriladi; qayta urinilmaydi) */
export async function pingWebhook(org: Org, id: string): Promise<boolean> {
  if (!Types.ObjectId.isValid(id)) return false;
  const { WebhookEndpoint } = await getMasterModels();
  const ep = await WebhookEndpoint.findOne({ _id: id, orgId: String(org._id) }, { _id: 1 }).lean();
  if (!ep) return false;
  return (await enqueueEvent(org.dbName, 'ping', { message: 'Savora webhook sinovi' }, { endpointId: id })) > 0;
}

export type WebhookView = {
  id: string; url: string; events: WebhookEvent[]; active: boolean; secretHint: string; failureCount: number;
  disabledAt?: string; lastDeliveryAt?: string; lastStatus?: number; createdAt: string;
  deliveries: { id: string; event: string; status: string; attempts: number; lastStatusCode?: number; lastError?: string; createdAt: string; nextAttemptAt?: string }[];
};

export async function listWebhooks(orgId: string): Promise<WebhookView[]> {
  const { WebhookEndpoint, WebhookDelivery } = await getMasterModels();
  const eps = await WebhookEndpoint.find({ orgId }, { secretEnc: 0 }).sort({ createdAt: 1 }).lean();
  const out: WebhookView[] = [];
  for (const e of eps) {
    const ds = await WebhookDelivery.find({ endpointId: e._id }, { body: 0 }).sort({ createdAt: -1 }).limit(15).lean();
    out.push({
      id: String(e._id), url: e.url, events: e.events, active: e.active, secretHint: e.secretHint, failureCount: e.failureCount,
      disabledAt: e.disabledAt ? new Date(e.disabledAt).toISOString() : undefined,
      lastDeliveryAt: e.lastDeliveryAt ? new Date(e.lastDeliveryAt).toISOString() : undefined,
      lastStatus: e.lastStatus, createdAt: new Date(e.createdAt ?? Date.now()).toISOString(),
      deliveries: ds.map((d) => ({
        id: String(d._id), event: d.event, status: d.status, attempts: d.attempts, lastStatusCode: d.lastStatusCode,
        lastError: d.lastError, createdAt: new Date(d.createdAt ?? Date.now()).toISOString(),
        nextAttemptAt: d.status === 'pending' ? new Date(d.nextAttemptAt).toISOString() : undefined,
      })),
    });
  }
  return out;
}
