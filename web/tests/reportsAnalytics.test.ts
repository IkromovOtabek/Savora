/**
 * Tahliliy hisobotlar — sof hisob qoidalari (lib/reports/*): ABC/XYZ, mijozlar, kirimdan sotilish, targetlar.
 */
import { describe, it, expect } from 'vitest';
import { classifyAbc, classifyXyz, weekIndex, weeklySeries, xyzWindow, WEEK_MS } from '@/lib/reports/abc';
import { summarizeCustomers } from '@/lib/reports/customers';
import { lineSellThrough, receiptSellThrough } from '@/lib/reports/sellThrough';
import {
  currentMonthKey, daysInMonth, elapsedDays, isMonthKey, shiftMonth, targetFact, targetProgress, visibleTargets,
} from '@/lib/reports/targets';
import { effectivePermissions, PERMISSIONS, PERMISSIONS_VERSION, ROLE_DEFAULT_PERMISSIONS } from '@/lib/permissions';

const items = (vals: [string, number][]) => vals.map(([k, v]) => ({ key: k, value: v, label: k }));

describe('ABC', () => {
  it('bo\'sh ro\'yxat', () => {
    const r = classifyAbc([]);
    expect(r.rows).toEqual([]);
    expect(r.total).toBe(0);
    expect(r.counts).toEqual({ A: 0, B: 0, C: 0 });
  });

  it('yagona tovar — A, 100%', () => {
    const r = classifyAbc(items([['x', 500]]));
    expect(r.rows).toEqual([{ key: 'x', value: 500, share: 100, cumShare: 100, cls: 'A' }]);
  });

  it('standart 80/15/5 — chegarani kesgan tovar A da qoladi', () => {
    // 50 + 30 = 80 (A: oldingi jamlangan 0 va 50 < 80), keyingi oldingi 80 → B; 80+10=90, 90+5=95 → keyingi C
    const r = classifyAbc(items([['a', 50], ['b', 30], ['c', 10], ['d', 5], ['e', 3], ['f', 2]]));
    expect(r.rows.map((x) => [x.key, x.cls, x.cumShare])).toEqual([
      ['a', 'A', 50], ['b', 'A', 80], ['c', 'B', 90], ['d', 'B', 95], ['e', 'C', 98], ['f', 'C', 100],
    ]);
    expect(r.counts).toEqual({ A: 2, B: 2, C: 2 });
  });

  it('kirish tartibidan qat\'i nazar kamayish tartibida', () => {
    const r = classifyAbc(items([['small', 1], ['big', 99]]));
    expect(r.rows.map((x) => x.key)).toEqual(['big', 'small']);
    // oldingi jamlangan 99% ≥ 95% → C
    expect(r.rows[1].cls).toBe('C');
  });

  it('teng qiymatlar chegarada bitta sinfga tushadi', () => {
    // 70, keyin ikkita 10: birinchisi oldingi 70% < 80 → A; ikkinchisi oldingi 80% bo'lsa ham — guruh A
    const r = classifyAbc(items([['a', 70], ['y', 10], ['x', 10], ['z', 10]]));
    expect(r.rows.map((x) => [x.key, x.cls])).toEqual([['a', 'A'], ['x', 'A'], ['y', 'A'], ['z', 'A']]);
    // nom bo'yicha barqaror tartib
    expect(r.rows.map((x) => x.key)).toEqual(['a', 'x', 'y', 'z']);
  });

  it('nol va manfiy (zararli) — C, jamlanganga qo\'shilmaydi', () => {
    const r = classifyAbc(items([['p', 100], ['zero', 0], ['loss', -40]]));
    expect(r.rows.map((x) => [x.key, x.cls, x.share, x.cumShare])).toEqual([
      ['p', 'A', 100, 100], ['zero', 'C', 0, 100], ['loss', 'C', -40, 100],
    ]);
    expect(r.total).toBe(100);
  });

  it('hammasi zararli — hammasi C, ulush 0', () => {
    const r = classifyAbc(items([['a', -1], ['b', -2]]));
    expect(r.rows.every((x) => x.cls === 'C' && x.share === 0)).toBe(true);
  });

  it('kasrli miqdor float xatosiz (0.1 + 0.2 chegarada)', () => {
    // jami 1.0; oxirgisidan oldin jamlangan aniq 95% (chegara) — butun sonlarda taqqoslanadi → C
    const r = classifyAbc(items([['a', 0.7], ['b', 0.15], ['c', 0.1], ['d', 0.05]]));
    expect(r.rows.map((x) => x.cls)).toEqual(['A', 'A', 'B', 'C']);
  });
});

