import crypto from 'crypto';
import { describe, expect, it } from 'vitest';
import { decryptToken, encryptToken, signOAuthState, verifyMetaSignature, verifyOAuthState } from '../lib/instagram/crypto';
import { canReply, isPriceQuestion, parseWebhook, REPLY_WINDOW_MS } from '../lib/instagram/events';
import { historyToMessages, sellerSystemPrompt } from '../lib/instagram/aiSeller';

const KEY = crypto.createHash('sha256').update('test').digest();

describe('instagram crypto', () => {
  it('token shifrlanadi va ochiladi; boshqa kalit yoki buzilgan qiymat — null', () => {
    const s = encryptToken('IGAAtoken123', KEY);
    expect(s).not.toContain('IGAAtoken123');
    expect(decryptToken(s, KEY)).toBe('IGAAtoken123');
    expect(decryptToken(s, crypto.randomBytes(32))).toBeNull();
    const [iv, tag, enc] = s.split('.');
    const flipped = Buffer.from(enc, 'base64url');
    flipped[0] ^= 1;
    expect(decryptToken([iv, tag, flipped.toString('base64url')].join('.'), KEY)).toBeNull();
    expect(decryptToken('', KEY)).toBeNull();
  });

  it('Meta imzosi: xom tana bo\'yicha HMAC-SHA256', () => {
    const body = '{"object":"instagram","entry":[]}';
    const sig = `sha256=${crypto.createHmac('sha256', 'secret').update(body).digest('hex')}`;
    expect(verifyMetaSignature(body, sig, 'secret')).toBe(true);
    expect(verifyMetaSignature(`${body} `, sig, 'secret')).toBe(false);
    expect(verifyMetaSignature(body, sig, 'other')).toBe(false);
    expect(verifyMetaSignature(body, null, 'secret')).toBe(false);
    expect(verifyMetaSignature(body, sig, '')).toBe(false);
  });

  it('OAuth state: imzo va muddat tekshiriladi', () => {
    const org = '64b7f0c2a1b2c3d4e5f60718';
    const now = 1_700_000_000_000;
    const st = signOAuthState(org, 's3cret', now);
    expect(verifyOAuthState(st, 's3cret', now + 1000)).toBe(org);
    expect(verifyOAuthState(st, 'wrong', now + 1000)).toBeNull();
    expect(verifyOAuthState(st, 's3cret', now + 16 * 60_000)).toBeNull();
    expect(verifyOAuthState(st.replace(org, '64b7f0c2a1b2c3d4e5f60719'), 's3cret', now)).toBeNull();
  });
});

describe('instagram webhook parse', () => {
  const body = {
    object: 'instagram',
    entry: [{
      id: '1789',
      time: 1,
      messaging: [
        { sender: { id: '555' }, recipient: { id: '1789' }, timestamp: 1700000000000, message: { mid: 'm1', text: 'Bormi?' } },
        { sender: { id: '1789' }, recipient: { id: '555' }, timestamp: 1700000001000, message: { mid: 'm2', text: 'Bor', is_echo: true } },
        { sender: { id: '555' }, recipient: { id: '1789' }, timestamp: 1700000002000, message: { mid: 'm3', attachments: [{ type: 'image', payload: { url: 'https://x/y.jpg' } }] } },
        { sender: { id: '555' }, recipient: { id: '1789' }, timestamp: 1700000003000, message: { mid: 'm4', is_deleted: true } },
        { sender: { id: '555' }, recipient: { id: '1789' }, timestamp: 1700000004000, read: { mid: 'm2' } },
      ],
      changes: [
        { field: 'comments', value: { id: 'c1', text: 'narxi?', from: { id: '777', username: 'ali' }, media: { id: 'p1' } } },
        { field: 'comments', value: { id: 'c2', text: 'javob', from: { id: '1789' } } },
      ],
    }],
  };

  it('xabar, echo, rasm va izoh ajratiladi; o\'chirilgan, o\'qildi va o\'z izohi — tashlanadi', () => {
    const ev = parseWebhook(body);
    expect(ev.map((e) => e.kind)).toEqual(['message', 'echo', 'message', 'comment']);
    expect(ev[0]).toMatchObject({ account: '1789', igsid: '555', mid: 'm1', text: 'Bormi?' });
    expect(ev[1]).toMatchObject({ kind: 'echo', igsid: '555', mid: 'm2' });
    expect(ev[2]).toMatchObject({ attachments: [{ type: 'image', url: 'https://x/y.jpg' }] });
    expect(ev[3]).toMatchObject({ commentId: 'c1', fromId: '777', fromUsername: 'ali', mediaId: 'p1' });
  });

  it('boshqa obyekt yoki buzuq tana — bo\'sh', () => {
    expect(parseWebhook({ object: 'page', entry: [] })).toEqual([]);
    expect(parseWebhook(null)).toEqual([]);
    expect(parseWebhook({ object: 'instagram', entry: 'x' })).toEqual([]);
  });
});

describe('instagram qoidalar', () => {
  it('24 soat oynasi', () => {
    const now = Date.now();
    expect(canReply(new Date(now - 1000), now)).toBe(true);
    expect(canReply(new Date(now - REPLY_WINDOW_MS - 1), now)).toBe(false);
    expect(canReply(undefined, now)).toBe(false);
  });

  it('narx so\'rovini taniydi', () => {
    for (const t of ['Narxi qancha?', 'нархи', 'Цена?', 'сколько стоит', 'price pls', '+', '42 razmer bormi']) expect(isPriceQuestion(t)).toBe(true);
    for (const t of ['Zo\'r!', 'chiroyli 😍', 'rahmat']) expect(isPriceQuestion(t)).toBe(false);
  });

  it('tarix → navbatma-navbat rollar, birinchi — mijoz', () => {
    const m = historyToMessages([
      { by: 'ai', text: 'Salom', attachments: [] },
      { by: 'customer', text: 'Bormi', attachments: [] },
      { by: 'customer', text: '', attachments: [{ type: 'image' }] },
      { by: 'staff', text: 'Bor', attachments: [] },
      { by: 'app', text: '450 000', attachments: [] },
      { by: 'customer', text: 'Olaman', attachments: [] },
    ]);
    expect(m).toEqual([
      { role: 'user', content: 'Bormi\n[rasm]' },
      { role: 'assistant', content: 'Bor\n450 000' },
      { role: 'user', content: 'Olaman' },
    ]);
  });

  it('prompt: narxni o\'ylab topmaslik va izoh rejimi', () => {
    const p = sellerSystemPrompt("Do'kon: Test", { fromComment: true, caption: 'Qizil krossovka' });
    expect(p).toContain('FAQAT search_products');
    expect(p).toContain('Qizil krossovka');
    expect(sellerSystemPrompt('x', {})).not.toContain('Post matni');
  });
});
