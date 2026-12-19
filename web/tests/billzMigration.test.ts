/**
 * BILLZ'dan ko'chish — sof qismlar: sarlavhalarni tanish, filial qoldig'i ustunlari, turlar, bir nechta
 * shtrix-kod, mahsulotni qayta topish (ImportMatchIndex), mijoz/qarz qatorlari.
 */
import { describe, expect, it } from 'vitest';
import {
  ARTIKUL_EXTRA,
  EXTRA_BARCODES_EXTRA,
  ImportMatchIndex,
  autoMapColumns,
  buildRawRows,
  importFieldsFor,
  parseCodes,
  parseImportRow,
  variantGroupKey,
  type ImportContext,
  type MatchDoc,
  type ParsedImportRow,
} from '@/lib/productImport';
import {
  autoMapCustomerColumns,
  buildCustomerRows,
  debtDueDate,
  debtSummary,
  detectCustomerHeaderRow,
  markPhoneDuplicates,
  parseCustomerRow,
  phoneKey,
} from '@/lib/customerImport';

const SHOP: ImportContext = { phoneShop: false, businessType: 'clothing', branches: ['Asosiy ombor', 'Chilonzor', 'Yunusobod'], variants: true };
const fields = importFieldsFor(SHOP);

function ok(r: ReturnType<typeof parseImportRow>): ParsedImportRow {
  if (!r.ok) throw new Error(`xato: ${JSON.stringify(r.issues)}`);
  return r.row;
}

describe('BILLZ eksport sarlavhalari', () => {
  it('rus tilidagi BILLZ ustunlari o\'z maydoniga tushadi', () => {
    const headers = ['№', 'Наименование', 'Артикул', 'Штрих-код', 'Категория', 'Бренд', 'Цвет', 'Размер', 'Цена поставки', 'Розничная цена', 'Оптовая цена', 'Остаток', 'Магазин'];
    const m = autoMapColumns(headers, fields, SHOP.branches);
    const got = m.map((x) => (x.type === 'field' ? x.field : x.type));
    expect(got).toEqual(['skip', 'name', 'artikul', 'barcode', 'category', 'brand', 'color', 'size', 'purchasePrice', 'salePrice', 'wholesalePrice', 'quantity', 'branch']);
  });

  it('o\'zbekcha sarlavhalar ham taniladi', () => {
    const m = autoMapColumns(['Nomi', 'Artikul', 'Shtrix-kod', 'Tannarx', 'Sotuv narxi', 'Qoldiq', 'Filial', "O'lcham", 'Rang'], fields, SHOP.branches);
    expect(m.map((x) => (x.type === 'field' ? x.field : x.type))).toEqual(['name', 'artikul', 'barcode', 'purchasePrice', 'salePrice', 'quantity', 'branch', 'size', 'color']);
  });

  it('filial nomli qoldiq ustunlari — har filialga alohida', () => {
    const m = autoMapColumns(['Наименование', 'Остаток Chilonzor', 'Yunusobod qoldiq', 'Asosiy ombor', 'Остаток'], fields, SHOP.branches);
    expect(m[1]).toEqual({ type: 'stock', branch: 'Chilonzor' });
    expect(m[2]).toEqual({ type: 'stock', branch: 'Yunusobod' });
    expect(m[3]).toEqual({ type: 'stock', branch: 'Asosiy ombor' });
    expect(m[4]).toEqual({ type: 'field', field: 'quantity' });
  });
});

