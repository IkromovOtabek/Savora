import { Types } from 'mongoose';
import type { NextResponse } from 'next/server';
import { getMasterModels } from '../masterDb';
import { getTenantModels } from '../tenantDb';
import { hitRateLimit } from '../rateLimit';
import { isOrganizationActive } from '../models/master/Organization';
import { logError } from '../logger';
import { apiError, ApiError } from './http';
import { apiKeyHashMatches, parseApiKey } from './keys';
import type { ApiScope } from './scopes';

/**
 * REST API v1 autentifikatsiyasi: `Authorization: Bearer sav_…`.
 *  - kalit prefiksi bo'yicha topiladi, xesh timing-safe tekshiriladi, bekor qilingan kalit — 401;
 *  - do'kon: to'xtatilgan — 403, muddati tugagan — faqat o'qish (yozish 402);
 *  - scope yetmasa — 403 insufficient_scope;
 *  - kalit bo'yicha daqiqalik limit (Redis bo'lsa umumiy, aks holda jarayon xotirasi) — 429 + Retry-After.
 * Do'kon (tenant) FAQAT kalitdan aniqlanadi — so'rovdagi hech qanday parametr boshqa do'konga o'tkazmaydi.
 */
export interface ApiContext {
  keyId: string;
  orgId: Types.ObjectId;
  dbName: string;
  shop: { name: string; slug: string };
  scopes: ApiScope[];
  /** Audit va yozuvlarda «kim» — `api:<kalit nomi>` */
  actor: { id: string; username: string; role: 'admin'; dbName: string };
  rate: { limit: number; remaining: number };
  models: Awaited<ReturnType<typeof getTenantModels>>;
}

const READ_METHODS = new Set(['GET', 'HEAD']);
/** lastUsedAt har so'rovda emas — daqiqada ko'pi bilan bir marta yoziladi */
const LAST_USED_EVERY_MS = 60_000;

export async function authenticateApiKey(req: Request, required: ApiScope | ApiScope[]): Promise<ApiContext | NextResponse> {
  const header = req.headers.get('authorization') ?? '';
  const raw = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const parsed = raw ? parseApiKey(raw) : null;
  if (!parsed) return apiError('unauthorized', "API kaliti yo'q yoki noto'g'ri. Sarlavha: Authorization: Bearer sav_…");

  try {
    const { ApiKey, Organization } = await getMasterModels();
    const key = await ApiKey.findOne({ prefix: parsed.prefix }).lean();
    if (!key || key.revokedAt || !apiKeyHashMatches(raw, key.hash)) {
      return apiError('unauthorized', 'API kaliti yaroqsiz yoki bekor qilingan');
    }
    const org = await Organization.findById(key.orgId).select('name slug dbName status expiresAt').lean();
    if (!org || org.dbName !== key.dbName) return apiError('unauthorized', 'API kaliti yaroqsiz yoki bekor qilingan');
    if (org.status === 'suspended') return apiError('org_suspended', "Do'kon to'xtatilgan");
    if (!isOrganizationActive(org) && !READ_METHODS.has(req.method.toUpperCase())) {
      return apiError('org_expired', 'Obuna muddati tugagan — faqat o\'qish mumkin');
    }

    const need = Array.isArray(required) ? required : [required];
    if (!need.some((s) => key.scopes.includes(s))) {
      return apiError('insufficient_scope', `Kalitda ruxsat yo'q: ${need.join(' yoki ')}`, { required: need });
    }

    const limit = key.ratePerMin || 120;
    const rl = await hitRateLimit(`api:${String(key._id)}`, limit, 60_000);
    if (!rl.ok) {
      return apiError('rate_limited', "So'rovlar limiti oshdi, keyinroq urinib ko'ring", undefined, {
        'Retry-After': String(rl.retryAfterSec ?? 60), 'X-RateLimit-Limit': String(limit), 'X-RateLimit-Remaining': '0',
      });
    }

    const now = Date.now();
    if (!key.lastUsedAt || now - new Date(key.lastUsedAt).getTime() > LAST_USED_EVERY_MS) {
      void ApiKey.updateOne({ _id: key._id }, { $set: { lastUsedAt: new Date(now) } }).catch(() => {});
    }

    return {
      keyId: String(key._id),
      orgId: key.orgId,
      dbName: key.dbName,
      shop: { name: org.name, slug: org.slug },
      scopes: key.scopes,
      actor: { id: String(key._id), username: `api:${key.name}`.slice(0, 60), role: 'admin', dbName: key.dbName },
      rate: { limit, remaining: rl.remaining ?? 0 },
      models: await getTenantModels(key.dbName),
    };
  } catch (e) {
    logError('api.auth', e);
    return apiError('internal', 'Server xatosi');
  }
}

/**
 * Route handler o'rami: autentifikatsiya + ApiError → JSON xato + limit sarlavhalari.
 *   export const GET = apiRoute('products:read', (ctx, req) => listProducts(ctx, new URL(req.url)));
 */
export function apiRoute(
  scope: ApiScope | ApiScope[],
  fn: (ctx: ApiContext, req: Request, params: Record<string, string>) => Promise<NextResponse>,
) {
  // Ikkinchi argument majburiy shaklda — Next.js build RouteContext bilan mosligini tekshiradi (ixtiyoriy tur rad etiladi)
  return async (req: Request, routeCtx: { params: Promise<Record<string, string>> }): Promise<NextResponse> => {
    const ctx = await authenticateApiKey(req, scope);
    if (!('keyId' in ctx)) return ctx;
    let res: NextResponse;
    try {
      const params = (await routeCtx?.params) ?? {};
      res = await fn(ctx, req, params);
    } catch (e) {
      if (e instanceof ApiError) res = apiError(e.code, e.message, e.details);
      else {
        logError('api.v1', e, { path: new URL(req.url).pathname, key: ctx.keyId });
        res = apiError('internal', 'Server xatosi');
      }
    }
    res.headers.set('X-RateLimit-Limit', String(ctx.rate.limit));
    res.headers.set('X-RateLimit-Remaining', String(ctx.rate.remaining));
    return res;
  };
}
