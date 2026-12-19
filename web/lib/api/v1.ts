import { Types } from 'mongoose';
import { z } from 'zod';
import { getMasterModels } from '../masterDb';
import { getStockQty } from '../productQuantity';
import { canonicalPhone } from '../phone';
import { escapeRegExp } from '../security';
import { recordAudit } from '../audit';
import { placeMarketOrders, orderView, type PlaceOrderResult } from '../ecom/orders';
import type { IProduct } from '../models/tenant/Product';
import type { ISale } from '../models/tenant/Sale';
import type { ICustomer } from '../models/tenant/Customer';
import type { IMarketOrder } from '../models/master/MarketOrder';
import type { ApiContext } from './auth';
import { ApiError, afterCursor, apiOk, page, parseBody, parseQuery } from './http';

/**
 * REST API v1 — endpoint mantiqi (route'lar faqat o'raydi: app/api/v1/*). Hujjat: docs/API_V1.md.
 * Har so'rov FAQAT kalit do'konining bazasida (ctx.models) va master'da `orgId: ctx.orgId` sharti bilan ishlaydi.
 * Ichki maydonlar (kelish narxi, tarix, IMEI qora ro'yxat va h.k.) javobga chiqmaydi.
 */

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
/** Sotuvlar davri — ko'pi bilan (kun) */
const MAX_SALES_DAYS = 92;
const DAY = 86_400_000;

const zLimit = z
  .string()
  .optional()
  .transform((v, ctx) => {
    if (v === undefined || v === '') return DEFAULT_LIMIT;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
      ctx.addIssue({ code: 'custom', message: `limit 1..${MAX_LIMIT} oralig'ida butun son` });
      return z.NEVER;
    }
    return n;
  });

const zIsoDate = (name: string) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v === '') return undefined;
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) {
        ctx.addIssue({ code: 'custom', message: `${name}: ISO 8601 sana kerak (masalan 2026-12-01T00:00:00Z)` });
        return z.NEVER;
      }
      return d;
    });

const zObjId = (name: string) =>
  z
    .string()
    .optional()
    .refine((v) => v === undefined || v === '' || /^[a-f0-9]{24}$/i.test(v), `${name}: 24 belgili id kerak`)
    .transform((v) => (v ? new Types.ObjectId(v) : undefined));

const zCursor = z.string().max(200).optional();
const zFlag = z.enum(['0', '1', 'true', 'false']).optional().transform((v) => v === '1' || v === 'true');

type ProductLean = IProduct & { _id: Types.ObjectId; createdAt?: Date; updatedAt?: Date; deletedAt?: Date | null };

const PRODUCT_FIELDS = {
  name: 1, kind: 1, brand: 1, deviceModel: 1, imei: 1, imeiPending: 1, barcode: 1, barcodes: 1, color: 1, size: 1, salePrice: 1,
  oldPrice: 1, wholesalePrice: 1, trackQuantity: 1, quantity: 1, soldQuantity: 1, status: 1, branchId: 1, photoUrl: 1,
  category: 1, categoryId: 1, variantGroupId: 1, variantName: 1, unit: 1, itemCode: 1, ikpu: 1, marked: 1,
  warrantyMonths: 1, expiryDate: 1, createdAt: 1, updatedAt: 1, deletedAt: 1,
} as const;

function iso(d?: Date | null): string | null {
  return d ? new Date(d).toISOString() : null;
}