describe('XYZ', () => {
  it('4 haftadan kam — hisoblanmaydi', () => {
    expect(classifyXyz([5, 5, 5])).toBeNull();
  });
  it('o\'rtacha 0 — hisoblanmaydi', () => {
    expect(classifyXyz([0, 0, 0, 0])).toBeNull();
  });
  it('barqaror — X, CV 0', () => {
    expect(classifyXyz([10, 10, 10, 10])).toEqual({ cv: 0, cls: 'X' });
  });
  it('populyatsiya σ: [8,12,8,12] → CV 20% → Y', () => {
    expect(classifyXyz([8, 12, 8, 12])).toEqual({ cv: 20, cls: 'Y' });
  });
  it('sotuvsiz haftalar ham kiradi → Z', () => {
    // o'rtacha 5, σ = 5√3 ≈ 8.66 → 173.21%
    expect(classifyXyz([20, 0, 0, 0])).toEqual({ cv: 173.21, cls: 'Z' });
  });
  it('chegara: 10% aniq — Y (X < 10)', () => {
    expect(classifyXyz([9, 11, 9, 11])?.cls).toBe('Y');
  });
  it('oyna: davr oxiridan butun haftalar, eski bo\'lak tashlanadi', () => {
    const end = new Date('2026-12-20T00:00:00Z');
    const start = new Date(end.getTime() - 30 * 86_400_000);
    expect(xyzWindow(start, end, start)).toEqual({ weeks: 4, from: new Date(end.getTime() - 4 * WEEK_MS) });
    // «Hammasi» — birinchi sotuvdan
    expect(xyzWindow(new Date(0), end, new Date(end.getTime() - 15 * 86_400_000)).weeks).toBe(2);
    expect(xyzWindow(new Date(0), end, null).weeks).toBe(0);
    expect(weekIndex(new Date(end.getTime() - 1), end, 4)).toBe(0);
    expect(weekIndex(new Date(end.getTime() - WEEK_MS), end, 4)).toBe(1);
    expect(weekIndex(new Date(end.getTime() - 4 * WEEK_MS - 1), end, 4)).toBe(-1);
    expect(weeklySeries([{ week: 0, qty: 2 }, { week: 3, qty: 1 }, { week: 9, qty: 7 }], 4)).toEqual([2, 0, 0, 1]);
  });
});

describe('Mijozlar', () => {
  const start = new Date('2026-12-01T00:00:00Z');
  const d = (s: string) => new Date(s);
  it('yangi va qaytgan, o\'rtacha chek, tartib', () => {
    const s = summarizeCustomers(
      [
        { customerId: 'a', checks: 2, spent: 300, first: d('2026-12-02'), last: d('2026-12-05') },
        { customerId: 'b', checks: 1, spent: 1000, first: d('2026-12-03'), last: d('2026-12-03') },
        { customerId: 'c', checks: 3, spent: 100, first: d('2026-12-04'), last: d('2026-12-09') },
      ],
      new Map([['a', d('2026-12-02')], ['b', d('2026-10-01')], ['c', d('2026-12-04')]]),
      start,
    );
    expect(s.rows.map((r) => [r.customerId, r.isNew, r.avgCheck])).toEqual([['b', false, 1000], ['a', true, 150], ['c', true, 33]]);
    expect(s.all).toEqual({ customers: 3, checks: 6, spent: 1400, avgCheck: 233 });
    expect(s.fresh).toEqual({ customers: 2, checks: 5, spent: 400, avgCheck: 80 });
    expect(s.returning).toEqual({ customers: 1, checks: 1, spent: 1000, avgCheck: 1000 });
  });
  it('birinchi xarid aynan davr boshida — yangi; topilmasa — davrdagisi', () => {
    const s = summarizeCustomers([{ customerId: 'x', checks: 1, spent: 5, first: start, last: start }], new Map(), start);
    expect(s.rows[0].isNew).toBe(true);
  });
  it('sotuvsiz — nol', () => {
    const s = summarizeCustomers([], new Map(), start);
    expect(s.all).toEqual({ customers: 0, checks: 0, spent: 0, avgCheck: 0 });
  });
});

describe('Kirimdan sotilish', () => {
  it('kirimdan oshmaydi', () => {
    expect(lineSellThrough({ received: 10, amount: 1000, soldSince: 14 })).toEqual({ sold: 10, left: 0, pct: 100, soldValue: 1000 });
  });
  it('qisman, kasrli', () => {
    expect(lineSellThrough({ received: 2.5, amount: 250, soldSince: 1.25 })).toEqual({ sold: 1.25, left: 1.25, pct: 50, soldValue: 125 });
  });
  it('sotuv yo\'q / manfiy (ma\'lumot xatosi) — 0', () => {
    expect(lineSellThrough({ received: 5, amount: 500, soldSince: -3 }).sold).toBe(0);
  });
  it('akt foizi qiymat bo\'yicha (birliklar aralash)', () => {
    // 10 dona × 100 = 1000 (hammasi sotildi), 4 kg × 2000 = 8000 (1 kg sotildi = 2000) → 3000 / 9000 = 33.3%
    const r = receiptSellThrough([
      { received: 10, amount: 1000, soldSince: 12 },
      { received: 4, amount: 8000, soldSince: 1 },
    ]);
    expect(r.value).toBe(9000);
    expect(r.soldValue).toBe(3000);
    expect(r.pct).toBe(33.3);
  });
  it('narxsiz akt — miqdor bo\'yicha', () => {
    expect(receiptSellThrough([{ received: 4, amount: 0, soldSince: 1 }, { received: 6, amount: 0, soldSince: 6 }]).pct).toBe(70);
  });
});

