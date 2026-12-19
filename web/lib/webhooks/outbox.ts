import crypto from 'crypto';
import https from 'https';
import { Types } from 'mongoose';
import { getMasterModels } from '../masterDb';
import { logError } from '../logger';
import type { WebhookEvent } from '../api/scopes';
import type { DeliveryEvent, IWebhookDelivery } from '../models/master/WebhookDelivery';
import type { IWebhookEndpoint } from '../models/master/WebhookEndpoint';
import { decryptSecret } from './secret';
import { SIGNATURE_HEADER, signPayload } from './sign';
import { checkWebhookUrl, safeLookup } from './ssrf';

/**
 * Webhook navbati (outbox):
 *  - `enqueueEvent` — hodisani har obuna bo'lgan manzil uchun navbatga yozadi (tarmoqqa chiqmaydi, tez);
 *  - `processOutbox` — cron (/api/cron/webhooks, har daqiqa): navbatdagilarni olib (qulf bilan), imzolab yuboradi,
 *    2xx — yetkazildi; aks holda o'sib boruvchi kechikish bilan qayta urinish (BACKOFF), oxiri — «failed».
 * Ketma-ket ko'p yakuniy xato bergan manzil avtomatik o'chiriladi (egasi sozlamada qayta yoqadi).
 * Sir va imzo LOGGA yozilmaydi.
 */

/** Urinishdan keyingi kutish: 1 daq, 5 daq, 15 daq, 1 soat, 3 soat, 6 soat, 12 soat — 8-urinishdan keyin to'xtaydi */
export const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000, 6 * 60 * 60_000, 12 * 60 * 60_000];
export const MAX_ATTEMPTS = BACKOFF_MS.length + 1;
/** Ketma-ket shuncha hodisa yakuniy yetkazilmasa — manzil o'chiriladi */
export const DISABLE_AFTER_FAILURES = 10;
const SEND_TIMEOUT_MS = 10_000;
const LOCK_MS = 60_000;
const CONCURRENCY = 8;
/** Bir cron chaqiruvida ish vaqti chegarasi (keyingi daqiqadagi chaqiruv bilan to'qnashmasin) */
const TIME_BUDGET_MS = 45_000;

/** attempts — shu paytgacha bo'lgan muvaffaqiyatsiz urinishlar soni (1 dan). null — boshqa urinilmaydi */
export function nextRetryDelay(attempts: number): number | null {
  if (attempts >= MAX_ATTEMPTS) return null;
  return BACKOFF_MS[Math.max(0, attempts - 1)] ?? null;
}

// ── Obunachilar keshi ────────────────────────────────────────────────────────
type EndpointLite = Pick<IWebhookEndpoint, 'events' | 'orgId'> & { _id: Types.ObjectId };
const CACHE_MS = 30_000;
const g = global as unknown as { _savoraWhCache?: Map<string, { at: number; list: EndpointLite[] }> };
const cache: Map<string, { at: number; list: EndpointLite[] }> = g._savoraWhCache ?? new Map();
g._savoraWhCache = cache;

export function invalidateEndpointCache(dbName?: string): void {
  if (dbName) cache.delete(dbName);
  else cache.clear();
}

async function activeEndpoints(dbName: string): Promise<EndpointLite[]> {
  const hit = cache.get(dbName);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.list;
  const { WebhookEndpoint } = await getMasterModels();
  const list = await WebhookEndpoint.find({ dbName, active: true }, { events: 1, orgId: 1 }).lean<EndpointLite[]>();
  cache.set(dbName, { at: Date.now(), list });
  return list;
}

/** Shu do'konda hodisaga obuna bormi (mahsulot ilgagi kabi tez-tez chaqiriladigan joylar uchun arzon tekshiruv) */
export async function hasSubscribers(dbName: string, events: WebhookEvent[]): Promise<boolean> {
  const list = await activeEndpoints(dbName);
  return list.some((e) => e.events.some((x) => events.includes(x)));
}

export function buildEventBody(event: DeliveryEvent, eventId: string, orgId: Types.ObjectId | string, data: unknown, at = new Date()): string {
  return JSON.stringify({ id: eventId, event, createdAt: at.toISOString(), shopId: String(orgId), data });
}

/**
 * Hodisani navbatga qo'yish. Hech qachon throw qilmaydi (sotuv/buyurtma oqimini buzmaydi) — yozilgan yozuvlar soni.
 * endpointId berilsa — faqat shu manzilga (sinov «ping»).
 */
