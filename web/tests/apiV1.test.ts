/**
 * Ochiq REST API v1 + webhook navbati — haqiqiy MongoDB bilan:
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/apiV1.test.ts
 * Kalit (xesh, bekor qilish, scope, limit), do'kon izolyatsiyasi (A kaliti B ma'lumotini HECH QACHON ko'rmaydi),
 * kursor sahifalash, mijoz yaratish, sotuvlar, onlayn buyurtma (mavjud e-commerce oqimi), outbox (imzo, qayta urinish,
 * yakuniy xato, manzilni o'chirish), mahsulot/sotuv hodisalari.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Types } from 'mongoose';

vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }));
vi.mock('@/lib/push', () => ({ pushToShop: vi.fn(async () => 1) }));
vi.mock('@/lib/telegram', () => ({ sendTelegramTo: vi.fn(async () => true), tgEscape: (v: unknown) => String(v) }));

const URI = process.env.MONGO_TEST_URI;
const RUN = Math.random().toString(36).slice(2, 8);
const BASE = 'https://savora.test/api/v1';

describe.skipIf(!URI)('REST API v1 (MongoDB)', () => {
  let master: Awaited<ReturnType<typeof import('@/lib/masterDb').getMasterModels>>;
  let A: Awaited<ReturnType<typeof import('@/lib/tenantDb').getTenantModels>>;
  let B: Awaited<ReturnType<typeof import('@/lib/tenantDb').getTenantModels>>;
  let keys: typeof import('@/lib/api/keys');
  let routes: {
    me: typeof import('@/app/api/v1/me/route');
    products: typeof import('@/app/api/v1/products/route');
    stock: typeof import('@/app/api/v1/stock/route');
    customers: typeof import('@/app/api/v1/customers/route');
    sales: typeof import('@/app/api/v1/sales/route');
    orders: typeof import('@/app/api/v1/orders/route');
    order: typeof import('@/app/api/v1/orders/[id]/route');
    branches: typeof import('@/app/api/v1/branches/route');
  };
  const orgA = { _id: new Types.ObjectId(), dbName: `apiv1_a_t_${RUN}`, slug: `apia-${RUN}` };
  const orgB = { _id: new Types.ObjectId(), dbName: `apiv1_b_t_${RUN}`, slug: `apib-${RUN}` };
  const branchA = new Types.ObjectId();
  const branchB = new Types.ObjectId();
  const actor = (dbName: string) => ({ username: 'egasi', role: 'admin' as const, dbName });
  const ALL = ['products:read', 'stock:read', 'customers:read', 'customers:write', 'sales:read', 'orders:write'];
  let keyA = '';
  let keyB = '';
  const pA: Types.ObjectId[] = [];
  let pB: Types.ObjectId;

  const req = (url: string, key: string | null, init: RequestInit = {}) =>
    new Request(`${BASE}${url}`, { ...init, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
  const json = async (r: Response) => ({ status: r.status, body: await r.json() });

  beforeAll(async () => {
    process.env.MONGO_URI = URI;
    process.env.MASTER_DB_NAME = `apiv1_master_${RUN}`;
    master = await (await import('@/lib/masterDb')).getMasterModels();
    const tdb = await import('@/lib/tenantDb');
    A = await tdb.getTenantModels(orgA.dbName);
    B = await tdb.getTenantModels(orgB.dbName);
    keys = await import('@/lib/api/keys');
    routes = {
      me: await import('@/app/api/v1/me/route'),
      products: await import('@/app/api/v1/products/route'),
      stock: await import('@/app/api/v1/stock/route'),
      customers: await import('@/app/api/v1/customers/route'),
      sales: await import('@/app/api/v1/sales/route'),
      orders: await import('@/app/api/v1/orders/route'),
      order: await import('@/app/api/v1/orders/[id]/route'),
      branches: await import('@/app/api/v1/branches/route'),
    };
    const exp = new Date(Date.now() + 30 * 86400_000);
    for (const o of [orgA, orgB]) {
      await master.Organization.create({
        _id: o._id, name: `Do'kon ${o.slug}`, slug: o.slug, dbName: o.dbName, status: 'active', expiresAt: exp,
        plan: { tier: 'pro', maxFilial: 3, maxUsers: 5 },
      });
    }
    await A.Branch.create({ _id: branchA, name: 'Markaz A', active: true });
    await B.Branch.create({ _id: branchB, name: 'Markaz B', active: true });
    for (let i = 0; i < 5; i++) {
      const p = await A.Product.create({
        name: `Tovar A${i}`, imei: `A${RUN}${i}`.toUpperCase(), itemCode: `ITEM-${i}`, branchId: branchA, salePrice: 10_000 * (i + 1),
        purchasePrice: 7_777, status: 'in_stock', kind: 'goods', trackQuantity: true, quantity: 10, unit: 'dona',
      });
      pA.push(p._id);
    }
    pB = (await B.Product.create({
      name: 'Tovar B', imei: `B${RUN}`.toUpperCase(), branchId: branchB, salePrice: 99_000, purchasePrice: 50_000,
      status: 'in_stock', kind: 'goods', trackQuantity: true, quantity: 3, unit: 'dona',
    }))._id;
    await B.Customer.create({ fullName: 'B mijozi', phone: '+998 90 111 22 33' });

    const ka = await keys.createApiKey(orgA, actor(orgA.dbName), { name: 'A integratsiya', scopes: ALL, ratePerMin: 600 });
    const kb = await keys.createApiKey(orgB, actor(orgB.dbName), { name: 'B integratsiya', scopes: ALL, ratePerMin: 600 });
    if (!ka.ok || !kb.ok) throw new Error('kalit yaratilmadi');
    keyA = ka.key;
    keyB = kb.key;
  }, 30_000);

  afterAll(async () => {
    if (!master) return;
    await A.conn.dropDatabase().catch(() => {});
    await B.conn.dropDatabase().catch(() => {});
    await master.conn.dropDatabase().catch(() => {});
    await master.conn.close().catch(() => {});
  });

  describe('autentifikatsiya va kalitlar', () => {
    it('bazada faqat xesh: kalitning o\'zi yo\'q', async () => {
      const docs = await master.ApiKey.find({ orgId: orgA._id }).lean();
      expect(docs).toHaveLength(1);
      expect(JSON.stringify(docs)).not.toContain(keyA.split('_')[2]);
      expect(docs[0].hash).toBe(keys.hashApiKey(keyA));
    });

    it('sarlavhasiz / noto\'g\'ri kalit — 401, bir xil xato formati', async () => {
      for (const k of [null, 'sav_bad', `sav_${keyA.split('_')[1]}_${'x'.repeat(40)}`]) {
        const r = await json(await routes.me.GET(req('/me', k)));
        expect(r.status).toBe(401);
        expect(r.body.error.code).toBe('unauthorized');
        expect(typeof r.body.error.message).toBe('string');
      }
    });

    it('/me — do\'kon va ruxsatlar; lastUsedAt yoziladi', async () => {
      const r = await json(await routes.me.GET(req('/me', keyA)));
      expect(r.status).toBe(200);
      expect(r.body.data.shop.slug).toBe(orgA.slug);
      expect(r.body.data.scopes).toEqual(ALL);
      await new Promise((res) => setTimeout(res, 50));
      expect((await master.ApiKey.findOne({ orgId: orgA._id }).lean())?.lastUsedAt).toBeTruthy();
    });

    it('scope yetmasa — 403 insufficient_scope', async () => {
      const k = await keys.createApiKey(orgA, actor(orgA.dbName), { name: 'faqat mahsulot', scopes: ['products:read'] });
      if (!k.ok) throw new Error();
      expect((await routes.products.GET(req('/products', k.key))).status).toBe(200);
      const r = await json(await routes.sales.GET(req('/sales', k.key)));
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('insufficient_scope');
      const c = await json(await routes.customers.POST(req('/customers', k.key, { method: 'POST', body: '{}' })));
      expect(c.body.error.code).toBe('insufficient_scope');
    });

    it('bekor qilingan kalit — darhol 401; boshqa do\'kon kalitini bekor qilib bo\'lmaydi', async () => {
      const k = await keys.createApiKey(orgA, actor(orgA.dbName), { name: 'vaqtinchalik', scopes: ['products:read'] });
      if (!k.ok) throw new Error();
      expect(await keys.revokeApiKey(orgB, actor(orgB.dbName), k.id)).toBe(false);
      expect((await routes.products.GET(req('/products', k.key))).status).toBe(200);
      expect(await keys.revokeApiKey(orgA, actor(orgA.dbName), k.id)).toBe(true);
      expect((await routes.products.GET(req('/products', k.key))).status).toBe(401);
    });

    it('kalit yaratish qoidalari: nom, scope majburiy', async () => {
      expect(await keys.createApiKey(orgA, actor(orgA.dbName), { name: ' ', scopes: ALL })).toEqual({ ok: false, error: 'nameRequired' });
      expect(await keys.createApiKey(orgA, actor(orgA.dbName), { name: 'x', scopes: ['admin:*'] })).toEqual({ ok: false, error: 'scopesRequired' });
    });

    it('daqiqalik limit: oshsa 429 + Retry-After', async () => {
      const k = await keys.createApiKey(orgA, actor(orgA.dbName), { name: 'limitli', scopes: ['products:read'], ratePerMin: 2 });
      if (!k.ok) throw new Error();
      const r1 = await routes.me.GET(req('/me', k.key));
      expect(r1.headers.get('X-RateLimit-Limit')).toBe('2');
      expect((await routes.me.GET(req('/me', k.key))).status).toBe(200);
      const r3 = await routes.me.GET(req('/me', k.key));
      expect(r3.status).toBe(429);
      expect(Number(r3.headers.get('Retry-After'))).toBeGreaterThan(0);
      expect((await r3.json()).error.code).toBe('rate_limited');
    });

    it('do\'kon to\'xtatilgan — 403; muddati tugagan — o\'qish bor, yozish 402', async () => {
      await master.Organization.updateOne({ _id: orgB._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await routes.products.GET(req('/products', keyB))).status).toBe(200);
      const w = await json(await routes.customers.POST(req('/customers', keyB, { method: 'POST', body: JSON.stringify({ fullName: 'X', phone: '+998901112244' }) })));
      expect(w.status).toBe(402);
      expect(w.body.error.code).toBe('org_expired');
      await master.Organization.updateOne({ _id: orgB._id }, { $set: { status: 'suspended' } });
      expect((await json(await routes.products.GET(req('/products', keyB)))).body.error.code).toBe('org_suspended');
      await master.Organization.updateOne({ _id: orgB._id }, { $set: { status: 'active', expiresAt: new Date(Date.now() + 86400_000) } });
    });
  });

  describe('do\'kon izolyatsiyasi', () => {
    it('A kaliti faqat A mahsulotlarini ko\'radi (branchId B bilan ham)', async () => {
      const r = await json(await routes.products.GET(req('/products?limit=200', keyA)));
      expect(r.body.data).toHaveLength(5);
      expect(r.body.data.every((p: { branchId: string }) => p.branchId === String(branchA))).toBe(true);
      const cross = await json(await routes.products.GET(req(`/products?branchId=${branchB}`, keyA)));
      expect(cross.body.data).toEqual([]);
      const stock = await json(await routes.stock.GET(req(`/stock?productId=${pB}`, keyA)));
      expect(stock.body.data).toEqual([]);
      const br = await json(await routes.branches.GET(req('/branches', keyA)));
      expect(br.body.data.map((b: { name: string }) => b.name)).toEqual(['Markaz A']);
    });

    it('A kaliti B mijozlarini ko\'rmaydi, A da yaratilgan mijoz B da yo\'q', async () => {
      const list = await json(await routes.customers.GET(req('/customers?phone=901112233', keyA)));
      expect(list.body.data).toEqual([]);
      const c = await json(await routes.customers.POST(req('/customers', keyA, { method: 'POST', body: JSON.stringify({ fullName: 'A mijozi', phone: '90 111 22 33' }) })));
      expect(c.status).toBe(201);
      expect(c.body.created).toBe(true);
      expect(c.body.data.phone).toBe('+998 90 111 22 33');
      expect(await B.Customer.countDocuments({ fullName: 'A mijozi' })).toBe(0);
      expect(await A.Customer.countDocuments({ fullName: 'A mijozi' })).toBe(1);
    });

    it('A kaliti B tovariga buyurtma bera olmaydi va B buyurtmasini ko\'rmaydi', async () => {
      const { syncOrgListingsById } = await import('@/lib/ecom/sync');
      await syncOrgListingsById(String(orgB._id));
      const lb = await master.MarketListing.findOne({ orgId: orgB._id }).lean();
      expect(lb).toBeTruthy();
      for (const item of [{ productId: String(pB), qty: 1 }, { listingId: String(lb!._id), qty: 1 }]) {
        const r = await json(await routes.orders.POST(req('/orders', keyA, {
          method: 'POST', body: JSON.stringify({ customer: { name: 'X', phone: '+998901234567' }, delivery: 'pickup', items: [item] }),
        })));
        expect(r.status).toBe(422);
        expect(r.body.error.details.reason).toBe('unavailable');
      }
      expect(await master.MarketOrder.countDocuments({ orgId: orgB._id })).toBe(0);
      // B o'z buyurtmasini yaratadi — A uni id bo'yicha ham ko'ra olmaydi
      const ob = await json(await routes.orders.POST(req('/orders', keyB, {
        method: 'POST', body: JSON.stringify({ customer: { name: 'Y', phone: '+998901234568' }, delivery: 'pickup', items: [{ productId: String(pB), qty: 1 }] }),
      })));
      expect(ob.status).toBe(201);
      expect((await routes.order.GET(req(`/orders/${ob.body.data.id}`, keyA), { params: Promise.resolve({ id: ob.body.data.id }) })).status).toBe(404);
      expect((await routes.order.GET(req(`/orders/${ob.body.data.id}`, keyB), { params: Promise.resolve({ id: ob.body.data.id }) })).status).toBe(200);
    });

    it('A kaliti B sotuvlarini ko\'rmaydi', async () => {
      await B.Sale.create({
        saleNo: `SB-${RUN}`, productId: pB, productSnapshot: { name: 'Tovar B', imei: 'X', purchasePrice: 50_000, saleQuantity: 1 },
        branchId: branchB, paymentType: 'cash', totalAmount: 99_000, paidAmount: 99_000, remainingAmount: 0, status: 'paid', soldBy: 'b',
      });
      const r = await json(await routes.sales.GET(req('/sales', keyA)));
      expect(r.body.data.find((s: { saleNo: string }) => s.saleNo === `SB-${RUN}`)).toBeUndefined();
    });
  });

  describe('ro\'yxatlar', () => {
    it('kursor sahifalash: takrorsiz, oxirida nextCursor = null', async () => {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const r = await json(await routes.products.GET(req(`/products?limit=2${cursor ? `&cursor=${cursor}` : ''}`, keyA)));
        expect(r.status).toBe(200);
        expect(r.body.data.length).toBeLessThanOrEqual(2);
        seen.push(...r.body.data.map((p: { id: string }) => p.id));
        cursor = r.body.nextCursor;
        pages++;
      } while (cursor && pages < 10);
      expect(pages).toBe(3);
      expect(new Set(seen).size).toBe(5);
      expect(seen.sort()).toEqual(pA.map(String).sort());
    });

    it('updatedSince: faqat keyin o\'zgarganlar; noto\'g\'ri parametr — 400 details bilan', async () => {
      const since = new Date();
      await new Promise((r) => setTimeout(r, 15));
      await A.Product.updateOne({ _id: pA[2] }, { $set: { salePrice: 31_000 } });
      const r = await json(await routes.products.GET(req(`/products?updatedSince=${since.toISOString()}`, keyA)));
      expect(r.body.data.map((p: { id: string }) => p.id)).toEqual([String(pA[2])]);
      expect(r.body.data[0].prices.sale).toBe(31_000);
      const bad = await json(await routes.products.GET(req('/products?updatedSince=kecha&limit=999', keyA)));
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('invalid_request');
      expect(bad.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(['limit', 'updatedSince']);
      const badCursor = await json(await routes.products.GET(req('/products?cursor=xyz', keyA)));
      expect(badCursor.status).toBe(400);
    });

    it('mahsulot: kelish narxi chiqmaydi; o\'chirilgan — faqat includeDeleted=1 bilan', async () => {
      const r = await json(await routes.products.GET(req('/products?itemCode=item-0', keyA)));
      expect(r.body.data).toHaveLength(1);
      expect(JSON.stringify(r.body)).not.toMatch(/purchasePrice|7777|history/);
      expect(r.body.data[0]).toMatchObject({ itemCode: 'ITEM-0', unit: 'dona', stock: { trackQuantity: true, available: 10, status: 'in_stock' } });
      await A.Product.updateOne({ _id: pA[4] }, { $set: { deletedAt: new Date() } });
      const live = await json(await routes.products.GET(req('/products?limit=200', keyA)));
      expect(live.body.data.map((p: { id: string }) => p.id)).not.toContain(String(pA[4]));
      const all = await json(await routes.products.GET(req('/products?limit=200&includeDeleted=1', keyA)));
      expect(all.body.data.find((p: { id: string }) => p.id === String(pA[4]))?.deleted).toBe(true);
      await A.Product.updateOne({ _id: pA[4] }, { $set: { deletedAt: null } }).setOptions({ withDeleted: true });
    });

    it('qoldiq: filial bo\'yicha, available = quantity − soldQuantity', async () => {
      await A.Product.updateOne({ _id: pA[1] }, { $set: { soldQuantity: 4 } });
      const r = await json(await routes.stock.GET(req(`/stock?productId=${pA[1]}`, keyA)));
      expect(r.body.data).toEqual([expect.objectContaining({ productId: String(pA[1]), branchId: String(branchA), available: 6 })]);
    });

    it('mijoz: telefon bo\'yicha takror yaratilmaydi; validatsiya', async () => {
      const again = await json(await routes.customers.POST(req('/customers', keyA, { method: 'POST', body: JSON.stringify({ fullName: 'Boshqa ism', phone: '+998 (90) 111-22-33' }) })));
      expect(again.status).toBe(200);
      expect(again.body.created).toBe(false);
      expect(again.body.data.fullName).toBe('A mijozi');
      const bad = await json(await routes.customers.POST(req('/customers', keyA, { method: 'POST', body: JSON.stringify({ phone: '12' }) })));
      expect(bad.status).toBe(400);
      const notJson = await json(await routes.customers.POST(req('/customers', keyA, { method: 'POST', body: '{' })));
      expect(notJson.body.error.code).toBe('invalid_request');
    });

    it('sotuvlar: davr, qatorlar, to\'lovlar, qaytarish holati; kelish narxi chiqmaydi', async () => {
      const base = { productId: pA[0], branchId: branchA, paymentType: 'cash' as const, soldBy: 'kassir', remainingAmount: 0 };
      await A.Sale.create({
        ...base, saleNo: `SA1-${RUN}`, checkoutId: 'chk1', productSnapshot: { name: 'Tovar A0', imei: 'IMEISECRET', purchasePrice: 7_777, saleQuantity: 1 },
        totalAmount: 10_000, paidAmount: 10_000, status: 'paid', payments: [{ amount: 10_000, paidAt: new Date(), method: 'cash' }],
        returns: [{ qty: 1, amount: 10_000, debtReduced: 0, refundAmount: 10_000, returnedAt: new Date(), by: 'x' }],
      });
      await A.Sale.create({
        ...base, saleNo: `SA2-${RUN}`, productSnapshot: { name: 'Tovar A0', imei: 'IMEISECRET', purchasePrice: 7_777, saleQuantity: 2 },
        totalAmount: 20_000, paidAmount: 20_000, status: 'cancelled', cancelledAt: new Date(),
      });
      await A.Sale.create({
        ...base, saleNo: `SAOLD-${RUN}`, productSnapshot: { name: 'Eski', imei: 'X', saleQuantity: 1 }, totalAmount: 1, paidAmount: 1, status: 'paid',
        createdAt: new Date(Date.now() - 60 * 86400_000),
      });
      const r = await json(await routes.sales.GET(req('/sales', keyA)));
      const nos = r.body.data.map((s: { saleNo: string }) => s.saleNo);
      expect(nos).toEqual(expect.arrayContaining([`SA1-${RUN}`, `SA2-${RUN}`]));
      expect(nos).not.toContain(`SAOLD-${RUN}`);
      expect(JSON.stringify(r.body)).not.toMatch(/purchasePrice|7777|IMEISECRET/);
      const s1 = r.body.data.find((s: { saleNo: string }) => s.saleNo === `SA1-${RUN}`);
      expect(s1).toMatchObject({ checkoutId: 'chk1', returnStatus: 'partial', items: [{ name: 'Tovar A0', qty: 1 }], payments: [{ amount: 10_000, method: 'cash' }] });
      expect(r.body.data.find((s: { saleNo: string }) => s.saleNo === `SA2-${RUN}`).returnStatus).toBe('cancelled');
      const cancelled = await json(await routes.sales.GET(req('/sales?status=cancelled', keyA)));
      expect(cancelled.body.data.map((s: { saleNo: string }) => s.saleNo)).toEqual([`SA2-${RUN}`]);
      const old = await json(await routes.sales.GET(req(`/sales?from=${new Date(Date.now() - 61 * 86400_000).toISOString()}&to=${new Date(Date.now() - 59 * 86400_000).toISOString()}`, keyA)));
      expect(old.body.data.map((s: { saleNo: string }) => s.saleNo)).toEqual([`SAOLD-${RUN}`]);
      const tooLong = await json(await routes.sales.GET(req(`/sales?from=2025-01-01T00:00:00Z&to=2026-01-01T00:00:00Z`, keyA)));
      expect(tooLong.status).toBe(400);
    });
  });

  describe('onlayn buyurtma (e-commerce oqimi)', () => {
    it('productId bo\'yicha buyurtma do\'kon ro\'yxatiga «yangi» bo\'lib tushadi; sotuv yozilmaydi', async () => {
      const { syncOrgListingsById } = await import('@/lib/ecom/sync');
      await syncOrgListingsById(String(orgA._id));
      const prod = await json(await routes.products.GET(req('/products?itemCode=ITEM-3', keyA)));
      expect(prod.body.data[0].listingId).toBeTruthy();
      const salesBefore = await A.Sale.countDocuments();
      const body = {
        clientId: `ord-${RUN}-1`, customer: { name: 'Alisher', phone: '+998901234567' }, delivery: 'delivery', address: 'Toshkent, Chilonzor',
        items: [{ productId: String(pA[3]), qty: 2, price: 40_000 }],
      };
      const r = await json(await routes.orders.POST(req('/orders', keyA, { method: 'POST', body: JSON.stringify(body) })));
      expect(r.status).toBe(201);
      expect(r.body.data).toMatchObject({ status: 'new', total: 80_000, currency: 'UZS' });
      const o = await master.MarketOrder.findById(r.body.data.id).lean();
      expect(String(o?.orgId)).toBe(String(orgA._id));
      expect(o).toMatchObject({ buyerName: 'Alisher', buyerPhone: '+998 90 123 45 67', status: 'new', delivery: 'delivery' });
      expect(await A.Sale.countDocuments()).toBe(salesBefore);
      // Takror yuborish (javob yo'qolgan) — o'sha buyurtma
      const again = await json(await routes.orders.POST(req('/orders', keyA, { method: 'POST', body: JSON.stringify(body) })));
      expect(again.body.data.id).toBe(r.body.data.id);
      expect(await master.MarketOrder.countDocuments({ orgId: orgA._id, clientId: `ord-${RUN}-1` })).toBe(1);
      const g = await json(await routes.order.GET(req(`/orders/${r.body.data.id}`, keyA), { params: Promise.resolve({ id: r.body.data.id }) }));
      expect(g.body.data).toMatchObject({ orderNo: r.body.data.orderNo, status: 'new', customer: { name: 'Alisher' }, items: [{ qty: 2, total: 80_000 }] });
    });

    it('narx o\'zgargan / yetarli emas / manzilsiz — 422/400 sabab bilan', async () => {
      const send = (items: unknown[], extra: Record<string, unknown> = {}) => routes.orders.POST(req('/orders', keyA, {
        method: 'POST', body: JSON.stringify({ customer: { name: 'X', phone: '+998901234567' }, delivery: 'pickup', items, ...extra }),
      })).then(json);
      const price = await send([{ productId: String(pA[3]), qty: 1, price: 1 }]);
      expect(price.status).toBe(422);
      expect(price.body.error.details).toMatchObject({ reason: 'priceChanged', price: 40_000 });
      const many = await send([{ productId: String(pA[3]), qty: 500 }]);
      expect(many.body.error.details).toMatchObject({ reason: 'notEnough', available: 10 });
      const noAddr = await send([{ productId: String(pA[3]), qty: 1 }], { delivery: 'delivery' });
      expect(noAddr.status).toBe(400);
      const both = await send([{ productId: String(pA[3]), listingId: String(pA[3]), qty: 1 }]);
      expect(both.status).toBe(400);
    });
  });

  describe('webhook navbati', () => {
    let outbox: typeof import('@/lib/webhooks/outbox');
    let sign: typeof import('@/lib/webhooks/sign');
    let secret: typeof import('@/lib/webhooks/secret');
    let epId: Types.ObjectId;
    const SECRET = 'whsec_integration_test_secret_123';

    beforeAll(async () => {
      outbox = await import('@/lib/webhooks/outbox');
      sign = await import('@/lib/webhooks/sign');
      secret = await import('@/lib/webhooks/secret');
      const ep = await master.WebhookEndpoint.create({
        orgId: orgA._id, dbName: orgA.dbName, url: 'https://hooks.example.uz/savora', events: ['sale.created', 'stock.changed', 'product.updated'],
        secretEnc: secret.encryptSecret(SECRET), secretHint: SECRET.slice(-4), active: true, failureCount: 0, createdBy: 'egasi',
      });
      epId = ep._id;
      outbox.invalidateEndpointCache();
    });

    it('createWebhook: http, lokal va xususiy manzil rad etiladi', async () => {
      const { createWebhook } = await import('@/lib/webhooks/manage');
      const a = actor(orgA.dbName);
      expect(await createWebhook(orgA, a, { url: 'http://hooks.example.uz/x', events: ['sale.created'] })).toEqual({ ok: false, error: 'httpsOnly' });
      expect(await createWebhook(orgA, a, { url: 'https://127.0.0.1/x', events: ['sale.created'] })).toEqual({ ok: false, error: 'privateHost' });
      expect(await createWebhook(orgA, a, { url: 'https://localhost/x', events: ['sale.created'] })).toEqual({ ok: false, error: 'privateHost' });
      expect(await createWebhook(orgA, a, { url: 'https://hooks.example.uz/x', events: [] })).toEqual({ ok: false, error: 'eventsRequired' });
    });

    it('navbat: obunasiz hodisa yozilmaydi, B do\'koni hodisasi A manziliga tushmaydi', async () => {
      expect(await outbox.enqueueEvent(orgA.dbName, 'order.created', { x: 1 })).toBe(0);
      expect(await outbox.enqueueEvent(orgB.dbName, 'sale.created', { x: 1 })).toBe(0);
      expect(await master.WebhookDelivery.countDocuments({ endpointId: epId })).toBe(0);
    });

    it('imzolangan yetkazish; 500 — kechikish bilan qayta urinish; keyin muvaffaqiyat', async () => {
      const t0 = new Date('2026-12-18T10:00:00Z');
      expect(await outbox.enqueueEvent(orgA.dbName, 'sale.created', { total: 5000 }, { now: t0 })).toBe(1);
      const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
      let status = 500;
      const send: import('@/lib/webhooks/outbox').Sender = async (url, body, headers) => { calls.push({ url, body, headers }); return { status }; };

      let r = await outbox.processOutbox({ send, now: () => t0 });
      expect(r).toMatchObject({ processed: 1, retry: 1 });
      let d = await master.WebhookDelivery.findOne({ endpointId: epId }).lean();
      expect(d).toMatchObject({ status: 'pending', attempts: 1, lastStatusCode: 500 });
      expect(d!.nextAttemptAt.getTime()).toBe(t0.getTime() + 60_000);
      // Muddati kelmagan — olinmaydi
      expect((await outbox.processOutbox({ send, now: () => new Date(t0.getTime() + 30_000) })).processed).toBe(0);

      status = 204;
      const t1 = new Date(t0.getTime() + 61_000);
      r = await outbox.processOutbox({ send, now: () => t1 });
      expect(r).toMatchObject({ processed: 1, delivered: 1 });
      d = await master.WebhookDelivery.findOne({ endpointId: epId }).lean();
      expect(d).toMatchObject({ status: 'delivered', attempts: 2, lastStatusCode: 204 });

      const c = calls[1];
      expect(c.url).toBe('https://hooks.example.uz/savora');
      expect(c.headers['X-Savora-Event']).toBe('sale.created');
      expect(sign.verifySignature(SECRET, c.body, c.headers['X-Savora-Signature'], Math.floor(t1.getTime() / 1000))).toBe(true);
      const parsed = JSON.parse(c.body);
      expect(parsed).toMatchObject({ event: 'sale.created', shopId: String(orgA._id), data: { total: 5000 } });
      expect(c.headers['X-Savora-Event-Id']).toBe(parsed.id);
      expect(c.body).not.toContain(SECRET);
      const ep = await master.WebhookEndpoint.findById(epId).lean();
      expect(ep).toMatchObject({ failureCount: 0, lastStatus: 204 });
    });

    it('8 urinishdan keyin — failed; 10 ta yakuniy xatodan keyin manzil o\'chiriladi', async () => {
      await master.WebhookDelivery.deleteMany({});
      let now = new Date('2026-12-18T12:00:00Z');
      const send: import('@/lib/webhooks/outbox').Sender = async () => ({ error: 'timeout' });
      await outbox.enqueueEvent(orgA.dbName, 'sale.created', { n: 1 }, { now });
      for (let i = 0; i < 8; i++) {
        await outbox.processOutbox({ send, now: () => now });
        now = new Date(now.getTime() + 13 * 60 * 60_000);
      }
      const d = await master.WebhookDelivery.findOne({}).lean();
      expect(d).toMatchObject({ status: 'failed', attempts: 8, lastError: 'timeout' });
      expect((await master.WebhookEndpoint.findById(epId).lean())?.failureCount).toBe(1);

      // Yana 9 ta yakuniy xato → jami 10 → o'chadi
      await master.WebhookDelivery.updateMany({}, { $set: { status: 'failed' } });
      for (let i = 0; i < 9; i++) {
        await master.WebhookDelivery.create({
          endpointId: epId, orgId: orgA._id, eventId: `evt_f${i}`, event: 'sale.created', body: '{}', status: 'pending', attempts: 7, nextAttemptAt: now,
        });
      }
      await outbox.processOutbox({ send, now: () => now });
      const ep = await master.WebhookEndpoint.findById(epId).lean();
      expect(ep?.failureCount).toBe(10);
      expect(ep?.active).toBe(false);
      expect(ep?.disabledAt).toBeTruthy();
      // O'chirilgan manzilga yangi hodisa yozilmaydi
      expect(await outbox.enqueueEvent(orgA.dbName, 'sale.created', { n: 2 })).toBe(0);
      await master.WebhookEndpoint.updateOne({ _id: epId }, { $set: { active: true, failureCount: 0 } });
      outbox.invalidateEndpointCache();
    });

    it('uzilgan «sending» qulfi eskirgach qayta olinadi', async () => {
      await master.WebhookDelivery.deleteMany({});
      const now = new Date('2026-12-19T00:00:00Z');
      await master.WebhookDelivery.create({
        endpointId: epId, orgId: orgA._id, eventId: 'evt_stuck', event: 'sale.created', body: '{}', status: 'sending',
        attempts: 0, nextAttemptAt: now, lockedUntil: new Date(now.getTime() - 1000),
      });
      const r = await outbox.processOutbox({ send: async () => ({ status: 200 }), now: () => now });
      expect(r.delivered).toBe(1);
    });

    it('mahsulot hodisalari: product.updated har biriga, stock.changed faqat qoldiq tegilganiga', async () => {
      await master.WebhookDelivery.deleteMany({});
      const { flushProductEvents } = await import('@/lib/webhooks/products');
      const r = await flushProductEvents(orgA.dbName, new Map([[String(pA[0]), true], [String(pA[1]), false], [String(pB), true]]));
      // pB — boshqa do'kon bazasida: A bazasida topilmaydi
      expect(r).toEqual({ product: 2, stock: 1 });
      const ds = await master.WebhookDelivery.find({}).lean();
      const stock = ds.filter((d) => d.event === 'stock.changed').map((d) => JSON.parse(d.body).data);
      expect(stock).toEqual([expect.objectContaining({ productId: String(pA[0]), branchId: String(branchA), available: 10 })]);
      expect(ds.every((d) => !d.body.includes('purchasePrice'))).toBe(true);
    });

    it('sotuv hodisasi (sale.created) emitSaleCreated orqali — fon, chaqiruvchini kutdirmaydi', async () => {
      await master.WebhookDelivery.deleteMany({});
      const g = globalThis as { __savoraWebhooksInTests?: boolean };
      g.__savoraWebhooksInTests = true;
      try {
        const { emitSaleCreated } = await import('@/lib/webhooks/saleEvents');
        const { webhooksSettled } = await import('@/lib/webhooks/emit');
        const p = await A.Product.findById(pA[0]).lean();
        const ret = emitSaleCreated(orgA.dbName, [{ saleId: 's1', saleNo: 'S1', qty: 1, total: 10_000, remaining: 0, product: p! }], { paymentType: 'cash', source: 'pos', checkoutId: 'chkX' });
        expect(ret).toBeUndefined();
        await webhooksSettled();
      } finally {
        g.__savoraWebhooksInTests = false;
      }
      const d = await master.WebhookDelivery.findOne({ event: 'sale.created' }).lean();
      expect(JSON.parse(d!.body).data).toMatchObject({ checkoutId: 'chkX', source: 'pos', total: 10_000, items: [{ saleNo: 'S1', productId: String(pA[0]), itemCode: 'ITEM-0' }] });
      expect(d!.body).not.toMatch(/purchasePrice|7777/);
    });
  });
});