export function productView(p: ProductLean, listingId?: string | null) {
  const barcodes = [p.barcode, p.imeiPending ? undefined : p.imei, ...(p.barcodes ?? [])].filter((x): x is string => !!x && x.trim() !== '');
  return {
    id: String(p._id),
    itemCode: p.itemCode ?? null,
    name: p.name,
    kind: p.kind ?? 'goods',
    variant: p.variantGroupId ? { groupId: p.variantGroupId, name: p.variantName ?? null } : null,
    attributes: { brand: p.brand ?? null, model: p.deviceModel ?? null, color: p.color ?? null, size: p.size ?? null },
    barcodes: [...new Set(barcodes)],
    category: p.category ? { id: p.categoryId ? String(p.categoryId) : null, name: p.category } : null,
    unit: p.unit ?? 'dona',
    prices: { sale: p.salePrice, old: p.oldPrice ?? null, wholesale: p.wholesalePrice ?? null, currency: 'UZS' },
    branchId: String(p.branchId),
    stock: { trackQuantity: !!p.trackQuantity, available: getStockQty(p), status: p.status },
    ikpu: p.ikpu ?? null,
    marked: !!p.marked,
    photoUrl: p.photoUrl ?? null,
    listingId: listingId ?? null,
    deleted: !!p.deletedAt,
    createdAt: iso(p.createdAt),
    updatedAt: iso(p.updatedAt),
  };
}

/** Mahsulot → Savora Market kartochkasi (onlayn buyurtma shu orqali) */
async function listingIdsFor(orgId: Types.ObjectId, ids: Types.ObjectId[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const { MarketListing } = await getMasterModels();
  const ls = await MarketListing.find({ orgId, productIds: { $in: ids } }, { productIds: 1 }).lean();
  const want = new Set(ids.map(String));
  for (const l of ls) for (const pid of l.productIds) if (want.has(String(pid))) out.set(String(pid), String(l._id));
  return out;
}

// ── GET /api/v1/products ─────────────────────────────────────────────────────
const productsQuery = z.object({
  limit: zLimit,
  cursor: zCursor,
  updatedSince: zIsoDate('updatedSince'),
  branchId: zObjId('branchId'),
  barcode: z.string().trim().max(64).optional(),
  itemCode: z.string().trim().max(40).optional(),
  includeDeleted: zFlag,
});

export async function listProducts(ctx: ApiContext, url: URL) {
  const q = parseQuery(productsQuery, url);
  const and: Record<string, unknown>[] = [{ systemKey: { $exists: false } }];
  if (q.updatedSince) and.push({ updatedAt: { $gte: q.updatedSince } });
  if (q.branchId) and.push({ branchId: q.branchId });
  if (q.barcode) and.push({ $or: [{ barcode: q.barcode }, { barcodes: q.barcode }, { imei: q.barcode.toUpperCase() }, { imei: q.barcode }] });
  if (q.itemCode) and.push({ itemCode: q.itemCode.toUpperCase() });
  const after = afterCursor('updatedAt', q.cursor);
  if (Object.keys(after).length) and.push(after);

  const rows = await ctx.models.Product.find({ $and: and }, PRODUCT_FIELDS)
    .sort({ updatedAt: 1, _id: 1 })
    .limit(q.limit + 1)
    .setOptions(q.includeDeleted ? { withDeleted: true } : {})
    .lean<ProductLean[]>();
  const pg = page(rows, q.limit, (r) => r.updatedAt ?? new Date(0));
  const listings = await listingIdsFor(ctx.orgId, pg.rows.map((r) => r._id));
  return apiOk({ data: pg.rows.map((r) => productView(r, listings.get(String(r._id)))), nextCursor: pg.nextCursor });
}

// ── GET /api/v1/branches ─────────────────────────────────────────────────────
export async function listBranches(ctx: ApiContext) {
  const rows = await ctx.models.Branch.find({}, { name: 1, address: 1, phone: 1, active: 1, isMain: 1 }).sort({ createdAt: 1 }).limit(500).lean();
  return apiOk({
    data: rows.map((b) => ({ id: String(b._id), name: b.name, address: b.address ?? null, phone: b.phone ?? null, active: !!b.active, isMain: !!b.isMain })),
  });
}

// ── GET /api/v1/stock ────────────────────────────────────────────────────────
const stockQuery = z.object({
  limit: zLimit,
  cursor: zCursor,
  updatedSince: zIsoDate('updatedSince'),
  branchId: zObjId('branchId'),
  productId: zObjId('productId'),
  itemCode: z.string().trim().max(40).optional(),
});

export async function listStock(ctx: ApiContext, url: URL) {
  const q = parseQuery(stockQuery, url);
  // Faqat qoldig'i bor tovarlar (xizmat va to'plamning o'z qoldig'i yo'q)
  const and: Record<string, unknown>[] = [{ systemKey: { $exists: false } }, { kind: { $nin: ['service', 'bundle'] } }];
  if (q.updatedSince) and.push({ updatedAt: { $gte: q.updatedSince } });
  if (q.branchId) and.push({ branchId: q.branchId });
  if (q.productId) and.push({ _id: q.productId });
  if (q.itemCode) and.push({ itemCode: q.itemCode.toUpperCase() });
  const after = afterCursor('updatedAt', q.cursor);
  if (Object.keys(after).length) and.push(after);

  const rows = await ctx.models.Product.find(
    { $and: and },
    { name: 1, itemCode: 1, branchId: 1, unit: 1, trackQuantity: 1, quantity: 1, soldQuantity: 1, status: 1, kind: 1, updatedAt: 1 },
  )
    .sort({ updatedAt: 1, _id: 1 })
    .limit(q.limit + 1)
    .lean<ProductLean[]>();
  const pg = page(rows, q.limit, (r) => r.updatedAt ?? new Date(0));
  return apiOk({
    data: pg.rows.map((p) => ({
      productId: String(p._id),
      itemCode: p.itemCode ?? null,
      name: p.name,
      branchId: String(p.branchId),
      unit: p.unit ?? 'dona',
      trackQuantity: !!p.trackQuantity,
      available: getStockQty(p),
      status: p.status,
      updatedAt: iso(p.updatedAt),
    })),
    nextCursor: pg.nextCursor,
  });
}

// ── /api/v1/customers ────────────────────────────────────────────────────────
type CustomerLean = ICustomer & { _id: Types.ObjectId };

function customerView(c: CustomerLean) {
  return {
    id: String(c._id), fullName: c.fullName, phone: c.phone, address: c.address ?? null, notes: c.notes ?? null,
    createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt),
  };
}

