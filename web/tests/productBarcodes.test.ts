/**
 * Qo'shimcha shtrix-kodlar (lib/productBarcodes.ts): ro'yxatni o'qish, «bir xil tovar» qoidasi, noyoblik va qidiruv.
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/productBarcodes.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose, { Types } from 'mongoose';
import {
  BARCODES_MAX, addedBarcodes, allBarcodesOf, findBarcodeConflict, isSameItem, mergeBarcodes, parseBarcodeList,
} from '@/lib/productBarcodes';
import { autoMapColumns, importFieldsFor, parseImportRow } from '@/lib/productImport';
import { codeMatches } from '@/lib/scanCode';

describe('parseBarcodeList', () => {
  it('qator / vergul / nuqta-vergul, bo\'shliqlar, takror va asosiy kod tashlanadi', () => {
    expect(parseBarcodeList('4780000000011\n 478 0000000028 ;4780000000011, 4780000000035', '4780000000035'))
      .toEqual({ ok: true, codes: ['4780000000011', '4780000000028'] });
    expect(parseBarcodeList(['A1', 'a1', ' ', 'B2'])).toEqual({ ok: true, codes: ['A1', 'a1', 'B2'] });
    expect(parseBarcodeList(null)).toEqual({ ok: true, codes: [] });
    expect(parseBarcodeList('')).toEqual({ ok: true, codes: [] });
  });
  it('chegaralar: 64 belgidan uzun, 20 tadan ko\'p — xato', () => {
    expect(parseBarcodeList('x'.repeat(65))).toEqual({ ok: false, error: 'tooLong' });
    expect(parseBarcodeList('x'.repeat(64)).ok).toBe(true);
    const many = Array.from({ length: BARCODES_MAX + 1 }, (_, i) => `C${i}`).join('\n');
    expect(parseBarcodeList(many)).toEqual({ ok: false, error: 'tooMany' });
  });
  it('allBarcodesOf / mergeBarcodes / addedBarcodes', () => {
    expect(allBarcodesOf({ barcode: 'A', barcodes: ['B', 'A', 'C'] })).toEqual(['A', 'B', 'C']);
    expect(allBarcodesOf({})).toEqual([]);
    expect(mergeBarcodes(['B'], ['A', 'B', 'C'], 'A')).toEqual(['B', 'C']);
    expect(addedBarcodes({ barcode: 'A', barcodes: ['B'] }, ['A', 'B', 'D'])).toEqual(['D']);
  });
});

describe('isSameItem', () => {
  const b1 = new Types.ObjectId();
  const b2 = new Types.ObjectId();
  it('o\'zi, bir xil itemCode, boshqa filialdagi bir xil nomli nusxa — bir tovar', () => {
    const id = new Types.ObjectId();
    expect(isSameItem({ _id: id, name: 'X', branchId: b1 }, { _id: String(id), name: 'Y', branchId: b1 })).toBe(true);
    expect(isSameItem({ name: 'Cola', itemCode: 'PRD-1', branchId: b1 }, { name: 'Coca', itemCode: 'PRD-1', branchId: b1 })).toBe(true);
    expect(isSameItem({ name: 'Cola  0.5', branchId: b1 }, { name: 'cola 0.5', branchId: b2 })).toBe(true);
  });
  it('shu filialdagi boshqa hujjat yoki boshqa nom — boshqa tovar', () => {
    expect(isSameItem({ name: 'Cola', branchId: b1 }, { name: 'Cola', branchId: b1 })).toBe(false);
    expect(isSameItem({ name: 'Cola', branchId: b1 }, { name: 'Fanta', branchId: b2 })).toBe(false);
    expect(isSameItem({ name: 'Cola', itemCode: 'A', branchId: b1 }, { name: 'Fanta', itemCode: 'B', branchId: b2 })).toBe(false);
  });
});

describe('import: «Qo\'shimcha shtrix-kodlar» ustuni', () => {
  const GENERAL = { phoneShop: false, businessType: 'general' };
  it('sarlavha taniladi (asosiy shtrix-kod ustuni bilan to\'qnashmaydi)', () => {
    const fields = importFieldsFor(GENERAL);
    expect(fields).toContain('barcodes');
    expect(autoMapColumns(['Nomi', 'Shtrix-kod', "Qo'shimcha shtrix-kodlar"], fields)).toEqual([
      { type: 'field', field: 'name' }, { type: 'field', field: 'barcode' }, { type: 'field', field: 'barcodes' },
    ]);
    expect(autoMapColumns(['Наименование', 'Штрихкод', 'Доп. штрихкоды'], fields)[2]).toEqual({ type: 'field', field: 'barcodes' });
  });
  it('qiymat ro\'yxatga o\'qiladi, asosiysi tashlanadi; son katakcha ham', () => {
    const r = parseImportRow({ line: 2, values: { name: 'Suv', barcode: '4780000000011', barcodes: '4780000000011; 4780000000028,4780000000035' }, extra: [] }, GENERAL);
    expect(r.ok && r.row.barcodes).toEqual(['4780000000028', '4780000000035']);
    const n = parseImportRow({ line: 3, values: { name: 'Suv', barcodes: 4780000000042 }, extra: [] }, GENERAL);
    expect(n.ok && n.row.barcodes).toEqual(['4780000000042']);
    const bad = parseImportRow({ line: 4, values: { name: 'Suv', barcodes: 'x'.repeat(70) }, extra: [] }, GENERAL);
    expect(bad.ok).toBe(false);
  });
});

describe('kassa: qo\'shimcha kod bilan topiladi', () => {
  it('codes ro\'yxatida (pos/page.tsx: imei, barcode, productId, ...barcodes)', () => {
    const p = { imei: 'SKU1', barcode: '4780000000011', productId: 'PRD-1', barcodes: ['4780000000028'] };
    const codes = [p.imei, p.barcode, p.productId, ...(p.barcodes ?? [])];
    expect(codeMatches(codes, '4780000000028')).toBe(true);
    expect(codeMatches(codes, '4780000000099')).toBe(false);
  });
});

const URI = process.env.MONGO_TEST_URI;

describe.skipIf(!URI)('findBarcodeConflict (MongoDB)', () => {
  let conn: mongoose.Connection;
  let Product: mongoose.Model<import('@/lib/models/tenant/Product').IProduct>;
  const b1 = new Types.ObjectId();
  const b2 = new Types.ObjectId();

  beforeAll(async () => {
    conn = await mongoose.createConnection(`${URI}/savora_barcodes_test_${Date.now()}`).asPromise();
    const { productSchema } = await import('@/lib/models/tenant/Product');
    Product = conn.model('Product', productSchema);
    await Product.init();
  });
  afterAll(async () => {
    await conn?.dropDatabase();
    await conn?.close();
  });

  const mk = (over: Record<string, unknown>) => Product.create({
    name: 'Cola', imei: `I${Math.random().toString(36).slice(2, 10)}`, purchasePrice: 1, salePrice: 2, branchId: b1, ...over,
  });

  it('boshqa tovarning asosiy yoki qo\'shimcha kodi — to\'qnashuv; o\'zi va filial nusxasi — yo\'q', async () => {
    const cola = await mk({ barcode: '111', barcodes: ['222', '333'] });
    await mk({ name: 'Cola', branchId: b2, barcode: '111', barcodes: ['222'] }); // filial nusxasi

    // Yangi boshqa tovar: qo'shimcha kod ham, asosiy kod ham band
    expect(await findBarcodeConflict(Product, ['333'], { name: 'Fanta', branchId: b1 })).toMatchObject({ code: '333', name: 'Cola', id: String(cola._id) });
    expect(await findBarcodeConflict(Product, ['999', '111'], { name: 'Fanta', branchId: b1 })).toMatchObject({ code: '111' });
    // Shu filialda shu nomli ikkinchi kartochka ham to'qnashadi
    expect(await findBarcodeConflict(Product, ['222'], { name: 'Cola', branchId: b1 })).not.toBeNull();
    // O'zi (tahrir) — to'qnashuv yo'q
    expect(await findBarcodeConflict(Product, ['111', '222', '333'], { _id: cola._id, name: 'Cola', branchId: b1 })).toBeNull();
    // Uchinchi filialga nusxa (kirim/ko'chirish) — boshqa filiallardagi bir xil nomli hujjatlar bir tovar
    expect(await findBarcodeConflict(Product, ['111', '222'], { name: 'Cola', branchId: new Types.ObjectId() })).toBeNull();
    expect(await findBarcodeConflict(Product, ['555'], { name: 'Fanta', branchId: b1 })).toBeNull();
    expect(await findBarcodeConflict(Product, [], { name: 'Fanta', branchId: b1 })).toBeNull();
  });

  it('itemCode bir xil — nomi boshqa bo\'lsa ham bir tovar; o\'chirilgan tovar hisobga olinmaydi', async () => {
    await mk({ name: 'Non', itemCode: 'PRD-NON', barcode: '700', branchId: b2 });
    expect(await findBarcodeConflict(Product, ['700'], { name: 'Non oq', itemCode: 'PRD-NON', branchId: b1 })).toBeNull();
    expect(await findBarcodeConflict(Product, ['700'], { name: 'Non oq', branchId: b1 })).not.toBeNull();
    const gone = await mk({ name: 'Eski', barcodes: ['800'] });
    await Product.updateOne({ _id: gone._id }, { $set: { deletedAt: new Date() } });
    expect(await findBarcodeConflict(Product, ['800'], { name: 'Yangi', branchId: b1 })).toBeNull();
  });

  it('qidiruv: qo\'shimcha kod bo\'yicha topiladi (lookupProductByScan / lookupBarcode shakli)', async () => {
    const p = await mk({ name: 'Choy', barcode: '901', barcodes: ['902'] });
    const hit = await Product.findOne({ $or: [{ barcode: { $in: ['902'] } }, { barcodes: { $in: ['902'] } }] }).lean();
    expect(String(hit?._id)).toBe(String(p._id));
  });
});
