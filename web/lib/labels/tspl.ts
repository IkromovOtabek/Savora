/**
 * Yorliq → TSPL (TSC, Xprinter XP-360B/365B/420B, Gprinter, HPRT yorliq printerlari) — brauzer oynasisiz,
 * chek printeri bilan bir xil transport (USB / COM / tarmoq ko'prigi). Maydonlar va tartib — render.ts (HTML)
 * bilan bir xil: do'kon, nom (2 qator), atributlar, Code 128, kod matni, narx, kafolat/sana.
 *
 * O'lchamlar 203 dpi (8 nuqta/mm). Printerning ichki shriftlari faqat lotin (ASCII): o'zbek tutuq belgisi —
 * apostrof, kirill — lotinga transliteratsiya (yorliqda «?» chiqmasin).
 */
import type { LabelItem, LabelSettings } from './settings';
import type { LabelRenderCtx } from './render';
import { code128Bars } from './code128';
import { fmtMoney } from '../format';
import { normalizePrintText } from '../escpos/codepage';
import { wrapText } from '../escpos/layout';

const DOTS_PER_MM = 8;

const CYR: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n',
  о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'x', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: "'", ы: 'i', ь: '',
  э: 'e', ю: 'yu', я: 'ya', ў: "o'", қ: 'q', ғ: "g'", ҳ: 'h', є: 'ye', ї: 'yi',
};

/** Matn → ASCII (TSPL ichki shrifti): normallashtirish + kirill transliteratsiyasi */
export function tsplText(s: string): string {
  let out = '';
  for (const ch of String(s ?? '').normalize('NFC')) {
    const low = ch.toLowerCase();
    const t = CYR[low];
    if (t !== undefined) out += ch === low ? t : t.charAt(0).toUpperCase() + t.slice(1);
    else out += ch;
  }
  return normalizePrintText(out).replace(/[^\x20-\x7e]/g, '?').replace(/"/g, "'");
}

/** TSPL shriftlari: [nom, belgi kengligi, balandligi] (nuqta) */
const FONTS = { s: ['1', 8, 12], m: ['2', 12, 20], l: ['3', 16, 24], xl: ['4', 24, 32] } as const;
type FontKey = keyof typeof FONTS;

function fmtDay(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return y && m && d ? `${d}.${m}.${y}` : '';
}

/** Bitta yorliq buyruqlari (CLS … PRINT) */
function labelCommands(item: LabelItem, s: LabelSettings, ctx: LabelRenderCtx): string[] {
  const W = s.width * DOTS_PER_MM;
  const H = s.height * DOTS_PER_MM;
  const pad = (s.width >= 40 ? 1.5 : 1) * DOTS_PER_MM;
  const inner = W - 2 * pad;
  const on = new Set(s.fields);
  const big: FontKey = s.textSize === 's' ? 's' : s.textSize === 'l' ? 'l' : 'm';
  const cmds: string[] = ['CLS'];
  let y = Math.round(DOTS_PER_MM * (s.height >= 30 ? 1.2 : 0.8));

  const text = (str: string, f: FontKey, center = true) => {
    const [font, cw, ch] = FONTS[f];
    const cols = Math.max(1, Math.floor(inner / cw));
    const line = wrapText(tsplText(str), cols)[0] ?? '';
    const w = line.length * cw;
    const x = center ? Math.max(pad, Math.round((W - w) / 2)) : pad;
    cmds.push(`TEXT ${x},${y},"${font}",0,1,1,"${line}"`);
    y += ch + 4;
  };

  if (on.has('shop') && ctx.shopName) text(ctx.shopName.toUpperCase(), 's');
  if (on.has('name')) {
    const [font, cw, ch] = FONTS[big];
    const cols = Math.max(1, Math.floor(inner / cw));
    for (const line of wrapText(tsplText(item.name), cols).slice(0, 2)) {
      cmds.push(`TEXT ${Math.max(pad, Math.round((W - line.length * cw) / 2))},${y},"${font}",0,1,1,"${line}"`);
      y += ch + 4;
    }
  }
  if (on.has('attrs') && item.attrs) text(item.attrs, 's');

  // Pastki qator (narx / kafolat / sana) balandligi oldindan ajratiladi
  const meta: string[] = [];
  if (on.has('warranty') && item.warrantyMonths) meta.push(ctx.texts.warranty.replace('{n}', String(item.warrantyMonths)));
  if (on.has('date') && item.date) meta.push(fmtDay(item.date));
  if (on.has('productId') && item.productId && item.codeKind !== 'productId') meta.push(item.productId);
  const price = on.has('price') && item.price > 0 ? `${fmtMoney(item.price)} ${ctx.texts.sum}` : '';
  const footH = price ? FONTS.l[2] + 6 : meta.length ? FONTS.s[2] + 6 : 0;
  const codeH = FONTS.s[2] + 4;

  const enc = item.code ? code128Bars(tsplText(item.code)) : null;
  const showCode = on.has('code') || !enc;
  const barH = Math.max(24, Math.min(Math.round(H * 0.45), H - y - footH - (showCode ? codeH : 0) - 8));
  if (enc) {
    const narrow = Math.max(1, Math.min(3, Math.floor(inner / enc.modules)));
    const x = Math.max(0, Math.round((W - enc.modules * narrow) / 2));
    cmds.push(`BARCODE ${x},${y},"128",${barH},0,0,${narrow},${narrow},"${tsplText(item.code)}"`);
    y += barH + 4;
  }
  if (showCode) text(`${item.codeKind === 'imei' ? 'IMEI ' : ''}${item.code}`, 's');

  if (price || meta.length) {
    const yb = H - footH;
    if (price) {
      const [font, cw] = FONTS.l;
      const p = tsplText(price);
      const x = meta.length ? pad : Math.max(pad, Math.round((W - p.length * cw) / 2));
      cmds.push(`TEXT ${x},${yb},"${font}",0,1,1,"${p}"`);
    }
    if (meta.length) {
      const [font, cw] = FONTS.s;
      const m = tsplText(meta.join(' '));
      const x = price ? Math.max(pad, W - pad - m.length * cw) : Math.max(pad, Math.round((W - m.length * cw) / 2));
      cmds.push(`TEXT ${x},${price ? yb + 8 : yb},"${font}",0,1,1,"${m}"`);
    }
  }
  cmds.push('PRINT 1,1');
  return cmds;
}

/** Yorliqlar (nusxalar allaqachon yoyilgan — render.expandCopies) → TSPL baytlari (ASCII, CRLF) */
export function labelTspl(items: LabelItem[], s: LabelSettings, ctx: LabelRenderCtx): Uint8Array {
  const head = [`SIZE ${s.width} mm,${s.height} mm`, 'GAP 2 mm,0 mm', 'DIRECTION 1,0', 'REFERENCE 0,0', 'DENSITY 8', 'SPEED 4', 'SET TEAR ON'];
  const body = items.flatMap((it) => labelCommands(it, s, ctx));
  const txt = [...head, ...body].join('\r\n') + '\r\n';
  return Uint8Array.from(txt, (c) => c.charCodeAt(0) & 0x7f);
}