const customersQuery = z.object({
  limit: zLimit,
  cursor: zCursor,
  updatedSince: zIsoDate('updatedSince'),
  phone: z.string().trim().max(30).optional(),
});

/** Telefonning oxirgi 9 raqami bo'yicha qidiruv namunasi (yozuvlar erkin formatda saqlangan bo'lishi mumkin) */
function phoneDigitsPattern(raw: string): RegExp | null {
  const digits = raw.replace(/\D/g, '').slice(-9);
  if (digits.length < 7) return null;
  return new RegExp(digits.split('').map(escapeRegExp).join('\\D*') + '$');
}

export async function listCustomers(ctx: ApiContext, url: URL) {
  const q = parseQuery(customersQuery, url);
  const and: Record<string, unknown>[] = [];
  if (q.updatedSince) and.push({ updatedAt: { $gte: q.updatedSince } });
  if (q.phone) {
    const re = phoneDigitsPattern(q.phone);
    if (!re) throw new ApiError('invalid_request', "phone: kamida 7 raqam");
    and.push({ phone: re });
  }
  const after = afterCursor('updatedAt', q.cursor);
  if (Object.keys(after).length) and.push(after);
  const rows = await ctx.models.Customer.find(and.length ? { $and: and } : {})
    .sort({ updatedAt: 1, _id: 1 })
    .limit(q.limit + 1)
    .lean<CustomerLean[]>();
  const pg = page(rows, q.limit, (r) => r.updatedAt ?? new Date(0));
  return apiOk({ data: pg.rows.map(customerView), nextCursor: pg.nextCursor });
}

const zPhone = z
  .string()
  .trim()
  .max(30)
  .refine((v) => {
    const n = v.replace(/\D/g, '').length;
    return n >= 9 && n <= 15;
  }, "phone: 9–15 raqamli telefon raqami kerak");

