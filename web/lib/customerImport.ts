/**
 * Excel/CSV'dan mijozlar va ularning boshlang'ich qarzlari importi (BILLZ yoki boshqa dasturdan ko'chish).
 * Ustunlarni tanish qoidasi mahsulot importi bilan bir xil (lib/productImport.ts → guessFromSynonyms).
 * Client (oldindan ko'rish) va server (haqiqiy tekshiruv) bir xil funksiyalarni ishlatadi; DB import qilinmaydi.
 */
import { canonicalPhone } from './phone';
import { normalizeCatalogName } from './productCatalog';
import { detectHeaderRowBy, guessFromSynonyms, parseImportDate, parseMoney, pickFieldOwners } from './productImport';
import type { Cell } from './xlsxRead';

export const CUSTOMER_FIELDS = ['name', 'surname', 'phone', 'address', 'notes', 'debt', 'dueDate'] as const;
export type CustomerField = (typeof CUSTOMER_FIELDS)[number];

/** Bitta server chaqiruvidagi qatorlar */
export const CUSTOMER_BATCH_SIZE = 200;
/** Bitta fayldan ko'pi bilan shuncha mijoz */
export const CUSTOMER_IMPORT_MAX_ROWS = 20000;
/** Qarz muddati ustuni bo'lmasa — bugundan shuncha kun (sozlanadi) */
export const DEFAULT_DEBT_DUE_DAYS = 30;
export const DEBT_DUE_DAYS_MAX = 365;
/** Bitta qarz chegarasi (daftar bilan bir xil — lib/daftarInput.ts) */
export const DEBT_MAX = 1e12;

const NAME_MAX = 120; // Mijoz formasi bilan bir xil (app/actions/customers.ts)
const ADDRESS_MAX = 200;
const NOTES_MAX = 1000;

const SYNONYMS: Record<CustomerField, string[]> = {
  name: [
    'fio', 'ism', 'ismi', 'ismfamiliya', 'familiyaism', 'mijoz', 'mijozismi', 'xaridor', 'klient', 'kontragent',
    'фио', 'исм', 'мижоз', 'имя', 'клиент', 'покупатель', 'контрагент', 'полноеимя', 'наименование',
    'name', 'fullname', 'customer', 'customername', 'client', 'firstname',
  ],
  surname: ['familiya', 'familiyasi', 'фамилия', 'фамилияси', 'surname', 'lastname'],
  phone: [
    'telefon', 'telefonraqami', 'tel', 'raqam', 'raqami', 'mobil', 'телефон', 'тел', 'номертелефона', 'мобильный',
    'сотовый', 'phone', 'phonenumber', 'mobile', 'tel1', 'telefon1',
  ],
  address: ['manzil', 'manzili', 'манзил', 'адрес', 'address'],
  notes: ['izoh', 'izohlar', 'изоҳ', 'комментарий', 'примечание', 'описание', 'note', 'notes', 'comment'],
  debt: [
    'qarz', 'qarzi', 'qarzdorlik', 'qarzsummasi', 'қарз', 'долг', 'долги', 'задолженность', 'суммадолга', 'остатокдолга',
    'debt', 'debtamount', 'owed',
  ],
  dueDate: [
    'muddat', 'muddati', 'qaytarishmuddati', 'qaytarishsanasi', 'тўловмуддати', 'срок', 'срокоплаты', 'срокпогашения',
    'датавозврата', 'датапогашения', 'duedate', 'due',
  ],
};

export function guessCustomerField(header: unknown): { field: CustomerField; score: number } | null {
  return guessFromSynonyms(header, SYNONYMS, CUSTOMER_FIELDS);
}

export type CustomerColumnTarget = { type: 'skip' } | { type: 'field'; field: CustomerField };

/** Avtomatik moslash: har maydon bitta ustunga, tanilmagani — o'tkaziladi */
export function autoMapCustomerColumns(headers: readonly Cell[]): CustomerColumnTarget[] {
  const owner = pickFieldOwners(headers.map((h) => guessCustomerField(h)));
  return headers.map((_, i) => {
    const f = owner.get(i);
    return f ? { type: 'field', field: f } : { type: 'skip' };
  });
}

export function detectCustomerHeaderRow(rows: readonly Cell[][]): number {
  return detectHeaderRowBy(rows, (c) => guessCustomerField(c)?.field ?? null);
}

export interface RawCustomerRow {
  line: number;
  values: Partial<Record<CustomerField, string | number>>;
}

export function buildCustomerRows(rows: readonly Cell[][], headerRow: number, mapping: readonly CustomerColumnTarget[]): RawCustomerRow[] {
  const out: RawCustomerRow[] = [];
  for (let r = headerRow + 1; r < rows.length; r++) {
    const cells = rows[r] ?? [];
    const raw: RawCustomerRow = { line: r + 1, values: {} };
    mapping.forEach((t, i) => {
      const c = cells[i];
      if (t.type !== 'field' || c === null || c === undefined || (typeof c === 'string' && !c.trim())) return;
      if (raw.values[t.field] === undefined) raw.values[t.field] = c;
    });
    if (Object.keys(raw.values).length) out.push(raw);
  }
  return out;
}

