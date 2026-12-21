'use server';

import { revalidatePath } from 'next/cache';
import { Types } from 'mongoose';
import { z } from 'zod';
import { getTenantSession } from '@/lib/tenantSession';
import { isPhoneShop } from '@/lib/businessTypes';
import { checkPermission } from '@/lib/permissionGuard';
import { ensureMainBranchId } from '@/lib/mainBranch';
import { findOrCreateBrand, findOrCreateCategory } from '@/lib/catalogStore';
import { rememberBarcodeNames } from '@/lib/barcodeLookup';
import { BARCODES_MAX, findBarcodeConflict } from '@/lib/productBarcodes';
import { generateProductCode, generateSku } from '@/lib/productId';
import { recordAudit } from '@/lib/audit';
import { markOnboardingStep } from '@/lib/onboarding';
import { logError } from '@/lib/logger';
import { QTY_DECIMALS, addQty } from '@/lib/qty';
import { getDict } from '@/lib/i18n/server';
import type { IProductHistory } from '@/lib/models/tenant/Product';
import {
  IMPORT_BATCH_SIZE,
  ImportMatchIndex,
  isImeiPending,
  matchQuery,
  parseImportRow,
  type ImportContext,
  type MatchDoc,
  type ParsedImportRow,
  type RawImportRow,
} from '@/lib/productImport';

export type ImportSkipReason = 'duplicate' | 'dupOtherBranch' | 'dupNotCounted' | 'barcodeTaken' | 'saveFailed' | 'invalid' | 'branchForbidden';
export type ImportRowResult = {
  line: number;
  status: 'created' | 'restocked' | 'skipped' | 'error';
  reason?: ImportSkipReason;
  /** Telefon do'koni: IMEI'siz qo'shildi — omborda «IMEI kiriting» bildirishnomasi chiqadi */
  noImei?: true;
  /** «Sotilgan sana» bilan — tovar sotilgan holatida (tarix) qo'shildi, omborda yo'q */
  sold?: true;
  /** Yangi mahsulot id'si — natija sahifasida barkod yorliqlarini chop etish uchun */
  id?: string;
  /** Shu qator bilan omborga kirgan miqdor (yangi + to'ldirilgan) — jami qoldiqni solishtirish uchun */
  qty?: number;
  /** Shu qatordan nechta filialda hujjat ochildi/to'ldirildi */
  branches?: number;
};
export type ImportBatchResult = { ok: true; results: ImportRowResult[] } | { ok: false; error: string };

const cellSchema = z.union([z.string().max(2000), z.number().finite()]);
const inputSchema = z.object({
  duplicate: z.enum(['skip', 'restock']),
  dryRun: z.boolean().optional(),
  variants: z.boolean().optional(),
  rows: z.array(z.object({
    line: z.number().int().min(1).max(1_000_000),
    values: z.record(z.string().max(32), cellSchema),
    extra: z.array(z.object({ name: z.string().max(200), value: cellSchema })).max(80),
    stocks: z.array(z.object({ branch: z.string().max(200), value: cellSchema })).max(60).optional(),
  })).min(1).max(IMPORT_BATCH_SIZE),
});

type ExistingProduct = MatchDoc & {
  _id: Types.ObjectId;
  branchId: Types.ObjectId;
  trackQuantity?: boolean;
  kind?: string;
  variantGroupId?: string;
  itemCode?: string;
};

/**
 * Mavjud tovarga qo'shiladigan kodlar: qatordagi asosiy + qo'shimcha kodlar, tovarda hali yo'qlari.
 * (Qator tovarga istalgan kodi bo'yicha mos keladi — yangi asosiy kod yo'qolmasin, barcodes[] ga tushadi.)
 */
function newCodesFor(p: { imei?: string; barcode?: string; barcodes?: string[] }, row: ParsedImportRow): string[] {
  const norm = (c: string) => c.replace(/\s/g, '').toUpperCase();
  const have = new Set([p.imei, p.barcode, ...(p.barcodes ?? [])].filter((c): c is string => !!c).map(norm));
  const out: string[] = [];
  for (const c of [row.barcode, ...(row.barcodes ?? [])]) {
    if (!c || have.has(norm(c))) continue;
    have.add(norm(c));
    out.push(c);
  }
  return out;
}

