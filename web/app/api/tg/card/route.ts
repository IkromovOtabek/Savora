import { NextResponse } from 'next/server';
import { validateInitData } from '@/lib/telegramAuth';
import { loyaltyCardsFor } from '@/lib/loyaltyCard';
import { hitRateLimit } from '@/lib/rateLimit';
import { clientIpFrom } from '@/lib/security';
import { logError } from '@/lib/logger';

/**
 * Sodiqlik kartasi Mini App (/tg/card): initData → shu Telegram foydalanuvchisining bog'langan
 * do'konlaridagi kartalari (balans, daraja, QR). Mantiq — lib/loyaltyCard.ts.
 */
export async function POST(req: Request) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return NextResponse.json({ ok: false, error: 'notConfigured' }, { status: 503 });

  const rl = await hitRateLimit(`tg-card-ip:${clientIpFrom(req.headers)}`, 60);
  if (!rl.ok) {
    const retryAfter = rl.retryAfterSec ?? 0;
    return NextResponse.json({ ok: false, error: 'rateLimited', retryAfter }, { status: 429, headers: { 'Retry-After': String(retryAfter) } });
  }

  let initData = '';
  try {
    const body = await req.json();
    initData = typeof body?.initData === 'string' ? body.initData : '';
  } catch {
    return NextResponse.json({ ok: false, error: 'badRequest' }, { status: 400 });
  }
  if (!initData || initData.length > 4096) return NextResponse.json({ ok: false, error: 'badRequest' }, { status: 400 });

  const tgUser = validateInitData(initData, token);
  if (!tgUser) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });

  try {
    const cards = await loyaltyCardsFor(String(tgUser.id));
    return NextResponse.json({ ok: true, cards }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    logError('tg card api failed', err);
    return NextResponse.json({ ok: false, error: 'server' }, { status: 500 });
  }
}
