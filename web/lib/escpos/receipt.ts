/**
 * Chek → termal printer (ESC/POS). Kirish — lib/receipt/view (brauzer cheki bilan bir xil obyekt), shuning uchun
 * qog'ozdagi raqamlar ekrandagidan farq qilmaydi. Ikki bosqich:
 *   1) receiptBlocks — ustunlarga joylangan qatorlar (58 mm — 32, 80 mm — 48 ustun), QR/shtrix/logo bloklari;
 *   2) encodeBlocks — bloklar → baytlar (CP866, kesish, pul qutisi, nusxalar).
 * blocksToText — o'sha qatorlarning matn ko'rinishi (sozlamalardagi «printer ko'rinishi» va testlar).
 */
import type { ReceiptView } from '@/lib/receipt/view';
import { fmtMoney } from '@/lib/format';
import { DEFAULT_CODEPAGE, encodeCp866, normalizePrintText, textWidth } from './codepage';
import { centerText, columnsFor, dotsFor, pairLines, rule, wrapText, type PaperWidth } from './layout';
import {
  LF, align, barcode128, bold, cancelKanji, codepage, cut, drawerKick, feed, init, qrCode, rasterImage, size,
  type MonoBitmap,
} from './commands';

export type PrintBlock =
  | { t: 'text'; lines: string[]; bold?: boolean; w?: 1 | 2; h?: 1 | 2 }
  | { t: 'qr'; data: string }
  | { t: 'barcode'; data: string }
  | { t: 'image'; img: MonoBitmap }
  | { t: 'feed'; n: number };

export interface EscPosOptions {
  width: PaperWidth;
  /** ESC t raqami (CP866) */
  codepage?: number;
  /** Oxirida qog'ozni kesish (kesgichsiz printer buyruqni e'tiborsiz qoldiradi) */
  cut?: boolean;
  /** Boshida pul qutisini ochish */
  drawer?: boolean;
  /** Nusxalar soni (1–5); pul qutisi faqat birinchisida */
  copies?: number;
}

const N = normalizePrintText;

function text(lines: string[], o: { bold?: boolean; w?: 1 | 2; h?: 1 | 2 } = {}): PrintBlock {
  return { t: 'text', lines, ...o };
}

/** Chekni bloklarga joylash (logo — tayyor bitmap, brauzerda yuklab olinadi; bo'lmasa — chiqmaydi) */
export function receiptBlocks(view: ReceiptView, opts: { width: PaperWidth; logo?: MonoBitmap | null }): PrintBlock[] {
  const cols = columnsFor(opts.width);
  const half = Math.floor(cols / 2);
  const h: 1 | 2 = view.fontSize === 'large' ? 2 : 1;
  const out: PrintBlock[] = [];
  const pairs = (rows: { label: string; value: string }[]) => rows.flatMap((r) => pairLines(N(r.label), N(r.value), cols));
  const sep = () => out.push(text([rule(cols)]));

  /* sarlavha */
  if (opts.logo && view.header.logoUrl) out.push({ t: 'image', img: opts.logo });
  out.push(text(wrapText(N(view.header.name), half).map((l) => centerText(l, half)), { bold: true, w: 2, h: 2 }));
  const headLines = view.header.lines.flatMap((l) => wrapText(N(l), cols).map((x) => centerText(x, cols)));
  if (headLines.length) out.push(text(headLines));
  out.push(text([centerText(N(view.header.title), cols)], { bold: true }));
  sep();

  /* ma'lumot */
  out.push(text(pairs(view.meta), { h }));
  sep();

  /* mahsulotlar */
  for (const it of view.items) {
    out.push(text(wrapText(N(it.name), cols), { bold: true, h }));
    const lines = pairLines(N(it.detail), N(fmtMoney(it.sum)), cols);
    for (const e of it.extra) lines.push(...wrapText(N(e), cols));
    out.push(text(lines, { h }));
  }
  sep();

  /* jami */
  out.push(text(pairs(view.summary), { h }));
  const tl = N(view.total.label);
  const tv = N(view.total.value);
  // Ikki karra kenglikka sig'sa — katta; aks holda faqat ikki karra balandlik (summa hech qachon bo'linmaydi)
  if (textWidth(tl) + 1 + textWidth(tv) <= half) out.push(text(pairLines(tl, tv, half), { bold: true, w: 2, h: 2 }));
  else out.push(text(pairLines(tl, tv, cols), { bold: true, h: 2 }));
  if (view.payments.length) {
    for (const r of view.payments) out.push(text(pairLines(N(r.label), N(r.value), cols), { h, bold: r.tone === 'rem' }));
  }
  sep();

  /* pastki qism */
  out.push(text(wrapText(N(view.footer.text), cols).map((l) => centerText(l, cols)), { bold: true }));
  if (view.footer.codeType === 'qr') out.push({ t: 'qr', data: view.footer.codeValue });
  else if (view.footer.codeType === 'barcode') out.push({ t: 'barcode', data: view.footer.codeValue });
  else out.push(text([centerText(N(view.footer.code), cols)]));
  out.push(text(wrapText(N(view.footer.notFiscal), cols).map((l) => centerText(l, cols))));
  return out;
}

