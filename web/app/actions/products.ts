'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { Types } from 'mongoose';
import { getTenantSession } from '@/lib/tenantSession';
import { getSaleRules } from '@/lib/shopSettings';
import { afterSales, checkSaleMarking, loadSaleLines, resolveCustomerFor, saleCoreErrorText, writeSales } from '@/lib/sales/createSales';
import { canBackdateSale, resolveSaleDay, saleDayErrorText } from '@/lib/sales/saleDay';
import { missingPriceRight, resolveSaleTerms, saleTermsErrorText } from '@/lib/sales/terms';
import { branchFilter } from '@/lib/branchScope';
import { reserveStock } from '@/lib/stock';
import { PRODUCT_UNITS, isPhoneShop, type ProductUnit } from '@/lib/businessTypes';
import { ProductStatus } from '@/lib/models/tenant/Product';
import { generateProductCode, generateSku } from '@/lib/productId';
import { uniqueInternalBarcode } from '@/lib/labels/internalBarcode';
import { checkSaleQty, clampQtyToStock, isStockless, parseQtyField } from '@/lib/productQuantity';
import { itemTypeOf, parseBundleItems, parseItemType, parseProductKind } from '@/lib/productKinds';
import { isFractionalUnit, parseQty, priceTimesQty, qtyLabel, roundQty } from '@/lib/qty';
import { parseProductFields, productFieldErrorText, type ProductFieldsResult } from '@/lib/productFields';
import { recordAudit } from '@/lib/audit';
import { markOnboardingStep } from '@/lib/onboarding';
import { ensureMainBranchId } from '@/lib/mainBranch';
import { checkPermission, userCan } from '@/lib/permissionGuard';
import { permissionDeniedError } from '@/lib/permissions';
import { featureDisabledError } from '@/lib/featureAction';
import { isOwnUploadUrl } from '@/lib/fileUrl';
import { getDict, type Dict } from '@/lib/i18n/server';
import { qtyWithUnit, tr } from '@/lib/i18n/fmt';
import { logError } from '@/lib/logger';
import { softDeleteOne } from '@/lib/softDelete';
import { categoryLevelInDb, findOrCreateBrand, findOrCreateCategory } from '@/lib/catalogStore';
import { lookupBarcode, rememberBarcodeNames, type BarcodeLookupResult } from '@/lib/barcodeLookup';
import { addedBarcodes, allBarcodesOf, findBarcodeConflict, parseBarcodeList } from '@/lib/productBarcodes';
import { CATEGORY_MAX_DEPTH, CATEGORY_NAME_MAX } from '@/lib/models/tenant/ProductCategory';
import { BRAND_NAME_MAX } from '@/lib/models/tenant/Brand';
import { LEGACY_CATEGORY_VALUE, normalizeCatalogName } from '@/lib/productCatalog';
import { parseExtraFieldsJson } from '@/lib/productImport';
import { parseMxikInput } from '@/lib/mxik';
import { isValidFactor } from '@/lib/production/calc';

type State = { error?: string; success?: string } | null;
// Mahsulot holati formada: omborda (o'z filialida) yoki sotilgan.
// Boshqa filialga o'tkazish — alohida "Filialga berish" (transfer) orqali.
type LocationStatus = 'warehouse' | 'sold';
type Msg = Dict['stock']['msg'];

/**
 * Formadagi yetkazib beruvchi tanlovi:
 *  - maydon umuman yo'q (huquqsiz — forma ko'rsatmaydi) → 'keep' (o'zgartirilmaydi)
 *  - '' → null (bog'lanish olib tashlanadi)
 *  - mavjud id → ObjectId; noma'lum id → 'invalid'
 */
async function readSupplierChoice(
  formData: FormData,
  user: Parameters<typeof userCan>[0],
  Supplier: Awaited<ReturnType<typeof getTenantSession>>['Supplier'],
): Promise<Types.ObjectId | null | 'keep' | 'invalid'> {
  if (!formData.has('supplierId')) return 'keep';
  if (!(await userCan(user, 'suppliers.manage'))) return 'keep';
  const raw = String(formData.get('supplierId') || '');
  if (!raw) return null;
  if (!Types.ObjectId.isValid(raw)) return 'invalid';
  const exists = await Supplier.exists({ _id: raw });
  return exists ? new Types.ObjectId(raw) : 'invalid';
}

type TenantModels = Awaited<ReturnType<typeof getTenantSession>>;

/**
 * Formadagi turkum (ProductCategory) tanlovi — mobil API bilan bir xil: categoryId + category (nomi):
 *  - maydon yo'q → 'keep' (eski forma: kategoriya matni yo'nalish maydonlari orqali)
 *  - LEGACY_CATEGORY_VALUE → 'legacy' (turkumga bog'lanmagan eski matn o'zgarmaydi)
 *  - '' → null (turkum olib tashlanadi)
 *  - mavjud id → { categoryId, category }; noma'lum id → 'invalid'
 */
async function readCategoryChoice(
  formData: FormData,
  ProductCategory: TenantModels['ProductCategory'],
): Promise<{ categoryId: Types.ObjectId; category: string } | null | 'keep' | 'legacy' | 'invalid'> {
  if (!formData.has('categoryId')) return 'keep';
  const raw = String(formData.get('categoryId') || '');
  if (raw === LEGACY_CATEGORY_VALUE) return 'legacy';
  if (!raw) return null;
  if (!Types.ObjectId.isValid(raw)) return 'invalid';
  const cat = await ProductCategory.findById(raw, { name: 1 }).lean();
  return cat ? { categoryId: cat._id, category: cat.name } : 'invalid';
}

