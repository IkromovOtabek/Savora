import crypto from 'crypto';

/**
 * Webhook imzosi (Stripe uslubi):
 *   X-Savora-Signature: t=<unix soniya>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>
 * Qabul qiluvchi: t ni 5 daqiqadan eski bo'lmasligini va v1 ni timing-safe tekshiradi (docs/API_V1.md).
 */
export const SIGNATURE_HEADER = 'X-Savora-Signature';
export const SIGNATURE_TOLERANCE_SEC = 300;

export function signPayload(secret: string, body: string, timestampSec: number): string {
  const mac = crypto.createHmac('sha256', secret).update(`${timestampSec}.${body}`).digest('hex');
  return `t=${timestampSec},v1=${mac}`;
}

/** Imzoni tekshirish (hujjatdagi misol va testlar uchun; qabul qiluvchi tomonda shunday yoziladi) */
export function verifySignature(
  secret: string, body: string, header: string | null | undefined, nowSec = Math.floor(Date.now() / 1000),
  toleranceSec = SIGNATURE_TOLERANCE_SEC,
): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => {
    const i = p.indexOf('=');
    return i > 0 ? [p.slice(0, i).trim(), p.slice(i + 1).trim()] : [p, ''];
  }));
  const t = Number(parts.t);
  const v1 = String(parts.v1 ?? '');
  if (!Number.isInteger(t) || !/^[a-f0-9]{64}$/.test(v1)) return false;
  if (Math.abs(nowSec - t) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest();
  return crypto.timingSafeEqual(expected, Buffer.from(v1, 'hex'));
}