/** Telefon kaliti — oxirgi 9 raqam (eski yozuvlar erkin formatda: «+998901234567», «90 123 45 67») */
export function phoneKey(phone: string): string | null {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 15) return null;
  return digits.slice(-9);
}

/** Excel soni bo'lib qolgan raqam (901234567 yoki 998901234567) ham matnga */
function phoneText(v: string | number): string {
  return typeof v === 'number' ? (Number.isInteger(v) ? BigInt(v).toString() : String(v)) : v;
}

export type CustomerErrorCode = 'nameRequired' | 'phoneRequired' | 'phoneInvalid' | 'tooLong' | 'debtInvalid' | 'dateInvalid' | 'phoneDuplicate';

export interface CustomerIssue {
  field?: CustomerField;
  code: CustomerErrorCode;
}

export interface ParsedCustomerRow {
  line: number;
  fullName: string;
  /** Saqlanadigan ko'rinish (lib/phone canonicalPhone) */
  phone: string;
  phoneKey: string;
  address?: string;
  notes?: string;
  /** Boshlang'ich qarz (so'm, butun, > 0) — mijoz do'kondan qarzdor */
  debt?: number;
  /** Qarz qaytarish sanasi YYYY-MM-DD (fayldan); yo'q — import sozlamasidagi kun */
  dueDate?: string;
}

export type ParseCustomerResult =
  | { ok: true; row: ParsedCustomerRow }
  | { ok: false; line: number; name?: string; issues: CustomerIssue[] };

export function parseCustomerRow(raw: RawCustomerRow): ParseCustomerResult {
  const v = raw.values;
  const issues: CustomerIssue[] = [];
  const bad = (field: CustomerField | undefined, code: CustomerErrorCode) => issues.push({ field, code });
  const str = (x: string | number | undefined) => (x === undefined ? '' : normalizeCatalogName(typeof x === 'number' ? String(x) : x));

  const fullName = [str(v.name), str(v.surname)].filter(Boolean).join(' ');
  if (!fullName) bad('name', 'nameRequired');
  else if (fullName.length > NAME_MAX) bad('name', 'tooLong');

  let phone = '';
  let key: string | null = null;
  if (v.phone === undefined || !phoneText(v.phone).trim()) bad('phone', 'phoneRequired');
  else {
    const p = phoneText(v.phone).trim();
    key = phoneKey(p);
    if (!key || p.length > 40) bad('phone', 'phoneInvalid');
    else phone = canonicalPhone(p);
  }

  const address = str(v.address);
  if (address.length > ADDRESS_MAX) bad('address', 'tooLong');
  const notes = v.notes === undefined ? '' : String(v.notes).trim();
  if (notes.length > NOTES_MAX) bad('notes', 'tooLong');

  // Qarz: manfiy (avans — do'kon mijozdan qarzdor) qabul qilinmaydi — qo'lda «Qarz oldim» bilan kiritiladi
  const debt = parseMoney(v.debt);
  if (debt === null || (debt !== undefined && debt > DEBT_MAX)) bad('debt', 'debtInvalid');

  const due = parseImportDate(v.dueDate);
  if (due === null) bad('dueDate', 'dateInvalid');

  if (issues.length) return { ok: false, line: raw.line, name: fullName || undefined, issues };
  const row: ParsedCustomerRow = { line: raw.line, fullName, phone, phoneKey: key! };
  if (address) row.address = address;
  if (notes) row.notes = notes;
  if (debt) row.debt = debt;
  if (due && row.debt) row.dueDate = due;
  return { ok: true, row };
}

/**
 * Fayl ichidagi takror telefon — birinchisidan keyingilari xato (ikki mijozga bitta raqam bog'lanmaydi va
 * qarz jimgina qo'shilib ketmaydi). Butun faylga client'da qo'llanadi; server o'z bo'lagida ham qayta tekshiradi.
 */
export function markPhoneDuplicates(results: readonly ParseCustomerResult[]): ParseCustomerResult[] {
  const seen = new Set<string>();
  return results.map((r) => {
    if (!r.ok) return r;
    if (seen.has(r.row.phoneKey)) {
      return { ok: false, line: r.row.line, name: r.row.fullName, issues: [{ field: 'phone', code: 'phoneDuplicate' }] };
    }
    seen.add(r.row.phoneKey);
    return r;
  });
}

/** Qarz muddati: fayldagi sana yoki bugun + `dueDays` (UTC yarim tun — daftar formasidagi sana kabi) */
export function debtDueDate(row: Pick<ParsedCustomerRow, 'dueDate'>, dueDays: number, now = new Date()): Date {
  if (row.dueDate) return new Date(`${row.dueDate}T00:00:00Z`);
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + dueDays));
}

/** Oldindan ko'rish xulosasi: qarzi borlar soni va jami (butun so'm) */
export function debtSummary(rows: readonly ParsedCustomerRow[]): { count: number; total: number } {
  let count = 0;
  let total = 0;
  for (const r of rows) if (r.debt) { count++; total += r.debt; }
  return { count, total };
}