export async function enqueueEvent(
  dbName: string, event: DeliveryEvent, data: unknown, opts: { endpointId?: string; now?: Date } = {},
): Promise<number> {
  try {
    const now = opts.now ?? new Date();
    const { WebhookEndpoint, WebhookDelivery } = await getMasterModels();
    const targets: EndpointLite[] = opts.endpointId
      ? await WebhookEndpoint.find({ _id: opts.endpointId, dbName }, { events: 1, orgId: 1 }).lean<EndpointLite[]>()
      : (await activeEndpoints(dbName)).filter((e) => e.events.includes(event as WebhookEvent));
    if (!targets.length) return 0;
    const eventId = `evt_${crypto.randomBytes(12).toString('hex')}`;
    const docs: Partial<IWebhookDelivery>[] = targets.map((e) => ({
      endpointId: e._id, orgId: e.orgId, eventId, event, body: buildEventBody(event, eventId, e.orgId, data, now),
      status: 'pending', attempts: 0, nextAttemptAt: now,
    }));
    await WebhookDelivery.insertMany(docs, { ordered: false });
    return docs.length;
  } catch (e) {
    logError('webhook.enqueue', e, { dbName, event });
    return 0;
  }
}

// ── Yuborish ────────────────────────────────────────────────────────────────
export type SendResult = { status: number } | { error: string };
export type Sender = (url: string, body: string, headers: Record<string, string>) => Promise<SendResult>;

/** HTTPS POST: redirect'ga ergashmaydi, javob tanasidan 1 KB gacha o'qiladi, ulanish tekshirilgan IP ga */
export const httpsSender: Sender = (url, body, headers) =>
  new Promise((resolve) => {
    const check = checkWebhookUrl(url);
    if (!check.ok) return resolve({ error: `url: ${check.error}` });
    let done = false;
    // Umumiy muddat (socket «timeout» faqat jimlikni o'lchaydi — sekin tomchilatuvchi server navbatni ushlab turmasin)
    const hard = setTimeout(() => { req.destroy(); finish({ error: 'timeout' }); }, SEND_TIMEOUT_MS);
    const finish = (r: SendResult) => { if (!done) { done = true; clearTimeout(hard); resolve(r); } };
    const req = https.request(
      check.url,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)), 'User-Agent': 'Savora-Webhooks/1.0' },
        timeout: SEND_TIMEOUT_MS,
        lookup: safeLookup as unknown as https.RequestOptions['lookup'],
      },
      (res) => {
        let read = 0;
        res.on('data', (chunk: Buffer) => {
          read += chunk.length;
          if (read > 1024) res.destroy();
        });
        res.on('end', () => finish({ status: res.statusCode ?? 0 }));
        res.on('close', () => finish({ status: res.statusCode ?? 0 }));
        res.on('error', () => finish({ status: res.statusCode ?? 0 }));
      },
    );
    req.on('timeout', () => { req.destroy(); finish({ error: 'timeout' }); });
    req.on('error', (e: NodeJS.ErrnoException) => finish({ error: e.code === 'SSRF_BLOCKED' ? 'blocked: private address' : (e.code || 'network error') }));
    req.end(body);
  });

type DeliveryDoc = IWebhookDelivery & { _id: Types.ObjectId };
type EndpointDoc = IWebhookEndpoint & { _id: Types.ObjectId };

async function claimNext(now: Date): Promise<DeliveryDoc | null> {
  const { WebhookDelivery } = await getMasterModels();
  return WebhookDelivery.findOneAndUpdate(
    {
      $or: [
        { status: 'pending', nextAttemptAt: { $lte: now } },
        // Jarayon o'rtada uzilgan (server o'chdi) — qulfi eskirgan
        { status: 'sending', lockedUntil: { $lt: now } },
      ],
    },
    { $set: { status: 'sending', lockedUntil: new Date(now.getTime() + LOCK_MS) } },
    { sort: { nextAttemptAt: 1 }, new: true },
  ).lean<DeliveryDoc>();
}

