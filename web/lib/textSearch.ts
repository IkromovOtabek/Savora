/**
 * So'zma-so'z qidiruv: «iphone 18 pro max» — har bir so'z nomda SO'Z BOSHI sifatida bo'lishi kerak
 * (tartibi ixtiyoriy). Shunda «pro» «Product»ga, «18» «180»ga mos kelmaydi, bitta harf yozilganda
 * ichida shu harf bor hamma narsa chiqmaydi. Klient (POS, sotuv formasi) va server (ombor) uchun umumiy —
 * shuning uchun bu faylda server importi yo'q.
 */

const MAX_WORDS = 6;
const MAX_LEN = 60;
/** O'zbekcha apostrof turlari bir xil */
const APOS_RE = /['‘’ʻʼ`´]/g;
/** So'z ajratgichlari: bo'shliq va tinish belgilari */
const SEP = "\\s\\-_/.,;:()\\[\\]+|\"";

/** Matnni solishtirish uchun: kichik harf, apostroflar bir xil */
function norm(s: string): string {
  return s.toLowerCase().replace(APOS_RE, "'");
}

/** Qidiruv so'zlari (bo'sh — qidiruv yo'q) */
export function searchWords(q: string | null | undefined): string[] {
  return norm(String(q ?? '').trim().slice(0, MAX_LEN))
    .split(new RegExp(`[${SEP}]+`))
    .filter(Boolean)
    .slice(0, MAX_WORDS);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Bitta so'z uchun regex manbasi: so'z boshida, apostroflar bir xil. `whole` — so'z shu yerda tugaydi
 * (oxirgisidan oldingi so'zlar: «18 pro max» da «18» «180»ga mos kelmaydi; oxirgisi hali yozilayotgan
 * bo'lishi mumkin — prefiks).
 */
export function wordStartPattern(w: string, whole = false): string {
  return `(^|[${SEP}])${escapeRe(w).replace(/'/g, "['‘’ʻʼ`´]")}${whole ? `(?=$|[${SEP}])` : ''}`;
}

/** Klient tomoni: matnlardan (nom, brend, filial…) birida har bir so'z so'z boshi sifatida bormi */
export function matchesWords(texts: (string | null | undefined)[], words: string[]): boolean {
  if (words.length === 0) return true;
  const hay = texts.filter(Boolean).map((t) => norm(String(t))).join(' ');
  return words.every((w, i) => new RegExp(wordStartPattern(w, i < words.length - 1)).test(hay));
}

/** Server (Mongo): har bir so'z berilgan maydonlardan birida so'z boshi sifatida */
export function wordsFilter(fields: string[], words: string[]): Record<string, unknown> | null {
  if (words.length === 0) return null;
  return {
    $and: words.map((w, i) => ({
      $or: fields.map((f) => ({ [f]: { $regex: wordStartPattern(w, i < words.length - 1), $options: 'i' } })),
    })),
  };
}
