// API va webhooklar sozlamasi (components/tenant/developers/ApiSettings) va /developers hujjati — render smoke.
import fs from 'fs';
import path from 'path';
import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@/app/actions/developers', () => {
  const f = async () => null;
  return { createApiKeyAction: f, revokeApiKeyAction: f, createWebhookAction: f, webhookOpAction: f };
});

import ApiSettings from '@/components/tenant/developers/ApiSettings';
import MarkdownDoc from '@/components/developers/MarkdownDoc';
import { parseMarkdown } from '@/lib/api/markdown';
import type { ApiKeyView } from '@/lib/api/keys';
import type { WebhookView } from '@/lib/webhooks/manage';

const keys: ApiKeyView[] = [
  { id: 'a'.repeat(24), name: "Internet-do'kon", prefix: 'Ab12Cd34Ef', scopes: ['products:read', 'stock:read'], ratePerMin: 120, createdBy: 'egasi', createdAt: '2026-12-01T10:00:00.000Z', lastUsedAt: '2026-12-18T10:00:00.000Z' },
  { id: 'b'.repeat(24), name: 'Eski', prefix: 'Zz99Yy88Xx', scopes: ['sales:read'], ratePerMin: 60, createdBy: 'egasi', createdAt: '2026-11-01T10:00:00.000Z', revokedAt: '2026-11-02T10:00:00.000Z' },
];
const hooks: WebhookView[] = [{
  id: 'c'.repeat(24), url: 'https://shop.example.uz/hook', events: ['sale.created', 'stock.changed'], active: false, secretHint: 'wXyZ',
  failureCount: 10, disabledAt: '2026-12-18T10:00:00.000Z', createdAt: '2026-12-01T10:00:00.000Z', lastStatus: 500,
  deliveries: [{ id: 'd'.repeat(24), event: 'sale.created', status: 'pending', attempts: 2, lastStatusCode: 500, lastError: 'HTTP 500', createdAt: '2026-12-18T10:00:00.000Z', nextAttemptAt: '2026-12-18T10:05:00.000Z' }],
}];

const esc = (v: string) => v.replace(/'/g, '&#x27;');

describe('ApiSettings', () => {
  it('kalitlar (xesh/kalit emas — faqat prefiks), holat, webhook va jurnal', () => {
    const html = renderToStaticMarkup(createElement(ApiSettings, { keys, hooks }));
    expect(html).toContain('sav_Ab12Cd34Ef_…');
    expect(html).toContain('Bekor qilingan');
    expect(html).toContain('Faol');
    expect(html).toContain('https://shop.example.uz/hook');
    expect(html).toContain(esc("Ko'p xato sababli avtomatik o'chirildi"));
    expect(html).toContain('…wXyZ');
    expect(html).toContain('Navbatda');
    expect(html).toContain('href="/developers"');
    // Har scope va hodisa uchun belgi
    for (const s of ['products:read', 'orders:write', 'order.created', 'product.updated']) expect(html).toContain(`value="${s}"`);
  });

  it("bo'sh holat", () => {
    const html = renderToStaticMarkup(createElement(ApiSettings, { keys: [], hooks: [] }));
    expect(html).toContain(esc("Hali kalit yo'q."));
    expect(html).toContain(esc("Hali webhook yo'q."));
  });
});

describe('/developers hujjati', () => {
  it('render: sarlavhalar id bilan, kod bloklari, jadval; HTML kiritilmaydi', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'developers', 'savora-api-v1.md'), 'utf8');
    const html = renderToStaticMarkup(createElement(MarkdownDoc, { blocks: parseMarkdown(src) }));
    expect(html).toContain('<h2 id="autentifikatsiya">Autentifikatsiya</h2>');
    expect(html).toContain('<pre><code>');
    expect(html).toContain('<table>');
    expect(html).toContain('X-Savora-Signature');
    const evil = renderToStaticMarkup(createElement(MarkdownDoc, { blocks: parseMarkdown('## A\n\n<script>alert(1)</script> `<b>`') }));
    expect(evil).not.toContain('<script>');
    expect(evil).toContain('&lt;script&gt;');
  });
});