/** Brend — nomi saqlanadi (ro'yxat Brand modelida). Maydon yo'q → 'keep', juda uzun → 'tooLong' */
function readBrand(formData: FormData): string | undefined | 'keep' | 'tooLong' {
  if (!formData.has('brand')) return 'keep';
  const brand = normalizeCatalogName(formData.get('brand'));
  if (brand.length > BRAND_NAME_MAX) return 'tooLong';
  return brand || undefined;
}

/** Qo'shimcha ustunlar: maydon yo'q → 'keep', noto'g'ri → null */
function readExtraFields(formData: FormData): { name: string; value: string }[] | null | 'keep' {
  if (!formData.has('extraFields')) return 'keep';
  return parseExtraFieldsJson(formData.get('extraFields'));
}

/** MXIK (IKPU): maydon yo'q → 'keep', '' → olib tashlash, noto'g'ri (17 raqam emas) → null */
function readMxik(formData: FormData): string | null | 'keep' {
  if (!formData.has('ikpu')) return 'keep';
  return parseMxikInput(formData.get('ikpu'));
}

/** «Markirovkali tovar» tugmasi: forma uni ko'rsatmasa (xizmat/to'plam) `markedField` yo'q → 'keep' */
function readMarked(formData: FormData): boolean | 'keep' {
  if (!formData.has('markedField')) return 'keep';
  return formData.get('marked') === 'on';
}

const parseDecimal = (raw: FormDataEntryValue | null): number | null => {
  const s = String(raw ?? '').replace(/\s/g, '').replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
};

/**
 * Yangi mahsulotda ombor sozlamalari — setStockSettings (lib/production/catalog.ts) bilan bir xil qoidalar:
 * minimal qoldiq (≥ 0, butun birlikda butun), xarid birligi (asosiy birlikdan farqli) + koeffitsient (musbat, ≠ 1).
 * Faqat sanaladigan tovarda; xarid birligi — production/purchasing moduli yoqiq bo'lsa (aks holda e'tiborsiz).
 */
function readCreateStockSettings(
  formData: FormData,
  unit: string | undefined,
  purchasing: boolean,
  t: Dict['stock']['stockSettings'],
): { ok: true; values: { minStock?: number; purchaseUnit?: ProductUnit; purchaseFactor?: number } } | { ok: false; error: string } {
  const values: { minStock?: number; purchaseUnit?: ProductUnit; purchaseFactor?: number } = {};
  const base = unit || 'dona';
  const min = parseDecimal(formData.get('minStock'));
  if (min !== null) {
    if (Number.isNaN(min) || min < 0 || min > 1_000_000 || (!isFractionalUnit(base) && !Number.isInteger(min))) return { ok: false, error: t.minStockInvalid };
    if (min > 0) values.minStock = roundQty(min);
  }
  const pu = String(formData.get('purchaseUnit') || '');
  if (purchasing && pu) {
    const factor = parseDecimal(formData.get('purchaseFactor'));
    if (!(PRODUCT_UNITS as readonly string[]).includes(pu) || pu === base || !isValidFactor(factor) || factor === 1) {
      return { ok: false, error: t.factorRequired };
    }
    values.purchaseUnit = pu as ProductUnit;
    values.purchaseFactor = factor;
  }
  return { ok: true, values };
}

/** To'plam tarkibi xato matnlari (lib/productKinds.ts → parseBundleItems) */
function bundleMsgs(m: Dict['stock']['msg']) {
  return { empty: m.bundleEmpty, invalid: m.bundleInvalid, tooMany: m.bundleTooMany, notFound: m.bundleNotFound, notCountable: m.bundleNotCountable };
}

/** Eski narx: yoqish tugmasi o'chiq bo'lsa 0 (olib tashlanadi), noto'g'ri bo'lsa null */
function readOldPrice(formData: FormData): number | null {
  if (formData.get('oldPriceOn') !== 'on') return 0;
  return parseOptionalPrice(String(formData.get('oldPrice') || ''));
}

/** Narx — faqat butun so'm (kasr/manfiy → null) */
function parsePrice(v: string): number | null {
  const n = Number(v.replace(/\s/g, ''));
  if (!Number.isSafeInteger(n) || n < 0) return null;
  return n;
}

/** Ixtiyoriy narx: bo'sh bo'lsa 0, noto'g'ri (yoki kasr) bo'lsa null */
function parseOptionalPrice(v: string): number | null {
  const t = v.replace(/\s/g, '').trim();
  if (!t) return 0;
  const n = Number(t);
  if (!Number.isSafeInteger(n) || n < 0) return null;
  return n;
}

/** Yo'nalishga xos maydonlar (kategoriya, kafolat, yaroqlilik ...) — xato bo'lsa tayyor matn */
async function readProductFields(
  formData: FormData,
  businessType: string | undefined,
  /** Do'konga xos qo'shimcha maydonlar (ro'yxatdan o'tish ustasi — Organization.productFieldsExtra) */
  extraFields?: readonly string[] | null,
): Promise<Extract<ProductFieldsResult, { ok: true }> | { ok: false; error: string }> {
  const res = parseProductFields(businessType, (key) => formData.get(key), extraFields);
  if (res.ok) return res;
  const d = (await getDict()).stock;
  return { ok: false, error: productFieldErrorText(res, d.fields.labels, d.msg) };
}

function normalizeImei(v: string): string {
  return v.trim().replace(/\s/g, '').toUpperCase();
}

function fmtSum(n: number): string {
  return new Intl.NumberFormat('uz-UZ').format(n) + ' so\'m';
}

function parseLocationStatus(v: string): LocationStatus {
  if (v === 'sold') return 'sold';
  return 'warehouse';
}

/** Rasm URL tekshiruvi: faqat o'zimizning storage + «Rasm/kamera» moduli yoqilgan bo'lsa */
async function photoUrlError(photoUrl: string, mediaUpload: boolean, m: Msg): Promise<State> {
  if (!photoUrl) return null;
  if (!mediaUpload) return featureDisabledError('mediaUpload');
  if (!isOwnUploadUrl(photoUrl)) return { error: m.photoUrlInvalid };
  return null;
}

