import crypto from 'crypto';

/**
 * Webhook imzo sirini bazada shifrlab saqlash (AES-256-GCM). Kalit — SESSION_SECRET dan olinadi
 * (alohida maqsad yorlig'i bilan). SESSION_SECRET almashsa — webhook sirlarini qayta yaratish kerak (UI: «Yangi sir»).
 */
function key(): Buffer {
  const base = process.env.SESSION_SECRET || 'dev-only-session-secret-change-in-prod-32ch';
  return crypto.createHash('sha256').update(`savora:webhook-secret:v1:${base}`).digest();
}

export function generateWebhookSecret(): string {
  return `whsec_${crypto.randomBytes(24).toString('base64url')}`;
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;
}

export function decryptSecret(stored: string): string {
  const [v, iv, tag, enc] = stored.split('.');
  if (v !== 'v1' || !iv || !tag || !enc) throw new Error('webhook secret format');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8');
}
