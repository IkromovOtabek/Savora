/**
 * Logo rasmini termal printer bitmapiga (faqat brauzer: Image + canvas). Yuklab bo'lmasa (CORS, 404, buzilgan
 * fayl) — null: chek logosiz chiqadi, chop etish to'xtamaydi.
 */
import type { MonoBitmap } from './commands';
import { ditherToMono, fitSize, logoBox } from './image';
import { dotsFor, type PaperWidth } from './layout';

const cache = new Map<string, Promise<MonoBitmap | null>>();

export function loadLogoBitmap(url: string, width: PaperWidth): Promise<MonoBitmap | null> {
  const key = `${width}:${url}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const p = new Promise<MonoBitmap | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => resolve(null), 6000);
    img.onerror = () => { window.clearTimeout(timer); resolve(null); };
    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const box = logoBox(dotsFor(width));
        const { w, h } = fitSize(img.naturalWidth, img.naturalHeight, box.maxW, box.maxH);
        if (!w || !h) return resolve(null);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(ditherToMono(ctx.getImageData(0, 0, w, h).data, w, h));
      } catch {
        // Boshqa domendagi rasm (CORS) — canvas «bulg'angan», piksel o'qib bo'lmaydi
        resolve(null);
      }
    };
    img.src = url;
  });
  cache.set(key, p);
  void p.then((v) => { if (!v) cache.delete(key); });
  return p;
}