function applyLocationStatus(
  product: {
    status: ProductStatus;
    branchId: Types.ObjectId;
    trackQuantity: boolean;
    quantity: number;
    soldQuantity: number;
    soldPaymentType?: 'cash' | 'credit';
    soldBankName?: string;
  },
  locationStatus: LocationStatus,
  soldPaymentType: 'cash' | 'credit',
  soldBankName: string,
  creditKassaEnabled: boolean,
  m: Msg
): State {
  if (locationStatus === 'sold') {
    // Tahrir formasi orqali sotish YO'Q — sotuv (Sale yozuvi, kassa, huquqlar) faqat Sotuv oynasida.
    // Allaqachon sotilgan mahsulotda faqat to'lov turi yangilanadi.
    if (product.status !== 'sold') {
      return { error: m.sellOnlyViaSales };
    }
    if (creditKassaEnabled && soldPaymentType === 'credit') {
      if (!soldBankName) return { error: m.bankRequired };
      product.soldPaymentType = 'credit';
      product.soldBankName = soldBankName;
    } else {
      product.soldPaymentType = 'cash';
      product.soldBankName = undefined;
    }
    return null;
  }

  // 'warehouse' = o'z filialida, omborda (in_stock). branchId o'zgarmaydi —
  // boshqa filialga o'tkazish "Filialga berish" (transfer) orqali.
  product.soldPaymentType = undefined;
  product.soldBankName = undefined;
  // Faqat SOTILGAN holatdan omborga QAYTARILGANDA sotilgan sonni nollash.
  // Oddiy tahrirda (allaqachon omborda) soldQuantity saqlanadi — aks holda
  // qisman sotilgan mahsulot tahrir qilinsa, sotuv tarixi yo'qolardi.
  if (product.status === 'sold') {
    product.soldQuantity = 0;
  }
  product.status = 'in_stock';
  return null;
}

