import { NextResponse } from 'next/server';
import { searchWords, wordsFilter } from '@/lib/textSearch';
import { parseBundleItems, parseProductKind, sellableInfo } from '@/lib/productKinds';
import { randomBytes } from 'crypto';
import { authenticateMobile } from '@/lib/mobileAuth';
import { mobilePermissionDenied, mobilePermissionDeniedAny, userCan } from '@/lib/permissionGuard';
import { recordAudit } from '@/lib/audit';
import { getTenantModels } from '@/lib/tenantDb';
import { branchFilter } from '@/lib/branchScope';
import { parseIntegerSum, searchPattern } from '@/lib/security';
import { getMasterModels } from '@/lib/masterDb';
import { termsFor } from '@/lib/businessTypes';
import { isProductUnit, parseProductFields, productFieldErrorText } from '@/lib/productFields';
import { isTenantUploadUrl } from '@/lib/fileUrl';
import { Types } from 'mongoose';
import type { ProductUnit } from '@/lib/businessTypes';
import { getDictionary } from '@/lib/i18n/dict';
import { parseQty } from '@/lib/qty';
import { ensureMainBranchId } from '@/lib/mainBranch';
import { rememberBarcodeNames } from '@/lib/barcodeLookup';
import { findBarcodeConflict } from '@/lib/productBarcodes';
import { tr } from '@/lib/i18n/fmt';
import { parseMxikInput } from '@/lib/mxik';
import { resolveOrgFeatures } from '@/lib/features';
import { ensureMenuFlags, isOnMenu, stockOnlyFilter } from '@/lib/restaurant/menuFlags';

/** Matn maydonlari uzunlik chegarasi — oshsa 400 (xotira/DB to'ldirish himoyasi) */
const MAX_LEN = { name: 120, code: 64, barcode: 64, brand: 60, notes: 500 } as const;
const tooLong = (v: string, max: number) => v.length > max;

