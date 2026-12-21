/**
 * Excel/CSV'dan mahsulot importi — ustunlarni moslash va qatorlarni tekshirish.
 * Client (oldindan ko'rish) va server action (haqiqiy tekshiruv) bir xil funksiyalarni ishlatadi;
 * bu fayl DB/mongoose import qilmaydi.
 */
import { PRODUCT_UNITS, productFieldsFor, type ProductFieldKey, type ProductUnit } from './businessTypes';
import { addQty, parseQty } from './qty';
import { PRODUCT_FIELD_MAX_LEN, WARRANTY_MAX_MONTHS, parseExpiryDate } from './productFields';
import { normalizeCatalogName } from './productCatalog';
import { parseMxikInput } from './mxik';
import type { Cell } from './xlsxRead';
import { parseBarcodeList } from './productBarcodes';

export const IMPORT_FIELDS = [
  'name',
  'barcode',
  /** Qo'shimcha shtrix-kodlar — bir katakda «;» yoki «,» bilan (lib/productBarcodes.ts) */
  'barcodes',
  'imei',
  'purchasePrice',
  'salePrice',
  'wholesalePrice',
  'quantity',
  'category',
  'brand',
  'unit',
  'color',
  'size',
  'warrantyMonths',
  'batchNumber',
  'expiryDate',
  'oemCode',
  'notes',
  'ikpu',
  'artikul',
  'branch',
  /** Boshqa dasturda allaqachon sotilgan dona — «sotilgan» holatida tarix bo'lib qo'shiladi (omborga emas) */
  'soldDate',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

/** Bitta server chaqiruvidagi qatorlar */
export const IMPORT_BATCH_SIZE = 200;
/** Bitta fayldan ko'pi bilan shuncha mahsulot (BILLZ'dan ko'chishda katta kataloglar ham sig'sin) */
export const IMPORT_MAX_ROWS = 20000;
/** Artikul qo'shimcha ustun nomi bilan saqlanadi — qayta importda shu nom bo'yicha topiladi */
export const ARTIKUL_EXTRA = 'Artikul';
/** Mahsulotning 2-, 3-... shtrix-kodlari (asosiysi `barcode` maydonida) */
export const EXTRA_BARCODES_EXTRA = "Qo'shimcha shtrix-kod";
/** Bitta katakdagi shtrix-kodlar chegarasi */
const BARCODES_MAX = 10;
/** Qo'shimcha ustunlar: mahsulotda ko'pi bilan, nom va qiymat uzunligi */
export const EXTRA_FIELDS_MAX = 20;
export const EXTRA_NAME_MAX = 40;
export const EXTRA_VALUE_MAX = 200;

const NAME_MAX = 200;
const BARCODE_MAX = 64;
const NOTES_MAX = 1000;
const CATALOG_NAME_MAX = 60; // BRAND_NAME_MAX, CATEGORY_NAME_MAX (modellar bilan bir xil)

export type DuplicateMode = 'skip' | 'restock';

export interface ImportContext {
  /** Telefon do'koni: IMEI ustuni bor; IMEI'siz qator ham qo'shiladi (imeiPending — keyin kiritiladi) */
  phoneShop: boolean;
  businessType?: string;
  /** Faol filiallar nomlari — «Filial» ustuni va filial qoldig'i ustunlari shu ro'yxatdan tekshiriladi */
  branches?: readonly string[];
  /** Rang/o'lcham bo'yicha turlarga ajratish (telefon do'konidan boshqa) */
  variants?: boolean;
}

const TYPE_FIELD_KEYS = new Set<string>(['category', 'unit', 'size', 'color', 'warrantyMonths', 'batchNumber', 'expiryDate', 'oemCode']);

/** Shu do'kon uchun moslash ro'yxatidagi maydonlar (yo'nalishga xos maydonlar faqat o'z yo'nalishida) */
export function importFieldsFor(ctx: ImportContext): ImportField[] {
  const typeFields = new Set<string>(productFieldsFor(ctx.businessType).map((s) => s.key));
  return IMPORT_FIELDS.filter((f) => {
    if (f === 'imei') return ctx.phoneShop;
    if (f === 'color' || f === 'category') return true;
    if (TYPE_FIELD_KEYS.has(f)) return typeFields.has(f);
    return true;
  });
}

/**
 * Namuna fayl ustunlari: asosiylari + shu yo'nalish maydonlari. Sarlavhalar lug'atdagi `fields` nomlari —
 * ular autoMapColumns bilan o'zi taniladi (tests/productImport.test.ts tekshiradi).
 */
export function templateFieldsFor(ctx: ImportContext): ImportField[] {
  const allowed = new Set(importFieldsFor(ctx));
  const out: ImportField[] = ['name', ctx.phoneShop ? 'imei' : 'barcode', 'purchasePrice', 'salePrice'];
  // Telefon do'konida har IMEI — bitta dona, soni ustuni kerak emas; rang esa muhim
  out.push(...(ctx.phoneShop ? (['color'] as const) : (['quantity'] as const)), 'category', 'brand');
  for (const s of productFieldsFor(ctx.businessType)) {
    const f = s.key as ImportField;
    if (allowed.has(f) && !out.includes(f)) out.push(f);
  }
  // MXIK — hamma yo'nalishda (fiskal chek uchun), oxirgi ustun
  out.push('ikpu');
  return out.filter((f) => allowed.has(f));
}

/** Yo'nalish bo'yicha majburiy maydonlar (masalan, dorixonada yaroqlilik muddati) */
function requiredFields(ctx: ImportContext): Set<ProductFieldKey> {
  return new Set(productFieldsFor(ctx.businessType).filter((s) => s.required).map((s) => s.key));
}

// ───────────────────────── Sarlavhalarni tanish ─────────────────────────

/** Sarlavha → solishtirish kaliti: kichik harf, qavs ichi va tutuq belgilari olib tashlanadi */
export function normalizeHeader(h: unknown): string {
  return String(h ?? '')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/ё/g, 'е')
    .replace(/[ʻʼ'`‘’]/g, '')
    .replace(/[^a-zа-яўқғҳ0-9]+/g, '');
}

/** Turli nomlar (o'zbek lotin/kirill, rus, ingliz) — normalizeHeader ko'rinishida */
const SYNONYMS: Record<ImportField, string[]> = {
  name: [
    'nomi', 'nom', 'nomlanishi', 'mahsulot', 'mahsulotnomi', 'maxsulot', 'maxsulotnomi', 'tovar', 'tovarnomi',
    'номи', 'маҳсулот', 'маҳсулотноми', 'товарноми',
    'наименование', 'наименованиетовара', 'название', 'названиетовара', 'товар', 'номенклатура', 'продукт',
    'name', 'productname', 'product', 'item', 'itemname', 'title',
  ],
  barcode: [
    'shtrixkod', 'shtrixkodi', 'shtrix', 'shtrihkod', 'barkod', 'штрихкод', 'штрихкоды', 'штрихкоди', 'штрих',
    'barcode', 'ean', 'ean13', 'upc', 'gtin',
  ],
  barcodes: [
    'qoshimchashtrixkod', 'qoshimchashtrixkodlar', 'shtrixkodlar', 'qoshimchabarkod', 'barkodlar',
    'допштрихкод', 'допштрихкоды', 'дополнительныештрихкоды', 'дополнительныйштрихкод', 'barcodes', 'extrabarcodes', 'additionalbarcodes',
  ],
  imei: ['imei', 'imei1', 'imeikod', 'имей', 'имеи'],
  purchasePrice: [
    'kelishnarxi', 'kelishnarx', 'kelish', 'tannarx', 'tannarxi', 'olishnarxi', 'xaridnarxi', 'sotibolishnarxi', 'kirimnarxi',
    'келишнархи', 'таннарх', 'таннархи',
    'закупочнаяцена', 'ценазакупки', 'закупка', 'закуп', 'себестоимость', 'входящаяцена', 'приходнаяцена',
    'ценапоставки', 'поставочнаяцена', 'ценапоступления',
    'cost', 'costprice', 'purchaseprice', 'buyprice',
  ],
  salePrice: [
    'sotuvnarxi', 'sotuvnarx', 'sotishnarxi', 'narx', 'narxi', 'chakananarx', 'chakananarxi', 'sotuv',
    'сотувнархи', 'нарх', 'нархи',
    'цена', 'ценапродажи', 'розничнаяцена', 'розница', 'ценарозничная', 'продажа',
    'price', 'saleprice', 'retailprice', 'sellprice', 'sellingprice',
  ],
  wholesalePrice: ['ulgurjinarx', 'ulgurjinarxi', 'ulgurji', 'optom', 'optomnarx', 'улгуржи', 'оптоваяцена', 'ценаоптовая', 'опт', 'wholesale', 'wholesaleprice'],
  quantity: [
    'soni', 'son', 'miqdori', 'miqdor', 'qoldiq', 'qoldigi', 'omborda', 'сони', 'миқдори', 'қолдиқ',
    'количество', 'колво', 'кол', 'остаток', 'остатки', 'наличие',
    'qty', 'quantity', 'count', 'stock', 'onhand',
  ],
  category: ['kategoriya', 'turkum', 'toifa', 'guruh', 'категория', 'туркум', 'группа', 'раздел', 'category', 'group'],
  brand: ['brend', 'brand', 'marka', 'ishlabchiqaruvchi', 'бренд', 'марка', 'производитель', 'manufacturer', 'vendor'],
  unit: ['birlik', 'olchovbirligi', 'olchov', 'ўлчовбирлиги', 'бирлик', 'едизм', 'единицаизмерения', 'единица', 'unit', 'uom'],
  color: ['rang', 'rangi', 'ранг', 'ранги', 'цвет', 'color', 'colour'],
  size: ['olcham', 'olchami', 'razmer', 'ўлчам', 'размер', 'size'],
  warrantyMonths: ['kafolat', 'kafolatoy', 'kafolatmuddati', 'garantiya', 'кафолат', 'гарантия', 'гарантиямес', 'warranty'],
  batchNumber: ['seriya', 'seriyaraqami', 'partiya', 'серия', 'партия', 'номерпартии', 'номерсерии', 'batch', 'lot', 'batchnumber'],
  expiryDate: [
    'yaroqlilikmuddati', 'yaroqlilik', 'muddati', 'yaroqlimuddat', 'яроқлиликмуддати',
    'срокгодности', 'годендо', 'срок', 'expiry', 'expirydate', 'bestbefore', 'exp',
  ],
  oemCode: ['oem', 'oemkod', 'oemcode', 'oemnomer', 'оем', 'оемкод'],
  notes: ['izoh', 'izohlar', 'tavsif', 'изоҳ', 'примечание', 'комментарий', 'описание', 'note', 'notes', 'comment', 'description'],
  ikpu: ['mxik', 'mxikkod', 'mxikkodi', 'ikpu', 'ikpukod', 'ikpukodi', 'мхик', 'мхиккоди', 'икпу', 'икпукод', 'кодикпу'],
  artikul: ['artikul', 'artikuli', 'artikulraqami', 'артикул', 'артикули', 'article', 'articul', 'sku', 'vendorcode', 'modelkodi'],
  branch: [
    'filial', 'filiali', 'dokon', 'dokoni', 'magazin', 'ombor', 'ombori', 'филиал', 'дўкон', 'омбор',
    'магазин', 'склад', 'точка', 'торговаяточка', 'branch', 'store', 'shop', 'warehouse', 'location',
  ],
  soldDate: [
    'sotilgansana', 'sotilgansanasi', 'sotilgankun', 'sotuvsanasi', 'sotilgan', 'сотилгансана',
    'датапродажи', 'продан', 'продано', 'soldat', 'solddate', 'datesold', 'sold',
  ],
};

/**
 * Sarlavha qaysi maydonga mos: 3 — aynan, 2 — boshlanishi, 1 — ichida (≥5 harfli sinonim).
 * Umumiy (mahsulot va mijoz importi — lib/customerImport.ts — bir xil qoida).
 */
export function guessFromSynonyms<F extends string>(
  header: unknown,
  synonyms: Record<F, readonly string[]>,
  allowed: readonly F[],
): { field: F; score: number } | null {
  const h = normalizeHeader(header);
  if (!h) return null;
  let best: { field: F; score: number; len: number } | null = null;
  for (const field of allowed) {
    for (const syn of synonyms[field]) {
      let score = 0;
      if (h === syn) score = 3;
      else if (syn.length >= 3 && h.startsWith(syn)) score = 2;
      else if (syn.length >= 5 && h.includes(syn)) score = 1;
      if (!score) continue;
      // Teng ballda — uzunroq (aniqroq) sinonim yutadi: «kelishnarxi» > «narx»
      if (!best || score > best.score || (score === best.score && syn.length > best.len)) {
        best = { field, score, len: syn.length };
      }
    }
  }
  return best && { field: best.field, score: best.score };
}

export function guessField(header: unknown, allowed: readonly ImportField[]): { field: ImportField; score: number } | null {
  return guessFromSynonyms(header, SYNONYMS, allowed);
}

/** Har maydon bitta ustunga — eng yuqori balli (teng bo'lsa — birinchisi) yutadi: ustun → maydon */
export function pickFieldOwners<F extends string>(guesses: readonly ({ field: F; score: number } | null)[]): Map<number, F> {
  const taken = new Map<F, number>();
  guesses.forEach((g, i) => {
    if (!g) return;
    const prev = taken.get(g.field);
    if (prev === undefined || g.score > guesses[prev]!.score) taken.set(g.field, i);
  });
  return new Map([...taken].map(([f, i]) => [i, f]));
}

/** Sarlavha qatori: dastlabki 15 qatordan eng ko'p maydon tanilgani; topilmasa — birinchi to'ldirilgan qator */
export function detectHeaderRowBy(rows: readonly Cell[][], guess: (c: string) => string | null): number {
  let best = -1;
  let bestScore = 0;
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const fields = new Set<string>();
    for (const c of rows[i] ?? []) {
      if (typeof c !== 'string') continue;
      const g = guess(c);
      if (g) fields.add(g);
    }
    if (fields.size > bestScore) { best = i; bestScore = fields.size; }
  }
  if (best >= 0) return best;
  const first = rows.findIndex((r) => r.filter((c) => c !== null && c !== '').length >= 2);
  return first >= 0 ? first : 0;
}

export type ColumnTarget =
  | { type: 'skip' }
  | { type: 'field'; field: ImportField }
  | { type: 'extra'; name: string }
  /** Filial bo'yicha qoldiq ustuni («Остаток Chilonzor») — qiymati shu filialdagi boshlang'ich qoldiq */
  | { type: 'stock'; branch: string };

/** Qo'shimcha ustun nomi: chetlari kesiladi, bo'shliqlar bittaga, uzunligi chegaralanadi */
export function normalizeExtraName(raw: unknown): string {
  return normalizeCatalogName(raw).slice(0, EXTRA_NAME_MAX);
}

/** Tartib raqami ustunlari («№», «№ п/п», «T/r», «#») — mahsulot ma'lumoti emas */
const ROW_NUMBER_HEADERS = new Set(['', 'n', 'no', 'nn', 'пп', 'нпп', 'npp', 'tr', 'тр']);

/** Filial nomi solishtirish kaliti (sarlavha qoidasi bilan bir xil) */
export function branchKey(name: unknown): string {
  return normalizeHeader(name);
}

/**
 * Sarlavha filial qoldig'i ustunimi: sarlavha filial nomining o'zi yoki «qoldiq/soni» so'zi + filial nomi
 * («Остаток Chilonzor», «Chilonzor qoldiq»). Bir nechta filial mos kelsa — eng uzun nomlisi.
 */
function stockBranchOf(header: unknown, branches: readonly string[]): string | null {
  const h = normalizeHeader(header);
  if (!h) return null;
  let best: string | null = null;
  for (const b of branches) {
    const k = branchKey(b);
    if (k.length < 3) continue;
    const hit = h === k || (h.includes(k) && guessFromSynonyms(h.replace(k, ''), SYNONYMS, ['quantity'])?.field === 'quantity');
    if (hit && (!best || k.length > branchKey(best).length)) best = b;
  }
  return best;
}

/**
 * Har ustun uchun avtomatik moslash. Har maydon bitta ustunga — eng yuqori balli yutadi;
 * filial nomli qoldiq ustunlari — shu filial qoldig'i; tanilmagan (va sarlavhasi bor) ustunlar —
 * qo'shimcha ustun; sarlavhasiz va tartib raqami ustunlari — o'tkaziladi.
 */
export function autoMapColumns(headers: readonly Cell[], allowed: readonly ImportField[], branches: readonly string[] = []): ColumnTarget[] {
  const stock = headers.map((h) => (allowed.includes('quantity') ? stockBranchOf(h, branches) : null));
  const owner = pickFieldOwners(headers.map((h, i) => (stock[i] ? null : guessField(h, allowed))));
  const usedBranch = new Set<string>();
  return headers.map((h, i) => {
    const b = stock[i];
    if (b && !usedBranch.has(b)) { usedBranch.add(b); return { type: 'stock', branch: b }; }
    const f = owner.get(i);
    if (f) return { type: 'field', field: f };
    const name = normalizeExtraName(h);
    return name && !ROW_NUMBER_HEADERS.has(normalizeHeader(h)) ? { type: 'extra', name } : { type: 'skip' };
  });
}

export function detectHeaderRow(rows: readonly Cell[][], allowed: readonly ImportField[]): number {
  return detectHeaderRowBy(rows, (c) => guessField(c, allowed)?.field ?? null);
}

// ───────────────────────── Qatorlarni yig'ish ─────────────────────────

/** Qo'lda qo'shilgan ustun: barcha qatorlarga bir xil qiymat */
export interface ConstColumn {
  target: Extract<ColumnTarget, { type: 'field' } | { type: 'extra' }>;
  value: string;
}

/** Serverga yuboriladigan xom qator (Excel'dagi qiymatlar, son bo'lsa — son) */
export interface RawImportRow {
  /** Excel'dagi qator raqami (1 dan) */
  line: number;
  values: Partial<Record<ImportField, string | number>>;
  extra: { name: string; value: string | number }[];
  /** Filial qoldig'i ustunlari (ColumnTarget 'stock') — filial nomi va katakdagi qiymat */
  stocks?: { branch: string; value: string | number }[];
}

function isEmpty(c: Cell | undefined): boolean {
  return c === null || c === undefined || (typeof c === 'string' && c.trim() === '');
}

export function buildRawRows(
  rows: readonly Cell[][],
  headerRow: number,
  mapping: readonly ColumnTarget[],
  constants: readonly ConstColumn[] = [],
): RawImportRow[] {
  const out: RawImportRow[] = [];
  // Filial qoldig'i ustunlari bor bo'lsa — bo'sh katak = 0 (qator «soni sanalmaydigan» bo'lib qolmasin)
  const hasStock = mapping.some((t) => t.type === 'stock');
  for (let r = headerRow + 1; r < rows.length; r++) {
    const cells = rows[r] ?? [];
    const raw: RawImportRow = { line: r + 1, values: {}, extra: [], ...(hasStock ? { stocks: [] } : {}) };
    let filled = false;
    mapping.forEach((t, i) => {
      const c = cells[i];
      if (t.type === 'skip' || isEmpty(c)) return;
      filled = true;
      if (t.type === 'field') {
        // Bir maydonga ikki ustun moslangan bo'lsa — birinchi to'ldirilgani
        if (raw.values[t.field] === undefined) raw.values[t.field] = c as string | number;
      } else if (t.type === 'stock') {
        (raw.stocks ??= []).push({ branch: t.branch, value: c as string | number });
      } else if (t.name) {
        raw.extra.push({ name: t.name, value: c as string | number });
      }
    });
    if (!filled) continue;
    for (const k of constants) {
      const v = k.value.trim();
      if (!v) continue;
      if (k.target.type === 'field') {
        if (raw.values[k.target.field] === undefined) raw.values[k.target.field] = v;
      } else if (k.target.name && !raw.extra.some((e) => e.name === (k.target as { name: string }).name)) {
        raw.extra.push({ name: k.target.name, value: v });
      }
    }
    out.push(raw);
  }
  return out;
}

// ───────────────────────── Qiymatlarni o'qish ─────────────────────────

/** Narx: «12 500», «12,500.00», «12.500», «12500 so'm», Excel soni. Butun so'mga yaxlitlanadi. */
export function parseMoney(v: string | number | undefined): number | null | undefined {
  if (v === undefined) return undefined;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 && v < 1e15 ? Math.round(v) : null;
  let s = v.replace(/[\s  ]/g, '').toLowerCase();
  s = s.replace(/(so[ʻʼ'`‘’]?m|сўм|сум|uzs|sum)\.?$/u, '');
  if (s === '' || s === '-') return undefined;
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    const dec = lastComma > lastDot ? ',' : '.';
    const thou = dec === ',' ? '.' : ',';
    s = s.split(thou).join('').replace(dec, '.');
  } else if (lastComma >= 0 || lastDot >= 0) {
    const sep = lastComma >= 0 ? ',' : '.';
    // «12.500» / «1,250,000» — minglik ajratuvchi; aks holda kasr
    const thousands = new RegExp(`^\\d{1,3}(\\${sep}\\d{3})+$`).test(s);
    s = thousands ? s.split(sep).join('') : s.replace(sep, '.');
  }
  const n = Number(s);
  return Number.isFinite(n) && n < 1e15 ? Math.round(n) : null;
}

const UNIT_SYNONYMS: Record<string, ProductUnit> = {
  dona: 'dona', ta: 'dona', дона: 'dona', шт: 'dona', штук: 'dona', штука: 'dona', штуки: 'dona', pcs: 'dona', pc: 'dona', ед: 'dona',
  kg: 'kg', кг: 'kg', kilogramm: 'kg', kilogram: 'kg', килограмм: 'kg',
  g: 'g', gr: 'g', gramm: 'g', gram: 'g', г: 'g', гр: 'g', грамм: 'g',
  m: 'm', metr: 'm', meter: 'm', м: 'm', метр: 'm',
  m2: 'm2', 'm²': 'm2', кв: 'm2', квм: 'm2', м2: 'm2', 'м²': 'm2', sqm: 'm2',
  l: 'l', litr: 'l', liter: 'l', lt: 'l', л: 'l', литр: 'l',
  qop: 'qop', қоп: 'qop', мешок: 'qop', bag: 'qop',
  quti: 'quti', қути: 'quti', коробка: 'quti', кор: 'quti', box: 'quti', ящик: 'quti',
  paket: 'paket', пакет: 'paket', упак: 'paket', упаковка: 'paket', пачка: 'paket', pack: 'paket',
  list: 'list', лист: 'list', листов: 'list', sheet: 'list',
  rulon: 'rulon', рулон: 'rulon', roll: 'rulon',
  m3: 'm3', 'm³': 'm3', м3: 'm3', 'м³': 'm3', куб: 'm3', кубм: 'm3', cbm: 'm3',
  t: 't', tonna: 't', тонна: 't', тн: 't', т: 't', ton: 't',
  juft: 'juft', жуфт: 'juft', пара: 'juft', пар: 'juft', pair: 'juft',
};

export function parseUnit(v: string | number | undefined): ProductUnit | null | undefined {
  if (v === undefined) return undefined;
  const s = String(v).toLowerCase().replace(/[\s.]/g, '');
  if (!s) return undefined;
  if ((PRODUCT_UNITS as readonly string[]).includes(s)) return s as ProductUnit;
  return UNIT_SYNONYMS[s] ?? null;
}

/** Yaroqlilik muddati → "YYYY-MM-DD". Excel sanasi (son), «31.03.2027», «31/03/2027», «2027-03-31», «31.03.27» */
export function parseImportDate(v: string | number | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  if (typeof v === 'number') {
    // Excel seriya raqami: 1 = 1900-01-01 (1900-yil kabisa xatosi bilan — shuning uchun 1899-12-30 dan)
    if (!(v >= 20000 && v <= 80000)) return null;
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86_400_000);
    return d.toISOString().slice(0, 10);
  }
  let s = v.trim();
  if (!s) return undefined;
  if (/^\d{4}-\d{2}-\d{2}[T\s]/.test(s)) s = s.slice(0, 10);
  let m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    s = `${m[1].padStart(2, '0')}.${m[2].padStart(2, '0')}.${y}`;
  } else if ((m = /^(\d{4})[./](\d{1,2})[./](\d{1,2})$/.exec(s))) {
    s = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }
  const d = parseExpiryDate(s);
  return d ? d.toISOString().slice(0, 10) : null;
}

/** Kafolat (oy): «12», «12 oy», «1 yil», «2 года» */
export function parseWarranty(v: string | number | undefined): number | null | undefined {
  if (v === undefined) return undefined;
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 && v <= WARRANTY_MAX_MONTHS ? v : null;
  const s = v.trim().toLowerCase();
  if (!s) return undefined;
  const m = /^(\d{1,3})\s*([a-zа-яўқғҳ.]*)$/u.exec(s);
  if (!m) return null;
  let n = Number(m[1]);
  if (/^(yil|йил|год|года|лет|year|years|г\.?)$/.test(m[2])) n *= 12;
  else if (m[2] && !/^(oy|ой|мес|месяц|месяца|месяцев|мес\.|month|months|m)$/.test(m[2])) return null;
  return n <= WARRANTY_MAX_MONTHS ? n : null;
}

/** Kod (shtrix/IMEI): Excel soni bo'lsa ham butun raqamlar; bo'shliqlarsiz */
export function parseCode(v: string | number | undefined): string | undefined {
  if (v === undefined) return undefined;
  const s = typeof v === 'number' ? (Number.isInteger(v) ? BigInt(v).toString() : String(v)) : v;
  const out = s.replace(/[\s ]/g, '');
  return out || undefined;
}

/**
 * Bir katakda bir nechta shtrix-kod («4780001, 4780002», «a; b», «a | b», qatorma-qator) — tartib saqlanadi,
 * takrorlar tashlanadi. Bitta kod bo'lsa — parseCode bilan bir xil.
 */
export function parseCodes(v: string | number | undefined): string[] {
  if (v === undefined) return [];
  if (typeof v === 'number') { const c = parseCode(v); return c ? [c] : []; }
  const out: string[] = [];
  for (const part of v.split(/[,;|\n\r]+/)) {
    const c = parseCode(part);
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

/** Miqdor katagi: son, 0 yoki xato (butun birlikda kasr, manfiy, matn) */
function parseQtyCell(v: string | number, unit: ProductUnit | undefined): number | 'zero' | 'invalid' {
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[\s ]/g, '').replace(',', '.'));
  if (n === 0) return 'zero';
  const q = parseQty(v, unit);
  return q === null ? 'invalid' : q;
}

/** Barqaror qisqa xesh (FNV-1a, 2×32 bit) — turlar guruhi kaliti brauzer va serverda bir xil chiqsin */
export function stableHash(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x811c9dc5) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/** Rang/o'lcham → tur nomi («Qora / XL») */
export function variantNameOf(color?: string, size?: string): string | undefined {
  const parts = [color, size].filter((x): x is string => !!x);
  return parts.length ? parts.join(' / ') : undefined;
}

/**
 * Turlar guruhi kaliti — asosiy nom bo'yicha (katta-kichik harf va bo'shliqlar farqsiz). Bir xil nomli
 * qatorlar (turli rang/o'lcham) bitta guruhga tushadi; qayta importda ham o'sha kalit chiqadi.
 */
export function variantGroupKey(baseName: string): string {
  return `imp-${stableHash(normalizeCatalogName(baseName).toLowerCase())}`;
}

function text(v: string | number | undefined): string | undefined {
  if (v === undefined) return undefined;
  const s = normalizeCatalogName(typeof v === 'number' ? String(v) : v);
  return s || undefined;
}

// ───────────────────────── Qatorni tekshirish ─────────────────────────

export type ImportErrorCode =
  | 'nameRequired'
  | 'tooLong'
  | 'priceInvalid'
  | 'qtyInvalid'
  | 'qtyZero'
  | 'imeiInvalid'
  | 'unitInvalid'
  | 'warrantyInvalid'
  | 'dateInvalid'
  | 'required'
  | 'ikpuInvalid'
  | 'branchUnknown'
  | 'tooManyCodes'
  /** «Sotilgan sana» faqat yagona dona (IMEI) qatorida — sanaladigan tovarga emas */
  | 'soldCounted';

export interface ImportIssue {
  field?: ImportField | 'extra';
  code: ImportErrorCode;
}

export interface ParsedImportRow {
  line: number;
  name: string;
  barcode?: string;
  /** Qo'shimcha shtrix-kodlar (asosiysisiz) */
  barcodes?: string[];
  imei?: string;
  purchasePrice: number;
  salePrice: number;
  wholesalePrice?: number;
  /** Berilgan bo'lsa — sanaladigan tovar (trackQuantity); yo'q — yagona dona */
  quantity?: number;
  category?: string;
  brand?: string;
  unit?: ProductUnit;
  color?: string;
  size?: string;
  warrantyMonths?: number;
  batchNumber?: string;
  /** YYYY-MM-DD */
  expiryDate?: string;
  oemCode?: string;
  notes?: string;
  /** MXIK (IKPU) — 17 raqam */
  ikpu?: string;
  /** Artikul (qo'shimcha ustun «Artikul» bo'lib saqlanadi — ARTIKUL_EXTRA) */
  artikul?: string;
  /** Asosiydan (barcode) keyingi shtrix-kodlar */
  moreBarcodes?: string[];
  /** «Filial» ustuni — mavjud filial nomi (ctx.branches dagi yozilishi) */
  branch?: string;
  /** Filial qoldig'i ustunlari: faqat > 0 lari; berilsa `quantity` — ularning yig'indisi */
  stocks?: { branch: string; qty: number }[];
  /** YYYY-MM-DD — boshqa dasturda sotilgan: tovar `sold` holatida qo'shiladi (Sale/kassa yozuvi yo'q) */
  soldDate?: string;
  /** Turlarga ajratish yoqilgan va rang/o'lcham bor: `name` = asosiy nom + tur nomi */
  baseName?: string;
  variantName?: string;
  variantGroupId?: string;
  extra: { name: string; value: string }[];
}

export type ParseRowResult =
  | { ok: true; row: ParsedImportRow }
  | { ok: false; line: number; name?: string; issues: ImportIssue[] };

export function parseImportRow(raw: RawImportRow, ctx: ImportContext): ParseRowResult {
  const allowed = new Set<ImportField>(importFieldsFor(ctx));
  const v = (f: ImportField) => (allowed.has(f) ? raw.values[f] : undefined);
  const issues: ImportIssue[] = [];
  const bad = (field: ImportIssue['field'], code: ImportErrorCode) => issues.push({ field, code });

  const name = text(v('name'));
  if (!name) bad('name', 'nameRequired');
  else if (name.length > NAME_MAX) bad('name', 'tooLong');

  const row: ParsedImportRow = { line: raw.line, name: name ?? '', purchasePrice: 0, salePrice: 0, extra: [] };

  // Bir katakda bir nechta kod bo'lishi mumkin: birinchisi — asosiy, qolganlari — qo'shimcha
  const codes = parseCodes(v('barcode'));
  if (codes.length > BARCODES_MAX) bad('barcode', 'tooManyCodes');
  else if (codes.some((c) => c.length > BARCODE_MAX)) bad('barcode', 'tooLong');
  else if (codes.length) {
    row.barcode = codes[0];
    if (codes.length > 1) row.moreBarcodes = codes.slice(1);
  }

  const extraCodesRaw = v('barcodes');
  if (extraCodesRaw !== undefined) {
    const list = parseBarcodeList(typeof extraCodesRaw === 'number' ? parseCode(extraCodesRaw) : extraCodesRaw, row.barcode);
    if (!list.ok) bad('barcodes', 'tooLong');
    else if (list.codes.length) row.barcodes = list.codes;
  }
  // Bitta katakdagi qo'shimcha kodlar va «Qo'shimcha shtrix-kod» ustuni — bitta ro'yxat: Product.barcodes[]
  // (kassa va skaner shu maydondan qidiradi). Asosiy kod va takrorlar chiqariladi.
  if (row.moreBarcodes || row.barcodes) {
    const seen = new Set(row.barcode ? [up(row.barcode)] : []);
    const all = [...(row.moreBarcodes ?? []), ...(row.barcodes ?? [])].filter((c) => {
      const k = up(c);
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (all.length > BARCODES_MAX) bad('barcode', 'tooManyCodes');
    row.moreBarcodes = all.length ? all.slice(0, BARCODES_MAX) : undefined;
    row.barcodes = row.moreBarcodes;
  }

  // Telefon do'koni: IMEI bo'lsa — tekshiriladi; bo'lmasa tovar IMEI'siz qo'shiladi (keyin kiritiladi)
  const imei = parseCode(v('imei'))?.toUpperCase();
  if (ctx.phoneShop && imei) {
    if (imei.length < 10 || imei.length > 20) bad('imei', 'imeiInvalid');
    else row.imei = imei;
  }

  for (const f of ['purchasePrice', 'salePrice', 'wholesalePrice'] as const) {
    const p = parseMoney(v(f));
    if (p === null) bad(f, 'priceInvalid');
    else if (p !== undefined) row[f] = p;
  }

  const unit = parseUnit(v('unit'));
  if (unit === null) bad('unit', 'unitInvalid');
  else if (unit) row.unit = unit;

  // IMEI'li tovar — doim bitta dona; aks holda «Soni» ustuni bo'lsa sanaladigan tovar
  // Filial qoldig'i ustunlari bo'lsa — ular hal qiladi («Soni» ustuni e'tiborsiz), bo'sh katak = 0
  const known = ctx.branches ? new Map(ctx.branches.map((b) => [branchKey(b), b])) : null;
  const qtyRaw = v('quantity');
  if (!row.imei && raw.stocks && allowed.has('quantity')) {
    const byBranch = new Map<string, number>();
    let invalid = false;
    for (const st of raw.stocks) {
      const name = known ? known.get(branchKey(st.branch)) : normalizeCatalogName(st.branch);
      if (!name) { bad('branch', 'branchUnknown'); invalid = true; continue; }
      const q = parseQtyCell(st.value, row.unit);
      if (q === 'invalid') { invalid = true; bad('quantity', 'qtyInvalid'); continue; }
      if (q === 'zero') continue;
      byBranch.set(name, addQty(byBranch.get(name) ?? 0, q));
    }
    if (!invalid) {
      if (!byBranch.size) bad('quantity', 'qtyZero');
      else {
        row.stocks = [...byBranch].map(([branch, qty]) => ({ branch, qty }));
        row.quantity = row.stocks.reduce((sum, x) => addQty(sum, x.qty), 0);
      }
    }
  } else if (!row.imei && qtyRaw !== undefined) {
    const q = parseQtyCell(qtyRaw, row.unit);
    if (q === 'zero') bad('quantity', 'qtyZero');
    else if (q === 'invalid') bad('quantity', 'qtyInvalid');
    else row.quantity = q;
  }

  // Sotilgan sana: yagona dona tarixiy sotuv sifatida — kelajak sana va sanaladigan tovar qabul qilinmaydi
  const sold = parseImportDate(v('soldDate'));
  if (sold === null) bad('soldDate', 'dateInvalid');
  else if (sold) {
    if (row.quantity !== undefined || row.stocks) bad('soldDate', 'soldCounted');
    else if (sold > new Date().toISOString().slice(0, 10)) bad('soldDate', 'dateInvalid');
    else row.soldDate = sold;
  }

  const branchRaw = text(v('branch'));
  if (branchRaw && !row.stocks) {
    const name = known ? known.get(branchKey(branchRaw)) : branchRaw;
    if (!name) bad('branch', 'branchUnknown');
    else row.branch = name;
  }

  const artikul = parseCode(v('artikul'))?.toUpperCase();
  if (artikul && artikul.length > EXTRA_VALUE_MAX) bad('artikul', 'tooLong');
  else if (artikul) row.artikul = artikul;

  for (const f of ['category', 'brand', 'color', 'size', 'batchNumber', 'oemCode'] as const) {
    let s = text(v(f));
    if (!s) continue;
    if (f === 'batchNumber' || f === 'oemCode') s = s.toUpperCase();
    const max = f === 'category' || f === 'brand' ? CATALOG_NAME_MAX : PRODUCT_FIELD_MAX_LEN[f] ?? 60;
    if (s.length > max) bad(f, 'tooLong');
    else row[f] = s;
  }

  const w = parseWarranty(v('warrantyMonths'));
  if (w === null) bad('warrantyMonths', 'warrantyInvalid');
  else if (w !== undefined) row.warrantyMonths = w;

  const exp = parseImportDate(v('expiryDate'));
  if (exp === null) bad('expiryDate', 'dateInvalid');
  else if (exp) row.expiryDate = exp;

  const notes = typeof v('notes') === 'number' ? String(v('notes')) : (v('notes') as string | undefined)?.trim();
  if (notes && notes.length > NOTES_MAX) bad('notes', 'tooLong');
  else if (notes) row.notes = notes;

  // MXIK: Excel soni bo'lsa ham raqamlar (boshidagi 0 yo'qolgan bo'lsa — 17 xonaga to'ldiriladi)
  const ikpuRaw = v('ikpu');
  if (ikpuRaw !== undefined) {
    let ikpu = parseMxikInput(parseCode(ikpuRaw));
    if (ikpu === null && typeof ikpuRaw === 'number' && Number.isInteger(ikpuRaw)) ikpu = parseMxikInput(BigInt(ikpuRaw).toString().padStart(17, '0'));
    if (ikpu === null) bad('ikpu', 'ikpuInvalid');
    else if (ikpu) row.ikpu = ikpu;
  }

  for (const key of requiredFields(ctx)) {
    if (allowed.has(key as ImportField) && row[key as keyof ParsedImportRow] === undefined && !issues.some((i) => i.field === key)) {
      bad(key as ImportField, 'required');
    }
  }

  // Qo'shimcha ustunlar: bo'shlari tashlanadi, bir xil nom — oxirgisi, ko'pi bilan EXTRA_FIELDS_MAX
  const extra = new Map<string, string>();
  for (const e of raw.extra) {
    const n = normalizeExtraName(e.name);
    const val = (typeof e.value === 'number' ? String(e.value) : String(e.value ?? '')).trim();
    if (!n || !val) continue;
    if (val.length > EXTRA_VALUE_MAX) { bad('extra', 'tooLong'); continue; }
    extra.set(n, val);
  }
  // Artikul qo'shimcha ustun bo'lib saqlanadi (qo'shimcha shtrix-kodlar — Product.barcodes[]) (fayldagi shu nomli ustundan ustun)
  // (chegara EXTRA_FIELDS_MAX ularni kesib tashlamasin — ro'yxat boshida)
  const special = new Map<string, string>();
  if (row.artikul) special.set(ARTIKUL_EXTRA, row.artikul);
  for (const k of special.keys()) extra.delete(k);
  row.extra = [...special, ...extra].slice(0, EXTRA_FIELDS_MAX).map(([n, val]) => ({ name: n, value: val }));

  // Turlar: rang/o'lcham bor qator — «Futbolka Qora / XL», bir xil nomlilar bitta guruhda
  if (ctx.variants && !ctx.phoneShop && name) {
    const vn = variantNameOf(row.color, row.size);
    if (vn) {
      const full = `${name} ${vn}`;
      if (full.length > NAME_MAX) bad('name', 'tooLong');
      else {
        row.baseName = name;
        row.variantName = vn;
        row.variantGroupId = variantGroupKey(name);
        row.name = full;
      }
    }
  }

  if (issues.length) return { ok: false, line: raw.line, name, issues };
  return { ok: true, row };
}

/**
 * Takrorni aniqlash kaliti: telefon do'konida IMEI (IMEI'siz qatorda — shtrix-kod, aks holda
 * shu faylni qayta yuklash mahsulotlarni ikki marta qo'shardi), boshqalarda shtrix-kod.
 * Kod umuman yo'q bo'lsa — takror deb hisoblanmaydi.
 */
export function duplicateKey(row: ParsedImportRow, ctx: ImportContext): string | undefined {
  const code = ctx.phoneShop ? row.imei ?? row.barcode : row.barcode;
  return code ? code.replace(/\s/g, '').toUpperCase() : undefined;
}

/** Mavjud mahsulotni topish uchun kerakli maydonlar (bazadagi hujjat yoki shu importda yaratilgani) */
export interface MatchDoc {
  imei: string;
  barcode?: string;
  name: string;
  variantName?: string;
  barcodes?: string[];
  extraFields?: { name: string; value: string }[];
}

const up = (s: string) => s.replace(/\s/g, '').toUpperCase();
const nameKey = (s: string) => normalizeCatalogName(s).toLowerCase();
const artikulOf = (d: MatchDoc) => d.extraFields?.find((e) => e.name === ARTIKUL_EXTRA)?.value;

/** Qatorning barcha kodlari (asosiy + qo'shimcha shtrix-kodlar; telefon do'konida IMEI) — katta harfda */
export function rowCodes(row: ParsedImportRow, ctx: ImportContext): string[] {
  if (ctx.phoneShop) { const k = duplicateKey(row, ctx); return k ? [k] : []; }
  return [row.barcode, ...(row.moreBarcodes ?? [])].filter((c): c is string => !!c).map(up);
}

/**
 * Qayta import mahsulotni ikki marta qo'shmasligi uchun moslash: avval shtrix-kod(lar) bo'yicha, kod yo'q bo'lsa —
 * artikul (+ tur nomi), u ham yo'q bo'lsa — to'liq nom (tur nomi bilan). Kodi bor qator faqat kod bo'yicha
 * qidiriladi (bir xil nomli, boshqa kodli tovar — boshqa tovar). Telefon do'konida har dona alohida — faqat IMEI/kod.
 * Natija — «oila»: shu tovarning turli filiallardagi nusxalari.
 */
export class ImportMatchIndex<T extends MatchDoc> {
  private byCode = new Map<string, T[]>();
  private byArtikul = new Map<string, T[]>();
  private byName = new Map<string, T[]>();

  constructor(private ctx: ImportContext) {}

  private static push<V>(m: Map<string, V[]>, k: string, v: V) {
    const arr = m.get(k);
    if (!arr) m.set(k, [v]);
    else if (!arr.includes(v)) arr.push(v);
  }

  add(doc: T): void {
    if (doc.imei) ImportMatchIndex.push(this.byCode, up(doc.imei), doc);
    if (doc.barcode) ImportMatchIndex.push(this.byCode, up(doc.barcode), doc);
    for (const c of doc.barcodes ?? []) if (c.trim()) ImportMatchIndex.push(this.byCode, up(c), doc);
    // Eski yozuvlar: qo'shimcha kodlar qo'shimcha ustunda saqlangan bo'lishi mumkin
    for (const c of doc.extraFields?.find((e) => e.name === EXTRA_BARCODES_EXTRA)?.value.split(',') ?? []) {
      if (c.trim()) ImportMatchIndex.push(this.byCode, up(c), doc);
    }
    const art = artikulOf(doc);
    if (art) ImportMatchIndex.push(this.byArtikul, `${up(art)}|${nameKey(doc.variantName ?? '')}`, doc);
    ImportMatchIndex.push(this.byName, nameKey(doc.name), doc);
  }

  find(row: ParsedImportRow): T[] {
    const codes = rowCodes(row, this.ctx);
    if (codes.length || this.ctx.phoneShop) {
      const out: T[] = [];
      for (const c of codes) for (const d of this.byCode.get(c) ?? []) if (!out.includes(d)) out.push(d);
      return out;
    }
    if (row.artikul) return this.byArtikul.get(`${up(row.artikul)}|${nameKey(row.variantName ?? '')}`) ?? [];
    return this.byName.get(nameKey(row.name)) ?? [];
  }
}

/** Bazadan nomzodlarni bitta so'rov bilan olish uchun filtr (ImportMatchIndex.find bilan mos) */
export function matchQuery(rows: readonly ParsedImportRow[], ctx: ImportContext): Record<string, unknown> | null {
  const codes = new Set<string>();
  const raw = new Set<string>();
  const artikuls = new Set<string>();
  const names = new Set<string>();
  for (const r of rows) {
    const cs = rowCodes(r, ctx);
    cs.forEach((c) => codes.add(c));
    if (ctx.phoneShop) continue;
    [r.barcode, ...(r.moreBarcodes ?? [])].forEach((c) => c && raw.add(c));
    if (cs.length) continue;
    if (r.artikul) artikuls.add(r.artikul);
    else names.add(r.name);
  }
  const or: Record<string, unknown>[] = [];
  if (codes.size) {
    const all = [...new Set([...codes, ...raw])];
    // barcodes[] indekslangan (Product.ts) — qo'shimcha kod bo'yicha ham topiladi
    or.push({ imei: { $in: [...codes] } }, { barcode: { $in: all } }, { barcodes: { $in: all } });
  }
  if (artikuls.size) or.push({ extraFields: { $elemMatch: { name: ARTIKUL_EXTRA, value: { $in: [...artikuls] } } } });
  if (names.size) or.push({ name: { $in: [...names] } });
  return or.length ? { $or: or } : null;
}

/** Telefon do'konida IMEI'siz qator — tovar «IMEI kiritilmagan» (imeiPending) bo'lib qo'shiladi */
export function isImeiPending(row: ParsedImportRow, ctx: ImportContext): boolean {
  return ctx.phoneShop && !row.imei && !row.soldDate;
}

/**
 * Mahsulot formasidagi qo'shimcha ustunlar (hidden input `extraFields` — JSON [{name, value}]).
 * Bo'sh nom/qiymatli qatorlar tashlanadi, bir xil nom — oxirgisi. Noto'g'ri bo'lsa null.
 */
export function parseExtraFieldsJson(raw: unknown): { name: string; value: string }[] | null {
  let arr: unknown;
  try {
    arr = JSON.parse(String(raw ?? '[]'));
  } catch {
    return null;
  }
  if (!Array.isArray(arr) || arr.length > EXTRA_FIELDS_MAX * 2) return null;
  const out = new Map<string, string>();
  for (const item of arr) {
    if (!item || typeof item !== 'object') return null;
    const { name, value } = item as { name?: unknown; value?: unknown };
    if (typeof name !== 'string' || typeof value !== 'string') return null;
    const n = normalizeCatalogName(name);
    const v = value.trim();
    if (!n || !v) continue;
    if (n.length > EXTRA_NAME_MAX || v.length > EXTRA_VALUE_MAX) return null;
    out.set(n, v);
  }
  if (out.size > EXTRA_FIELDS_MAX) return null;
  return [...out].map(([name, value]) => ({ name, value }));
}