export async function createProductAction(_prev: State, formData: FormData): Promise<State> {
  const { user, org, Product, Branch, features, Supplier, SupplierEntry, ProductCategory } = await getTenantSession();
  { const denied = await checkPermission(user, 'product.create'); if (denied) return denied; }
  const m = (await getDict()).stock.msg;
  const phoneShop = isPhoneShop(org);

  const name = String(formData.get('name') || '').trim();
  let imei = normalizeImei(String(formData.get('imei') || ''));
  let barcode = String(formData.get('barcode') || '').trim();
  const color = String(formData.get('color') || '').trim();
  const notes = String(formData.get('notes') || '').trim();
  const photoUrl = String(formData.get('photoUrl') || '').trim();
  const purchasePrice = parsePrice(String(formData.get('purchasePrice') || ''));
  const salePrice = parseOptionalPrice(String(formData.get('salePrice') || ''));
  const wholesalePrice = parseOptionalPrice(String(formData.get('wholesalePrice') || ''));
  // Tur: tovar / xizmat / to'plam. Xizmat va to'plamning qoldig'i, IMEI'si va yetkazib beruvchi qarzi yo'q
  const kind = parseProductKind(formData.get('kind'));
  const stockless = kind !== 'goods';
  // Telefon do'koni: aksessuar — IMEI'siz (shtrix-kod yoki ichki SKU), telefon — IMEI majburiy
  const itemType = phoneShop && !stockless ? parseItemType(formData.get('itemType')) : undefined;
  const needImei = itemType === 'phone';
  const trackQuantity = !stockless && formData.get('trackQuantity') === 'on';
  const quantityRaw = String(formData.get('quantity') || '1');

  if (!name) return { error: m.nameRequired };
  // «Barkod kerak» («Bar bo'limi va barkod» moduli, forma so'ragan bo'lsa): zavod barkodi bo'lmasa — do'kon ichki
  // barkodi; yorliq kartasi shunga qarab
  const barcodeAsked = !!features.barMenu && !phoneShop && kind !== 'service' && formData.get('barcodeAsked') === '1';
  const needBarcode = barcodeAsked && formData.get('needBarcode') === 'on';
  let barcodeCreated = false;
  if (needBarcode && !barcode) {
    barcode = await uniqueInternalBarcode(Product);
    barcodeCreated = true;
  }
  if (needImei) {
    if (!imei || imei.length < 10) return { error: m.imeiMin };
  } else {
    if (barcode) imei = normalizeImei(barcode);
    else imei = generateSku();
  }
  if (purchasePrice === null) return { error: m.purchaseInvalid };
  if (salePrice === null) return { error: m.saleInvalid };
  if (wholesalePrice === null) return { error: m.wholesaleInvalid };
  const oldPrice = readOldPrice(formData);
  if (oldPrice === null) return { error: m.oldPriceInvalid };
  const brand = readBrand(formData);
  if (brand === 'tooLong') return { error: m.brandNameTooLong };
  const extraFields = readExtraFields(formData);
  if (extraFields === null) return { error: (await getDict()).importer.extra.invalid };
  const extra = await readProductFields(formData, org.businessType, org.productFieldsExtra);
  if (!extra.ok) return { error: extra.error };
  const categoryChoice = await readCategoryChoice(formData, ProductCategory);
  if (categoryChoice === 'invalid') return { error: m.categoryNotFound };
  // Kasrli birlikda (kg, m…) miqdor ≤3 xona kasr, aks holda butun
  const quantity = trackQuantity ? parseQtyField(quantityRaw, 1, extra.values.unit) : 1;
  const ikpu = readMxik(formData);
  if (ikpu === null) return { error: (await getDict()).stock.mxik.invalid };
  const marked = kind === 'goods' && readMarked(formData) === true;
  // Minimal qoldiq / xarid birligi — sanaladigan tovarda shu formadan (sex: docs/SEX_API.md)
  const stockSettings = trackQuantity
    ? readCreateStockSettings(formData, extra.values.unit, !!(features.production || features.purchasing), (await getDict()).stock.stockSettings)
    : { ok: true as const, values: {} };
  if (!stockSettings.ok) return { error: stockSettings.error };
  { const photoErr = await photoUrlError(photoUrl, features.mediaUpload, m); if (photoErr) return photoErr; }
  const supplierChoice = await readSupplierChoice(formData, user, Supplier);
  if (supplierChoice === 'invalid') return { error: (await getDict()).stock.suppliers.msg.badSupplier };
  const supplierId = !stockless && supplierChoice instanceof Types.ObjectId ? supplierChoice : undefined;
  const supplierDebt = !!supplierId && formData.get('supplierDebt') === 'on' && purchasePrice > 0;

  // Mahsulot joriy profilga qo'shiladi (tanlovsiz):
  //  - filial-login → o'z filiali
  //  - admin (biznes egasi) → o'zining "Asosiy ombori" (isMain), keyin "Filialga berish" orqali o'tkaziladi
  const targetBranchId =
    user.role === 'user' && user.branchId
      ? user.branchId
      : await ensureMainBranchId(Branch);
  const branch = await Branch.findOne({ _id: targetBranchId, active: true }).lean();
  if (!branch) return { error: m.warehouseNotFound };

  const dup = await Product.findOne({ imei }).lean();
  if (dup) return { error: m.imeiDup };

  // Qo'shimcha shtrix-kodlar — boshqa tovarda bo'lmasin (filialdagi nusxasi mumkin — lib/productBarcodes.ts)
  const extraCodes = parseBarcodeList(formData.get('barcodes'), barcode);
  if (!extraCodes.ok) return { error: m.barcodesInvalid };
  {
    const taken = await findBarcodeConflict(Product, allBarcodesOf({ barcode, barcodes: extraCodes.codes }), { name, branchId: targetBranchId });
    if (taken) return { error: tr(m.barcodeTaken, { code: taken.code, name: taken.name }) };
  }

  // To'plam tarkibi — shu omborning sanaladigan tovarlari; kelish narxi berilmasa — tarkib tannarxi
  let bundle: { items: { productId: Types.ObjectId; qty: number }[]; cost: number } | null = null;
  if (kind === 'bundle') {
    const parsed = await parseBundleItems(Product, formData.get('bundleItems'), targetBranchId, bundleMsgs(m));
    if (!parsed.ok) return { error: parsed.error };
    bundle = parsed;
  }

  try {
    const product = await Product.create({
      productId: generateProductCode(),
      kind,
      ...(itemType === 'accessory' ? { itemType } : {}),
      ...(bundle ? { bundleItems: bundle.items } : {}),
      name,
      imei,
      barcode: barcode || undefined,
      barcodes: extraCodes.codes.length ? extraCodes.codes : undefined,
      color: color || undefined,
      purchasePrice: bundle && !purchasePrice ? bundle.cost : purchasePrice,
      salePrice,
      wholesalePrice: wholesalePrice || undefined,
      oldPrice: oldPrice || undefined,
      brand: brand === 'keep' ? undefined : brand,
      trackQuantity,
      quantity,
      soldQuantity: 0,
      status: 'in_stock',
      branchId: targetBranchId,
      notes: notes || undefined,
      photoUrl: photoUrl || undefined,
      ...extra.values,
      ...(Array.isArray(extraFields) && extraFields.length ? { extraFields } : {}),
      ...(categoryChoice && typeof categoryChoice === 'object' ? categoryChoice : {}),
      ...(ikpu && ikpu !== 'keep' ? { ikpu } : {}),
      ...(marked ? { marked: true } : {}),
      ...stockSettings.values,
      createdBy: user.username,
      supplierId,
      history: [{ action: 'created', detail: branch.name, by: user.username, at: new Date() }],
    });
    // Tovar qarzga olingan bo'lsa — yetkazib beruvchiga qarz yoziladi (kelish narxi × son)
    if (supplierDebt && supplierId) {
      try {
        await SupplierEntry.create({
          supplierId,
          type: 'purchase',
          amount: priceTimesQty(purchasePrice, quantity),
          note: quantity !== 1 ? `${name} × ${qtyLabel(quantity, extra.values.unit)}` : name,
          productId: product._id,
          at: new Date(),
          by: user.username,
        });
      } catch (err) {
        // Mahsulot saqlandi — qarz yozuvi tushmasa ham oqim buzilmaydi (qo'lda qo'shish mumkin)
        logError('supplier debt entry failed', err, { user: user.username, dbName: user.dbName });
      }
    }
    await recordAudit(user, {
      action: 'product.create',
      entity: 'product',
      entityId: String(product._id),
      summary: `Mahsulot qo'shildi: ${name}`,
    });
    await markOnboardingStep(user.organizationId, 'productAdded');
    // Umumiy shtrix-kod lug'ati: boshqa do'kon shu kodni skanerlasa, nom o'zi yoziladi
    if (barcode || extraCodes.codes.length) {
      await rememberBarcodeNames(user.organizationId, allBarcodesOf({ barcode, barcodes: extraCodes.codes }).map((code) => ({ code, name })));
    }
    revalidatePath('/app');
    revalidatePath('/app/products');
    // created=1 — toast (SearchParamToast uni URL'dan olib tashlaydi); added=1 qoladi — «barkod chop eting» kartasi va avto-chop etish.
    // bc=1 — «Barkod kerak» belgilangan (yorliq darhol chop etiladi), bc=0 — barkod kerak emas (yorliq taklif qilinmaydi)
    const bc = barcodeAsked ? `&bc=${needBarcode ? (barcodeCreated ? 'new' : '1') : '0'}` : '';
    redirect(`/app/products/${product._id}?created=1&added=1${bc}`);
  } catch (err) {
    if (err && typeof err === 'object' && 'digest' in err) throw err;
    return { error: m.createFailed };
  }
}

