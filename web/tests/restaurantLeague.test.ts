import { describe, expect, it } from 'vitest';
import { buildLeague } from '@/lib/restaurant/league';
import type { WaiterKpi } from '@/lib/restaurant/reports';

const w = (key: string, revenue: number, orders = 5): WaiterKpi => ({
  key, name: key.toUpperCase(), orders, revenue, avgCheck: orders ? Math.round(revenue / orders) : 0,
  guests: 0, avgGuests: null, serviceCharge: 0, avgServiceMs: null,
});

describe('buildLeague', () => {
  it("tushum bo'yicha tartib, ofitsantsiz (kassa/QR) reytingga kirmaydi, o'z o'rni", () => {
    const l = buildLeague([w('ali', 900_000), w('', 400_000), w('vali', 1_200_000), w('soli', 300_000, 0)], 2_500_000, 5_000_000, 'ali');
    expect(l.rows.map((r) => r.key)).toEqual(['vali', 'ali']);
    expect(l.myRank).toBe(2);
    expect(l.rows[1].me).toBe(true);
    expect(l.pct).toBe(50);
    expect(l.left).toBe(2_500_000);
  });

  it("maqsad yo'q — faqat reyting; maqsad oshib ketsa — qolgan 0", () => {
    expect(buildLeague([w('a', 1)], 1, 0, 'a')).toMatchObject({ goal: 0, pct: null, left: null });
    expect(buildLeague([w('a', 6_000_000)], 6_000_000, 5_000_000, 'a')).toMatchObject({ pct: 120, left: 0 });
  });

  it("10 talikdan tashqaridagi o'zi — oxirida, haqiqiy o'rni bilan", () => {
    const list = Array.from({ length: 12 }, (_, i) => w(`w${i}`, 1_000_000 - i * 10_000));
    const l = buildLeague(list, 0, 0, 'w11');
    expect(l.rows).toHaveLength(11);
    expect(l.rows.at(-1)).toMatchObject({ key: 'w11', me: true });
    expect(l.myRank).toBe(12);
  });

  it("reytingda yo'q foydalanuvchi (egasi) — myRank null", () => {
    expect(buildLeague([w('a', 5)], 5, 0, 'owner').myRank).toBeNull();
  });
});