export async function GET(req: Request) {
  const auth = await authenticateMobile(req);
  if (auth instanceof NextResponse) return auth;
  const user = auth;
  if (!user || !user.dbName) {
    return NextResponse.json({ error: 'Avtorizatsiya kerak.' }, { status: 401 });
  }
  // Ombor ro'yxati; sotuv/filialga berish/to'plam tuzishda mahsulot tanlash uchun ham kerak
  { const denied = await mobilePermissionDeniedAny(user, ['products.view', 'sale.create', 'transfer.create', 'product.create']); if (denied) return denied; }
  const { Product, Branch, ShopSettings, Order } = await getTenantModels(user.dbName);
  const canViewCost = await userCan(user, 'product.viewCost');

  const url = new URL(req.url);
  // ?bundle=1 — to'plam tarkibi uchun: yangi mahsulot tushadigan omborning sotuvdagi sanaladigan tovarlari
  const forBundle = url.searchParams.get('bundle') === '1';
  // ?stock=1 — «Mahsulotlar» (ombor) tabi: restoran do'konida (stollar moduli) faqat xom ashyo va tayyor tovar,
  // taom/xizmat — «Menyu» bo'limida (web /app/menu). Sotuv/ko'chirish tanlovlarida (stock'siz) o'zgarmaydi.
  let restaurant = false;
  if (!forBundle && url.searchParams.get('stock') === '1' && user.organizationId) {
    const { Organization } = await getMasterModels();
    const org = await Organization.findById(user.organizationId).select('plan features businessType').lean();
    restaurant = !!org && !!resolveOrgFeatures(org).tables;
    if (restaurant) await ensureMenuFlags({ Product, ShopSettings, Order });
  }
  // Regex injection/ReDoS himoyasi: ekranlangan, 50 belgigacha
  const q = searchPattern(url.searchParams.get('q'));
  // Sahifa 1..1000 — cheksiz skip() bilan DB'ni qiynamaslik uchun
  const page = Math.min(1000, Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1));
  const limit = 30;

  // Ombor faqat qoldiq — sotilganlar bu yerda emas ("Sotildi" da)
  const filter: Record<string, unknown> = forBundle
    ? {
      branchId: user.role === 'user' && user.branchId ? user.branchId : await ensureMainBranchId(Branch),
      status: 'in_stock', trackQuantity: true, kind: { $nin: ['service', 'bundle'] },
    }
    : restaurant
      // Restoran ombori: xom ashyo va tayyor tovar, tugaganlari ham (0 — to'ldirish kerak)
      ? { ...branchFilter(user), ...stockOnlyFilter(), $and: [{ $or: [{ status: { $ne: 'sold' } }, { trackQuantity: true }] }] }
      : { ...branchFilter(user), status: { $ne: 'sold' } };
  // ?inStock=1&branch=<id> — sotuvda tovar almashtirish: faqat omborda bor va sotuv filialidagi tovarlar
  if (!forBundle && !restaurant && url.searchParams.get('inStock') === '1') filter.status = 'in_stock';
  const br = url.searchParams.get('branch');
  if (!forBundle && br && Types.ObjectId.isValid(br)) {
    const scoped = branchFilter(user) as { branchId?: unknown };
    // Filial login faqat o'z filiali — boshqasi so'ralsa natija bo'sh
    if (scoped.branchId === undefined || String(scoped.branchId) === br) filter.branchId = new Types.ObjectId(br);
    else filter._id = { $exists: false };
  }
  if (q) {
    const qn = q.replace(/\s/g, '');
    const multi = /\s/.test(q.trim());
    filter.$or = [
      wordsFilter(['name', 'brand', 'deviceModel'], searchWords(url.searchParams.get('q'))) ?? { name: { $regex: q, $options: 'i' } },
      ...(multi ? [] : [
      { imei: { $regex: qn, $options: 'i' } },
      { barcode: { $regex: qn, $options: 'i' } },
      { barcodes: { $regex: qn, $options: 'i' } },
      // Mahsulot ID (PRD-…) — IMEI/shtrixi yo'q tovarning barkod yorlig'ida shu kodlanadi (lib/labels/settings.ts)
      { productId: { $regex: qn, $options: 'i' } },
      ]),
    ];
  }

  const [items, total] = await Promise.all([
    Product.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Product.countDocuments(filter),
  ]);
  const sellOf = await sellableInfo(Product, items);

  return NextResponse.json({
    page,
    total,
    hasMore: page * limit < total,
    items: items.map((p) => ({
      id: String(p._id),
      name: p.name,
      imei: p.imei,
      barcode: p.barcode ?? null,
      barcodes: p.barcodes?.length ? p.barcodes : undefined,
      productId: p.productId ?? null,
      salePrice: p.salePrice,
      purchasePrice: canViewCost ? p.purchasePrice : 0,
      costHidden: !canViewCost,
      status: p.status,
      kind: p.kind ?? 'goods',
      trackQuantity: sellOf(p).tracked,
      available: sellOf(p).available,
      unit: p.unit ?? null,
      // Restoran omborida: tovar menyuga ham qo'shilganmi («Menyuda» belgisi)
      ...(restaurant ? { menuItem: isOnMenu(p) } : {}),
    })),
  });
}

/** Variativ tovar: bitta so'rovda turlar soni chegarasi */
const MAX_VARIANTS = 50;

interface VariantInput { name: string; code: string; barcode: string; salePrice: number; purchasePrice: number; quantity?: unknown }

/**
 * Yangi mahsulot qo'shish (mobil). Filial-login o'z filialiga, admin asosiy omborga.
 * `variants` berilsa — har tur alohida tovar bo'lib yaratiladi (umumiy variantGroupId bilan).
 */