export async function updateProductAction(_prev: State, formData: FormData): Promise<State> {
  const { user, org, Product, Sale, CreditBank, features, Supplier, ProductCategory } = await getTenantSession();
  { const denied = await checkPermission(user, 'product.edit'); if (denied) return denied; }
  const m = (await getDict()).stock.msg;
  // Kelish narxini ko'rmaydigan xodim formada uni yubormaydi — mavjud qiymat saqlanadi
  const canViewCost = await userCan(user, 'product.viewCost');
  const phoneShop = isPhoneShop(org);

  const productId = String(formData.get('productId') || '');
  const name = String(formData.get('name') || '').trim();
  const imeiRaw = normalizeImei(String(formData.get('imei') || ''));
  const barcode = String(formData.get('barcode') || '').trim();
  const color = String(formData.get('color') || '').trim();
  const locationStatus = parseLocationStatus(String(formData.get('locationStatus') || 'warehouse'));
  const soldPaymentType = String(formData.get('soldPaymentType') || 'cash') === 'credit' ? 'credit' : 'cash';
  const soldBankName = String(formData.get('soldBankName') || '').trim();
  const notes = String(formData.get('notes') || '').trim();
  const photoUrl = String(formData.get('photoUrl') || '').trim();
  let purchasePrice = canViewCost ? parsePrice(String(formData.get('purchasePrice') || '')) : 0;
  const salePrice = parseOptionalPrice(String(formData.get('salePrice') || ''));
  const wholesalePrice = parseOptionalPrice(String(formData.get('wholesalePrice') || ''));
  const trackQuantity = formData.get('trackQuantity') === 'on';
  const quantityRaw = String(formData.get('quantity') || '1');

  if (!productId) return { error: m.notFound };
  if (!name) return { error: m.nameRequired };
  // Telefon do'koni: forma turi (telefon/aksessuar) yuborgan bo'lsa — shu, aks holda mahsulotning joriy turi (pastda)
  const itemTypeRaw = phoneShop && formData.has('itemType') ? parseItemType(formData.get('itemType')) : null;
  // IMEI'siz (Excel importi) tovarda IMEI bo'sh qolishi mumkin — pastda, mahsulot o'qilgach tekshiriladi
  if (phoneShop && itemTypeRaw !== 'accessory' && imeiRaw && imeiRaw.length < 10) return { error: m.imeiInvalid };
  if (purchasePrice === null) return { error: m.purchaseInvalid };
  if (salePrice === null) return { error: m.saleInvalid };
  if (wholesalePrice === null) return { error: m.wholesaleInvalid };
  const oldPrice = readOldPrice(formData);
  if (oldPrice === null) return { error: m.oldPriceInvalid };
  const brand = readBrand(formData);
  if (brand === 'tooLong') return { error: m.brandNameTooLong };
  const extraFields = readExtraFields(formData);
  if (extraFields === null) return { error: (await getDict()).importer.extra.invalid };
  const extra = await readProductFields(formData, org.businessType, org.productFieldsExtra);
  if (!extra.ok) return { error: extra.error };
  const categoryChoice = await readCategoryChoice(formData, ProductCategory);
  if (categoryChoice === 'invalid') return { error: m.categoryNotFound };
  const ikpu = readMxik(formData);
  if (ikpu === null) return { error: (await getDict()).stock.mxik.invalid };
  const marked = readMarked(formData);
  { const photoErr = await photoUrlError(photoUrl, features.mediaUpload, m); if (photoErr) return photoErr; }

  if (!Types.ObjectId.isValid(productId)) return { error: m.notFound };
  // Filial login faqat o'z filiali mahsulotini tahrirlaydi (IDOR himoyasi)
  const product = await Product.findOne({ _id: productId, ...branchFilter(user) });
  if (!product) return { error: m.notFound };
  const itemType = phoneShop && (product.kind ?? 'goods') === 'goods' ? (itemTypeRaw ?? itemTypeOf(product)) : null;
  // Aksessuarda IMEI yo'q — `imei` (ichki SKU/shtrix-kod) o'zgarmaydi; telefonga o'tkazilsa IMEI majburiy
  const needImei = itemType === 'phone';
  if (needImei && !imeiRaw && !product.imeiPending) return { error: m.imeiInvalid };

  // Tahrir formasi orqali sotish — taqiqlangan (Sale yozuvi va kassa chetlab o'tilardi)
  if (locationStatus === 'sold' && product.status !== 'sold') {
    return { error: m.sellOnlyViaSales };
  }
  // Sotilganni omborga qaytarish = sotuvni bekor qilish bilan teng: "sale.cancel" huquqi kerak,
  // faol Sale yozuvi bo'lsa — avval o'sha sotuv bekor qilinadi (u o'zi mahsulotni qaytaradi)
  if (locationStatus === 'warehouse' && product.status === 'sold') {
    if (!(await userCan(user, 'sale.cancel'))) return permissionDeniedError('sale.cancel');
    const activeSale = await Sale.exists({ productId: product._id, status: { $ne: 'cancelled' } });
    if (activeSale) {
      return { error: m.activeSaleExists };
    }
  }

  const prevSalePrice = product.salePrice;
  const prevPurchasePrice = product.purchasePrice;
  if (!canViewCost) purchasePrice = prevPurchasePrice;

  if (locationStatus === 'sold' && features.creditKassa && soldPaymentType === 'credit') {
    const bank = await CreditBank.findOne({ name: soldBankName, active: true }).lean();
    if (!bank) return { error: m.bankNotFound };
  }

  if (needImei && imeiRaw) {
    const dup = await Product.findOne({ imei: imeiRaw, _id: { $ne: productId } }).lean();
    if (dup) return { error: m.imeiDupOther };
  }

  // Qo'shimcha shtrix-kodlar: maydon formada bo'lsa yangilanadi; faqat yangi qo'shilgan kodlar noyoblikka tekshiriladi
  // (eski ma'lumotdagi takror tahrirni to'smaydi)
  const extraCodes = formData.has('barcodes') ? parseBarcodeList(formData.get('barcodes'), barcode) : null;
  if (extraCodes && !extraCodes.ok) return { error: m.barcodesInvalid };
  {
    const nextCodes = allBarcodesOf({ barcode, barcodes: extraCodes?.ok ? extraCodes.codes : (product.barcodes ?? []).filter((c) => c !== barcode) });
    const taken = await findBarcodeConflict(Product, addedBarcodes(product, nextCodes), {
      _id: product._id, name, itemCode: product.itemCode, branchId: product.branchId,
    });
    if (taken) return { error: tr(m.barcodeTaken, { code: taken.code, name: taken.name }) };
  }

  const supplierChoice = await readSupplierChoice(formData, user, Supplier);
  if (supplierChoice === 'invalid') return { error: (await getDict()).stock.suppliers.msg.badSupplier };
  if (supplierChoice !== 'keep') product.supplierId = supplierChoice ?? undefined;

  product.name = name;
  // IMEI kiritildi — «IMEI kiriting» bildirishnomasi shu tovar uchun yo'qoladi
  if (needImei && imeiRaw) {
    product.imei = imeiRaw;
    product.imeiPending = undefined;
  }
  if (itemType) {
    product.itemType = itemType === 'accessory' ? 'accessory' : undefined;
    // Aksessuarga «IMEI kiriting» eslatmasi kerak emas
    if (itemType === 'accessory') product.imeiPending = undefined;
  }
  product.barcode = barcode || undefined;
  if (extraCodes?.ok) product.barcodes = extraCodes.codes.length ? extraCodes.codes : undefined;
  else if (barcode && product.barcodes?.includes(barcode)) product.barcodes = product.barcodes.filter((c) => c !== barcode);
  product.color = color || undefined;
  product.notes = notes || undefined;
  product.photoUrl = photoUrl || undefined;
  product.purchasePrice = purchasePrice;
  product.salePrice = salePrice;
  product.wholesalePrice = wholesalePrice || undefined;
  product.oldPrice = oldPrice || undefined;
  if (brand !== 'keep') product.brand = brand;
  if (extraFields !== 'keep') product.extraFields = extraFields.length ? extraFields : undefined;
  if (ikpu !== 'keep') product.ikpu = ikpu || undefined;
  // Markirovka — faqat tovarda (xizmat/to'plam formasi bu tugmani ko'rsatmaydi)
  if (marked !== 'keep') product.marked = marked && (product.kind ?? 'goods') === 'goods' ? true : undefined;
  // Faqat joriy yo'nalish maydonlari yangilanadi; boshqa yo'nalishdan qolgan qiymatlarga tegilmaydi.
  // Turkum tanlovi bo'lsa — kategoriya matni categoryId bo'yicha (pastda), yo'nalish maydonidan emas
  for (const key of extra.keys) {
    if (key === 'category' && categoryChoice !== 'keep') continue;
    product.set(key, extra.values[key]);
  }
  if (categoryChoice === null) {
    product.categoryId = undefined;
    product.category = undefined;
  } else if (categoryChoice && typeof categoryChoice === 'object') {
    product.categoryId = categoryChoice.categoryId;
    product.category = categoryChoice.category;
  }
  const stockless = isStockless(product);
  if (stockless) {
    // Xizmat/to'plam: qoldiq yo'q; to'plam tarkibi formada bo'lsa — yangilanadi (shu ombor tovarlari)
    product.trackQuantity = false;
    product.quantity = 1;
    product.soldQuantity = 0;
    if (product.kind === 'bundle' && formData.has('bundleItems')) {
      const parsed = await parseBundleItems(Product, formData.get('bundleItems'), product.branchId, bundleMsgs(m));
      if (!parsed.ok) return { error: parsed.error };
      product.set('bundleItems', parsed.items);
    }
  } else {
  product.trackQuantity = trackQuantity;
  if (trackQuantity) {
    // Birlik shu formada o'zgargan bo'lishi mumkin — yangisi bo'yicha (kg → kasr, dona → butun)
    const quantity = parseQtyField(quantityRaw, 1, product.unit);
    // Kasrda sotilgan mahsulotni butun birlikka (kg → dona) o'tkazib bo'lmaydi — sotuv tarixi buziladi
    if (!isFractionalUnit(product.unit) && !Number.isInteger(product.soldQuantity ?? 0)) {
      return { error: m.unitNeedsFraction };
    }
    if (roundQty(quantity - product.soldQuantity) < 0) {
      return { error: m.qtyBelowSold };
    }
    product.quantity = quantity;
  } else {
    product.quantity = 1;
    product.soldQuantity = product.status === 'sold' ? 1 : 0;
  }
  }
  if (!product.productId) product.productId = generateProductCode();
  if (!product.createdBy) product.createdBy = user.username;

  const prevStatus = product.status;

  // Xizmat/to'plam doim sotuvda — «sotildi» holatiga o'tkazilmaydi
  const locationErr = stockless ? null : applyLocationStatus(
    product,
    locationStatus,
    soldPaymentType,
    soldBankName,
    features.creditKassa,
    m
  );
  if (locationErr) return locationErr;

  // Amallar tarixini yozish
  if (!Array.isArray(product.history)) product.history = [];
  const now = new Date();
  if (product.status === 'sold' && prevStatus !== 'sold') {
    product.soldAt = now;
    product.history.push({ action: 'sold', detail: fmtSum(product.salePrice), by: user.username, at: now });
  } else if (prevStatus === 'sold' && product.status === 'in_stock') {
    product.soldAt = undefined;
    product.history.push({ action: 'returned', by: user.username, at: now });
  } else {
    product.history.push({ action: 'edited', by: user.username, at: now });
  }

  try {
    await product.save();
    const priceChanged = prevSalePrice !== salePrice || prevPurchasePrice !== purchasePrice;
    await recordAudit(user, {
      action: priceChanged ? 'product.price_change' : 'product.update',
      entity: 'product',
      entityId: productId,
      summary: priceChanged
        ? `Narx o'zgardi: ${name} (sotuv ${fmtSum(prevSalePrice)} → ${fmtSum(salePrice)})`
        : `Mahsulot tahrirlandi: ${name}`,
      meta: priceChanged
        ? { prevSalePrice, salePrice, prevPurchasePrice, purchasePrice }
        : undefined,
    });
    if (product.barcode || product.barcodes?.length) {
      await rememberBarcodeNames(user.organizationId, allBarcodesOf(product).map((code) => ({ code, name })));
    }
    revalidatePath('/app');
    revalidatePath('/app/products');
    revalidatePath(`/app/products/${productId}`);
    return { success: m.saved };
  } catch {
    return { error: m.saveFailed };
  }
}

