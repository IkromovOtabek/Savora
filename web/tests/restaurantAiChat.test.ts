import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Hisobotlar — soxta (DB'siz): asbob natijasini tekshirish uchun
vi.mock('@/lib/restaurant/reports', async (orig) => {
  const real = await orig<typeof import('@/lib/restaurant/reports')>();
  const stats = { count: 4, avgMs: 600_000, medianMs: 540_000, p90Ms: 900_000, maxMs: 1_000_000 };
  return {
    ...real,
    restaurantReport: vi.fn(async () => ({
      ok: true,
      data: {
        from: '', to: '', branchId: null, branches: [],
        kitchen: { prep: stats, delivery: stats, byStation: [{ stationId: 's', name: 'Issiq sex', kind: 'kitchen', prep: stats }], dishes: [{ productId: 'p', name: 'Osh', prep: stats }], deliveryByWaiter: [] },
        voids: { totals: { count: 1, amount: 45_000, lossCount: 1, lossAmount: 45_000 }, byStaff: [{ name: 'Vali Karimov', count: 1, amount: 45_000, lossCount: 1, lossAmount: 45_000 }], rows: [], truncated: false },
        sales: {
          totals: { orders: 10, revenue: 1_200_000, avgCheck: 120_000, guests: 20, avgGuests: 2, serviceCharge: 0, avgServiceMs: null },
          byWaiter: [{ key: 'u1', name: 'Vali Karimov', orders: 10, revenue: 1_200_000, avgCheck: 120_000, guests: 20, avgGuests: 2, serviceCharge: 0, avgServiceMs: null }],
          byChannel: [{ type: 'dine_in', orders: 10, revenue: 1_200_000, share: 100 }],
          topDishes: [{ productId: 'p', name: 'Osh', qty: 12, revenue: 540_000 }],
          hourly: [], truncated: false,
        },
      },
    })),
  };
});

import { Anonymizer, askRestaurantAi, runChatTool } from '@/lib/ai/chat';
import { getDictionary } from '@/lib/i18n/dict';

const d = getDictionary('uz');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ctx = (perms: string[]): any => ({ user: { id: 'u1', username: 'egasi', role: 'admin', tokenVersion: 0 }, orgId: 'o', orgSlug: 's', m: {}, perms: new Set(perms), features: { tables: true }, d });

describe('Anonymizer', () => {
  it('bir xil nom — bir xil yorliq; javobda qaytariladi; noma\'lum yorliq o\'zgarmaydi', () => {
    const a = new Anonymizer();
    expect(a.mask('Osh')).toBe('x1');
    expect(a.mask('Vali')).toBe('x2');
    expect(a.mask('Osh')).toBe('x1');
    expect(a.mask('')).toBe('');
    expect(a.unmask('x1 eng ko\'p sotildi, x2 yetakchi, x9 — yo\'q, box1 tegilmaydi')).toBe("Osh eng ko'p sotildi, Vali yetakchi, x9 — yo'q, box1 tegilmaydi");
  });
});

describe('runChatTool', () => {
  it("nomlar AI'ga yorliq bilan; davr qaytadi", async () => {
    const a = new Anonymizer();
    const r = await runChatTool(ctx(['reports.view']), 'restaurant_sales', { period: 'yesterday', from: null, to: null }, a);
    expect(r.isError).toBe(false);
    expect(r.content).not.toContain('Vali');
    expect(r.content).not.toContain('Osh');
    const json = JSON.parse(r.content);
    expect(json.period).toBe('yesterday');
    expect(json.topDishes[0]).toEqual({ dish: 'x1', qty: 12, revenue: 540_000 });
    expect(r.step).toMatchObject({ tool: 'restaurant_sales', period: 'yesterday', ok: true });
  });
  it("noma'lum asbob — xato natija", async () => {
    expect((await runChatTool(ctx([]), 'drop_db', {}, new Anonymizer())).isError).toBe(true);
  });
});

describe('askRestaurantAi (fetch mock)', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    process.env.ANTHROPIC_MODEL = 'claude-sonnet-5-5';
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_MODEL;
    vi.unstubAllGlobals();
  });
  const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

  it("tool_use → tool_result (bitta user xabari) → javob, yorliqlar nomga qaytadi", async () => {
    fetchMock
      .mockResolvedValueOnce(reply({ model: 'claude-sonnet-5-5', stop_reason: 'tool_use', content: [
        { type: 'thinking', thinking: '', signature: 'sig' },
        { type: 'tool_use', id: 't1', name: 'restaurant_sales', input: { period: 'yesterday', from: null, to: null } },
        { type: 'tool_use', id: 't2', name: 'kitchen_speed', input: { period: 'yesterday', from: null, to: null } },
      ] }))
      .mockResolvedValueOnce(reply({ model: 'claude-sonnet-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Kecha x1 eng ko\'p sotildi.' }] }));
    const out = await askRestaurantAi(ctx(['reports.view']), 'Kecha nima ko\'p sotildi?', '2026-12-07');
    expect(out).toMatchObject({ ok: true, answer: "Kecha Osh eng ko'p sotildi." });
    if (out.ok) expect(out.steps.map((s) => s.tool)).toEqual(['restaurant_sales', 'kitchen_speed']);

    const second = JSON.parse(fetchMock.mock.calls[1][1].body);
    // assistent javobi thinking bloki bilan o'zgarmasdan, ikkala natija bitta user xabarida
    expect(second.messages[1].content[0]).toEqual({ type: 'thinking', thinking: '', signature: 'sig' });
    expect(second.messages[2].content.map((b: { tool_use_id: string }) => b.tool_use_id)).toEqual(['t1', 't2']);
    expect(second.fallbacks).toBe('default');
    expect(fetchMock.mock.calls[0][1].headers['anthropic-beta']).toBe('server-side-fallback-2026-07-01');
    // majburiy tool_choice yuborilmaydi (Sonnet 5.5 da 400)
    expect(second.tool_choice).toBeUndefined();
  });

  it("tannarx huquqi yo'q — food_cost asbobi berilmaydi", async () => {
    fetchMock.mockResolvedValueOnce(reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }));
    await askRestaurantAi(ctx(['reports.view']), 'savol', '2026-12-07');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools.map((x: { name: string }) => x.name)).not.toContain('food_cost');
  });

  it('refusal va http xato', async () => {
    fetchMock.mockResolvedValueOnce(reply({ stop_reason: 'refusal', content: [] }));
    expect(await askRestaurantAi(ctx(['reports.view']), 'q', '2026-12-07')).toEqual({ ok: false, reason: 'refusal' });
    fetchMock.mockResolvedValueOnce({ ok: false, status: 529, json: async () => ({ error: { type: 'overloaded_error' } }) });
    expect(await askRestaurantAi(ctx(['reports.view']), 'q', '2026-12-07')).toEqual({ ok: false, reason: 'http_529:overloaded_error' });
  });

  it("kalit yo'q — chaqirilmaydi", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    expect(await askRestaurantAi(ctx(['reports.view']), 'q', '2026-12-07')).toEqual({ ok: false, reason: 'no_key' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