function dupKeyError(err: unknown): 'imei' | 'productId' | null {
  if (!err || typeof err !== 'object' || (err as { code?: number }).code !== 11000) return null;
  const kp = (err as { keyPattern?: Record<string, unknown> }).keyPattern ?? {};
  return 'productId' in kp ? 'productId' : 'imei';
}

const isCounted = (p: Pick<ExistingProduct, 'trackQuantity' | 'kind'>) => !!p.trackQuantity && p.kind !== 'service' && p.kind !== 'bundle';

/**
 * Excel/CSV importining bitta bo'lagi (≤ IMPORT_BATCH_SIZE qator). Client faylni o'qib, qatorlarni
 * bo'lib yuboradi; bu yerda har qator qayta tekshiriladi (client'ga ishonilmaydi).
 *
 * Ombor: «Filial» ustuni yoki filial qoldig'i ustunlari bo'lsa — o'sha filial(lar)ga, aks holda joriy profil
 * omboriga (createProductAction bilan bir xil qoida). Filial xodimi faqat o'z filialiga yozadi.
 *
 * Qayta import (idempotentlik): mahsulot shtrix-kod → artikul → nom (+tur) bo'yicha topiladi (ImportMatchIndex).
 * Shu filialda bor bo'lsa — «o'tkazish» rejimida tegilmaydi, «qoldiqqa qo'shish»da qoldiq oshadi. Boshqa filialda
 * bor va filial faylda aniq ko'rsatilgan bo'lsa — shu filialda nusxa ochiladi (ko'chirish/kirimdagi kabi: yangi SKU,
 * o'sha shtrix-kod va tur guruhi); filial ko'rsatilmagan bo'lsa — o'tkaziladi (avvalgidek).
 * Boshlang'ich qoldiq — mahsulot hujjatining `quantity` maydoni (oddiy qo'shish bilan bir xil yo'l), shuning uchun
 * ombor qiymati va hisobotlar (lib/inventoryFlow) o'zgarishsiz to'g'ri hisoblaydi; kassa/sotuv yozuvi yaratilmaydi.
 *
 * `dryRun` — hech narsa yozilmaydi (turkum/brend ham yaratilmaydi), faqat har qator nima bo'lishi qaytadi.
 */