/** Ro'yxatdan tezkor: mahsulotni sotilgan deb belgilash (naqd) + Sotuv yozuvi (mijoz majburiy) */
export async function quickMarkSoldAction(_prev: State, formData: FormData): Promise<State> {
  const { user, org, Product, Sale, Customer, ShopSettings, features } = await getTenantSession();
  { const denied = await checkPermission(user, 'sale.create'); if (denied) return denied; }
  const dict = await getDict();
  const m = dict.stock.msg;
  const productId = String(formData.get('productId') || '');
  const qtyRaw = String(formData.get('qty') || '1');
  const priceRaw = String(formData.get('salePrice') || '').trim();
  if (!productId || !Types.ObjectId.isValid(productId)) return { error: m.notFound };
  // O'tgan kun bilan kiritish — faqat telefon do'kon egasi (lib/sales/saleDay)
  const day = resolveSaleDay(formData.get('saleDay'), canBackdateSale(user, org));
  if (!day.ok) return { error: saleDayErrorText(day.error, dict) };

  const found = await Product.findOne({ _id: productId, ...branchFilter(user) }).lean();
  if (!found) return { error: m.notFound };
  if (found.status !== 'in_stock') return { error: m.alreadySold };

  // Sotilgan narx: kiritilgan bo'lsa — o'sha; bo'lmasa mavjud narx
  let salePrice = found.salePrice;
  if (priceRaw) {
    const p = parseOptionalPrice(priceRaw);
    if (p === null || p <= 0) return { error: m.soldPriceInvalid };
    salePrice = p;
  }
  if (!salePrice || salePrice <= 0) return { error: 'PRICE_REQUIRED' };

  // dona — butun, kg/m… — ≤3 xona kasr; qoldiqdan oshsa qoldiqqacha qisqaradi
  // Xizmat/to'plam — qoldiqqa qisqartirilmaydi (to'plam tarkibini reserveStock atomik tekshiradi)
  const reqQty = parseQty(qtyRaw, found.unit);
  const picked = isStockless(found) ? checkSaleQty(found, reqQty) : clampQtyToStock(found, reqQty);
  if (!picked.ok) return { error: picked.reason === 'badQty' ? m.sellQtyInvalid : m.noStock };

  // Do'kon qoidasi: sotuvda narxni o'zgartirish o'chiq — katalog narxi bor tovarga boshqa narx yo'q
  const rules = await getSaleRules(ShopSettings);
  if (!rules.allowPriceChange && found.salePrice > 0 && salePrice !== found.salePrice) {
    return { error: saleCoreErrorText({ code: 'priceChangeOff' }, dict) };
  }
  // Qolgani — sotuv yadrosi (lib/sales/createSales): web «Yangi sotuv», POS, mobil bilan bir qoida
  const loaded = await loadSaleLines({ Product }, user, [{ productId, qty: picked.qty }], rules);
  if (!loaded.ok) return { error: saleCoreErrorText(loaded.error, dict) };
  const line = loaded.lines[0];
  const total = priceTimesQty(salePrice, line.qty);
  // Ro'yxat narxidan arzon — sale.discount, qimmat — sale.editPrice
  const right = await missingPriceRight(line.listTotal, total, found.salePrice > 0, (k) => userCan(user, k));
  if (right) return permissionDeniedError(right);
  const t = await resolveSaleTerms({ paymentType: 'cash', total, lineCount: 1, features }, async () => false);
  if (!t.ok) return { error: saleTermsErrorText(t.error, dict) };
  // Naqd — mijoz ixtiyoriy (tanlangan yoki ism + telefon bo'lsa — mijozlar ro'yxatiga)
  const cust = await resolveCustomerFor({ Customer }, {
    customerId: String(formData.get('customerId') || '').slice(0, 40),
    name: String(formData.get('customerName') || '').slice(0, 120),
    phone: String(formData.get('customerPhone') || '').slice(0, 40),
  }, false);
  if (!cust.ok) return { error: saleCoreErrorText(cust.error, dict) };
  const marking = await checkSaleMarking({ Sale, ShopSettings }, loaded.lines, []);
  if (!marking.ok) return { error: saleCoreErrorText(marking.error, dict) };

  const written = await writeSales({ Product, Sale }, user, {
    lines: [{ ...line, total, parts: [{ method: 'cash', amount: total }], soldUnitPrice: salePrice, marking: marking.lines[0] }],
    terms: t.terms, customer: cust.customer, rules, at: day.at,
    productSet: { soldPaymentType: 'cash' },
    stockDetail: (l) => `${qtyLabel(l.qty, l.product.unit)} · ${fmtSum(l.total)}`,
  });
  if (!written.ok) {
    if ('error' in written && written.error.code === 'belowCost') return { error: saleCoreErrorText(written.error, dict) };
    return { error: 'error' in written && written.error.code === 'notEnoughStock' ? m.notEnoughStock : m.saveFailed };
  }
  const priceChanged = found.salePrice > 0 && salePrice !== found.salePrice;
  await afterSales(user, written.sales, {
    terms: t.terms, methods: ['cash'], source: 'mark', at: day.at,
    extra: priceChanged ? `narx ${fmtSum(found.salePrice)} → ${fmtSum(salePrice)}` : undefined,
  });
  revalidatePath('/app');
  revalidatePath('/app/products');
  revalidatePath('/app/sales');
  revalidatePath(`/app/products/${productId}`);
  return { success: tr(m.soldN, { n: qtyWithUnit(line.qty, found.unit, dict.stock.fields.units) }) };
}

