/**
 * Monoshrift ustunli joylashuv (termal rulon): 58 mm — 32 ustun, 80 mm — 48 ustun (Font A, 12×24 nuqta).
 * Hamma funksiya normallashtirilgan matn oladi (codepage.normalizePrintText) — belgi = ustun.
 */
import { textWidth } from './codepage';

export type PaperWidth = 58 | 80;

/** Qog'oz kengligi → Font A ustunlari */
export function columnsFor(width: PaperWidth): number {
  return width === 58 ? 32 : 48;
}

/** Bosma nuqtalari kengligi (203 dpi): 58 mm — 384, 80 mm — 576 */
export function dotsFor(width: PaperWidth): number {
  return width === 58 ? 384 : 576;
}

/**
 * So'z bo'yicha qatorlarga bo'lish. Qatordan uzun so'z (IMEI, uzun nom) — qattiq bo'linadi.
 * Bo'sh matn — bitta bo'sh qator emas, bo'sh ro'yxat.
 */
export function wrapText(text: string, width: number): string[] {
  const w = Math.max(1, Math.floor(width));
  const words = text.split(' ').filter((x) => x.length > 0);
  const lines: string[] = [];
  let cur = '';
  for (let word of words) {
    if (textWidth(word) > w) {
      if (cur) { lines.push(cur); cur = ''; }
      const chars = [...word];
      while (chars.length > w) lines.push(chars.splice(0, w).join(''));
      word = chars.join('');
    }
    if (!word) continue;
    if (!cur) cur = word;
    else if (textWidth(cur) + 1 + textWidth(word) <= w) cur = `${cur} ${word}`;
    else { lines.push(cur); cur = word; }
  }
  if (cur) lines.push(cur);
  return lines;
}

export function padRight(s: string, w: number): string {
  const n = w - textWidth(s);
  return n > 0 ? s + ' '.repeat(n) : s;
}

export function padLeft(s: string, w: number): string {
  const n = w - textWidth(s);
  return n > 0 ? ' '.repeat(n) + s : s;
}

export function centerText(s: string, w: number): string {
  const n = w - textWidth(s);
  if (n <= 0) return s;
  const left = Math.floor(n / 2);
  return ' '.repeat(left) + s + ' '.repeat(n - left);
}

/**
 * Ikki ustunli qator: chapda yorliq, o'ngda qiymat (summa). Sig'masa — yorliq bo'linadi, qiymat oxirgi
 * qatorning o'ng chetida; u yerga ham sig'masa — qiymat alohida qatorda o'ngga tekislanadi.
 * Qatorga sig'adigan qiymat hech qachon bo'linmaydi (summa yarmi keyingi qatorga o'tib ketmasin); qatordan
 * uzun qiymat (chek raqamlari oralig'i) — so'z bo'yicha, o'ngga tekislanib.
 */
export function pairLines(left: string, right: string, width: number): string[] {
  const rw = textWidth(right);
  if (!right) return wrapText(left, width).map((l) => padRight(l, width));
  if (rw >= width) {
    return [...wrapText(left, width).map((l) => padRight(l, width)), ...wrapText(right, width).map((l) => padLeft(l, width))];
  }
  if (!left) return [padLeft(right, width)];
  if (textWidth(left) + 1 + rw <= width) return [padRight(left, width - rw) + right];
  const lines = wrapText(left, width);
  const last = lines[lines.length - 1];
  if (textWidth(last) + 1 + rw <= width) {
    lines[lines.length - 1] = padRight(last, width - rw) + right;
    return lines.map((l) => padRight(l, width));
  }
  return [...lines.map((l) => padRight(l, width)), padLeft(right, width)];
}

/** Ajratuvchi chiziq */
export function rule(width: number, ch = '-'): string {
  return ch.repeat(width);
}