async function deliverOne(d: DeliveryDoc, send: Sender, nowFn: () => Date): Promise<'delivered' | 'retry' | 'failed'> {
  const { WebhookDelivery, WebhookEndpoint } = await getMasterModels();
  const ep = await WebhookEndpoint.findById(d.endpointId).lean<EndpointDoc>();
  if (!ep || (!ep.active && d.event !== 'ping')) {
    await WebhookDelivery.updateOne({ _id: d._id }, { $set: { status: 'failed', lastError: 'endpoint disabled or deleted' }, $unset: { lockedUntil: '' } });
    return 'failed';
  }
  let result: SendResult;
  try {
    const secret = decryptSecret(ep.secretEnc);
    const ts = Math.floor(nowFn().getTime() / 1000);
    result = await send(ep.url, d.body, {
      [SIGNATURE_HEADER]: signPayload(secret, d.body, ts),
      'X-Savora-Event': d.event,
      'X-Savora-Delivery': String(d._id),
      'X-Savora-Event-Id': d.eventId,
    });
  } catch (e) {
    result = { error: e instanceof Error ? e.message.slice(0, 200) : 'send failed' };
  }
  const now = nowFn();
  const attempts = d.attempts + 1;
  const ok = 'status' in result && result.status >= 200 && result.status < 300;
  const statusCode = 'status' in result ? result.status : undefined;
  const lastError = ok ? undefined : 'error' in result ? result.error : `HTTP ${statusCode}`;

  if (ok) {
    await WebhookDelivery.updateOne(
      { _id: d._id },
      { $set: { status: 'delivered', attempts, deliveredAt: now, lastStatusCode: statusCode }, $unset: { lockedUntil: '', lastError: '' } },
    );
    await WebhookEndpoint.updateOne({ _id: ep._id }, { $set: { failureCount: 0, lastDeliveryAt: now, lastStatus: statusCode } });
    return 'delivered';
  }

  const delay = nextRetryDelay(attempts);
  if (delay !== null && d.event !== 'ping') {
    await WebhookDelivery.updateOne(
      { _id: d._id },
      {
        $set: { status: 'pending', attempts, nextAttemptAt: new Date(now.getTime() + delay), lastError, ...(statusCode !== undefined ? { lastStatusCode: statusCode } : {}) },
        $unset: { lockedUntil: '' },
      },
    );
    await WebhookEndpoint.updateOne({ _id: ep._id }, { $set: { lastDeliveryAt: now, ...(statusCode !== undefined ? { lastStatus: statusCode } : {}) } });
    return 'retry';
  }

  await WebhookDelivery.updateOne(
    { _id: d._id },
    { $set: { status: 'failed', attempts, lastError, ...(statusCode !== undefined ? { lastStatusCode: statusCode } : {}) }, $unset: { lockedUntil: '' } },
  );
  if (d.event !== 'ping') {
    const upd = await WebhookEndpoint.findOneAndUpdate(
      { _id: ep._id },
      { $inc: { failureCount: 1 }, $set: { lastDeliveryAt: now, ...(statusCode !== undefined ? { lastStatus: statusCode } : {}) } },
      { new: true },
    ).lean<EndpointDoc>();
    if (upd && upd.active && upd.failureCount >= DISABLE_AFTER_FAILURES) {
      await WebhookEndpoint.updateOne({ _id: ep._id, active: true }, { $set: { active: false, disabledAt: now } });
      invalidateEndpointCache(ep.dbName);
    }
  }
  return 'failed';
}

/** Cron: navbatni ishlash. send/now — testlar uchun almashtiriladi */
export async function processOutbox(opts: { limit?: number; send?: Sender; now?: () => Date } = {}): Promise<Record<string, number>> {
  const limit = opts.limit ?? 500;
  const send = opts.send ?? httpsSender;
  const nowFn = opts.now ?? (() => new Date());
  const started = Date.now();
  const stats = { processed: 0, delivered: 0, retry: 0, failed: 0 };
  let exhausted = false;
  while (!exhausted && stats.processed < limit && Date.now() - started < TIME_BUDGET_MS) {
    const batch: DeliveryDoc[] = [];
    while (batch.length < CONCURRENCY && stats.processed + batch.length < limit) {
      const d = await claimNext(nowFn());
      if (!d) { exhausted = true; break; }
      batch.push(d);
    }
    if (!batch.length) break;
    const results = await Promise.all(batch.map((d) => deliverOne(d, send, nowFn).catch((e) => {
      logError('webhook.deliver', e, { delivery: String(d._id), event: d.event });
      return 'retry' as const;
    })));
    for (const r of results) stats[r]++;
    stats.processed += batch.length;
  }
  return stats;
}