const customerBody = z.object({
  fullName: z.string().trim().min(1, 'fullName majburiy').max(120),
  phone: zPhone,
  address: z.string().trim().max(300).optional(),
  notes: z.string().trim().max(1000).optional(),
});

/** Telefon bo'yicha takror yaratilmaydi: bor mijoz qaytadi (200), yangisi — 201 */
export async function createCustomer(ctx: ApiContext, req: Request) {
  const b = await parseBody(customerBody, req);
  const phone = canonicalPhone(b.phone);
  const re = phoneDigitsPattern(phone);
  const existing = re ? await ctx.models.Customer.findOne({ phone: re }).lean<CustomerLean>() : null;
  if (existing) return apiOk({ data: customerView(existing), created: false }, 200);
  const c = await ctx.models.Customer.create({ fullName: b.fullName, phone, address: b.address || undefined, notes: b.notes || undefined });
  await recordAudit(ctx.actor, {
    action: 'customer.create', entity: 'customer', entityId: String(c._id),
    summary: `Mijoz qo'shildi (API): ${b.fullName} · ${phone}`,
  });
  return apiOk({ data: customerView(c.toObject() as CustomerLean), created: true }, 201);
}

// ── GET /api/v1/sales ────────────────────────────────────────────────────────
type SaleLean = ISale & { _id: Types.ObjectId };

const salesQuery = z.object({
  limit: zLimit,
  cursor: zCursor,
  from: zIsoDate('from'),
  to: zIsoDate('to'),
  branchId: zObjId('branchId'),
  status: z.enum(['paid', 'partial', 'cancelled']).optional(),
});

export function saleView(s: SaleLean) {
  const returns = (s.returns ?? []).filter((r) => r.kind !== 'price');
  return {
    id: String(s._id),
    saleNo: s.saleNo,
    checkoutId: s.checkoutId ?? null,
    createdAt: iso(s.createdAt),
    branchId: String(s.branchId),
    status: s.status,
    returnStatus: s.status === 'cancelled' ? 'cancelled' : returns.length ? 'partial' : 'none',
    paymentType: s.paymentType,
    items: [{
      productId: String(s.productId),
      name: s.productSnapshot?.name,
      qty: s.productSnapshot?.saleQuantity ?? 1,
      unit: s.productSnapshot?.unit ?? 'dona',
      ikpu: s.productSnapshot?.ikpu ?? null,
      total: s.totalAmount,
    }],
    totalAmount: s.totalAmount,
    paidAmount: s.paidAmount,
    remainingAmount: s.remainingAmount,
    discount: s.discount ?? 0,
    currency: 'UZS',
    customer: s.customerSnapshot
      ? { id: s.customerId ? String(s.customerId) : null, fullName: s.customerSnapshot.fullName, phone: s.customerSnapshot.phone }
      : null,
    payments: (s.payments ?? []).map((p) => ({ amount: p.amount, method: p.method ?? null, paidAt: iso(p.paidAt) })),
    returns: returns.map((r) => ({ qty: r.qty, amount: r.amount, refundAmount: r.refundAmount, reason: r.reason ?? null, returnedAt: iso(r.returnedAt) })),
    cancelledAt: iso(s.cancelledAt),
    soldBy: s.soldBy,
  };
}

