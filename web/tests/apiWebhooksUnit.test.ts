/**
 * Ochiq API v1 va webhooklarning sof qismlari (DB'siz): kalit formati/xeshi, scope, imzo, SSRF himoyasi,
 * qayta urinish jadvali, kursor, mahsulot ilgagi yordamchilari, hujjat tahlilchisi.
 */
import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { Types } from 'mongoose';
import { apiKeyHashMatches, generateApiKey, hashApiKey, normalizeScopes, parseApiKey } from '@/lib/api/keys';
import { signPayload, verifySignature } from '@/lib/webhooks/sign';
import { checkWebhookUrl, isPrivateIp, resolvePublicAddresses } from '@/lib/webhooks/ssrf';
import { BACKOFF_MS, MAX_ATTEMPTS, nextRetryDelay, buildEventBody, httpsSender } from '@/lib/webhooks/outbox';
import { decodeCursor, encodeCursor, afterCursor, page, ApiError } from '@/lib/api/http';
import { idsFromFilter, updateTouchesStock } from '@/lib/webhooks/emit';
import { decryptSecret, encryptSecret, generateWebhookSecret } from '@/lib/webhooks/secret';
import { parseMarkdown, parseInline } from '@/lib/api/markdown';

describe('API kalitlari', () => {
  it('format: sav_<10>_<40>, prefiks ajraladi, xesh mos', () => {
    const g = generateApiKey();
    expect(g.key).toMatch(/^sav_[A-Za-z0-9]{10}_[A-Za-z0-9]{40}$/);
    expect(parseApiKey(g.key)).toEqual({ prefix: g.prefix });
    expect(g.hash).toBe(hashApiKey(g.key));
    expect(g.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(apiKeyHashMatches(g.key, g.hash)).toBe(true);
  });

  it('kalit bazada ochiq saqlanmaydi: xeshdan kalit chiqmaydi, bir belgi farq — mos emas', () => {
    const g = generateApiKey();
    expect(g.hash).not.toContain(g.key.slice(15));
    const last = g.key.at(-1) === 'A' ? 'B' : 'A';
    expect(apiKeyHashMatches(g.key.slice(0, -1) + last, g.hash)).toBe(false);
  });

  it('har safar noyob', () => {
    const set = new Set(Array.from({ length: 200 }, () => generateApiKey().prefix));
    expect(set.size).toBe(200);
  });

  it('buzuq format rad etiladi', () => {
    for (const bad of ['', 'sav_', 'sav_abc_def', 'Bearer x', `sk_${'a'.repeat(10)}_${'b'.repeat(40)}`, `sav_${'a'.repeat(10)}_${'b'.repeat(39)}!`]) {
      expect(parseApiKey(bad)).toBeNull();
    }
  });

  it('scope: faqat ma\'lumlari, tartib barqaror, takror yo\'q', () => {
    expect(normalizeScopes(['sales:read', 'x', 'products:read', 'sales:read', 5])).toEqual(['products:read', 'sales:read']);
    expect(normalizeScopes('products:read')).toEqual([]);
  });
});

describe('webhook imzosi (HMAC-SHA256)', () => {
  const secret = 'whsec_test';
  const body = JSON.stringify({ id: 'evt_1', event: 'sale.created', data: { total: 1000 } });
  const now = 1_766_000_000;

  it('imzo tekshiriladi', () => {
    const h = signPayload(secret, body, now);
    expect(h).toMatch(/^t=1766000000,v1=[a-f0-9]{64}$/);
    expect(verifySignature(secret, body, h, now + 10)).toBe(true);
  });

  it('tana, sir yoki vaqt o\'zgarsa — rad', () => {
    const h = signPayload(secret, body, now);
    expect(verifySignature(secret, body.replace('1000', '1001'), h, now)).toBe(false);
    expect(verifySignature('whsec_other', body, h, now)).toBe(false);
    expect(verifySignature(secret, body, h.replace('t=1766000000', 't=1766000001'), now)).toBe(false);
    // 5 daqiqadan eski — qayta yuborish hujumi
    expect(verifySignature(secret, body, h, now + 301)).toBe(false);
    expect(verifySignature(secret, body, null, now)).toBe(false);
    expect(verifySignature(secret, body, 't=abc,v1=zz', now)).toBe(false);
  });

  it('hujjatdagi Node misoli bilan bir xil hisob', async () => {
    const crypto = await import('crypto');
    const h = signPayload(secret, body, now);
    const parts = Object.fromEntries(h.split(',').map((p) => p.split('=')));
    const expected = crypto.createHmac('sha256', secret).update(parts.t + '.' + body).digest('hex');
    expect(parts.v1).toBe(expected);
  });

  it('sir bazada shifrlangan (AES-GCM) va tiklanadi; buzilgan shifr — xato', () => {
    const s = generateWebhookSecret();
    expect(s).toMatch(/^whsec_[A-Za-z0-9_-]{32}$/);
    const enc = encryptSecret(s);
    expect(enc).not.toContain(s.slice(6));
    expect(decryptSecret(enc)).toBe(s);
    const parts = enc.split('.');
    parts[3] = Buffer.from('x'.repeat(10)).toString('base64url');
    expect(() => decryptSecret(parts.join('.'))).toThrow();
  });

  it('hodisa tanasi: id, event, createdAt, shopId, data', () => {
    const b = JSON.parse(buildEventBody('stock.changed', 'evt_x', new Types.ObjectId('6763f0c2a1b2c3d4e5f60001'), { a: 1 }, new Date('2026-12-18T10:00:00Z')));
    expect(b).toEqual({ id: 'evt_x', event: 'stock.changed', createdAt: '2026-12-18T10:00:00.000Z', shopId: '6763f0c2a1b2c3d4e5f60001', data: { a: 1 } });
  });
});

describe('SSRF himoyasi', () => {
  it('xususiy, loopback, link-local, CGNAT, multicast — bloklanadi', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1',
      '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
      '::ffff:10.0.0.1', '64:ff9b::10.0.0.1', 'not-an-ip']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it('ochiq manzillar o\'tadi', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '195.158.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it('URL qoidalari: faqat https, login/parolsiz, ichki nomlar va IP literal tekshiriladi', () => {
    expect(checkWebhookUrl('https://shop.example.uz/hook').ok).toBe(true);
    expect(checkWebhookUrl('https://8.8.8.8/hook').ok).toBe(true);
    const err = (u: string) => { const r = checkWebhookUrl(u); return r.ok ? 'ok' : r.error; };
    expect(err('http://shop.example.uz/hook')).toBe('httpsOnly');
    expect(err('ftp://x.uz')).toBe('httpsOnly');
    expect(err('notaurl')).toBe('invalidUrl');
    expect(err('https://user:pass@shop.example.uz/')).toBe('credentials');
    expect(err('https://localhost/hook')).toBe('privateHost');
    expect(err('https://api.localhost/hook')).toBe('privateHost');
    expect(err('https://printer.local/hook')).toBe('privateHost');
    expect(err('https://metadata.google.internal/')).toBe('privateHost');
    expect(err('https://intranet/hook')).toBe('privateHost');
    expect(err('https://127.0.0.1/hook')).toBe('privateHost');
    expect(err('https://169.254.169.254/latest/meta-data')).toBe('privateHost');
    expect(err('https://[::1]/hook')).toBe('privateHost');
    expect(err('https://[::ffff:127.0.0.1]/hook')).toBe('privateHost');
    // Butun son ko'rinishidagi IP (URL uni 127.0.0.1 ga normallashtiradi)
    expect(err('https://2130706433/hook')).toBe('privateHost');
    expect(err('https://0x7f.0.0.1/hook')).toBe('privateHost');
  });

  it('yuboruvchi ham tekshiradi: xususiy IP va http ga tarmoq so\'rovi ketmaydi', async () => {
    expect(await httpsSender('https://127.0.0.1:9/x', '{}', {})).toEqual({ error: 'url: privateHost' });
    expect(await httpsSender('https://[::1]/x', '{}', {})).toEqual({ error: 'url: privateHost' });
    expect(await httpsSender('http://example.uz/x', '{}', {})).toEqual({ error: 'url: httpsOnly' });
  });

  it('DNS: bitta manzil ham xususiy bo\'lsa — rad (DNS rebinding)', async () => {
    const fake = (list: string[]) => async () => list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    await expect(resolvePublicAddresses('a.example', fake(['93.184.216.34']))).resolves.toHaveLength(1);
    await expect(resolvePublicAddresses('a.example', fake(['93.184.216.34', '10.0.0.5']))).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(resolvePublicAddresses('a.example', fake(['::1']))).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(resolvePublicAddresses('a.example', fake([]))).rejects.toMatchObject({ code: 'ENOTFOUND' });
    await expect(resolvePublicAddresses('127.0.0.1')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
  });
});

describe('qayta urinish jadvali', () => {
  it('o\'sib boradi va 8-urinishda to\'xtaydi', () => {
    expect(MAX_ATTEMPTS).toBe(8);
    expect(nextRetryDelay(1)).toBe(60_000);
    expect(nextRetryDelay(2)).toBe(5 * 60_000);
    expect(nextRetryDelay(7)).toBe(12 * 60 * 60_000);
    expect(nextRetryDelay(8)).toBeNull();
    for (let i = 1; i < BACKOFF_MS.length; i++) expect(BACKOFF_MS[i]).toBeGreaterThan(BACKOFF_MS[i - 1]);
  });
});

describe('kursor', () => {
  const id = new Types.ObjectId();
  const at = new Date('2026-12-18T10:15:00.123Z');

  it('kodlash/ochish', () => {
    const c = encodeCursor(at, id);
    expect(c).toMatch(/^[A-Za-z0-9_-]+$/);
    const d = decodeCursor(c);
    expect(d.at.getTime()).toBe(at.getTime());
    expect(String(d.id)).toBe(String(id));
  });

  it('buzuq kursor — invalid_request', () => {
    for (const bad of ['', 'abc', Buffer.from('123.zz').toString('base64url'), Buffer.from('{"$gt":1}').toString('base64url')]) {
      expect(() => decodeCursor(bad)).toThrow(ApiError);
    }
  });

  it('afterCursor: (vaqt, _id) bo\'yicha keyingilar', () => {
    expect(afterCursor('updatedAt')).toEqual({});
    const f = afterCursor('updatedAt', encodeCursor(at, id)) as { $or: Record<string, unknown>[] };
    expect(f.$or).toHaveLength(2);
    expect(f.$or[0]).toEqual({ updatedAt: { $gt: at } });
  });

  it('page: limit+1 bo\'lsa keyingi kursor', () => {
    const rows = [1, 2, 3].map((n) => ({ _id: new Types.ObjectId(), at: new Date(n * 1000) }));
    expect(page(rows, 3, (r) => r.at).nextCursor).toBeNull();
    const p = page(rows, 2, (r) => r.at);
    expect(p.rows).toHaveLength(2);
    expect(decodeCursor(p.nextCursor!).at.getTime()).toBe(2000);
  });
});

describe('mahsulot ilgagi yordamchilari', () => {
  const a = new Types.ObjectId();
  const b = new Types.ObjectId();
  it('idsFromFilter', () => {
    expect(idsFromFilter({ _id: a })).toEqual([String(a)]);
    expect(idsFromFilter({ _id: String(a), status: 'in_stock' })).toEqual([String(a)]);
    expect(idsFromFilter({ _id: { $in: [a, String(b), 'bad'] } })).toEqual([String(a), String(b)]);
    expect(idsFromFilter({ branchId: a })).toEqual([]);
    expect(idsFromFilter({ _id: { $ne: a } })).toEqual([]);
    expect(idsFromFilter(null)).toEqual([]);
  });
  it('updateTouchesStock', () => {
    expect(updateTouchesStock({ $set: { salePrice: 100 } })).toBe(false);
    expect(updateTouchesStock({ $set: { status: 'sold' } })).toBe(true);
    expect(updateTouchesStock({ $inc: { quantity: 5 } })).toBe(true);
    expect(updateTouchesStock([{ $set: { soldQuantity: { $add: ['$soldQuantity', 1] } } }])).toBe(true);
    expect(updateTouchesStock({ $set: { branchId: a } })).toBe(true);
    expect(updateTouchesStock(undefined)).toBe(false);
  });
});

describe('API hujjati', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'developers', 'savora-api-v1.md'), 'utf8');
  it('docs/API_V1.md — shu faylning o\'zi', () => {
    expect(fs.readFileSync(path.join(__dirname, '..', 'docs', 'API_V1.md'), 'utf8')).toBe(src);
  });
  it('tahlil: bo\'limlar, kod bloklari yopiq, barcha endpoint va hodisalar bor', async () => {
    const blocks = parseMarkdown(src);
    const h2 = blocks.filter((b) => b.kind === 'h' && b.level === 2).map((b) => (b as { text: string }).text);
    expect(h2).toEqual(expect.arrayContaining(['Autentifikatsiya', 'Xatolar', 'Mahsulotlar', 'Webhooklar']));
    expect(blocks.filter((b) => b.kind === 'code').length).toBeGreaterThan(8);
    expect((src.match(/^```/gm) ?? []).length % 2).toBe(0);
    const { API_SCOPES, WEBHOOK_EVENTS } = await import('@/lib/api/scopes');
    for (const s of [...API_SCOPES, ...WEBHOOK_EVENTS]) expect(src).toContain(`\`${s}\``);
    for (const p of ['/api/v1/products', '/api/v1/stock', '/api/v1/customers', '/api/v1/sales', '/api/v1/orders', '/api/v1/branches']) expect(src).toContain(p);
  });
  it('inline: kod va qalin', () => {
    expect(parseInline('a `b` **c** d')).toEqual([{ t: 'text', v: 'a ' }, { t: 'code', v: 'b' }, { t: 'text', v: ' ' }, { t: 'bold', v: 'c' }, { t: 'text', v: ' d' }]);
  });
});