describe('qoldiq va filial', () => {
  const mapping = autoMapColumns(['Nomi', 'Shtrix-kod', 'Narx', 'Chilonzor qoldiq', 'Yunusobod qoldiq'], fields, SHOP.branches);

  it('filial qoldiqlari: bo\'sh katak = 0, jami — yig\'indi', () => {
    const raw = buildRawRows([['h'], ['Ko\'ylak', '4780001', 50000, 3, null], ['Shim', '4780002', 90000, 0, 2.0]], 0, mapping);
    const a = ok(parseImportRow(raw[0], SHOP));
    expect(a.stocks).toEqual([{ branch: 'Chilonzor', qty: 3 }]);
    expect(a.quantity).toBe(3);
    const b = ok(parseImportRow(raw[1], SHOP));
    expect(b.stocks).toEqual([{ branch: 'Yunusobod', qty: 2 }]);
  });

  it('hamma filialda 0 — xato (omborga 0 qo\'shilmaydi), manfiy/matn — xato', () => {
    const raw = buildRawRows([['h'], ['A', '1', 1, 0, null], ['B', '2', 1, -1, 1], ['C', '3', 1, 'ko\'p', 1]], 0, mapping);
    const codes = raw.map((r) => { const x = parseImportRow(r, SHOP); return x.ok ? [] : x.issues.map((i) => i.code); });
    expect(codes).toEqual([['qtyZero'], ['qtyInvalid'], ['qtyInvalid']]);
  });

  it('«Filial» ustuni: nomi katta-kichik harf va bo\'shliqdan qat\'i nazar topiladi, noma\'lumi — xato', () => {
    const m = autoMapColumns(['Nomi', 'Soni', 'Filial'], fields, SHOP.branches);
    const raw = buildRawRows([['h'], ['A', 2, ' chilonzor '], ['B', 1, 'Sergeli']], 0, m);
    expect(ok(parseImportRow(raw[0], SHOP)).branch).toBe('Chilonzor');
    const bad = parseImportRow(raw[1], SHOP);
    expect(bad.ok ? [] : bad.issues.map((i) => i.code)).toEqual(['branchUnknown']);
  });

  it('kasr birlik: 1,5 kg yig\'indisi float xatosisiz', () => {
    const m = autoMapColumns(['Nomi', 'Birlik', 'Chilonzor qoldiq', 'Yunusobod qoldiq'], importFieldsFor({ ...SHOP, businessType: 'grocery' }), SHOP.branches);
    const raw = buildRawRows([['h'], ['Guruch', 'kg', '0,1', 0.2]], 0, m);
    const r = ok(parseImportRow(raw[0], { ...SHOP, businessType: 'grocery' }));
    expect(r.quantity).toBe(0.3);
  });
});

describe('shtrix-kodlar, artikul va turlar', () => {
  it('bir katakda bir nechta shtrix-kod', () => {
    expect(parseCodes('4780001, 4780002;4780003 | 4780001')).toEqual(['4780001', '4780002', '4780003']);
    expect(parseCodes(4780000000011)).toEqual(['4780000000011']);
    const m = autoMapColumns(['Nomi', 'Shtrix-kod', 'Artikul'], fields);
    const r = ok(parseImportRow(buildRawRows([['h'], ['A', '111,222', 'ab-12']], 0, m)[0], SHOP));
    expect(r.barcode).toBe('111');
    expect(r.moreBarcodes).toEqual(['222']);
    expect(r.artikul).toBe('AB-12');
    // Qo'shimcha kodlar endi Product.barcodes[] ga (kassada skanerlanadi), qo'shimcha ustunga emas
    expect(r.barcodes).toEqual(['222']);
    expect(r.extra).toEqual([{ name: ARTIKUL_EXTRA, value: 'AB-12' }]);
    expect(r.extra.some((e) => e.name === EXTRA_BARCODES_EXTRA)).toBe(false);
  });

  it('rang/o\'lcham — tur: nom kengayadi, guruh kaliti asosiy nomdan (barqaror)', () => {
    const m = autoMapColumns(['Nomi', 'Rang', "O'lcham", 'Soni'], fields);
    const raw = buildRawRows([['h'], ['Futbolka', 'Qora', 'XL', 2], ['futbolka ', 'Oq', 'M', 1], ['Kepka', null, null, 1]], 0, m);
    const [a, b, c] = raw.map((x) => ok(parseImportRow(x, SHOP)));
    expect(a.name).toBe('Futbolka Qora / XL');
    expect(a.variantName).toBe('Qora / XL');
    expect(a.variantGroupId).toBe(variantGroupKey('Futbolka'));
    expect(b.variantGroupId).toBe(a.variantGroupId);
    expect(c.variantGroupId).toBeUndefined();
    expect(c.name).toBe('Kepka');
    // O'chirilgan bo'lsa — nom o'zgarmaydi
    expect(ok(parseImportRow(raw[0], { ...SHOP, variants: false })).name).toBe('Futbolka');
  });
});

