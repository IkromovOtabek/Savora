import { describe, expect, it } from 'vitest';
import { movesOf, moveNet, salePieces } from '../lib/kassaBank';

const D = (s: string) => new Date(s);
const start = D('2026-12-01T00:00:00');
const end = D('2026-12-12T00:00:00');

describe('kassaBank — sotuv bo\'laklari', () => {
  it('naqd, karta va qaytarishni ajratadi; davrdan tashqarini tashlaydi', () => {
    const pieces = salePieces([
      { status: 'completed', paymentType: 'cash', payments: [
        { amount: 100, paidAt: D('2026-12-05T10:00:00'), method: 'cash' },
        { amount: 50, paidAt: D('2026-12-05T10:00:00'), method: 'uzcard' },
      ], returns: [{ refundAmount: 30, returnedAt: D('2026-12-06T10:00:00') }] },
      { status: 'completed', paymentType: 'cash', payments: [{ amount: 999, paidAt: D('2026-11-30T10:00:00') }] },
      // Eski tartibda bekor qilingan (cancelledAt yo'q) — hisobdan tashqari
      { status: 'cancelled', paymentType: 'cash', payments: [{ amount: 77, paidAt: D('2026-12-05T10:00:00') }] },
    ] as never, start, end);
    expect(pieces.map((p) => [p.account, p.amount, p.refund])).toEqual([
      ['cash', 100, false], ['card', 50, false], ['cash', 30, true],
    ]);
  });
});

describe('kassaBank — hisob harakati', () => {
  it('kirim/chiqim, perekit va bank tushumini to\'g\'ri hisobga taqsimlaydi', () => {
    const ids = { cash: 'C', card: 'P' };
    const moves = movesOf(
      [{ at: D('2026-12-05T10:00:00'), account: 'card', amount: 50, refund: false }],
      [
        { type: 'expense', amount: 20, createdAt: D('2026-12-03T10:00:00') },
        { type: 'income', amount: 500, accountId: 'B1', createdAt: D('2026-12-04T10:00:00') },
        { type: 'expense', amount: 200, accountId: 'B1', transferId: 'T', createdAt: D('2026-12-07T10:00:00') },
        { type: 'income', amount: 200, transferId: 'T', createdAt: D('2026-12-07T10:00:00') },
      ],
      [{ amount: 1000, receivedAt: D('2026-12-08T10:00:00') }],
      ids, start, end,
    );
    expect(moves.get('C')).toEqual({ in: 1000, out: 20, trIn: 200, trOut: 0 });
    expect(moves.get('B1')).toEqual({ in: 500, out: 0, trIn: 0, trOut: 200 });
    expect(moves.get('P')).toEqual({ in: 50, out: 0, trIn: 0, trOut: 0 });
    expect(moveNet(moves.get('C'))).toBe(1180);
  });
});