export async function listSales(ctx: ApiContext, url: URL) {
  const q = parseQuery(salesQuery, url);
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getTime() - 30 * DAY);
  if (from > to) throw new ApiError('invalid_request', "from to'dan katta bo'lmasin");
  if (to.getTime() - from.getTime() > MAX_SALES_DAYS * DAY) {
    throw new ApiError('invalid_request', `Davr ${MAX_SALES_DAYS} kundan oshmasin — bo'lib so'rang`);
  }
  const and: Record<string, unknown>[] = [{ createdAt: { $gte: from, $lte: to } }];
  if (q.branchId) and.push({ branchId: q.branchId });
  if (q.status) and.push({ status: q.status });
  const after = afterCursor('createdAt', q.cursor);
  if (Object.keys(after).length) and.push(after);
  const rows = await ctx.models.Sale.find(
    { $and: and },
    {
      saleNo: 1, checkoutId: 1, createdAt: 1, branchId: 1, status: 1, paymentType: 1, productId: 1, productSnapshot: 1,
      totalAmount: 1, paidAmount: 1, remainingAmount: 1, discount: 1, customerId: 1, customerSnapshot: 1, payments: 1,
      returns: 1, cancelledAt: 1, soldBy: 1,
    },
  )
    .sort({ createdAt: 1, _id: 1 })
    .limit(q.limit + 1)
    .lean<SaleLean[]>();
  const pg = page(rows, q.limit, (r) => r.createdAt ?? new Date(0));
  // productSnapshot'dagi kelish narxi va IMEI javobga chiqmaydi — faqat saleView maydonlari
  return apiOk({ data: pg.rows.map(saleView), nextCursor: pg.nextCursor, period: { from: from.toISOString(), to: to.toISOString() } });
}

// ── /api/v1/orders ───────────────────────────────────────────────────────────
const orderBody = z.object({
  clientId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'clientId: 8–64 belgi [A-Za-z0-9_-]').optional(),
  customer: z.object({
    name: z.string().trim().min(1, 'customer.name majburiy').max(80),
    phone: zPhone,
  }),
  delivery: z.enum(['pickup', 'delivery']),
  address: z.string().trim().max(300).optional(),
  note: z.string().trim().max(500).optional(),
  items: z
    .array(
      z
        .object({
          productId: z.string().regex(/^[a-f0-9]{24}$/i).optional(),
          listingId: z.string().regex(/^[a-f0-9]{24}$/i).optional(),
          qty: z.number().positive().max(100_000),
          price: z.number().nonnegative().optional(),
        })
        .refine((i) => !!i.productId !== !!i.listingId, 'productId yoki listingId (bittasi) kerak'),
    )
    .min(1)
    .max(50),
});

/** Kalit bo'yicha onlayn buyurtmalar limiti (soatiga) — oddiy xaridorniki 20, integratsiya ko'proq yuboradi */
const API_ORDERS_PER_HOUR = 600;

const PLACE_ERROR_TEXT: Record<Extract<PlaceOrderResult, { ok: false }>['error'], string> = {
  emptyCart: "Buyurtmada tovar yo'q",
  badQty: "Miqdor noto'g'ri (dona tovar — butun son)",
  unavailable: 'Tovar onlayn sotuvda emas yoki tugagan',
  notEnough: 'Omborda yetarli emas',
  priceChanged: "Narx o'zgargan — joriy narx bilan qayta yuboring",
  addressRequired: 'Yetkazib berish uchun manzil (address) kerak',
  rateLimited: 'Buyurtmalar limiti oshdi',
  failed: 'Buyurtma yaratilmadi',
};

/**
 * Onlayn buyurtma — MAVJUD e-commerce oqimiga (lib/ecom/orders.ts): do'konning «Onlayn buyurtmalar» ro'yxatiga
 * «yangi» bo'lib tushadi; sotuv va pul faqat do'kon yakunlaganda yoziladi. Narx va qoldiq jonli tekshiriladi.
 * Tovar Savora Market'da chiqarilgan bo'lishi kerak (products → listingId).
 */
