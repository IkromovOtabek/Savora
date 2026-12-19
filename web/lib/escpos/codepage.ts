/**
 * Termal printer uchun matn: Unicode → bitta baytli kod sahifa (CP866).
 *
 * Nega CP866: Xprinter, Rongta, HPRT va boshqa arzon ESC/POS printerlarda u doim bor (ESC t 17), pastki yarmi —
 * oddiy ASCII (o'zbek lotin yozuvi shu yerda), yuqori yarmi — rus kirill yozuvi. Butun chek BITTA kod sahifada —
 * sahifa almashtirish buyrug'i yo'q (ba'zi modellar uni noto'g'ri bajaradi).
 *
 * O'zbek lotin yozuvidagi tutuq belgisi (oʻ, gʻ — U+02BB ʻ, U+02BC ʼ, ‘ ’ ` ´) printer shriftida yo'q —
 * oddiy ASCII apostrofga (') almashtiriladi: "Oʻzbekiston" → "O'zbekiston". O'zbek kirill harflaridan
 * Ў ў CP866 da bor; Қ Ғ Ҳ yo'q — eng yaqin harfga (К Г Х). Boshqa lotin diakritikasi olib tashlanadi (é → e).
 * Kodlab bo'lmaydigan belgi — «?».
 *
 * Ustunlar hisobi: normalizePrintText dan keyin har belgi = bitta bayt = bitta ustun (layout shunga tayanadi).
 */

/** CP866 printer jadvali raqami (Epson ESC t n). Xprinter/Rongta/HPRT: 17 */
export const DEFAULT_CODEPAGE = 17;

const APOSTROPHES = /[\u02BB\u02BC\u2018\u2019\u201B\u0060\u00B4\u2032\u02B9\u02BE\u02BF]/g;
const QUOTES = /[\u00AB\u00BB\u201C\u201D\u201E\u201F\u2033]/g;
const DASHES = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g;
const SPACES = /[\u00A0\u202F\u2007\u2009\u200A\u2002\u2003\u2004\u2005\u2006\u2008\u205F\u3000\t]/g;
const INVISIBLE = /[\u200B\u200C\u200D\u2060\uFEFF\u00AD]/g;
const CONTROL = /[\u0000-\u001F\u007F]/g;

/** O'zbek kirill harflari CP866 da yo'q — eng yaqin rus harfi */
const CYR_FALLBACK: Record<string, string> = { 'Қ': 'К', 'қ': 'к', 'Ғ': 'Г', 'ғ': 'г', 'Ҳ': 'Х', 'ҳ': 'х' };

/** CP866 yuqori yarmi: belgi → bayt (faqat chekda kerak bo'ladiganlari) */
const CP866 = new Map<string, number>();
(() => {
  // А–Я → 0x80–0x9F, а–п → 0xA0–0xAF, р–я → 0xE0–0xEF
  for (let i = 0; i < 32; i++) CP866.set(String.fromCharCode(0x0410 + i), 0x80 + i);
  for (let i = 0; i < 16; i++) CP866.set(String.fromCharCode(0x0430 + i), 0xa0 + i);
  for (let i = 0; i < 16; i++) CP866.set(String.fromCharCode(0x0440 + i), 0xe0 + i);
  const extra: [string, number][] = [
    ['Ё', 0xf0], ['ё', 0xf1], ['Є', 0xf2], ['є', 0xf3], ['Ї', 0xf4], ['ї', 0xf5], ['Ў', 0xf6], ['ў', 0xf7],
    ['°', 0xf8], ['·', 0xfa], ['№', 0xfc],
  ];
  for (const [c, b] of extra) CP866.set(c, b);
})();

/**
 * Chop etishdan oldingi matn: tutuq/qo'shtirnoq/tire/bo'sh joy turlari ASCII ga, boshqaruv belgilari olib
 * tashlanadi, lotin diakritikasi yechiladi. Natijadagi har belgi CP866 da bitta bayt (yoki «?»).
 */
export function normalizePrintText(input: string): string {
  let s = String(input ?? '').normalize('NFC');
  s = s
    .replace(INVISIBLE, '')
    .replace(APOSTROPHES, "'")
    .replace(QUOTES, '"')
    .replace(DASHES, '-')
    .replace(SPACES, ' ')
    .replace(/\u00D7/g, 'x')
    .replace(/\u2026/g, '...')
    .replace(/\r?\n/g, ' ')
    .replace(CONTROL, '');
  let out = '';
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (code < 0x80) { out += ch; continue; }
    const fb = CYR_FALLBACK[ch];
    if (fb) { out += fb; continue; }
    if (CP866.has(ch)) { out += ch; continue; }
    // Lotin diakritikasi (é, ñ, ş …) — asosiy harf; qolgani «?»
    const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (base && [...base].every((c) => c.charCodeAt(0) < 0x80)) { out += base; continue; }
    out += '?';
  }
  return out;
}

/** Normallashtirilgan matnni CP866 baytlariga (normalizePrintText dan keyin chaqiriladi; noma'lum → «?») */
export function encodeCp866(text: string): number[] {
  const out: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x80) out.push(code);
    else out.push(CP866.get(ch) ?? 0x3f);
  }
  return out;
}

/** Ustun kengligi (normallashtirilgan matnda belgi soni) */
export function textWidth(s: string): number {
  return [...s].length;
}