/** Yangi mahsulot formasi: shtrix-kod omborda bormi va ochiq bazadan nomi (mobil /api/mobile/products/lookup bilan bir xil) */
export async function lookupBarcodeAction(code: string): Promise<BarcodeLookupResult> {
  const { user, Product } = await getTenantSession();
  if (!(await userCan(user, 'product.create'))) return { existing: null, suggestion: null };
  return lookupBarcode(Product, code, branchFilter(user));
}

type CatalogResult<T> = { ok: true; item: T } | { ok: false; error: string };

/** Katalogga (brend/turkum) yozish — mahsulot qo'shish yoki tahrirlash huquqi bilan (mobil: product.create) */
async function catalogWriter() {
  const session = await getTenantSession();
  const allowed = (await userCan(session.user, 'product.create')) || (await userCan(session.user, 'product.edit'));
  return { session, denied: allowed ? null : permissionDeniedError('product.create') };
}

/** Formadan yangi brend. Shu nomli brend bo'lsa — mavjudini qaytaradi (mobil API bilan bir xil) */
export async function createBrandAction(rawName: string): Promise<CatalogResult<{ id: string; name: string }>> {
  const { session, denied } = await catalogWriter();
  if (denied) return { ok: false, error: denied.error };
  const m = (await getDict()).stock.msg;
  const name = normalizeCatalogName(rawName);
  if (!name) return { ok: false, error: m.brandNameRequired };
  if (name.length > BRAND_NAME_MAX) return { ok: false, error: m.brandNameTooLong };
  const { Brand, user } = session;
  const b = await findOrCreateBrand(Brand, name, user.username);
  return { ok: true, item: { id: b.id, name: b.name } };
}