export async function createOrder(ctx: ApiContext, req: Request) {
  const b = await parseBody(orderBody, req);
  const { MarketListing } = await getMasterModels();

  const byProduct = b.items.filter((i) => i.productId).map((i) => new Types.ObjectId(i.productId));
  const byListing = b.items.filter((i) => i.listingId).map((i) => new Types.ObjectId(i.listingId));
  // Faqat SHU do'kon kartochkalari — boshqa do'kon tovari hech qachon buyurtmaga kirmaydi
  const listings = await MarketListing.find(
    { orgId: ctx.orgId, $or: [{ _id: { $in: byListing } }, { productIds: { $in: byProduct } }] },
    { productIds: 1 },
  ).lean();
  const listingById = new Set(listings.map((l) => String(l._id)));
  const listingOfProduct = new Map<string, string>();
  for (const l of listings) for (const pid of l.productIds) listingOfProduct.set(String(pid), String(l._id));

  const lines: { listingId: string; qty: number; price?: number }[] = [];
  for (const [idx, i] of b.items.entries()) {
    const lid = i.listingId ? (listingById.has(i.listingId) ? i.listingId : undefined) : listingOfProduct.get(i.productId!);
    if (!lid) {
      throw new ApiError('unprocessable', PLACE_ERROR_TEXT.unavailable, {
        reason: 'unavailable', index: idx, ...(i.productId ? { productId: i.productId } : { listingId: i.listingId }),
      });
    }
    lines.push({ listingId: lid, qty: i.qty, ...(i.price !== undefined ? { price: i.price } : {}) });
  }

  const r = await placeMarketOrders(
    // Xaridor o'rnida — API kaliti (buyurtma do'konda shu kalit nomi bilan ko'rinadi; mijoz — so'rovdagi ism/telefon)
    { id: ctx.keyId, name: b.customer.name, phone: canonicalPhone(b.customer.phone) },
    { lines, delivery: b.delivery, address: b.address, note: b.note, clientId: b.clientId },
    { rate: { max: API_ORDERS_PER_HOUR, windowMs: 60 * 60_000 }, source: 'api' },
  );
  if (!r.ok) {
    if (r.error === 'rateLimited') throw new ApiError('rate_limited', PLACE_ERROR_TEXT.rateLimited);
    if (r.error === 'failed') throw new ApiError('internal', PLACE_ERROR_TEXT.failed);
    throw new ApiError(r.error === 'badQty' || r.error === 'addressRequired' ? 'invalid_request' : 'unprocessable', PLACE_ERROR_TEXT[r.error], {
      reason: r.error,
      ...(r.listingId ? { listingId: r.listingId } : {}),
      ...(r.name ? { name: r.name } : {}),
      ...(r.available !== undefined ? { available: r.available } : {}),
      ...(r.price !== undefined ? { price: r.price } : {}),
    });
  }
  const o = r.orders[0];
  return apiOk({ data: { id: o.id, orderNo: o.orderNo, status: 'new', total: o.total, currency: 'UZS' } }, 201);
}

export async function getOrder(ctx: ApiContext, id: string) {
  if (!/^[a-f0-9]{24}$/i.test(id)) throw new ApiError('not_found', 'Buyurtma topilmadi');
  const { MarketOrder } = await getMasterModels();
  const o = await MarketOrder.findOne({ _id: id, orgId: ctx.orgId }).lean<IMarketOrder & { _id: Types.ObjectId }>();
  if (!o) throw new ApiError('not_found', 'Buyurtma topilmadi');
  const v = orderView(o, { forShop: true });
  return apiOk({
    data: {
      id: v.id, orderNo: v.orderNo, status: v.status, total: v.total, currency: 'UZS', delivery: v.delivery, address: v.address ?? null,
      note: v.note ?? null, reason: v.reason ?? null, customer: { name: v.buyerName, phone: v.buyerPhone },
      items: v.items.map((i) => ({ listingId: i.listingId, name: i.name, price: i.price, qty: i.qty, unit: i.unit ?? null, total: i.total })),
      saleNos: o.saleNos ?? [], createdAt: v.createdAt, history: v.history,
    },
  });
}

// ── GET /api/v1/me ───────────────────────────────────────────────────────────
export async function whoAmI(ctx: ApiContext) {
  return apiOk({ data: { shop: ctx.shop, scopes: ctx.scopes, rateLimitPerMin: ctx.rate.limit } });
}
