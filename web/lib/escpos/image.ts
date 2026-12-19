/**
 * Logo → termal printer rasmi: RGBA piksellar → kulrang (shaffof joy — oq) → Floyd–Steinberg ditheri →
 * bir bitli bitmap (GS v 0 uchun). Sof funksiya: brauzerda canvas'dan olingan ImageData beriladi.
 */
import type { MonoBitmap } from './commands';

/** Logoning chekdagi eng katta o'lchami (nuqta, 203 dpi): kenglik qog'ozdan kichik, balandlik cheklangan */
export function logoBox(dots: number): { maxW: number; maxH: number } {
  return { maxW: Math.floor(dots * 0.5 / 8) * 8, maxH: 160 };
}

/** Nisbatni saqlab qutiga sig'dirish (kattalashtirmaydi), kenglik 8 ga karrali emas bo'lsa ham bo'ladi */
export function fitSize(w: number, h: number, maxW: number, maxH: number): { w: number; h: number } {
  if (w <= 0 || h <= 0) return { w: 0, h: 0 };
  const k = Math.min(1, maxW / w, maxH / h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/**
 * RGBA (width×height×4) → MonoBitmap. Qator baytlari ceil(width/8); ortiqcha bitlar — oq (0).
 * `threshold` — oq/qora chegarasi (0–255).
 */
export function ditherToMono(rgba: ArrayLike<number>, width: number, height: number, threshold = 128): MonoBitmap {
  const n = width * height;
  const gray = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const a = rgba[i * 4 + 3] / 255;
    // Shaffof piksel oq fon ustida
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[i] = l * a + 255 * (1 - a);
  }
  const bpr = Math.ceil(width / 8);
  const data = new Uint8Array(bpr * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const old = gray[i];
      const black = old < threshold;
      if (black) data[y * bpr + (x >> 3)] |= 0x80 >> (x & 7);
      const err = old - (black ? 0 : 255);
      if (x + 1 < width) gray[i + 1] += (err * 7) / 16;
      if (y + 1 < height) {
        if (x > 0) gray[i + width - 1] += (err * 3) / 16;
        gray[i + width] += (err * 5) / 16;
        if (x + 1 < width) gray[i + width + 1] += err / 16;
      }
    }
  }
  return { width, height, data };
}
