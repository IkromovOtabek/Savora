/**
 * Kirim (import) bo'yicha sotilish — sof funksiyalar (tests/reportsPure.test.ts).
 *
 * Oddiy (FIFO'siz) qoida: kirim aktining har qatori uchun — shu mahsulotdan akt o'tkazilgan (postedAt) paytdan
 * hozirgacha bekor qilinmagan sotuvlar soni (qisman qaytarilgani ayirilgan), lekin kiritilgan miqdordan oshmaydi.
 * Cheklov: bir mahsulot bir nechta aktda kirim bo'lsa, keyingi aktdan keyingi sotuvlar oldingisiga ham hisoblanadi
 * (har biri o'z miqdori bilan cheklangan); kirimgacha bo'lgan qoldiqdan sotilgani ham kirimdan sotilgan deb olinadi.
 * Akt bo'yicha foiz — qiymat bo'yicha: Σ min(sotilgan, kirim) × kirim narxi / akt summasi (birliklar aralash bo'lsa
 * ham to'g'ri); narxsiz aktda — miqdor bo'yicha.
 */
import { roundQty } from '../qty';

export interface ReceiptLineIn {
  received: number;
  /** Qator summasi (kirim narxi × miqdor) */
  amount: number;
  soldSince: number;
}

export interface LineThrough {
  sold: number;
  left: number;
  /** % (0–100) */
  pct: number;
  soldValue: number;
}

const pct = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 1000) / 10 : 0);

export function lineSellThrough(l: ReceiptLineIn): LineThrough {
  const received = Math.max(0, l.received);
  const sold = roundQty(Math.min(Math.max(0, l.soldSince), received));
  const soldValue = received > 0 ? Math.round((Math.max(0, l.amount) * sold) / received) : 0;
  return { sold, left: roundQty(received - sold), pct: pct(sold, received), soldValue };
}

export function receiptSellThrough(lines: readonly ReceiptLineIn[]): { lines: LineThrough[]; pct: number; value: number; soldValue: number } {
  const out = lines.map(lineSellThrough);
  const value = lines.reduce((s, l) => s + Math.max(0, l.amount), 0);
  const soldValue = out.reduce((s, l) => s + l.soldValue, 0);
  if (value > 0) return { lines: out, pct: pct(soldValue, value), value, soldValue };
  const recv = lines.reduce((s, l) => s + Math.max(0, l.received), 0);
  return { lines: out, pct: pct(out.reduce((s, l) => s + l.sold, 0), recv), value, soldValue };
}
