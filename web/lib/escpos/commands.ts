/**
 * ESC/POS buyruqlari (Epson standarti; Xprinter, Rongta, HPRT, Sunmi va boshqa mos printerlar).
 * Sof funksiyalar — baytlar massivi qaytaradi, DOM/Node'siz (brauzer ham, test ham).
 */
import { encodeCp866, normalizePrintText } from './codepage';

export const ESC = 0x1b;
export const GS = 0x1d;
export const FS = 0x1c;
export const LF = 0x0a;

export type Align = 'left' | 'center' | 'right';

/** ESC @ — printerni boshlang'ich holatga */
export const init = (): number[] => [ESC, 0x40];

/**
 * FS . — xitoycha (ikki baytli) rejimni o'chirish. Xitoyda chiqarilgan printerlar sukut bo'yicha shu rejimda:
 * busiz 0x80+ baytlar ieroglifga aylanadi (kirill o'rniga «krakozyabra»).
 */
export const cancelKanji = (): number[] => [FS, 0x2e];

/** ESC t n — belgilar jadvali (CP866 = 17) */
export const codepage = (n: number): number[] => [ESC, 0x74, n & 0xff];

/** ESC a n — tekislash */
export const align = (a: Align): number[] => [ESC, 0x61, a === 'center' ? 1 : a === 'right' ? 2 : 0];

/** ESC E n — qalin */
export const bold = (on: boolean): number[] => [ESC, 0x45, on ? 1 : 0];

/**
 * GS ! n — belgi o'lchami: w — kenglik, h — balandlik karrasi (1–2). Ikki karra kenglikda qatorga yarim
 * ustun sig'adi (layout shuni hisobga oladi).
 */
export const size = (w: 1 | 2, h: 1 | 2): number[] => [GS, 0x21, ((w - 1) << 4) | (h - 1)];

/** ESC d n — n qator qog'oz surish */
export const feed = (n: number): number[] => [ESC, 0x64, Math.max(0, Math.min(255, Math.round(n)))];

/** GS V 66 0 — kesgich joyigacha surib, qisman kesish (oxirgi qator pichoq ostida qolmaydi) */
export const cut = (): number[] => [GS, 0x56, 0x42, 0x00];

/**
 * ESC p m t1 t2 — pul qutisini ochish impulsi: 2-pin (m=0), 50 ms yoqiq (25×2), 500 ms o'chiq (250×2).
 * Quti printerning RJ11 (DK) uyasiga ulangan bo'lishi kerak.
 */
export const drawerKick = (): number[] => [ESC, 0x70, 0x00, 0x19, 0xfa];

/** Matn qatori (normallashtirib CP866 ga) + LF */
export function textLine(s: string): number[] {
  return [...encodeCp866(normalizePrintText(s)), LF];
}

/**
 * QR kod (GS ( k, Model 2): o'lcham (modul nuqtasi 1–16), xatoni tuzatish M, ma'lumotni saqlash va chop etish.
 * Ma'lumot ASCII (chek raqami / havola) — kodlanmaydigan belgi «?» bo'ladi.
 */
export function qrCode(data: string, moduleSize = 6): number[] {
  const bytes = encodeCp866(normalizePrintText(data)).slice(0, 700);
  const len = bytes.length + 3;
  const m = Math.max(1, Math.min(16, Math.round(moduleSize)));
  return [
    GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00, // model 2
    GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, m, // modul o'lchami
    GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31, // xato tuzatish: M
    GS, 0x28, 0x6b, len & 0xff, (len >> 8) & 0xff, 0x31, 0x50, 0x30, ...bytes, // saqlash
    GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30, // chop etish
  ];
}

/** Code 128 (B to'plami) modullar soni: start 11 + 11/belgi + nazorat 11 + stop 13 */
export function code128bModules(len: number): number {
  return 11 * len + 35;
}

/**
 * Code 128 shtrix-kod (GS k 73, B to'plami) + ostida raqam (HRI). Chiziq kengligi qog'ozga sig'adigan eng
 * keng (1–3 nuqta) tanlanadi; 1 nuqtadan ham sig'masa — null (chaqiruvchi QR yoki matnga o'tadi).
 */
export function barcode128(data: string, dots: number, height = 64): number[] | null {
  const text = normalizePrintText(data).replace(/[^\x20-\x7e]/g, '');
  if (!text || text.length > 60) return null;
  const modules = code128bModules(text.length);
  const w = Math.min(3, Math.floor(dots / modules));
  if (w < 1) return null;
  const payload = [0x7b, 0x42, ...encodeCp866(text)]; // «{B» + ma'lumot
  return [
    GS, 0x68, Math.max(1, Math.min(255, height)), // balandlik
    GS, 0x77, w, // chiziq kengligi
    GS, 0x48, 0x02, // HRI — ostida
    GS, 0x66, 0x00, // HRI shrifti A
    GS, 0x6b, 0x49, payload.length, ...payload,
  ];
}

/** Bir bitli rasm (qator bo'yicha, 1 = qora): kenglik nuqtada, baytlar = ceil(width/8) × height */
export interface MonoBitmap {
  width: number;
  height: number;
  /** Qatorlar ketma-ket, har qator ceil(width/8) bayt, katta bit — chapdagi nuqta */
  data: Uint8Array;
}

/** Bir GS v 0 bo'lagidagi eng ko'p qator (kichik buferli printerlar uchun bo'laklarga bo'linadi) */
export const RASTER_BAND = 128;

/** GS v 0 m xL xH yL yH d… — rastr rasm (bo'laklarga bo'lingan) */
export function rasterImage(img: MonoBitmap): number[] {
  const bpr = Math.ceil(img.width / 8);
  const out: number[] = [];
  for (let y0 = 0; y0 < img.height; y0 += RASTER_BAND) {
    const rows = Math.min(RASTER_BAND, img.height - y0);
    out.push(GS, 0x76, 0x30, 0x00, bpr & 0xff, (bpr >> 8) & 0xff, rows & 0xff, (rows >> 8) & 0xff);
    const start = y0 * bpr;
    for (let i = 0; i < rows * bpr; i++) out.push(img.data[start + i] ?? 0);
  }
  return out;
}