describe('Targetlar', () => {
  it('oy kaliti va siljitish', () => {
    expect(isMonthKey('2026-12')).toBe(true);
    expect(isMonthKey('2026-13')).toBe(false);
    expect(isMonthKey('1999-01')).toBe(false);
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
    expect(shiftMonth('2026-03', -14)).toBe('2025-01');
    expect(daysInMonth('2028-02')).toBe(29);
    expect(daysInMonth('2026-02')).toBe(28);
  });
  it('Toshkent kuni: 19:30 UTC — ertangi kun', () => {
    const now = new Date('2026-11-30T19:30:00Z'); // Toshkentda 1-dekabr 00:30
    expect(currentMonthKey(now)).toBe('2026-12');
    expect(elapsedDays('2026-12', now)).toBe(1);
    expect(elapsedDays('2026-11', now)).toBe(30);
    expect(elapsedDays('2027-01', now)).toBe(0);
  });
  it('joriy oy: prognoz sur\'at bo\'yicha', () => {
    const now = new Date('2026-12-10T07:00:00Z'); // 10-kun
    const p = targetProgress(31_000_000, 5_000_000, '2026-12', now);
    expect(p.elapsed).toBe(10);
    expect(p.forecast).toBe(15_500_000);
    expect(p.pct).toBe(16.1);
    expect(p.forecastPct).toBe(50);
    expect(p.planToDate).toBe(10_000_000);
    expect(p.left).toBe(26_000_000);
  });
  it('o\'tgan oy — prognoz = fakt; ortig\'i bilan bajarilgan', () => {
    const p = targetProgress(1000, 1500, '2026-11', new Date('2026-12-10T07:00:00Z'));
    expect(p.forecast).toBe(1500);
    expect(p.pct).toBe(150);
    expect(p.left).toBe(0);
  });
  it('kelajak oy va nol reja', () => {
    const p = targetProgress(0, 0, '2027-02', new Date('2026-12-10T07:00:00Z'));
    expect(p).toMatchObject({ forecast: 0, pct: null, forecastPct: null, planToDate: 0 });
  });
  it('fakt doira bo\'yicha', () => {
    const g = [
      { branchId: 'b1', soldBy: 'ali', revenue: 100 },
      { branchId: 'b1', soldBy: 'vali', revenue: 50 },
      { branchId: 'b2', soldBy: 'ali', revenue: 7 },
    ];
    expect(targetFact(g, {})).toBe(157);
    expect(targetFact(g, { branchId: 'b1' })).toBe(150);
    expect(targetFact(g, { seller: 'ali' })).toBe(107);
    expect(targetFact(g, { branchId: 'b2', seller: 'vali' })).toBe(0);
  });
  it('kim qaysi targetni ko\'radi', () => {
    const list = [
      { id: 's', branchId: null, seller: null },
      { id: 'b1', branchId: 'b1', seller: null },
      { id: 'b1ali', branchId: 'b1', seller: 'ali' },
      { id: 'b1vali', branchId: 'b1', seller: 'vali' },
      { id: 'b2', branchId: 'b2', seller: null },
    ];
    const ids = (xs: { id: string }[]) => xs.map((x) => x.id);
    expect(ids(visibleTargets(list, { role: 'admin', username: 'egasi' }, 'page'))).toEqual(['s', 'b1', 'b2', 'b1ali', 'b1vali']);
    expect(ids(visibleTargets(list, { role: 'admin', username: 'egasi' }, 'widget'))).toEqual(['s', 'b1', 'b2']);
    expect(ids(visibleTargets(list, { role: 'user', branchId: 'b1', username: 'ali' }, 'widget'))).toEqual(['b1', 'b1ali']);
    expect(ids(visibleTargets(list, { role: 'user', branchId: 'b1', username: 'ali' }, 'page'))).toEqual(['b1', 'b1ali', 'b1vali']);
    expect(visibleTargets(list, { role: 'user', branchId: null, username: 'x' }, 'page')).toEqual([]);
  });
});

describe('targets.manage huquqi', () => {
  it('8-versiya, meros yo\'q — faqat egasi va aniq berilganda', () => {
    expect(PERMISSIONS_VERSION).toBeGreaterThanOrEqual(8);
    expect(PERMISSIONS['targets.manage'].since).toBe(8);
    expect(ROLE_DEFAULT_PERMISSIONS.user).not.toContain('targets.manage');
    expect(effectivePermissions({ role: 'admin' }).has('targets.manage')).toBe(true);
    expect(effectivePermissions({ role: 'user', permissions: ['reports.view'], permVersion: 7 }).has('targets.manage')).toBe(false);
    expect(effectivePermissions({ role: 'user', permissions: ['reports.view', 'targets.manage'], permVersion: 8 }).has('targets.manage')).toBe(true);
  });
});