/** Bloklar matni (monoshrift ko'rinish): QR/shtrix/logo — belgi qatori */
export function blocksToText(blocks: PrintBlock[], width: PaperWidth): string {
  const cols = columnsFor(width);
  const lines: string[] = [];
  for (const b of blocks) {
    if (b.t === 'text') lines.push(...b.lines.map((l) => (b.w === 2 ? [...l].join(' ').padEnd(cols) : l)));
    else if (b.t === 'qr') lines.push(centerText(`[QR ${N(b.data)}]`, cols));
    else if (b.t === 'barcode') lines.push(centerText(`[||| ${N(b.data)} |||]`, cols));
    else if (b.t === 'image') lines.push(centerText('[LOGO]', cols));
    else for (let i = 0; i < b.n; i++) lines.push('');
  }
  return lines.join('\n');
}

/** Bitta nusxa baytlari */
function encodeOnce(blocks: PrintBlock[], o: Required<Omit<EscPosOptions, 'copies'>>): number[] {
  const out: number[] = [...init(), ...cancelKanji(), ...codepage(o.codepage)];
  if (o.drawer) out.push(...drawerKick());
  const dots = dotsFor(o.width);
  for (const b of blocks) {
    if (b.t === 'text') {
      const big = (b.w ?? 1) > 1 || (b.h ?? 1) > 1;
      if (b.bold) out.push(...bold(true));
      if (big) out.push(...size(b.w ?? 1, b.h ?? 1));
      for (const l of b.lines) out.push(...encodeCp866(l.replace(/\s+$/, '')), LF);
      if (big) out.push(...size(1, 1));
      if (b.bold) out.push(...bold(false));
    } else if (b.t === 'qr') {
      out.push(...align('center'), ...qrCode(b.data, o.width === 58 ? 5 : 6), LF, ...align('left'));
    } else if (b.t === 'barcode') {
      const bc = barcode128(b.data, dots);
      // Sig'maydigan kod — matn bo'lib chiqadi
      if (bc) out.push(...align('center'), ...bc, LF, ...align('left'));
      else out.push(...encodeCp866(centerText(N(b.data), columnsFor(o.width)).replace(/\s+$/, '')), LF);
    } else if (b.t === 'image') {
      out.push(...align('center'), ...rasterImage(b.img), ...align('left'));
    } else {
      out.push(...feed(b.n));
    }
  }
  if (o.cut) out.push(...feed(1), ...cut());
  else out.push(...feed(4));
  return out;
}

/** Bloklar → printer baytlari (nusxalar ketma-ket, har biri kesiladi) */
export function encodeBlocks(blocks: PrintBlock[], opts: EscPosOptions): Uint8Array {
  const copies = Math.max(1, Math.min(5, Math.round(opts.copies ?? 1)));
  const base = { width: opts.width, codepage: opts.codepage ?? DEFAULT_CODEPAGE, cut: opts.cut !== false, drawer: false };
  const out: number[] = [];
  for (let i = 0; i < copies; i++) out.push(...encodeOnce(blocks, { ...base, drawer: !!opts.drawer && i === 0 }));
  return Uint8Array.from(out);
}

/** Chek → ESC/POS baytlari */
export function receiptEscPos(view: ReceiptView, opts: EscPosOptions & { logo?: MonoBitmap | null }): Uint8Array {
  return encodeBlocks(receiptBlocks(view, { width: opts.width, logo: opts.logo }), opts);
}

/** Sinov cheki: kod sahifa (lotin, tutuq belgisi, kirill), ustunlar o'lchovi, QR va shtrix */
export function testPageBlocks(width: PaperWidth, t: { title: string; latin: string; cyrillic: string; columns: string; ok: string }): PrintBlock[] {
  const cols = columnsFor(width);
  const ruler = Array.from({ length: cols }, (_, i) => String((i + 1) % 10)).join('');
  return [
    text([centerText(N(t.title), Math.floor(cols / 2))], { bold: true, w: 2, h: 2 }),
    text([rule(cols)]),
    text(wrapText(N(t.latin), cols)),
    text(wrapText(N(t.cyrillic), cols)),
    text([N(t.columns), ruler]),
    { t: 'qr', data: 'SAVORA-TEST' },
    { t: 'barcode', data: 'S-0001' },
    text(wrapText(N(t.ok), cols).map((l) => centerText(l, cols)), { bold: true }),
  ];
}