export async function importProductsBatchAction(input: {
  duplicate: 'skip' | 'restock';
  rows: RawImportRow[];
  dryRun?: boolean;
  variants?: boolean;
}): Promise<ImportBatchResult> {
  const { user, org, Product, Branch, ProductCategory, Brand } = await getTenantSession();
  { const denied = await checkPermission(user, 'product.create'); if (denied) return { ok: false, error: denied.error ?? '' }; }
  const t = (await getDict()).importer;

  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t.msg.batchInvalid };
  const { duplicate, rows } = parsed.data;
  const dryRun = !!parsed.data.dryRun;

  const defaultBranchId = user.role === 'user' && user.branchId ? user.branchId : await ensureMainBranchId(Branch);
  const branchList = await Branch.find({ active: true }, { name: 1 }).lean();
  const branchById = new Map(branchList.map((b) => [String(b._id), b.name]));
  if (!branchById.has(String(defaultBranchId))) return { ok: false, error: t.msg.warehouseNotFound };
  const branchIdByName = new Map(branchList.map((b) => [b.name, String(b._id)]));

  const ctx: ImportContext = {
    phoneShop: isPhoneShop(org),
    businessType: org.businessType,
    branches: branchList.map((b) => b.name),
    variants: !!parsed.data.variants,
  };
  const checked = rows.map((r) => ({ line: r.line, res: parseImportRow(r as RawImportRow, ctx) }));
  const valid = checked.flatMap(({ res }) => (res.ok ? [res.row] : []));

  // Bazadagi nomzodlar — bitta so'rov bilan (kod / artikul / nom)
  const index = new ImportMatchIndex<ExistingProduct>(ctx);
  const q = matchQuery(valid, ctx);
  if (q) {
    const found = await Product.find(q, {
      imei: 1, barcode: 1, name: 1, variantName: 1, variantGroupId: 1, extraFields: 1, branchId: 1, trackQuantity: 1, kind: 1, itemCode: 1, barcodes: 1,
    }).lean();
    for (const p of found) index.add(p as unknown as ExistingProduct);
  }

  // Turkum va brend — nomi bo'yicha topiladi yoki yaratiladi (bo'lak ichida kesh); sinovda yaratilmaydi
  const categories = new Map<string, { categoryId: Types.ObjectId; category: string }>();
  async function categoryOf(name: string) {
    const k = name.toLowerCase();
    let c = categories.get(k);
    if (!c) {
      const id = await findOrCreateCategory(ProductCategory, name, null, user.username);
      const doc = await ProductCategory.findById(id, { name: 1 }).lean();
      c = { categoryId: id, category: doc?.name ?? name };
      categories.set(k, c);
    }
    return c;
  }
  const brands = new Map<string, string>();
  async function brandOf(name: string) {
    const k = name.toLowerCase();
    let b = brands.get(k);
    if (!b) {
      b = (await findOrCreateBrand(Brand, name, user.username)).name;
      brands.set(k, b);
    }
    return b;
  }

  const now = new Date();
  const results: ImportRowResult[] = [];
  const remembered: { code: string; name: string }[] = [];

  async function restock(p: ExistingProduct, row: ParsedImportRow, qty: number) {
    if (dryRun) return;
    const set: Record<string, unknown> = {};
    if (row.purchasePrice > 0) set.purchasePrice = row.purchasePrice;
    if (row.salePrice > 0) set.salePrice = row.salePrice;
    if (row.wholesalePrice) set.wholesalePrice = row.wholesalePrice;
    if (row.ikpu) set.ikpu = row.ikpu;
    // Qo'shimcha shtrix-kodlar — faqat qo'shiladi (mavjudlari o'chirilmaydi), ≤ BARCODES_MAX
    const codes = newCodesFor(p, row);
    const addCodes = codes.length
      ? { barcodes: { $slice: [{ $setUnion: [{ $ifNull: ['$barcodes', []] }, { $literal: codes }] }, BARCODES_MAX] } }
      : {};
    const history: IProductHistory = { action: 'restocked', detail: `Excel: +${qty}`, by: user.username, at: now };
    // Pipeline + $round — kasrli miqdorda float qoldig'i to'planmaydi (lib/stock.ts bilan bir xil)
    await Product.updateOne({ _id: p._id, trackQuantity: true }, [
      {
        $set: {
          quantity: { $round: [{ $add: ['$quantity', qty] }, QTY_DECIMALS] },
          status: { $cond: [{ $and: [{ $eq: ['$status', 'sold'] }, { $gt: [qty, 0] }] }, 'in_stock', '$status'] },
          ...Object.fromEntries(Object.entries(set).map(([k, v]) => [k, { $literal: v }])),
          ...addCodes,
          history: { $concatArrays: [{ $ifNull: ['$history', []] }, [{ $literal: history }]] },
        },
      },
    ]);
  }

  /** Yangi hujjat: `template` — boshqa filialdagi nusxa (shu filialda yangi SKU, o'sha guruh va barqaror kod) */
  async function create(row: ParsedImportRow, branchId: string, qty: number | undefined, template?: ExistingProduct) {
    const noImei = isImeiPending(row, ctx);
    // Boshqa dasturda sotilgan dona: «sotilgan» holatida tarix (Sale/kassa yozuvi yo'q — tushum hisobotlariga kirmaydi)
    const soldAt = row.soldDate ? new Date(`${row.soldDate}T00:00:00Z`) : undefined;
    const imei = template
      ? generateSku()
      : ctx.phoneShop && row.imei ? row.imei : !ctx.phoneShop && row.barcode ? row.barcode.toUpperCase() : generateSku();
    const doc = {
      kind: 'goods' as const,
      name: row.name,
      imei,
      imeiPending: noImei || undefined,
      barcode: row.barcode ?? template?.barcode,
      barcodes: row.barcodes?.length ? row.barcodes : template?.barcodes?.length ? template.barcodes : undefined,
      purchasePrice: row.purchasePrice,
      salePrice: row.salePrice,
      wholesalePrice: row.wholesalePrice || undefined,
      trackQuantity: qty !== undefined,
      quantity: qty ?? 1,
      soldQuantity: soldAt ? 1 : 0,
      status: soldAt ? ('sold' as const) : ('in_stock' as const),
      soldAt,
      branchId: new Types.ObjectId(branchId),
      ...(row.category && !dryRun ? await categoryOf(row.category) : {}),
      brand: row.brand ? (dryRun ? row.brand : await brandOf(row.brand)) : undefined,
      unit: row.unit,
      color: row.color,
      size: row.size,
      variantGroupId: row.variantGroupId ?? template?.variantGroupId,
      variantName: row.variantName ?? template?.variantName,
      itemCode: template?.itemCode,
      warrantyMonths: row.warrantyMonths,
      batchNumber: row.batchNumber,
      expiryDate: row.expiryDate ? new Date(`${row.expiryDate}T00:00:00Z`) : undefined,
      oemCode: row.oemCode,
      notes: row.notes,
      ikpu: row.ikpu,
      extraFields: row.extra.length ? row.extra : undefined,
      createdBy: user.username,
      history: [
        { action: 'created' as const, detail: `${branchById.get(branchId) ?? ''} · Excel`, by: user.username, at: now },
        ...(soldAt ? [{ action: 'sold' as const, detail: `Excel: ${row.soldDate} da sotilgan (boshqa dasturdan, kassasiz)`, by: user.username, at: now }] : []),
      ],
    };
    let id: Types.ObjectId;
    if (dryRun) id = new Types.ObjectId();
    else {
      let created: { _id: Types.ObjectId } | null = null;
      // productId tasodifiy — kamdan-kam to'qnashuvda qayta urinamiz
      for (let attempt = 0; attempt < 3 && !created; attempt++) {
        try {
          created = await Product.create({ ...doc, productId: generateProductCode() });
        } catch (err) {
          if (dupKeyError(err) !== 'productId') throw err;
        }
      }
      if (!created) throw new Error('productId collision');
      id = created._id;
    }
    // Fayl ichidagi keyingi takror qator (yoki shu qatorning keyingi filiali) — shu mahsulotga
    index.add({ _id: id, imei, barcode: doc.barcode, barcodes: doc.barcodes, name: doc.name, variantName: doc.variantName, variantGroupId: doc.variantGroupId, itemCode: doc.itemCode, extraFields: doc.extraFields, branchId: doc.branchId, trackQuantity: doc.trackQuantity, kind: 'goods' });
    if (row.barcode && !template && !dryRun) remembered.push({ code: row.barcode, name: row.name });
    return { id: String(id), noImei, sold: !!soldAt };
  }

  for (const { line, res } of checked) {
    if (!res.ok) { results.push({ line, status: 'error', reason: 'invalid' }); continue; }
    const row = res.row;

    // Qaysi filial(lar)ga: qoldiq ustunlari → har biriga o'z soni; «Filial» ustuni → o'sha; aks holda profil ombori
    const targets: { branchId: string; qty: number | undefined }[] = row.stocks
      ? row.stocks.map((s) => ({ branchId: branchIdByName.get(s.branch)!, qty: s.qty }))
      : [{ branchId: row.branch ? branchIdByName.get(row.branch)! : String(defaultBranchId), qty: row.quantity }];
    if (user.role === 'user' && targets.some((x) => x.branchId !== String(defaultBranchId))) {
      results.push({ line, status: 'error', reason: 'branchForbidden' });
      continue;
    }

    const explicit = !!(row.stocks || row.branch);
    const out: ImportRowResult = { line, status: 'skipped' };
    const parts: { status: ImportRowResult['status']; reason?: ImportSkipReason }[] = [];
    let added = 0;
    for (const target of targets) {
      try {
        const family = index.find(row);
        const here = family.find((p) => String(p.branchId) === target.branchId);
        if (here) {
          if (duplicate === 'skip') { parts.push({ status: 'skipped', reason: 'duplicate' }); continue; }
          if (!isCounted(here) || target.qty === undefined) { parts.push({ status: 'skipped', reason: 'dupNotCounted' }); continue; }
          // Qo'shimcha kod boshqa tovarniki bo'lsa — qator o'tkaziladi (noyoblik, lib/productBarcodes.ts)
          if (newCodesFor(here, row).length && await findBarcodeConflict(Product, newCodesFor(here, row), here)) {
            parts.push({ status: 'skipped', reason: 'barcodeTaken' });
            continue;
          }
          await restock(here, row, target.qty);
          added = addQty(added, target.qty);
          parts.push({ status: 'restocked' });
          continue;
        }
        if (family.length) {
          // Nusxa faqat filial aniq ko'rsatilganda (ustunda): aks holda filiallarga ko'chirilgan tovar shu faylni qayta
          // yuklaganda profil omborida yana paydo bo'lib, qoldiq ikki marta sanalardi. Telefon do'konida har dona noyob.
          if (ctx.phoneShop || target.qty === undefined || !explicit) { parts.push({ status: 'skipped', reason: 'dupOtherBranch' }); continue; }
          const template = family.find(isCounted);
          if (!template) { parts.push({ status: 'skipped', reason: 'dupNotCounted' }); continue; }
          if (row.barcodes?.length && await findBarcodeConflict(Product, row.barcodes, { name: template.name, itemCode: template.itemCode, branchId: target.branchId })) {
            parts.push({ status: 'skipped', reason: 'barcodeTaken' });
            continue;
          }
          const c = await create(row, target.branchId, target.qty, template);
          out.id ??= c.id;
          added = addQty(added, target.qty);
          parts.push({ status: 'created' });
          continue;
        }
        if (row.barcodes?.length && await findBarcodeConflict(Product, [...(row.barcode ? [row.barcode] : []), ...row.barcodes], { name: row.name, branchId: target.branchId })) {
          parts.push({ status: 'skipped', reason: 'barcodeTaken' });
          continue;
        }
        const c = await create(row, target.branchId, target.qty);
        out.id ??= c.id;
        if (c.noImei) out.noImei = true;
        if (c.sold) out.sold = true;
        if (target.qty !== undefined) added = addQty(added, target.qty);
        parts.push({ status: 'created' });
      } catch (err) {
        if (dupKeyError(err) === 'imei') {
          parts.push({ status: 'skipped', reason: 'duplicate' });
        } else {
          logError('import save failed', err, { user: user.username, dbName: user.dbName });
          parts.push({ status: 'error', reason: 'saveFailed' });
        }
      }
    }
    // Qator holati: biror filialda yaratildi → «qo'shildi»; to'ldirildi → «to'ldirildi»; aks holda birinchi sabab
    const pick = parts.find((p) => p.status === 'created') ?? parts.find((p) => p.status === 'restocked')
      ?? parts.find((p) => p.status === 'error') ?? parts[0];
    out.status = pick?.status ?? 'skipped';
    if (pick?.reason && (out.status === 'skipped' || out.status === 'error')) out.reason = pick.reason;
    const touched = parts.filter((p) => p.status === 'created' || p.status === 'restocked').length;
    if (added) out.qty = added;
    if (touched > 1) out.branches = touched;
    results.push(out);
  }

  if (dryRun) return { ok: true, results };

  const count = (s: ImportRowResult['status']) => results.filter((r) => r.status === s).length;
  const createdN = count('created');
  const restockedN = count('restocked');
  if (createdN || restockedN) {
    await recordAudit(user, {
      action: 'product.import',
      entity: 'product',
      summary: `Excel import: ${createdN} ta yangi, ${restockedN} ta to'ldirildi`,
      meta: { created: createdN, restocked: restockedN, sold: results.filter((r) => r.sold).length, skipped: count('skipped'), errors: count('error'), lines: [rows[0].line, rows[rows.length - 1].line] },
    });
    if (createdN) await markOnboardingStep(user.organizationId, 'productAdded');
    if (remembered.length) await rememberBarcodeNames(user.organizationId, remembered);
    revalidatePath('/app');
    revalidatePath('/app/products');
  }
  return { ok: true, results };
}
