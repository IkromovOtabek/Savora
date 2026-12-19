import crypto from 'crypto';

/**
 * Instagram: tokenni shifrlash va webhook imzosi (sof funksiyalar — tests/instagram.test.ts).
 */

function tokenKey(): Buffer {
  const base = process.env.INSTAGRAM_TOKEN_KEY || process.env.SESSION_SECRET || 'dev-only-session-secret-change-in-prod-32ch';
  return crypto.createHash('sha256').update(`savora-ig:${base}`).digest();
}

/** AES-256-GCM: «iv.tag.matn» (base64url) */
export function encryptToken(plain: string, key: Buffer = tokenKey()): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
}

/** Shifrni ochadi; buzilgan yoki boshqa kalitdagi qiymat — null */
export function decryptToken(sealed: string, key: Buffer = tokenKey()): string | null {
  const [iv, tag, enc] = String(sealed ?? '').split('.').map((p) => Buffer.from(p, 'base64url'));
  if (!iv || !tag || !enc || iv.length !== 12 || tag.length !== 16) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Meta webhook imzosi: `X-Hub-Signature-256: sha256=<HMAC-SHA256(app secret, xom tana)>`.
 * Tana o'zgartirilmagan baytlarda tekshiriladi (JSON qayta yig'ilsa imzo mos kelmaydi).
 */
export function verifyMetaSignature(rawBody: string, header: string | null | undefined, appSecret: string): boolean {
  if (!appSecret || !header || !header.startsWith('sha256=')) return false;
  const got = Buffer.from(header.slice('sha256='.length), 'hex');
  const want = crypto.createHmac('sha256', appSecret).update(rawBody, 'utf8').digest();
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** OAuth `state`: do'kon + muddat + HMAC (begona do'kon nomidan ulab bo'lmasin) */
export function signOAuthState(orgId: string, secret: string, now = Date.now(), ttlMs = 15 * 60_000): string {
  const payload = `${orgId}.${now + ttlMs}`;
  const sig = crypto.createHmac('sha256', secret).update(`ig-state:${payload}`).digest('base64url').slice(0, 32);
  return `${payload}.${sig}`;
}

export function verifyOAuthState(state: string, secret: string, now = Date.now()): string | null {
  const [orgId, exp, sig] = String(state ?? '').split('.');
  if (!orgId || !exp || !sig || !/^[a-f0-9]{24}$/.test(orgId)) return null;
  if (!(Number(exp) > now)) return null;
  const want = crypto.createHmac('sha256', secret).update(`ig-state:${orgId}.${exp}`).digest('base64url').slice(0, 32);
  if (want.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  return orgId;
}
