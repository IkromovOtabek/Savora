/**
 * BILLZ'dan ko'chish — haqiqiy MongoDB bilan (server action'lar):
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/billzMigrationDb.test.ts
 *
 * Tekshiriladi: filiallar bo'yicha boshlang'ich qoldiq, turlar, bir nechta shtrix-kod, sinov (dryRun) hech narsa
 * yozmasligi, qayta import takrorlamasligi (idempotentlik), xato qatorlar, ombor qiymati; mijozlar telefon bo'yicha
 * topilishi, boshlang'ich qarz daftarga kassasiz yozilishi (tushum/kassa harakati yo'q), qayta importda takrorlanmasligi.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Types } from 'mongoose';
import { getDictionary } from '@/lib/i18n/dict';
import { autoMapColumns, buildRawRows, importFieldsFor, type RawImportRow } from '@/lib/productImport';
import { autoMapCustomerColumns, buildCustomerRows } from '@/lib/customerImport';
import type { Cell } from '@/lib/xlsxRead';

const URI = process.env.MONGO_TEST_URI;
const RUN = Math.random().toString(36).slice(2, 8);
const dbName = `billzmig_t_${RUN}`;
const dict = getDictionary('uz');

const ctl = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  models: null as any,
  user: { id: new Types.ObjectId().toString(), username: 'egasi', role: 'admin', dbName, organizationId: new Types.ObjectId().toString(), tokenVersion: 0 } as Record<string, unknown>,
  denied: new Set<string>(),
  features: { daftar: true } as Record<string, boolean>,
};

vi.mock('@/lib/tenantSession', () => ({
  getTenantSession: async () => ({
    user: ctl.user,
    org: { name: 'Test', slug: 'test', businessType: 'clothing' },
    features: new Proxy({}, { get: (_t, k: string) => (k in ctl.features ? ctl.features[k] : true) }),
    ...ctl.models,
  }),
}));
vi.mock('@/lib/i18n/server', () => ({ getI18n: async () => ({ locale: 'uz', d: dict }), getDict: async () => dict, getLocale: async () => 'uz' }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/permissionGuard', async (orig) => {
  const real = await orig<typeof import('@/lib/permissionGuard')>();
  const { permissionDeniedError } = await import('@/lib/permissions');
  return {
    ...real,
    checkPermission: async (_u: unknown, key: string) => (ctl.denied.has(key) ? permissionDeniedError(key as never) : null),
    userCan: async (_u: unknown, key: string) => !ctl.denied.has(key),
  };
});
vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }));
vi.mock('@/lib/onboarding', () => ({ markOnboardingStep: vi.fn(async () => {}) }));
vi.mock('@/lib/barcodeLookup', () => ({ rememberBarcodeNames: vi.fn(async () => {}) }));

const CTX = { phoneShop: false, businessType: 'clothing' };
const BRANCHES = ['Asosiy ombor', 'Chilonzor', 'Yunusobod'];

/** BILLZ «Товары» eksportiga o'xshash fayl: filial qoldiqlari alohida ustunda */
const PRODUCT_SHEET: Cell[][] = [
  ['Наименование', 'Артикул', 'Штрих-код', 'Категория', 'Бренд', 'Цвет', 'Размер', 'Цена поставки', 'Розничная цена', 'Оптовая цена', 'Остаток Chilonzor', 'Остаток Yunusobod'],
  ['Futbolka', 'F-1', '4780000000011, 4780000000099', 'Kiyim', 'Nike', 'Qora', 'XL', 50000, 90000, 80000, 3, 2],
  ['Futbolka', 'F-1', '4780000000028', 'Kiyim', 'Nike', 'Oq', 'M', 50000, 90000, 80000, null, 4],
  ['Kepka', 'K-7', null, 'Aksessuar', null, null, null, '20 000', '35 000', null, 5, 0],
  ['Sharf', null, null, null, null, null, null, 15000, 30000, null, 1, 1],
  ['Bo\'sh qoldiq', null, '4780000000035', null, null, null, null, 1000, 2000, null, 0, null],
  [null, 'X-1', '4780000000042', null, null, null, null, 1000, 2000, null, 1, 1],
  ['Yomon narx', null, '4780000000059', null, null, null, null, 'bepul', 2000, null, 1, 1],
];