describe('qayta importda mahsulotni topish', () => {
  const doc = (p: Partial<MatchDoc>): MatchDoc => ({ imei: 'SKU-1', name: 'X', ...p });

  it('kod → artikul (+tur) → nom; kodi bor qator nom bo\'yicha qidirilmaydi', () => {
    const idx = new ImportMatchIndex<MatchDoc>(SHOP);
    const byCode = doc({ imei: '4780001', barcode: '4780001', name: 'Sut' });
    const byArt = doc({ imei: 'SKU-2', name: 'Futbolka Qora / XL', variantName: 'Qora / XL', extraFields: [{ name: ARTIKUL_EXTRA, value: 'F-1' }] });
    const byName = doc({ imei: 'SKU-3', name: 'Non' });
    const more = doc({ imei: 'SKU-4', barcode: '999', name: 'Choy', extraFields: [{ name: EXTRA_BARCODES_EXTRA, value: '777, 888' }] });
    [byCode, byArt, byName, more].forEach((d) => idx.add(d));
    const row = (p: Partial<ParsedImportRow>): ParsedImportRow => ({ line: 2, name: 'Z', purchasePrice: 0, salePrice: 0, extra: [], ...p });

    expect(idx.find(row({ barcode: '4780001', name: 'Boshqa nom' }))).toEqual([byCode]);
    expect(idx.find(row({ barcode: '000', name: 'Non' }))).toEqual([]);
    expect(idx.find(row({ artikul: 'f-1', variantName: 'qora / xl' }))).toEqual([byArt]);
    expect(idx.find(row({ artikul: 'F-1', variantName: 'Oq / M' }))).toEqual([]);
    expect(idx.find(row({ name: '  non ' }))).toEqual([byName]);
    expect(idx.find(row({ barcode: '888' }))).toEqual([more]);
  });

  it('telefon do\'konida faqat IMEI/kod — nom bo\'yicha birlashtirilmaydi', () => {
    const phone: ImportContext = { phoneShop: true };
    const idx = new ImportMatchIndex<MatchDoc>(phone);
    idx.add(doc({ imei: 'SKU-9', name: 'iPhone 13' }));
    expect(idx.find({ line: 2, name: 'iPhone 13', purchasePrice: 0, salePrice: 0, extra: [] })).toEqual([]);
  });
});

describe('mijozlar va qarzlar', () => {
  it('sarlavhalar: BILLZ/rus/o\'zbek', () => {
    const rows = [['Mijozlar ro\'yxati'], ['Имя', 'Фамилия', 'Телефон', 'Долг', 'Комментарий']];
    expect(detectCustomerHeaderRow(rows)).toBe(1);
    expect(autoMapCustomerColumns(rows[1]).map((x) => (x.type === 'field' ? x.field : 'skip'))).toEqual(['name', 'surname', 'phone', 'debt', 'notes']);
    expect(autoMapCustomerColumns(['F.I.O.', 'Telefon raqami', 'Qarzi', 'Manzil']).map((x) => (x.type === 'field' ? x.field : 'skip')))
      .toEqual(['name', 'phone', 'debt', 'address']);
  });

  it('qator: telefon kanonik, qarz butun so\'m; xatolar', () => {
    const m = autoMapCustomerColumns(['Имя', 'Фамилия', 'Телефон', 'Долг', 'Срок']);
    const raw = buildCustomerRows([
      ['h'],
      ['Ali', 'Valiyev', 901234567, '1 250 000', '31.12.2026'],
      ['Vali', null, '+998 (91) 111-22-33', 0, null],
      ['Sami', null, '12345', null, null],
      [null, null, '+998901112233', null, null],
      ['Avans', null, '+998935554433', -5000, null],
    ], 0, m);
    const res = raw.map(parseCustomerRow);
    const a = res[0].ok ? res[0].row : null;
    expect(a).toMatchObject({ fullName: 'Ali Valiyev', phone: '+998 90 123 45 67', phoneKey: '901234567', debt: 1250000, dueDate: '2026-12-31' });
    expect(res[1].ok && res[1].row.debt).toBeUndefined();
    expect(res[1].ok && res[1].row.phone).toBe('+998 91 111 22 33');
    expect(res.slice(2).map((r) => (r.ok ? [] : r.issues.map((i) => i.code)))).toEqual([['phoneInvalid'], ['nameRequired'], ['debtInvalid']]);
  });

  it('fayl ichidagi takror telefon — ikkinchisi xato (qarz jimgina qo\'shilmaydi)', () => {
    const m = autoMapCustomerColumns(['Ism', 'Telefon', 'Qarz']);
    const raw = buildCustomerRows([['h'], ['A', '+998901234567', 100], ['B', '90 123 45 67', 200], ['C', '+998911234567', 300]], 0, m);
    const res = markPhoneDuplicates(raw.map(parseCustomerRow));
    expect(res.map((r) => r.ok)).toEqual([true, false, true]);
    expect(debtSummary(res.flatMap((r) => (r.ok ? [r.row] : [])))).toEqual({ count: 2, total: 400 });
  });

  it('telefon kaliti va qarz muddati', () => {
    expect(phoneKey('+998 90 123-45-67')).toBe('901234567');
    expect(phoneKey('12345')).toBeNull();
    const now = new Date(2026, 11, 19, 15, 0);
    expect(debtDueDate({}, 30, now).toISOString()).toBe('2027-01-18T00:00:00.000Z');
    expect(debtDueDate({ dueDate: '2026-12-01' }, 30, now).toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });
});