export async function POST(req: Request) {
  const auth = await authenticateMobile(req);
  if (auth instanceof NextResponse) return auth;
  const user = auth;
  if (!user || !user.dbName) {
    return NextResponse.json({ error: 'Avtorizatsiya kerak.' }, { status: 401 });
  }
  { const denied = await mobilePermissionDenied(user, 'product.create'); if (denied) return denied; }
  let body: {
    name?: string; code?: string; barcode?: string; brand?: string; purchasePrice?: number; salePrice?: number; notes?: string;
    oldPrice?: number; photoUrl?: string; categoryId?: string; supplierId?: string; unit?: string; variants?: unknown;
    /** Erkin narx — sotuv narxi 0, kassada narx har safar qo'lda kiritiladi */
    freePrice?: boolean;
    /** Ombordagi soni (IMEI'siz yo'nalishlarda). Berilsa — mahsulot miqdor bilan hisoblanadi */
    quantity?: unknown;
    /** Tur: goods | service | bundle */
    kind?: string;
    /** To'plam tarkibi: [{ productId, qty }] — shu ombordagi sanaladigan tovarlar */
    bundleItems?: unknown;
    /** MXIK (IKPU) — 17 raqam; bo'sh — yo'q */
    ikpu?: unknown;
    /** Markirovkali tovar (DataMatrix) — faqat tovar turida */
    marked?: unknown;
  } & Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Noto\'g\'ri so\'rov.' }, { status: 400 }); }

  const name = String(body.name || '').trim();
  const freePrice = body.freePrice === true;
  const kind = parseProductKind(body.kind);
  const stockless = kind !== 'goods';
  if (stockless && Array.isArray(body.variants) && body.variants.length) {
    return NextResponse.json({ error: 'Xizmat yoki to\'plamda turlar bo\'lmaydi.' }, { status: 400 });
  }
  // Butun so'm — kasr/manfiy narx rad etiladi
  const salePrice = parseIntegerSum(body.salePrice ?? 0) ?? 0;
  const purchasePriceParsed = parseIntegerSum(body.purchasePrice ?? 0);
  if (purchasePriceParsed === null) return NextResponse.json({ error: 'Kelish narxi noto\'g\'ri.' }, { status: 400 });
  const purchasePrice = purchasePriceParsed;
  const oldPriceParsed = body.oldPrice ? parseIntegerSum(body.oldPrice) : 0;
  if (oldPriceParsed === null) return NextResponse.json({ error: 'Eski narx noto\'g\'ri.' }, { status: 400 });
  const oldPrice = oldPriceParsed;
  const code = String(body.code || '').trim().toUpperCase().replace(/\s/g, '');
  const barcode = String(body.barcode || '').trim();
  const brand = String(body.brand || '').trim();
  const notes = String(body.notes || '').trim();
  const photoUrl = String(body.photoUrl || '').trim();
  if (!name) return NextResponse.json({ error: 'Nom kiritilishi shart.' }, { status: 400 });
  if (tooLong(name, MAX_LEN.name) || tooLong(code, MAX_LEN.code) || tooLong(barcode, MAX_LEN.barcode)
    || tooLong(brand, MAX_LEN.brand) || tooLong(notes, MAX_LEN.notes)) {
    return NextResponse.json({ error: 'Matn maydoni juda uzun.' }, { status: 400 });
  }
  // Rasm — faqat shu do'kon papkasiga yuklangan fayl (tashqi/boshqa do'kon havolasi rad)
  if (photoUrl && !isTenantUploadUrl(photoUrl, user.dbName)) {
    return NextResponse.json({ error: 'Rasm manzili noto\'g\'ri.' }, { status: 400 });
  }
  if (body.unit && !isProductUnit(body.unit)) return NextResponse.json({ error: 'O\'lchov birligi noto\'g\'ri.' }, { status: 400 });
  const ikpu = parseMxikInput(typeof body.ikpu === 'string' ? body.ikpu : '');
  if (ikpu === null) return NextResponse.json({ error: getDictionary('uz').stock.mxik.invalid }, { status: 400 });
  const marked = body.marked === true && !stockless;

  // Turlar (variantlar) — har biri: nom, kod, shtrix, narx (berilmasa asosiy narx)
  const variants: VariantInput[] = [];
  if (Array.isArray(body.variants) && body.variants.length) {
    if (body.variants.length > MAX_VARIANTS) return NextResponse.json({ error: `Turlar soni ${MAX_VARIANTS} tadan oshmasin.` }, { status: 400 });
    for (const raw of body.variants as Record<string, unknown>[]) {
      const vName = String(raw?.name ?? '').trim();
      const vCode = String(raw?.code ?? '').trim().toUpperCase().replace(/\s/g, '');
      const vBarcode = String(raw?.barcode ?? '').trim();
      const vSale = raw?.salePrice ? parseIntegerSum(raw.salePrice) : salePrice;
      const vBuy = raw?.purchasePrice ? parseIntegerSum(raw.purchasePrice) : purchasePrice;
      if (!vName) return NextResponse.json({ error: 'Har bir tur nomini kiriting.' }, { status: 400 });
      if (tooLong(vName, 60) || tooLong(vCode, MAX_LEN.code) || tooLong(vBarcode, MAX_LEN.barcode)) {
        return NextResponse.json({ error: 'Matn maydoni juda uzun.' }, { status: 400 });
      }
      if (vSale === null || (vSale <= 0 && !freePrice) || vBuy === null) return NextResponse.json({ error: `«${vName}» narxi noto'g'ri.` }, { status: 400 });
      variants.push({ name: vName, code: vCode, barcode: vBarcode, salePrice: vSale, purchasePrice: vBuy, quantity: raw?.quantity });
    }
  } else if (salePrice <= 0 && !freePrice) {
    return NextResponse.json({ error: 'Sotuv narxi noto\'g\'ri.' }, { status: 400 });
  }

  // Yo'nalish: telefon do'konda IMEI majburiy, qolgan maydonlar PRODUCT_FIELDS bo'yicha
  const { Organization } = await getMasterModels();
  const org = await Organization.findById(user.organizationId, { businessType: 1, productFieldsExtra: 1 }).lean();
  const businessType = org?.businessType;
  // Xato matnlari mobil API'dagi boshqalar kabi o'zbekcha
  const stockDict = getDictionary('uz').stock;
  const hasImei = termsFor(businessType).hasImei;
  if (hasImei && !stockless && (variants.length ? variants.some((v) => v.code.length < 10) : code.length < 10)) {
    return NextResponse.json({ error: stockDict.msg.imeiMin }, { status: 400 });
  }
  // Miqdor: IMEI'li yo'nalishda har biri alohida dona (miqdor yo'q); qolganida berilsa — hisobli mahsulot
  const unit = (body.unit as ProductUnit | undefined) ?? 'dona';
  const qtyOf = (raw: unknown): number | null | undefined => {
    if (hasImei || stockless || raw === undefined || raw === null || raw === '') return undefined;
    return parseQty(raw, unit);
  };
  const mainQty = qtyOf(body.quantity);
  if (mainQty === null || variants.some((v) => qtyOf(v.quantity) === null)) {
    return NextResponse.json({ error: 'Miqdor noto\'g\'ri.' }, { status: 400 });
  }
  const extra = parseProductFields(businessType, (key) => body[key], org?.productFieldsExtra);
  if (!extra.ok) {
    return NextResponse.json({ error: productFieldErrorText(extra, stockDict.fields.labels, stockDict.msg) }, { status: 400 });
  }

  const { Product, Branch, ProductCategory, Supplier } = await getTenantModels(user.dbName);

  // Turkum va yetkazib beruvchi — shu do'kon bazasida mavjud bo'lishi shart
  let category: { categoryId: Types.ObjectId; category: string } | null = null;
  if (body.categoryId) {
    const cat = Types.ObjectId.isValid(String(body.categoryId))
      ? await ProductCategory.findById(String(body.categoryId), { name: 1 }).lean() : null;
    if (!cat) return NextResponse.json({ error: 'Turkum topilmadi.' }, { status: 400 });
    category = { categoryId: cat._id, category: cat.name };
  }
  let supplierId: Types.ObjectId | undefined;
  // Web readSupplierChoice bilan bir xil: «Yetkazib beruvchilar» huquqisiz tanlov e'tiborsiz qoldiriladi
  if (body.supplierId && (await userCan(user, 'suppliers.manage'))) {
    const sup = Types.ObjectId.isValid(String(body.supplierId))
      ? await Supplier.findById(String(body.supplierId), { _id: 1 }).lean() : null;
    if (!sup) return NextResponse.json({ error: 'Yetkazib beruvchi topilmadi.' }, { status: 400 });
    supplierId = sup._id;
  }

  // Web createProductAction bilan bir xil ombor: filial xodimi → o'z filiali, egasi → «Asosiy ombor»
  const branchId = user.role === 'user' && user.branchId ? user.branchId : await ensureMainBranchId(Branch);

  // To'plam tarkibi — mahsulot tushadigan ombor tovarlaridan; kelish narxi berilmasa — tarkib tannarxi
  let bundle: { items: { productId: Types.ObjectId; qty: number }[]; cost: number } | null = null;
  if (kind === 'bundle') {
    const parsed = await parseBundleItems(Product, body.bundleItems, branchId, {
      empty: stockDict.msg.bundleEmpty,
      invalid: stockDict.msg.bundleInvalid,
      tooMany: stockDict.msg.bundleTooMany,
      notFound: stockDict.msg.bundleNotFound,
      notCountable: stockDict.msg.bundleNotCountable,
    });
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    bundle = parsed;
  }

  // Kod/IMEI berilmasa avtomatik yaratamiz — vaqt + tasodifiy qism (bir ms ichida ikki so'rov to'qnashmasin)
  const autoCode = () => `SVR-${Date.now().toString(36).toUpperCase()}-${randomBytes(3).toString('hex').toUpperCase()}`;
  const rows = variants.length
    ? variants.map((v) => ({ name: `${name} ${v.name}`, variantName: v.name, imei: v.code || autoCode(), barcode: v.barcode, salePrice: v.salePrice, purchasePrice: v.purchasePrice, qty: qtyOf(v.quantity) ?? mainQty }))
    : [{ name, variantName: undefined, imei: code || autoCode(), barcode, salePrice, purchasePrice, qty: mainQty }];
  const codes = rows.map((r) => r.imei);
  if (new Set(codes).size !== codes.length) return NextResponse.json({ error: 'Turlarning kodlari takrorlanmasin.' }, { status: 400 });
  const dup = await Product.findOne({ imei: { $in: codes } }, { imei: 1 }).lean();
  if (dup) return NextResponse.json({ error: `Bu kod/IMEI allaqachon mavjud: ${dup.imei}` }, { status: 409 });
  // Shtrix-kod boshqa tovarda bo'lmasin (filialdagi nusxasi mumkin — lib/productBarcodes.ts, web bilan bir qoida)
  const bcs = rows.map((r) => r.barcode).filter(Boolean);
  if (new Set(bcs).size !== bcs.length) return NextResponse.json({ error: 'Turlarning shtrix-kodlari takrorlanmasin.' }, { status: 400 });
  for (const r of rows) {
    if (!r.barcode) continue;
    const taken = await findBarcodeConflict(Product, [r.barcode], { name: r.name, branchId });
    if (taken) return NextResponse.json({ error: tr(stockDict.msg.barcodeTaken, { code: taken.code, name: taken.name }) }, { status: 409 });
  }

  const variantGroupId = variants.length ? randomBytes(8).toString('hex') : undefined;
  const common = {
    kind,
    ...(bundle ? { bundleItems: bundle.items } : {}),
    brand: brand || undefined,
    oldPrice: oldPrice || undefined,
    photoUrl: photoUrl || undefined,
    branchId, status: 'in_stock' as const,
    notes: notes || undefined,
    ...extra.values,
    ...(body.unit ? { unit: body.unit as ProductUnit } : {}),
    ...(category ?? {}),
    ...(ikpu ? { ikpu } : {}),
    ...(marked ? { marked: true } : {}),
    supplierId: stockless ? undefined : supplierId,
    variantGroupId,
    createdBy: user.username,
    history: [{ action: 'created' as const, detail: 'Mobil ilova orqali qo\'shildi', by: user.username, at: new Date() }],
  };

  let created;
  try {
    created = await Product.insertMany(rows.map((r) => ({
      ...common,
      name: r.name,
      variantName: r.variantName,
      imei: r.imei,
      barcode: r.barcode || undefined,
      salePrice: r.salePrice,
      purchasePrice: bundle && !r.purchasePrice ? bundle.cost : r.purchasePrice,
      // Miqdor berilgan bo'lsa — hisobli mahsulot (web formadagi «Miqdorni hisoblash» bilan bir xil)
      ...(r.qty !== undefined ? { trackQuantity: true, quantity: r.qty, soldQuantity: 0 } : {}),
    })), { ordered: true });
  } catch (err) {
    // Unique indeks (E11000) — findOne va insert orasidagi poyga; 500 emas, 409.
    // ordered: true — xatodan oldingi turlar yozilgan bo'lishi mumkin, ularni qaytaramiz
    if ((err as { code?: number })?.code === 11000) {
      if (variantGroupId) await Product.deleteMany({ variantGroupId });
      return NextResponse.json({ error: 'Bu kod/IMEI allaqachon mavjud.' }, { status: 409 });
    }
    throw err;
  }

  for (const p of created) {
    await recordAudit(user, {
      action: 'product.create',
      entity: 'product',
      entityId: String(p._id),
      summary: `Mahsulot qo'shildi: ${p.name} (mobil)`,
    });
  }

  // Umumiy shtrix-kod lug'ati: boshqa do'kon shu kodni skanerlasa, nom o'zi yoziladi
  await rememberBarcodeNames(user.organizationId, created.map((p) => ({ code: p.barcode, name: p.name })));

  const first = created[0];
  // ids — variantlar bilan qo'shilganda barchasining barkod yorlig'i (mobil: avto-chop etish)
  return NextResponse.json({ id: String(first._id), ids: created.map((p) => String(p._id)), name: first.name, count: created.length }, { status: 201 });
}
