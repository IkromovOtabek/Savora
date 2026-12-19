import { NextRequest, NextResponse, after } from 'next/server';
import { verifyMetaSignature } from '@/lib/instagram/crypto';
import { parseWebhook } from '@/lib/instagram/events';
import { handleEvents } from '@/lib/instagram/webhook';
import { safeEqual } from '@/lib/security';
import { logError } from '@/lib/logger';
import { recordSecurityEvent, requestMeta } from '@/lib/securityEvents';

export const dynamic = 'force-dynamic';

/** Meta webhook tasdiqlash: hub.verify_token mos kelsa — hub.challenge qaytariladi */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const expected = process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN;
  if (q.get('hub.mode') === 'subscribe' && expected && safeEqual(q.get('hub.verify_token'), expected)) {
    return new NextResponse(q.get('hub.challenge') ?? '', { status: 200, headers: { 'content-type': 'text/plain' } });
  }
  return NextResponse.json({ ok: false }, { status: 403 });
}

/**
 * Direct xabarlari va izohlar. Imzo (X-Hub-Signature-256, app secret) tekshiriladi; javob darhol 200 —
 * qayta ishlash fonda (Meta sekin javobda qayta yuboradi, takrorlar mid bo'yicha tashlanadi).
 */
export async function POST(req: NextRequest) {
  const secret = process.env.INSTAGRAM_APP_SECRET || '';
  const raw = await req.text();
  if (!verifyMetaSignature(raw, req.headers.get('x-hub-signature-256'), secret)) {
    recordSecurityEvent('telegram_forbidden', { ...requestMeta(req.headers), zone: 'api', path: '/api/instagram/webhook' });
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: true });
  }
  const events = parseWebhook(body);
  if (events.length > 0) {
    after(() => handleEvents(events).catch((e) => logError('instagram.webhook', e)));
  }
  return NextResponse.json({ ok: true });
}