function productRows(sheet: Cell[][] = PRODUCT_SHEET): RawImportRow[] {
  const mapping = autoMapColumns(sheet[0], importFieldsFor(CTX), BRANCHES);
  return buildRawRows(sheet, 0, mapping);
}

describe.skipIf(!URI)('BILLZ\'dan ko\'chish (MongoDB)', () => {
  let main: string, chil: string, yunus: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let productImport: typeof import('@/app/actions/productImport').importProductsBatchAction;
  let customerImport: typeof import('@/app/actions/customerImport').importCustomersBatchAction;

  beforeAll(async () => {
    process.env.MONGO_URI = URI;
    ctl.models = await (await import('@/lib/tenantDb')).getTenantModels(dbName);
    const { Branch } = ctl.models;
    main = String((await Branch.create({ name: 'Asosiy ombor', active: true, isMain: true }))._id);
    chil = String((await Branch.create({ name: 'Chilonzor', active: true }))._id);
    yunus = String((await Branch.create({ name: 'Yunusobod', active: true }))._id);
    productImport = (await import('@/app/actions/productImport')).importProductsBatchAction;
    customerImport = (await import('@/app/actions/customerImport')).importCustomersBatchAction;
  }, 30_000);

  afterAll(async () => {
    if (!ctl.models) return;
    await ctl.models.conn.dropDatabase().catch(() => {});
  });

  beforeEach(() => {
    ctl.user = { ...ctl.user, role: 'admin', branchId: undefined };
    ctl.denied = new Set();
    ctl.features = { daftar: true };
  });

  const stockByBranch = async () => {
    const all = await ctl.models.Product.find({}).lean();
    const out: Record<string, number> = {};
    for (const p of all) out[`${p.name}@${String(p.branchId) === chil ? 'C' : String(p.branchId) === yunus ? 'Y' : 'M'}`] = p.quantity - (p.soldQuantity ?? 0);
    return out;
  };

  describe('mahsulotlar', () => {
    it('sotilgan sana — dona «sotilgan» holatida, omborga/kassaga kirmaydi, qayta importda takrorlanmaydi', async () => {
      const sheet: Cell[][] = [
        ['Nomi', 'Shtrix-kod', 'Kelish narxi', 'Sotuv narxi', 'Sotilgan sana'],
        ['Eski telefon', '4789990000017', 1000000, 1500000, '2026-07-14'],
        ['Omborda', '4789990000024', 1000, 2000, null],
      ];
      const rows = buildRawRows(sheet, 0, autoMapColumns(sheet[0], importFieldsFor(CTX), BRANCHES));
      const res = await productImport({ duplicate: 'skip', rows });
      expect(res.ok && res.results.map((r) => [r.status, r.sold ?? false])).toEqual([['created', true], ['created', false]]);
      const sold = await ctl.models.Product.findOne({ barcode: '4789990000017' }).lean();
      expect(sold).toMatchObject({ status: 'sold', quantity: 1, soldQuantity: 1, trackQuantity: false });
      expect(sold.soldAt.toISOString()).toBe('2026-07-14T00:00:00.000Z');
      expect(sold.history.map((h: { action: string }) => h.action)).toEqual(['created', 'sold']);
      expect(await ctl.models.Product.findOne({ barcode: '4789990000024' }).lean()).toMatchObject({ status: 'in_stock' });
      expect(await ctl.models.Sale.countDocuments({})).toBe(0);
      const again = await productImport({ duplicate: 'skip', rows });
      expect(again.ok && again.results.map((r) => [r.status, r.reason])).toEqual([['skipped', 'duplicate'], ['skipped', 'duplicate']]);
      await ctl.models.Product.deleteMany({ barcode: { $in: ['4789990000017', '4789990000024'] } });
    });

    it('sinov (dryRun) — hech narsa yozilmaydi, natija haqiqiy import bilan bir xil', async () => {
      const res = await productImport({ duplicate: 'skip', rows: productRows(), dryRun: true, variants: true });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.results.map((r) => [r.line, r.status, r.reason ?? null, r.qty ?? null])).toEqual([
        [2, 'created', null, 5],
        [3, 'created', null, 4],
        [4, 'created', null, 5],
        [5, 'created', null, 2],
        [6, 'error', 'invalid', null],
        [7, 'error', 'invalid', null],
        [8, 'error', 'invalid', null],
      ]);
      expect(await ctl.models.Product.countDocuments({})).toBe(0);
      expect(await ctl.models.ProductCategory.countDocuments({})).toBe(0);
      expect(await ctl.models.Brand.countDocuments({})).toBe(0);
    });

    it('import: filiallar bo\'yicha qoldiq, turlar, shtrix-kodlar; kassa/sotuv yozuvi yo\'q', async () => {
      const res = await productImport({ duplicate: 'skip', rows: productRows(), variants: true });
      expect(res.ok && res.results.map((r) => r.status)).toEqual(['created', 'created', 'created', 'created', 'error', 'error', 'error']);

      expect(await stockByBranch()).toEqual({
        'Futbolka Qora / XL@C': 3,
        'Futbolka Qora / XL@Y': 2,
        'Futbolka Oq / M@Y': 4,
        'Kepka@C': 5,
        'Sharf@C': 1,
        'Sharf@Y': 1,
      });
      const all = await ctl.models.Product.find({}).lean();
      // Asosiy omborga hech narsa tushmadi — qoldiq faqat ko'rsatilgan filiallarda
      expect(all.some((p: { branchId: unknown }) => String(p.branchId) === main)).toBe(false);
      // Jami qoldiq va ombor qiymati (kelish narxi × qoldiq) — fayldagi bilan bir xil
      expect(all.reduce((s: number, p: { quantity: number }) => s + p.quantity, 0)).toBe(3 + 2 + 4 + 5 + 1 + 1);
      expect(all.reduce((s: number, p: { quantity: number; purchasePrice: number }) => s + p.quantity * p.purchasePrice, 0))
        .toBe(9 * 50000 + 5 * 20000 + 2 * 15000);

      const xl = all.filter((p: { name: string }) => p.name === 'Futbolka Qora / XL');
      const m = all.find((p: { name: string }) => p.name === 'Futbolka Oq / M');
      // Bitta tur guruhi; birinchi nusxada imei = shtrix-kod, ikkinchi filialda yangi SKU, o'sha shtrix-kod
      expect(new Set([...xl, m].map((p: { variantGroupId: string }) => p.variantGroupId)).size).toBe(1);
      expect(xl.map((p: { imei: string }) => p.imei).sort()[0]).toBe('4780000000011');
      expect(xl.every((p: { barcode: string }) => p.barcode === '4780000000011')).toBe(true);
      expect(xl.some((p: { imei: string }) => p.imei.startsWith('SKU-'))).toBe(true);
      expect(xl[0].extraFields).toEqual(expect.arrayContaining([{ name: 'Artikul', value: 'F-1' }]));
      expect(xl[0].barcodes).toEqual(['4780000000099']);
      expect(xl.every((p: { trackQuantity: boolean; wholesalePrice: number; salePrice: number }) => p.trackQuantity && p.wholesalePrice === 80000 && p.salePrice === 90000)).toBe(true);

      expect(await ctl.models.CashFlow.countDocuments({})).toBe(0);
      expect(await ctl.models.Sale.countDocuments({})).toBe(0);
    });

    it('qayta import (o\'tkazish) — hech narsa takrorlanmaydi, qoldiq o\'zgarmaydi', async () => {
      const before = await stockByBranch();
      const count = await ctl.models.Product.countDocuments({});
      const res = await productImport({ duplicate: 'skip', rows: productRows(), variants: true });
      expect(res.ok && res.results.slice(0, 4).map((r) => [r.status, r.reason])).toEqual([
        ['skipped', 'duplicate'], ['skipped', 'duplicate'], ['skipped', 'duplicate'], ['skipped', 'duplicate'],
      ]);
      expect(await ctl.models.Product.countDocuments({})).toBe(count);
      expect(await stockByBranch()).toEqual(before);
    });

    it('qoldiqqa qo\'shish rejimi — har filialga aynan fayldagi son qo\'shiladi', async () => {
      const sheet: Cell[][] = [PRODUCT_SHEET[0], PRODUCT_SHEET[3]]; // Kepka: Chilonzor 5
      const res = await productImport({ duplicate: 'restock', rows: productRows(sheet), variants: true });
      expect(res.ok && res.results[0]).toMatchObject({ status: 'restocked', qty: 5 });
      expect((await stockByBranch())['Kepka@C']).toBe(10);
    });

    it('qo\'shimcha shtrix-kod: u bo\'yicha qayta topiladi; boshqa tovarniki bo\'lsa — o\'tkaziladi', async () => {
      // Faqat qo'shimcha kod (…099) bilan kelgan qator — Futbolka XL ga to'ldiriladi, yangi tovar ochilmaydi
      const byExtra: Cell[][] = [PRODUCT_SHEET[0], ['Futbolka', 'F-1', '4780000000099', 'Kiyim', 'Nike', 'Qora', 'XL', 50000, 90000, 80000, 1, null]];
      const count = await ctl.models.Product.countDocuments({});
      const r1 = await productImport({ duplicate: 'restock', rows: productRows(byExtra), variants: true });
      expect(r1.ok && r1.results[0]).toMatchObject({ status: 'restocked' });
      expect(await ctl.models.Product.countDocuments({})).toBe(count);

      // Qatorning yangi kodi (…777) Futbolka XL ga qo'shimcha kod bo'lib qo'shiladi — yo'qolmaydi
      const extraNew: Cell[][] = [PRODUCT_SHEET[0], ['Futbolka', 'F-1', '4780000000099, 4780000000777', 'Kiyim', 'Nike', 'Qora', 'XL', 50000, 90000, 80000, 1, null]];
      const r2 = await productImport({ duplicate: 'restock', rows: productRows(extraNew), variants: true });
      expect(r2.ok && r2.results[0]).toMatchObject({ status: 'restocked' });
      const xl = await ctl.models.Product.findOne({ name: 'Futbolka Qora / XL', branchId: chil }).lean();
      expect(xl?.barcodes).toEqual(['4780000000099', '4780000000777']);

      // Qatordagi kodlar ikki xil tovarniki (Oq M asosiy + Qora XL qo'shimcha) — o'tkaziladi, hech narsa yozilmaydi
      const before = await stockByBranch();
      const taken: Cell[][] = [PRODUCT_SHEET[0], ['Futbolka', 'F-1', '4780000000028, 4780000000099', 'Kiyim', 'Nike', 'Oq', 'M', 50000, 90000, 80000, null, 1]];
      const r3 = await productImport({ duplicate: 'restock', rows: productRows(taken), variants: true });
      expect(r3.ok && r3.results[0]).toMatchObject({ status: 'skipped', reason: 'barcodeTaken' });
      expect(await stockByBranch()).toEqual(before);
    });

    it('yangi filialda paydo bo\'lgan qoldiq — o\'sha filialda nusxa ochiladi (boshqalariga tegilmaydi)', async () => {
      const sheet: Cell[][] = [
        ['Наименование', 'Артикул', 'Остаток Yunusobod', 'Цена поставки', 'Розничная цена'],
        ['Kepka', 'K-7', 6, 20000, 35000],
      ];
      const res = await productImport({ duplicate: 'skip', rows: productRows(sheet), variants: true });
      expect(res.ok && res.results[0]).toMatchObject({ status: 'created', qty: 6 });
      const s = await stockByBranch();
      expect([s['Kepka@C'], s['Kepka@Y']]).toEqual([10, 6]);
    });

    it('filial ko\'rsatilmagan qator: boshqa filialdagi tovar profil omborida qayta paydo bo\'lmaydi', async () => {
      const sheet: Cell[][] = [['Nomi', 'Soni', 'Narx'], ['Sharf', 4, 30000]];
      const res = await productImport({ duplicate: 'skip', rows: productRows(sheet) });
      expect(res.ok && res.results[0]).toMatchObject({ status: 'skipped', reason: 'dupOtherBranch' });
      expect(await ctl.models.Product.countDocuments({ branchId: main })).toBe(0);
    });

    it('filial xodimi boshqa filialga yoza olmaydi', async () => {
      ctl.user = { ...ctl.user, role: 'user', branchId: chil };
      const sheet: Cell[][] = [['Nomi', 'Soni', 'Filial'], ['Yangi tovar', 1, 'Yunusobod'], ['Yangi tovar 2', 1, 'Chilonzor']];
      const res = await productImport({ duplicate: 'skip', rows: productRows(sheet) });
      expect(res.ok && res.results.map((r) => [r.status, r.reason ?? null])).toEqual([['error', 'branchForbidden'], ['created', null]]);
    });

    it('huquqsiz — rad etiladi', async () => {
      ctl.denied.add('product.create');
      const res = await productImport({ duplicate: 'skip', rows: productRows() });
      expect(res.ok).toBe(false);
    });
  });

  describe('mijozlar va boshlang\'ich qarzlar', () => {
    let oldId: string;
    const SHEET: Cell[][] = [
      ['Имя', 'Телефон', 'Долг', 'Комментарий'],
      ['Ali Valiyev', '90 123 45 67', '1 500 000', 'eski mijoz'],
      ['Gulnora', 998911112233, 250000, null],
      ['Bekzod', '+998 93 000 00 01', null, 'qarzsiz'],
      ['Takror', '+998911112233', 999, null],
      ['Telefonsiz', null, 100, null],
      ['Avans', '+998935550000', -100, null],
    ];
    const rows = () => buildCustomerRows(SHEET, 0, autoMapCustomerColumns(SHEET[0]));

    beforeAll(async () => {
      // Eski formatdagi mavjud mijoz (bo'shliqsiz) — telefon dumidan topilishi kerak
      oldId = String((await ctl.models.Customer.create({ fullName: 'Ali (eski)', phone: '+998901234567' }))._id);
    });

    it('sinov — hech narsa yozilmaydi', async () => {
      const res = await customerImport({ rows: rows(), dueDays: 30, dryRun: true });
      expect(res.ok && res.results.map((r) => [r.status, r.debt ?? null])).toEqual([
        ['exists', 'created'], ['created', 'created'], ['created', null], ['error', null], ['error', null], ['error', null],
      ]);
      expect(await ctl.models.Customer.countDocuments({})).toBe(1);
      expect(await ctl.models.LedgerEntry.countDocuments({})).toBe(0);
    });

    it('import: mavjud mijoz o\'zgarmaydi, qarz daftarga kassasiz yoziladi', async () => {
      const res = await customerImport({ rows: rows(), dueDays: 30 });
      expect(res.ok && res.results.map((r) => [r.line, r.status, r.reason ?? null, r.debt ?? null])).toEqual([
        [2, 'exists', null, 'created'],
        [3, 'created', null, 'created'],
        [4, 'created', null, null],
        [5, 'error', 'invalid', null],
        [6, 'error', 'invalid', null],
        [7, 'error', 'invalid', null],
      ]);
      expect(await ctl.models.Customer.countDocuments({})).toBe(3);
      const old = await ctl.models.Customer.findById(oldId).lean();
      expect(old.fullName).toBe('Ali (eski)');

      const debts = await ctl.models.LedgerEntry.find({}).lean();
      expect(debts.reduce((s: number, e: { amount: number }) => s + e.amount, 0)).toBe(1_750_000);
      expect(debts.every((e: { type: string; status: string; paidAmount: number; openingImport: boolean }) =>
        e.type === 'given' && e.status === 'open' && e.paidAmount === 0 && e.openingImport === true)).toBe(true);
      const ali = debts.find((e: { amount: number }) => e.amount === 1_500_000);
      expect(String(ali.customerId)).toBe(oldId);
      expect(ali.personPhone).toBe('998901234567');
      // Tushum ham, kassa harakati ham yo'q
      expect(await ctl.models.CashFlow.countDocuments({})).toBe(0);
      expect(await ctl.models.Sale.countDocuments({})).toBe(0);
    });

    it('qayta import — mijoz ham, qarz ham takrorlanmaydi (o\'chirilgan qarz ham tiklanmaydi)', async () => {
      const g = await ctl.models.LedgerEntry.findOne({ amount: 250000 });
      await ctl.models.LedgerEntry.updateOne({ _id: g._id }, { $set: { deletedAt: new Date(), deletedBy: 'egasi' } });
      const res = await customerImport({ rows: rows(), dueDays: 30 });
      expect(res.ok && res.results.slice(0, 3).map((r) => [r.status, r.debt ?? null])).toEqual([['exists', 'exists'], ['exists', 'exists'], ['exists', null]]);
      expect(await ctl.models.Customer.countDocuments({})).toBe(3);
      expect(await ctl.models.LedgerEntry.find({}).setOptions({ withDeleted: true }).countDocuments()).toBe(2);
    });

    it('qarz to\'langanda — daftar orqali kassaga kiradi (sof foydaga kirmaydigan toifa), yozuv yopiladi', async () => {
      const { addLedgerPayment, DAFTAR_CASH_CATEGORY } = await import('@/lib/daftarOps');
      const e = await ctl.models.LedgerEntry.findOne({ amount: 1_500_000 }).lean();
      const r = await addLedgerPayment(ctl.user as never, ctl.models, dict.sales.daftar, { id: String(e._id), toKassa: true, kassaBranchId: chil });
      expect(r.ok).toBe(true);
      const flows = await ctl.models.CashFlow.find({}).lean();
      expect(flows.map((f: { type: string; amount: number; category: string }) => [f.type, f.amount, f.category])).toEqual([['income', 1_500_000, DAFTAR_CASH_CATEGORY]]);
      expect((await ctl.models.LedgerEntry.findById(e._id).lean()).status).toBe('returned');
    });

    it('daftar o\'chiq — mijozlar qo\'shiladi, qarz yozilmaydi', async () => {
      ctl.features = { daftar: false };
      const sheet: Cell[][] = [['Ism', 'Telefon', 'Qarz'], ['Dilshod', '+998977777777', 5000]];
      const res = await customerImport({ rows: buildCustomerRows(sheet, 0, autoMapCustomerColumns(sheet[0])), dueDays: 30 });
      expect(res.ok && res.results[0]).toMatchObject({ status: 'created', debt: 'disabled' });
      expect(await ctl.models.LedgerEntry.countDocuments({ personPhone: '998977777777' })).toBe(0);
    });

    it('bir raqam bazada ikki mijozda (aniq moslik yo\'q) — qator o\'tkaziladi; aniq moslik bo\'lsa — o\'sha mijoz', async () => {
      await ctl.models.Customer.create({ fullName: 'Egizak 1', phone: '+998-99-888-77-66' });
      await ctl.models.Customer.create({ fullName: 'Egizak 2', phone: '998998887766' });
      const sheet: Cell[][] = [['Ism', 'Telefon', 'Qarz'], ['Egizak', '99 888 77 66', 1000]];
      const send = () => customerImport({ rows: buildCustomerRows(sheet, 0, autoMapCustomerColumns(sheet[0])), dueDays: 30 });
      const res = await send();
      expect(res.ok && res.results[0]).toMatchObject({ status: 'error', reason: 'phoneAmbiguous' });
      expect(await ctl.models.LedgerEntry.countDocuments({ amount: 1000 })).toBe(0);
      // Sotuvdagi kabi: kanonik ko'rinishdagi aniq moslik ustun
      const exact = await ctl.models.Customer.create({ fullName: 'Egizak 3', phone: '+998 99 888 77 66' });
      const again = await send();
      expect(again.ok && again.results[0]).toMatchObject({ status: 'exists', debt: 'created' });
      expect(String((await ctl.models.LedgerEntry.findOne({ amount: 1000 }).lean()).customerId)).toBe(String(exact._id));
    });

    it('huquqsiz — rad etiladi', async () => {
      ctl.denied.add('customers.manage');
      const res = await customerImport({ rows: rows(), dueDays: 30 });
      expect(res.ok).toBe(false);
    });
  });
});
