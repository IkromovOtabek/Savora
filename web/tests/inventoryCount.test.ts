/**
 * Inventarizatsiya (sanoq): sof hisob (farq, qiymat, qo'llash rejasi) va haqiqiy MongoDB oqimi:
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/inventoryCount.test.ts
 * To'liq/qisman sanoq, skaner (+1, IMEI idempotent, kasrli birlik), sanoq paytida sotuv (delta qoidasi),
 * qo'llash (StockAdjustment hujjatlari, idempotent — ikki marta qo'llanmaydi, parallel bosish), bekor qilish,
 * variantlar, filial doirasi, huquqlar.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import mongoose, { Types } from 'mongoose';
import { aktTotals, bookStock, diffValue, isValidCount, lineDiff, netTotals, planApply } from '@/lib/inventoryCount/calc';

vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }));

describe('inventarizatsiya — sof hisob', () => {
  it('bookStock: sotuvda/tugagan/nuqsonli, xizmat', () => {
    expect(bookStock({ trackQuantity: true, quantity: 10, soldQuantity: 3, status: 'in_stock' })).toBe(7);
    expect(bookStock({ trackQuantity: true, quantity: 5, soldQuantity: 5, status: 'sold' })).toBe(0);
    expect(bookStock({ trackQuantity: false, status: 'in_stock' })).toBe(1);
    expect(bookStock({ trackQuantity: false, status: 'sold' })).toBe(0);
    expect(bookStock({ trackQuantity: true, quantity: 4, soldQuantity: 0, status: 'defective' })).toBe(0);
    expect(bookStock({ trackQuantity: true, quantity: 4, soldQuantity: 0, status: 'in_stock', kind: 'service' })).toBe(0);
    expect(bookStock({ trackQuantity: true, quantity: 2.5, soldQuantity: 0.3, status: 'in_stock' })).toBe(2.2);
    expect(bookStock(null)).toBe(0);
  });

  it('isValidCount: IMEI — 0/1, dona — butun, kg — 3 xona', () => {
    expect(isValidCount(0, { trackQuantity: false })).toBe(true);
    expect(isValidCount(1, { trackQuantity: false })).toBe(true);
    expect(isValidCount(2, { trackQuantity: false })).toBe(false);
    expect(isValidCount(3, { trackQuantity: true, unit: 'dona' })).toBe(true);
    expect(isValidCount(2.5, { trackQuantity: true, unit: 'dona' })).toBe(false);
    expect(isValidCount(2.555, { trackQuantity: true, unit: 'kg' })).toBe(true);
    expect(isValidCount(2.5555, { trackQuantity: true, unit: 'kg' })).toBe(false);
    expect(isValidCount(-1, { trackQuantity: true, unit: 'kg' })).toBe(false);
    expect(isValidCount(Number.NaN, { trackQuantity: true })).toBe(false);
  });

  it('lineDiff: sanalgan — bookQty ga nisbatan; sanalmagan — to\'liqda −qoldiq, qisman — null', () => {
    expect(lineDiff({ countedQty: 8, bookQty: 10 }, { full: true, liveQty: 7 })).toBe(-2);
    expect(lineDiff({ countedQty: 12, bookQty: 10 }, { full: false, liveQty: 3 })).toBe(2);
    expect(lineDiff({ countedQty: 0, bookQty: 1 }, { full: false, liveQty: 1 })).toBe(-1);
    expect(lineDiff({ countedQty: null }, { full: true, liveQty: 5 })).toBe(-5);
    expect(lineDiff({}, { full: true, liveQty: 0 })).toBe(0);
    expect(lineDiff({ countedQty: null }, { full: false, liveQty: 5 })).toBeNull();
    expect(lineDiff({ countedQty: 1.3, bookQty: 1.1 }, { full: true, liveQty: 0 })).toBe(0.2);
  });

  it('diffValue va aktTotals: qatorda butun so\'mga yaxlitlanadi, kamomad musbat', () => {
    expect(diffValue(-2, 1500)).toBe(-3000);
    expect(diffValue(0.335, 1999)).toBe(670);
    expect(diffValue(0, 1000)).toBe(0);
    expect(diffValue(3, 0)).toBe(0);
    const t = aktTotals([
      { diff: -2, costPrice: 1000, salePrice: 1500, counted: true },
      { diff: 3, costPrice: 200, salePrice: 300, counted: true },
      { diff: 0, costPrice: 50, salePrice: 60, counted: true },
      { diff: null, costPrice: 50, salePrice: 60, counted: false },
      { diff: -0.335, costPrice: 1999, salePrice: 2999, counted: true },
    ]);
    expect(t).toEqual({
      lines: 5, counted: 4, diffLines: 3,
      shortageQty: 2.335, surplusQty: 3,
      shortageCost: 2000 + 670, surplusCost: 600,
      shortageSale: 3000 + 1005, surplusSale: 900,
    });
    expect(netTotals(t)).toEqual({ cost: 600 - 2670, sale: 900 - 4005 });
  });

  it('planApply: kamomad qoldiqqacha qisqaradi, IMEI ortiqcha — skip', () => {
    const p = { trackQuantity: true, quantity: 10, soldQuantity: 7, status: 'in_stock' };
    expect(planApply(-2, p)).toEqual({ kind: 'shortage', qty: 2, clamped: false });
    expect(planApply(-5, p)).toEqual({ kind: 'shortage', qty: 3, clamped: true });
    expect(planApply(4, p)).toEqual({ kind: 'surplus', qty: 4 });
    expect(planApply(4, { ...p, quantity: 7, status: 'sold' })).toEqual({ kind: 'surplus', qty: 4 });
    expect(planApply(-1, { ...p, quantity: 7, status: 'sold' })).toEqual({ kind: 'skip' });
    expect(planApply(1, { trackQuantity: false, status: 'sold' })).toEqual({ kind: 'skip' });
    expect(planApply(-1, { trackQuantity: false, status: 'in_stock' })).toEqual({ kind: 'shortage', qty: 1, clamped: false });
    expect(planApply(0, p)).toEqual({ kind: 'none' });
    expect(planApply(-1, null)).toEqual({ kind: 'skip' });
  });
});

const URI = process.env.MONGO_TEST_URI;

describe.skipIf(!URI)('inventarizatsiya oqimi (MongoDB)', () => {
  let conn: mongoose.Connection;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let m: any;
  let ops: typeof import('@/lib/inventoryCount/ops');
  let reserveStock: typeof import('@/lib/stock').reserveStock;
  let d: import('@/lib/i18n/dict').Dict;
  let features: import('@/lib/features').OrgFeatures;
  type PK = import('@/lib/permissions').PermissionKey;

  const b1 = new Types.ObjectId();
  const b2 = new Types.ObjectId();
  const user = (username: string, role: 'admin' | 'user' = 'user', branchId: Types.ObjectId = b1) =>
    ({ id: new Types.ObjectId().toString(), username, role, tokenVersion: 0, dbName: 'test', organizationId: 'org', ...(role === 'user' ? { branchId: String(branchId) } : {}) });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ctx = (u: ReturnType<typeof user>, perms: PK[], feat?: Partial<import('@/lib/features').OrgFeatures>): any => ({ user: u, m, perms: new Set(perms), features: { ...features, ...feat }, d });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let admin: any, counter: any, otherBranch: any, viewer: any;

  const P: Record<string, string> = {};
  let catA: string;
  const stock = async (id: string) => bookStock(await m.Product.findById(id).lean());
  const mk = (over: Record<string, unknown>) => m.Product.create({
    productId: `PRD-${Math.random().toString(36).slice(2, 9).toUpperCase()}`,
    imei: `SKU-${Math.random().toString(36).slice(2, 10)}`, purchasePrice: 0, salePrice: 0, branchId: b1, status: 'in_stock',
    trackQuantity: true, soldQuantity: 0, quantity: 1, ...over,
  });

  beforeAll(async () => {
    conn = await mongoose.createConnection(`${URI}/savora_invcount_test_${Date.now()}`).asPromise();
    const s = {
      Product: (await import('@/lib/models/tenant/Product')).productSchema,
      Branch: (await import('@/lib/models/tenant/Branch')).branchSchema,
      StockAdjustment: (await import('@/lib/models/tenant/StockAdjustment')).stockAdjustmentSchema,
      InventoryCount: (await import('@/lib/models/tenant/InventoryCount')).inventoryCountSchema,
      InventoryCountLine: (await import('@/lib/models/tenant/InventoryCountLine')).inventoryCountLineSchema,
      ProductCategory: (await import('@/lib/models/tenant/ProductCategory')).productCategorySchema,
    };
    m = Object.fromEntries(Object.entries(s).map(([k, schema]) => [k, conn.model(k, schema as mongoose.Schema)]));
    await Promise.all(Object.values(m).map((M) => (M as mongoose.Model<unknown>).init()));
    ops = await import('@/lib/inventoryCount/ops');
    reserveStock = (await import('@/lib/stock')).reserveStock;
    d = (await import('@/lib/i18n/dict')).getDictionary('uz');
    const { resolveOrgFeatures } = await import('@/lib/features');
    const { PERMISSION_KEYS } = await import('@/lib/permissions');
    features = resolveOrgFeatures({ plan: { tier: 'pro', maxFilial: 3, maxUsers: 10 }, businessType: 'retail' });
    features = { ...features, inventory: true };
    admin = ctx(user('egasi', 'admin'), [...PERMISSION_KEYS]);
    counter = ctx(user('sanovchi'), ['inventory.view', 'inventory.count']);
    viewer = ctx(user('korar'), ['inventory.view']);
    otherBranch = ctx(user('boshqa', 'user', b2), ['inventory.view', 'inventory.count', 'inventory.apply']);

    await m.Branch.create([{ _id: b1, name: 'Markaz', active: true, isMain: true }, { _id: b2, name: 'Chilonzor', active: true }]);
    const cat = await m.ProductCategory.create({ name: 'Ichimlik', createdBy: 'egasi' });
    catA = String(cat._id);
    const cola = await mk({ name: 'Cola 1L', barcode: '4780000000017', quantity: 10, purchasePrice: 8000, salePrice: 10000, categoryId: cat._id, category: 'Ichimlik' });
    const suv = await mk({ name: 'Suv', barcode: '4780000000024', quantity: 20, purchasePrice: 2000, salePrice: 3000, categoryId: cat._id, category: 'Ichimlik' });
    const un = await mk({ name: 'Un', unit: 'kg', quantity: 50, purchasePrice: 7000, salePrice: 9000 });
    const tel = await mk({ name: 'iPhone 13', trackQuantity: false, imei: '356789012345678', purchasePrice: 6000000, salePrice: 7000000 });
    const tel2 = await mk({ name: 'iPhone 14', trackQuantity: false, imei: '356789012345679', purchasePrice: 8000000, salePrice: 9000000 });
    const ko1 = await mk({ name: "Ko'ylak", variantGroupId: 'g1', variantName: 'Qizil / M', barcode: '2000000000015', quantity: 4, purchasePrice: 50000, salePrice: 90000 });
    const ko2 = await mk({ name: "Ko'ylak", variantGroupId: 'g1', variantName: "Ko'k / L", barcode: '2000000000022', quantity: 3, purchasePrice: 50000, salePrice: 90000 });
    const xiz = await mk({ name: 'Yetkazish', kind: 'service', trackQuantity: false, barcode: '9999' });
    const tugagan = await mk({ name: 'Tugagan', barcode: '4780000000031', quantity: 2, soldQuantity: 2, status: 'sold', purchasePrice: 1000, salePrice: 1500 });
    const boshqa = await mk({ name: 'Cola 1L', barcode: '4780000000017', quantity: 5, branchId: b2, purchasePrice: 8000, salePrice: 10000 });
    Object.assign(P, {
      cola: String(cola._id), suv: String(suv._id), un: String(un._id), tel: String(tel._id), tel2: String(tel2._id),
      ko1: String(ko1._id), ko2: String(ko2._id), xiz: String(xiz._id), tugagan: String(tugagan._id), boshqa: String(boshqa._id),
    });
  });

  afterAll(async () => {
    await conn?.dropDatabase();
    await conn?.close();
  });

  let fullId: string;

  it('huquq va modul: ko\'ruvchi sanoq ocha olmaydi, modul o\'chiq — rad', async () => {
    expect(await ops.createCount(viewer, { type: 'full' })).toMatchObject({ ok: false, code: 'noPermission', status: 403 });
    expect(await ops.createCount(ctx(user('x'), ['inventory.count'], { inventory: false }), { type: 'full' })).toMatchObject({ ok: false, code: 'moduleOff' });
    // Admin filialsiz — filial majburiy
    expect(await ops.createCount(admin, { type: 'full' })).toMatchObject({ ok: false, code: 'branchNotFound' });
    // Filial xodimi boshqa filialni so'rasa — rad
    expect(await ops.createCount(counter, { type: 'full', branchId: String(b2) })).toMatchObject({ ok: false, code: 'branchNotFound' });
  });

  it("to'liq sanoq: yaratish → boshlash (surat), ikkinchi ochiq sanoq — rad", async () => {
    const c = await ops.createCount(counter, { type: 'full', note: 'oy oxiri' });
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    fullId = c.data.count.id;
    expect(c.data.count).toMatchObject({ status: 'draft', type: 'full', branchName: 'Markaz', docNo: 'INV-0001' });
    const dup = await ops.createCount(admin, { type: 'partial', branchId: String(b1) });
    expect(dup).toMatchObject({ ok: false, code: 'openExists' });

    // Sanash boshlanmagan sanoqda — rad
    expect(await ops.countLine(counter, { countId: fullId, code: '4780000000017', mode: 'add' })).toMatchObject({ ok: false, code: 'badState' });

    const s = await ops.startCount(counter, fullId);
    expect(s).toMatchObject({ ok: true, data: { lines: 7 } }); // xizmat va tugagan (qoldiq 0) — qatorsiz; b2 dagisi yo'q
    expect(await ops.startCount(counter, fullId)).toMatchObject({ ok: false, code: 'badState' });
    const v = await ops.getCount(counter, fullId);
    if (!v.ok) throw new Error(v.error);
    const cola = v.data.lines.find((l) => l.productId === P.cola)!;
    expect(cola).toMatchObject({ expectedQty: 10, countedQty: null, liveQty: 10, diff: -10, costPrice: null, salePrice: 10000 });
    // counter'da kelish narxi huquqi yo'q — akt qiymati kelish narxida 0
    expect(v.data.canViewCost).toBe(false);
    expect(v.data.akt.shortageCost).toBe(0);
  });

  it('skaner: +1 (atomik, parallel), IMEI idempotent, kasrli qo\'lda, xizmat — rad, boshqa filial kodi — topilmaydi', async () => {
    // Parallel 5 ta skaner (ikki qurilma) — 5 bo'ladi
    const rs = await Promise.all(Array.from({ length: 5 }, () => ops.countLine(counter, { countId: fullId, code: '4780000000017', mode: 'add' })));
    expect(rs.every((r) => r.ok)).toBe(true);
    let v = await ops.getCount(counter, fullId, { q: 'cola' });
    if (!v.ok) throw new Error(v.error);
    expect(v.data.lines[0]).toMatchObject({ countedQty: 5, bookQty: 10, diff: -5 });

    // Klaviatura tartibi adashgan (kirill) — raqamlar bir xil; IMEI qayta skanerlash 2 bo'lmaydi
    const t1 = await ops.countLine(counter, { countId: fullId, code: '356789012345678', mode: 'add' });
    const t2 = await ops.countLine(counter, { countId: fullId, code: ' 356789012345678 ', mode: 'add' });
    expect(t1).toMatchObject({ ok: true, data: { already: false, line: { countedQty: 1, diff: 0 } } });
    expect(t2).toMatchObject({ ok: true, data: { already: true, line: { countedQty: 1 } } });
    expect(await ops.countLine(counter, { countId: fullId, productId: P.tel, mode: 'set', qty: 2 })).toMatchObject({ ok: false, code: 'badQty' });

    // Kasrli birlik: 48.25 kg; dona mahsulotda kasr — rad
    expect(await ops.countLine(counter, { countId: fullId, productId: P.un, mode: 'set', qty: 48.25 })).toMatchObject({ ok: true, data: { line: { countedQty: 48.25, diff: -1.75 } } });
    expect(await ops.countLine(counter, { countId: fullId, productId: P.suv, mode: 'set', qty: 2.5 })).toMatchObject({ ok: false, code: 'badQty' });
    expect(await ops.countLine(counter, { countId: fullId, code: '9999', mode: 'add' })).toMatchObject({ ok: false, code: 'productNotFound' });
    expect(await ops.countLine(counter, { countId: fullId, productId: P.xiz, mode: 'add' })).toMatchObject({ ok: false, code: 'notCountable' });
    expect(await ops.countLine(counter, { countId: fullId, productId: P.boshqa, mode: 'add' })).toMatchObject({ ok: false, code: 'productNotFound' });
    // Boshqa filial xodimi bu sanoqni ko'rmaydi
    expect(await ops.countLine(otherBranch, { countId: fullId, code: '4780000000017', mode: 'add' })).toMatchObject({ ok: false, code: 'countNotFound' });

    // Variantlar — alohida qatorlar; tugagan (qoldiq 0) tovar skanerlansa qator qo'shiladi (ortiqcha)
    // opId: javob kelmay qayta yuborilgan «add» ikki marta qo'shilmaydi (ketma-ket ham, parallel ham);
    // turli opId'lar parallel — ikkalasi ham qo'shiladi. Natija: 1 + 1 + 2 = 4
    const ko = (opId: string) => ops.countLine(counter, { countId: fullId, code: '2000000000015', mode: 'add', opId });
    const o1 = await ko('op-aaaa-0001');
    const o1b = await ko('op-aaaa-0001');
    expect(o1).toMatchObject({ ok: true, data: { already: false, line: { countedQty: 1 } } });
    expect(o1b).toMatchObject({ ok: true, data: { already: true, line: { countedQty: 1 } } });
    const same = await Promise.all([ko('op-bbbb-0002'), ko('op-bbbb-0002'), ko('op-bbbb-0002')]);
    expect(same.every((r) => r.ok)).toBe(true);
    expect(same.filter((r) => r.ok && !r.data.already)).toHaveLength(1);
    const diffOps = await Promise.all([ko('op-cccc-0003'), ko('op-dddd-0004')]);
    expect(diffOps.every((r) => r.ok && !r.data.already)).toBe(true);
    expect(await ko('x')).toMatchObject({ ok: false, code: 'badInput' });
    const koLine = await ko('op-aaaa-0001');
    expect(koLine).toMatchObject({ ok: true, data: { already: true, line: { countedQty: 4 } } });
    await ops.countLine(counter, { countId: fullId, code: '2000000000022', mode: 'set', qty: 5 });
    const tg = await ops.countLine(counter, { countId: fullId, code: '4780000000031', mode: 'add' });
    expect(tg).toMatchObject({ ok: true, data: { line: { expectedQty: 0, countedQty: 1, diff: 1 } } });

    // Suv: 20 ta, sanaldi 20 → keyin xato tuzatildi 19
    await ops.countLine(counter, { countId: fullId, productId: P.suv, mode: 'set', qty: 20 });
    await ops.countLine(counter, { countId: fullId, productId: P.suv, mode: 'set', qty: 19 });
    // Sanalganni qaytarish (null) — sanalmagan
    await ops.countLine(counter, { countId: fullId, productId: P.tel2, mode: 'set', qty: 1 });
    await ops.countLine(counter, { countId: fullId, productId: P.tel2, mode: 'set', qty: null });
    v = await ops.getCount(counter, fullId, { filter: 'uncounted' });
    if (!v.ok) throw new Error(v.error);
    expect(v.data.lines.map((l) => l.name)).toEqual(['iPhone 14']);
    v = await ops.getCount(counter, fullId, { filter: 'diff' });
    if (!v.ok) throw new Error(v.error);
    expect(v.data.lines.map((l) => `${l.name}${l.variantName ? ` ${l.variantName}` : ''}:${l.diff}`).sort()).toEqual([
      'Cola 1L:-5', "Ko'ylak Ko'k / L:2", 'Suv:-1', 'Tugagan:1', 'Un:-1.75', 'iPhone 14:-1',
    ].sort());
  });

  it('sanoq paytida sotuv: farq sanagan paytdagi qoldiqqa nisbatan, qo\'llash delta', async () => {
    // Cola sanaldi (5, hisobda 10) → keyin 3 ta sotildi (hisobda 7, javonda 2) → qo'llashda −5 → 2 qoladi
    const sold = await reserveStock(m.Product, P.cola, 3);
    expect(sold).toBeTruthy();
    // Suv: sanalgandan keyin 4 ta sotildi
    await reserveStock(m.Product, P.suv, 4);
    // Sanalmagan iPhone 14 sotildi — to'liq sanoqda ham kamomad bo'lmaydi (hozir qoldiq 0)
    await reserveStock(m.Product, P.tel2, 1);
    const v = await ops.getCount(admin, fullId);
    if (!v.ok) throw new Error(v.error);
    const by = (id: string) => v.data.lines.find((l) => l.productId === id)!;
    expect(by(P.cola)).toMatchObject({ diff: -5, liveQty: 7, moved: true });
    expect(by(P.tel2)).toMatchObject({ diff: 0, liveQty: 0 });
    // Admin — kelish narxi ko'rinadi. Kamomad: cola 5×8000, suv 1×2000, un 1.75×7000; ortiqcha: ko'k/L 2×50000, tugagan 1×1000
    expect(v.data.akt).toMatchObject({
      shortageCost: 40000 + 2000 + 12250, surplusCost: 100000 + 1000,
      shortageSale: 50000 + 3000 + 15750, surplusSale: 180000 + 1500,
      diffLines: 5,
    });
  });

  it("qo'llash: huquqsiz — rad; parallel ikki bosish — bir marta; takror — o'zgarmaydi", async () => {
    expect(await ops.applyCount(counter, fullId)).toMatchObject({ ok: false, code: 'noPermission' });
    const before = { cola: await stock(P.cola), suv: await stock(P.suv), un: await stock(P.un), ko2: await stock(P.ko2), tg: await stock(P.tugagan) };
    expect(before).toEqual({ cola: 7, suv: 16, un: 50, ko2: 3, tg: 0 });

    const [a, b] = await Promise.all([ops.applyCount(admin, fullId), ops.applyCount(admin, fullId)]);
    const oks = [a, b].filter((r) => r.ok);
    expect(oks.length).toBeGreaterThanOrEqual(1);
    // ikkinchisi — 'locked' yoki alreadyApplied; ombor bir marta o'zgaradi
    for (const r of [a, b]) if (!r.ok) expect(r.code).toBe('locked');

    expect(await stock(P.cola)).toBe(2);
    expect(await stock(P.suv)).toBe(15);
    expect(await stock(P.un)).toBe(48.25);
    expect(await stock(P.ko1)).toBe(4);
    expect(await stock(P.ko2)).toBe(5);
    expect(await stock(P.tugagan)).toBe(1);
    expect((await m.Product.findById(P.tugagan).lean()).status).toBe('in_stock');
    expect(await stock(P.tel)).toBe(1);
    expect((await m.Product.findById(P.tel2).lean()).status).toBe('sold');

    const again = await ops.applyCount(admin, fullId);
    expect(again).toMatchObject({ ok: true, data: { alreadyApplied: true } });
    expect(await stock(P.cola)).toBe(2);

    const v = await ops.getCount(admin, fullId);
    if (!v.ok) throw new Error(v.error);
    expect(v.data.status).toBe('completed');
    expect(v.data.writeOffNo).toMatch(/^HC-/);
    expect(v.data.surplusNo).toMatch(/^OR-/);
    expect(v.data.akt).toMatchObject({ shortageCost: 54250, surplusCost: 101000, shortageSale: 68750, surplusSale: 181500 });

    // Ombor hujjatlari aktga mos: kamomad hisobdan chiqarish (inventory), ortiqcha (surplus)
    const wo = await m.StockAdjustment.findOne({ type: 'writeoff', reason: 'inventory' }).lean();
    expect(wo.totalCost).toBe(54250);
    expect(wo.items.map((i: { name: string; qty: number }) => `${i.name}:${i.qty}`).sort()).toEqual(['Cola 1L:5', 'Suv:1', 'Un:1.75'].sort());
    const sp = await m.StockAdjustment.findOne({ type: 'surplus' }).lean();
    expect(sp.totalCost).toBe(101000);
    expect(String(sp.branchId)).toBe(String(b1));
    expect(await m.StockAdjustment.countDocuments({})).toBe(2);

    // Yakunlangan sanoqda sanash va bekor qilish — rad; ochiq kalit bo'shadi (yangi sanoq ochiladi)
    expect(await ops.countLine(counter, { countId: fullId, code: '4780000000017', mode: 'add' })).toMatchObject({ ok: false, code: 'badState' });
    expect(await ops.cancelCount(admin, fullId)).toMatchObject({ ok: false, code: 'badState' });
  });

  it("qisman sanoq: faqat sanalgan qator o'zgaradi; turkumdan tashqari — rad", async () => {
    const c = await ops.createCount(admin, { type: 'partial', branchId: String(b1), categoryIds: [catA] });
    if (!c.ok) throw new Error(c.error);
    const s = await ops.startCount(admin, c.data.count.id);
    expect(s).toMatchObject({ ok: true, data: { lines: 2 } });
    expect(await ops.countLine(admin, { countId: c.data.count.id, productId: P.un, mode: 'set', qty: 1 })).toMatchObject({ ok: false, code: 'outOfScope' });
    // Faqat Suv sanaldi (15 → 14); Cola sanalmadi — o'zgarmaydi
    await ops.countLine(admin, { countId: c.data.count.id, productId: P.suv, mode: 'set', qty: 14 });
    const colaBefore = await stock(P.cola);
    const r = await ops.applyCount(admin, c.data.count.id);
    expect(r.ok).toBe(true);
    expect(await stock(P.suv)).toBe(14);
    expect(await stock(P.cola)).toBe(colaBefore);
    if (r.ok) expect(r.data.count.totals).toMatchObject({ lines: 2, counted: 1, diffLines: 1, shortageQty: 1, surplusQty: 0 });
  });

  it("faqat skanerlanganlar (qisman, qamrovsiz) va IMEI kamomad → nuqsonli; qoldiqdan ortiq kamomad qisqaradi", async () => {
    const c = await ops.createCount(admin, { type: 'partial', branchId: String(b1) });
    if (!c.ok) throw new Error(c.error);
    const id = c.data.count.id;
    expect(await ops.startCount(admin, id)).toMatchObject({ ok: true, data: { lines: 0 } });
    // iPhone 13 topilmadi (0)
    await ops.countLine(admin, { countId: id, productId: P.tel, mode: 'set', qty: 0 });
    // Cola: hisobda 2, sanaldi 0 → keyin 2 ta sotildi → qo'llashda qoldiq 0 — kamomad qisqaradi (manfiy bo'lmaydi)
    await ops.countLine(admin, { countId: id, productId: P.cola, mode: 'set', qty: 0 });
    await reserveStock(m.Product, P.cola, 2);
    const r = await ops.applyCount(admin, id);
    expect(r.ok).toBe(true);
    const tel = await m.Product.findById(P.tel).lean();
    expect(tel.status).toBe('defective');
    expect(await stock(P.cola)).toBe(0);
    const v = await ops.getCount(admin, id);
    if (!v.ok) throw new Error(v.error);
    const cola = v.data.lines.find((l) => l.productId === P.cola)!;
    expect(cola).toMatchObject({ diff: 0, clamped: true });
    expect(v.data.akt).toMatchObject({ shortageQty: 1, shortageCost: 6000000, surplusQty: 0 });
  });

  it("bekor qilingan sanoq omborga hech narsa yozmaydi", async () => {
    const c = await ops.createCount(counter, { type: 'full' });
    if (!c.ok) throw new Error(c.error);
    const id = c.data.count.id;
    await ops.startCount(counter, id);
    await ops.countLine(counter, { countId: id, productId: P.suv, mode: 'set', qty: 1 });
    const snap = await m.Product.find({ branchId: b1 }).select('quantity soldQuantity status').lean();
    const docs = await m.StockAdjustment.countDocuments({});
    // O'zi ochgan sanoqni «inventory.count» bilan bekor qila oladi
    expect(await ops.cancelCount(counter, id)).toMatchObject({ ok: true, data: { count: { status: 'cancelled' } } });
    expect(await ops.applyCount(admin, id)).toMatchObject({ ok: false, code: 'badState' });
    expect(await ops.countLine(counter, { countId: id, productId: P.suv, mode: 'add' })).toMatchObject({ ok: false, code: 'badState' });
    expect(await m.Product.find({ branchId: b1 }).select('quantity soldQuantity status').lean()).toEqual(snap);
    expect(await m.StockAdjustment.countDocuments({})).toBe(docs);
    // Yopilgach shu filialda yangi sanoq ochiladi
    const n = await ops.createCount(counter, { type: 'partial' });
    expect(n.ok).toBe(true);
    if (n.ok) expect((await ops.cancelCount(viewer, n.data.count.id))).toMatchObject({ ok: false, code: 'noPermission' });
  });

  it("ro'yxat: filial doirasi va progress", async () => {
    const all = await ops.listCounts(admin);
    if (!all.ok) throw new Error(all.error);
    expect(all.data.total).toBe(5);
    const other = await ops.listCounts(otherBranch);
    if (!other.ok) throw new Error(other.error);
    expect(other.data.total).toBe(0);
    const open = await ops.listCounts(counter, { open: true });
    if (!open.ok) throw new Error(open.error);
    expect(open.data.items.map((i) => i.status)).toEqual(['draft']);
  });
  it("hisobot: davrdagi yakunlangan sanoqlar, jami = qatorlar yig'indisi, filial doirasi", async () => {
    const from = new Date(Date.now() - 86400000), to = new Date(Date.now() + 86400000);
    const r = await ops.reportCounts(admin, { from, to });
    if (!r.ok) throw new Error(r.error);
    expect(r.data.items.every((i) => i.status === 'completed')).toBe(true);
    expect(r.data.items.map((i) => i.id)).toContain(fullId);
    const full = r.data.items.find((i) => i.id === fullId)!;
    expect(full.totals).toMatchObject({ shortageCost: 54250, surplusCost: 101000, shortageSale: 68750, surplusSale: 181500 });
    const keys = ['shortageCost', 'surplusCost', 'shortageSale', 'surplusSale', 'lines', 'counted'] as const;
    for (const k of keys) expect(r.data.sum[k]).toBe(r.data.items.reduce((a, i) => a + (i.totals?.[k] ?? 0), 0));
    // ko'ruvchida kelish narxi huquqi yo'q — tannarx summalari yashiriladi, sotuv narxidagisi qoladi
    const vr = await ops.reportCounts(viewer, { from, to });
    if (!vr.ok) throw new Error(vr.error);
    expect(vr.data.canViewCost).toBe(false);
    expect(vr.data.sum).toMatchObject({ shortageCost: 0, surplusCost: 0, shortageSale: r.data.sum.shortageSale });
    const other = await ops.reportCounts(otherBranch, { from, to });
    if (!other.ok) throw new Error(other.error);
    expect(other.data.items).toHaveLength(0);
    const past = await ops.reportCounts(admin, { from: new Date(2000, 0, 1), to: new Date(2000, 1, 1) });
    expect(past.ok && past.data.items.length).toBe(0);
  });
});
