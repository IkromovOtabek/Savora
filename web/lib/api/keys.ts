import crypto from 'crypto';
import { Types } from 'mongoose';
import { getMasterModels } from '../masterDb';
import { recordAudit } from '../audit';
import { API_SCOPES, DEFAULT_RATE_PER_MIN, MAX_API_KEYS, MAX_RATE_PER_MIN, isApiScope, type ApiScope } from './scopes';

/**
 * API kalitlari: yaratish (bir marta ko'rsatiladi), bekor qilish, tekshirish.
 *
 * Format: `sav_<prefix 10>_<maxfiy 40>` (base62). Bazada — prefiks (qidiruv) va sha256(kalit) xeshi.
 * Prefiks noyob indeks: kalit bo'yicha do'kon bitta so'rovda topiladi; xesh timing-safe solishtiriladi.
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const PREFIX_LEN = 10;
const SECRET_LEN = 40;
const KEY_RE = /^sav_([A-Za-z0-9]{10})_([A-Za-z0-9]{40})$/;

function randomBase62(len: number): string {
  let out = '';
  // Rad etish usuli — modul og'ishisiz (62 * 4 = 248)
  while (out.length < len) {
    for (const b of crypto.randomBytes(len * 2)) {
      if (b < 248 && out.length < len) out += ALPHABET[b % 62];
    }
  }
  return out;
}

export function hashApiKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}

export function generateApiKey(): { key: string; prefix: string; hash: string } {
  const prefix = randomBase62(PREFIX_LEN);
  const key = `sav_${prefix}_${randomBase62(SECRET_LEN)}`;
  return { key, prefix, hash: hashApiKey(key) };
}

/** Kalitdan prefiks (format buzuq bo'lsa null) */
export function parseApiKey(key: string): { prefix: string } | null {
  const m = KEY_RE.exec(key.trim());
  return m ? { prefix: m[1] } : null;
}

/** Xeshlarni timing-safe solishtirish */
export function apiKeyHashMatches(key: string, hash: string): boolean {
  const a = Buffer.from(hashApiKey(key), 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function normalizeScopes(raw: unknown): ApiScope[] {
  const list = Array.isArray(raw) ? raw : [];
  const set = new Set(list.filter(isApiScope));
  return API_SCOPES.filter((s) => set.has(s));
}

export type ApiKeyActor = { username: string; role: 'admin' | 'user' | 'super_admin'; dbName: string };
export type CreateKeyError = 'nameRequired' | 'scopesRequired' | 'tooMany';

export async function createApiKey(
  org: { _id: Types.ObjectId | string; dbName: string },
  actor: ApiKeyActor,
  input: { name: unknown; scopes: unknown; ratePerMin?: unknown },
): Promise<{ ok: true; key: string; id: string; prefix: string } | { ok: false; error: CreateKeyError }> {
  const name = String(input.name ?? '').trim().slice(0, 60);
  if (!name) return { ok: false, error: 'nameRequired' };
  const scopes = normalizeScopes(input.scopes);
  if (scopes.length === 0) return { ok: false, error: 'scopesRequired' };
  const rate = Math.round(Number(input.ratePerMin));
  const ratePerMin = Number.isFinite(rate) && rate >= 1 ? Math.min(rate, MAX_RATE_PER_MIN) : DEFAULT_RATE_PER_MIN;

  const { ApiKey } = await getMasterModels();
  const orgId = new Types.ObjectId(String(org._id));
  const active = await ApiKey.countDocuments({ orgId, revokedAt: null });
  if (active >= MAX_API_KEYS) return { ok: false, error: 'tooMany' };

  const g = generateApiKey();
  const doc = await ApiKey.create({
    orgId, dbName: org.dbName, name, prefix: g.prefix, hash: g.hash, scopes, ratePerMin, createdBy: actor.username,
  });
  await recordAudit(actor, {
    action: 'api.key.create', entity: 'auth', entityId: String(doc._id),
    summary: `API kaliti yaratildi: «${name}» (sav_${g.prefix}…) · ${scopes.join(', ')}`,
    meta: { prefix: g.prefix, scopes, ratePerMin },
  });
  return { ok: true, key: g.key, id: String(doc._id), prefix: g.prefix };
}

export async function revokeApiKey(
  org: { _id: Types.ObjectId | string },
  actor: ApiKeyActor,
  keyId: string,
): Promise<boolean> {
  if (!Types.ObjectId.isValid(keyId)) return false;
  const { ApiKey } = await getMasterModels();
  // orgId sharti — boshqa do'kon kalitini bekor qilib bo'lmaydi
  const k = await ApiKey.findOneAndUpdate(
    { _id: keyId, orgId: String(org._id), revokedAt: null },
    { $set: { revokedAt: new Date(), revokedBy: actor.username } },
    { new: true },
  ).lean();
  if (!k) return false;
  await recordAudit(actor, {
    action: 'api.key.revoke', entity: 'auth', entityId: keyId,
    summary: `API kaliti bekor qilindi: «${k.name}» (sav_${k.prefix}…)`,
    meta: { prefix: k.prefix },
  });
  return true;
}

export type ApiKeyView = {
  id: string; name: string; prefix: string; scopes: ApiScope[]; ratePerMin: number;
  createdBy: string; createdAt: string; lastUsedAt?: string; revokedAt?: string;
};

export async function listApiKeys(orgId: string): Promise<ApiKeyView[]> {
  const { ApiKey } = await getMasterModels();
  const list = await ApiKey.find({ orgId }, { hash: 0 }).sort({ createdAt: -1 }).limit(50).lean();
  return list.map((k) => ({
    id: String(k._id), name: k.name, prefix: k.prefix, scopes: k.scopes, ratePerMin: k.ratePerMin, createdBy: k.createdBy,
    createdAt: new Date(k.createdAt ?? Date.now()).toISOString(),
    lastUsedAt: k.lastUsedAt ? new Date(k.lastUsedAt).toISOString() : undefined,
    revokedAt: k.revokedAt ? new Date(k.revokedAt).toISOString() : undefined,
  }));
}
