/**
 * Super adminni Telegram botga ulash + admin xabarlari (demo so'rovi) unga yetib borishi — haqiqiy MongoDB bilan:
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/superTelegramLink.test.ts
 * Telegram API o'rniga global fetch soxtalashtiriladi.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/securityEvents', () => ({ recordSecurityEvent: vi.fn(), requestMeta: () => ({}) }));

const URI = process.env.MONGO_TEST_URI;
const RUN = Math.random().toString(36).slice(2, 8);

describe.skipIf(!URI)('Super admin Telegram ulash (MongoDB)', () => {
  let master: Awaited<ReturnType<typeof import('@/lib/masterDb').getMasterModels>>;
  let webhook: typeof import('@/app/api/telegram/webhook/route');
  let tg: typeof import('@/lib/telegram');
  const sent: { chat_id: string; text: string }[] = [];
  const realFetch = globalThis.fetch;

  const start = (text: string, chatId = 777001, type = 'private') =>
    webhook.POST(
      new NextRequest('https://savora.test/api/telegram/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': 'sec' },
        body: JSON.stringify({ message: { chat: { id: chatId, type }, from: { id: chatId }, text } }),
      }),
    );

  beforeAll(async () => {
    process.env.MONGO_URI = URI;
    process.env.MASTER_DB_NAME = `satg_master_${RUN}`;
    process.env.TELEGRAM_BOT_TOKEN = 'test-token';
    process.env.TELEGRAM_WEBHOOK_SECRET = 'sec';
    delete process.env.TELEGRAM_CHAT_ID;
    globalThis.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response('{"ok":true}', { status: 200 });
    }) as typeof fetch;
    master = await (await import('@/lib/masterDb')).getMasterModels();
    webhook = await import('@/app/api/telegram/webhook/route');
    tg = await import('@/lib/telegram');
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    if (master) await master.conn.dropDatabase().catch(() => {});
  });

  it('kodsiz yoki eskirgan havola ulamaydi, to\'g\'ri kod ulaydi, admin xabari keladi', async () => {
    const sa = await master.SuperAdmin.create({ username: `sa${RUN}`, password: 'parol12345' });

    // Hech kim ulanmagan — admin xabari hech qayerga ketmaydi
    expect(await tg.sendTelegram('salom')).toBe(false);

    // Eskirgan kod
    await master.SuperAdmin.updateOne({ _id: sa._id }, { $set: { telegramLinkCode: 'eski1234', telegramLinkCodeExpiresAt: new Date(Date.now() - 1000) } });
    await start('/start sa_eski1234');
    expect((await master.SuperAdmin.findById(sa._id).lean())?.telegramChatId).toBeUndefined();
    expect(sent.at(-1)?.text).toContain('eskirgan');

    // Guruhda ulanmaydi
    await master.SuperAdmin.updateOne({ _id: sa._id }, { $set: { telegramLinkCode: 'yangi123', telegramLinkCodeExpiresAt: new Date(Date.now() + 60_000) } });
    await start('/start sa_yangi123', -100500, 'group');
    expect((await master.SuperAdmin.findById(sa._id).lean())?.telegramChatId).toBeUndefined();

    // To'g'ri kod, shaxsiy chat
    await start('/start sa_yangi123');
    const linked = await master.SuperAdmin.findById(sa._id).lean();
    expect(linked?.telegramChatId).toBe('777001');
    expect(linked?.telegramLinkCode).toBeUndefined();
    expect(sent.at(-1)?.text).toContain('botga ulandi');

    // Kod bir martalik
    await start('/start sa_yangi123', 999);
    expect((await master.SuperAdmin.findById(sa._id).lean())?.telegramChatId).toBe('777001');

    // Admin xabari (demo so'rovi) ulangan super admin + TELEGRAM_CHAT_ID ga, takrorsiz
    sent.length = 0;
    process.env.TELEGRAM_CHAT_ID = '777001';
    expect(await tg.sendTelegram('🗓 Yangi demo so\'rovi')).toBe(true);
    expect(sent.map((m) => m.chat_id)).toEqual(['777001']);

    process.env.TELEGRAM_CHAT_ID = '555';
    sent.length = 0;
    await tg.sendTelegram('demo');
    expect(sent.map((m) => m.chat_id).sort()).toEqual(['555', '777001']);
    delete process.env.TELEGRAM_CHAT_ID;
  });
});