/**
 * Formadan yangi turkum (ixtiyoriy ota turkum ichida). Shu darajada shu nomli bo'lsa — mavjudi qaytadi.
 * Chuqurlik chegarasi — CATEGORY_MAX_DEPTH (mobil /api/mobile/catalog/categories bilan bir xil).
 */
export async function createCategoryAction(
  rawName: string,
  rawParentId: string | null,
): Promise<CatalogResult<{ id: string; name: string; parentId: string | null }>> {
  const { session, denied } = await catalogWriter();
  if (denied) return { ok: false, error: denied.error };
  const m = (await getDict()).stock.msg;
  const name = normalizeCatalogName(rawName);
  if (!name) return { ok: false, error: m.categoryNameRequired };
  if (name.length > CATEGORY_NAME_MAX) return { ok: false, error: m.categoryNameTooLong };
  const { ProductCategory, user } = session;

  let parentId: Types.ObjectId | null = null;
  if (rawParentId) {
    const level = await categoryLevelInDb(ProductCategory, String(rawParentId));
    if (!level) return { ok: false, error: m.categoryNotFound };
    // Yangi turkum darajasi = ota darajasi + 1
    if (level >= CATEGORY_MAX_DEPTH) return { ok: false, error: tr(m.categoryTooDeep, { n: CATEGORY_MAX_DEPTH }) };
    parentId = new Types.ObjectId(String(rawParentId));
  }

  const id = await findOrCreateCategory(ProductCategory, name, parentId, user.username);
  const c = await ProductCategory.findById(id, { name: 1 }).lean();
  return { ok: true, item: { id: String(id), name: c?.name ?? name, parentId: parentId ? String(parentId) : null } };
}

export async function deleteProductAction(formData: FormData): Promise<void> {
  // O'chirish — "product.delete" huquqi kerak (admin doim ega). Filial login faqat o'z filiali mahsulotini.
  const { user, Product, Sale } = await getTenantSession();
  if (!(await userCan(user, 'product.delete'))) redirect('/app/products?denied=1');
  const productId = String(formData.get('productId') || '');
  if (!productId || !Types.ObjectId.isValid(productId)) return;

  // Sotuv tarixi bor mahsulot o'chirilmaydi (moliyaviy yozuvlar yetim qolmasin)
  const hasSales = await Sale.exists({ productId });
  if (hasSales) redirect(`/app/products/${productId}?deleteBlocked=1`);

  // Soft-delete: IMEI/kod bo'shatiladi (shu IMEI bilan qayta qo'shish mumkin), asl qiymat deletedValues'da
  const deleted = await softDeleteOne(Product, { _id: productId, ...branchFilter(user) }, user.username, ['imei', 'productId']);
  if (!deleted) redirect('/app/products');
  await recordAudit(user, {
    action: 'product.delete',
    entity: 'product',
    entityId: productId,
    summary: `Mahsulot o'chirildi: ${deleted?.name ?? productId}`,
    meta: deleted ? { imei: deleted.imei, salePrice: deleted.salePrice } : undefined,
  });
  revalidatePath('/app');
  revalidatePath('/app/products');
  redirect('/app/products?deleted=1');
}
