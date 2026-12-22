import { notFound, redirect } from 'next/navigation';
import { fmtQty } from '@/lib/qty';
import { getStockQty } from '@/lib/productQuantity';
import { loadBundleCandidates, sellableInfo, itemTypeOf } from '@/lib/productKinds';
import { Types } from 'mongoose';
import { canBackdateSale } from '@/lib/sales/saleDay';
import { getTenantSession } from '@/lib/tenantSession';
import { isImeiEnabled } from '@/lib/features';
import { ProductStatus } from '@/lib/models/tenant/Product';
import ProductForm from '@/components/tenant/ProductForm';
import { getUsdRate } from '@/lib/currency';
import DeleteProductButton from '@/components/tenant/DeleteProductButton';
import ProductHistory from '@/components/tenant/ProductHistory';
import { loadUserPermissions } from '@/lib/permissionGuard';
import ProductRowActions from '@/components/tenant/ProductRowActions';
import BackLink from '@/components/ui/BackLink';
import Icon from '@/components/icons/Icon';
import Tilt from '@/components/ui/Tilt';
import MoreMenu from '@/components/ui/MoreMenu';
import { getDict } from '@/lib/i18n/server';
import { transferTargets } from '@/lib/mainBranch';
import { tr, qtyWithUnit } from '@/lib/i18n/fmt';
import { isPhoneShop, orgProductFields } from '@/lib/businessTypes';
import { loadExtraFieldNames, toDateInputValue } from '@/lib/productFields';
import Link from 'next/link';
import LabelPrint from '@/components/tenant/labels/LabelPrint';
import { getShopSettings } from '@/lib/shopSettings';
import { resolveLabelSettings } from '@/lib/labels/settings';
import '@/components/tenant/styles/labels.css';

function fmtMoney(n: number) {
  return new Intl.NumberFormat('uz-UZ').format(n);
}

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.stock.detail.metaTitle };
}

export default async function ProductDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string; added?: string; deleteBlocked?: string; bc?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const d = await getDict();
  const t = d.stock.detail;
  const { user, Product, Branch, CreditBank, org, features, Supplier, ShopSettings, ProductCategory, Brand } = await getTenantSession();
  const usd = await getUsdRate(ShopSettings);
  const isAdmin = user.role === 'admin';

  if (!Types.ObjectId.isValid(id)) notFound();
  // Yangi qo'shilgan: created=1 toast bo'lib URL'dan o'chadi, added=1 qoladi (karta va avto-chop etish shunga bog'liq)
  const justAdded = sp?.created === '1' || sp?.added === '1';
  // «Omborni ko'rish» yo'q bo'lsa ham — yangi qo'shgan mahsulotini (qo'shish huquqi bilan) ochishi mumkin
  const viewPerms = await loadUserPermissions(user);
  if (!viewPerms.has('products.view') && !(justAdded && viewPerms.has('product.create'))) {
    redirect(`/app/locked?p=${encodeURIComponent('products.view')}`);
  }
  const [product, shopSettings] = await Promise.all([Product.findById(id).lean(), getShopSettings(ShopSettings)]);
  if (!product) notFound();
  // Filial-login faqat o'z filiali mahsulotini ko'radi/tahrirlaydi
  if (!isAdmin && user.branchId && String(product.branchId) !== user.branchId) notFound();

  const perms = await loadUserPermissions(user);
  const canViewCost = perms.has('product.viewCost');
  const suppliers = perms.has('suppliers.manage')
    ? await Supplier.find({}, { name: 1 }).sort({ name: 1 }).limit(500).lean()
    : undefined;

  const branches = await Branch.find({ active: true }).sort({ name: 1 }).lean();
  const creditBanks = features.creditKassa
    ? await CreditBank.find({ active: true }).sort({ name: 1 }).lean()
    : [];

  // Ko'rinish uchun hisoblar (mavjud ma'lumotdan)
  const branchName = branches.find((b) => String(b._id) === String(product.branchId))?.name ?? '—';
  const filialBranches = transferTargets(branches, (name) => tr(d.crm.team.staff.mainBranch, { name }));
  const trackQuantity = product.trackQuantity ?? false;
  const available = trackQuantity ? getStockQty(product) : 1;
  // Xizmat/to'plam: o'z qoldig'i yo'q — sotuv uchun mavjud son tarkibdan (to'plam) yoki cheklovsiz (xizmat)
  const kind = product.kind ?? 'goods';
  const stockless = kind !== 'goods';
  const sell = stockless ? (await sellableInfo(Product, [product]))(product) : null;
  const bundleCandidates = product.kind === 'bundle'
    ? await loadBundleCandidates(Product, product.branchId, { includeIds: (product.bundleItems ?? []).map((i) => String(i.productId)), canViewCost })
    : [];
  const unitSuffix = product.unit && product.unit !== 'dona' ? ` ${d.stock.fields.units[product.unit]}` : '';
  const salePrice = product.salePrice ?? 0;
  const profit = salePrice - (product.purchasePrice ?? 0);
  const showImei = isImeiEnabled(org);
  // Telefon do'konida aksessuar — IMEI'siz (shtrix-kod/SKU), telefon — IMEI bilan
  const phoneItem = showImei && kind === 'goods' && itemTypeOf(product) === 'phone';
  const imeiPending = phoneItem && !!product.imeiPending;
  const canSell = features.sales && perms.has('sale.create');
  const canTransfer = perms.has('transfer.create') && !stockless;
  const canDelete = perms.has('product.delete');
  // Barkod yorlig'i: xizmatdan boshqa hamma tovarga; yangi qo'shilganda — sozlamaga ko'ra darhol chop etiladi
  const canLabel = kind !== 'service';
  const labelCfg = resolveLabelSettings(shopSettings.label, isPhoneShop(org));
  // Qo'shish formasidagi «Barkod kerak»: 1/new — darhol chop etish (new — ichki barkod yaratildi), 0 — yorliq taklif qilinmaydi
  const bcChoice = sp?.bc === '1' || sp?.bc === 'new' ? 'yes' : sp?.bc === '0' ? 'no' : null;
  const createdLabel = canLabel && bcChoice !== 'no';
  const createdAuto = bcChoice === 'yes' || (bcChoice === null && labelCfg.autoPrint);
  const status = product.status as ProductStatus;
  const initialLetter = (product.name ?? '').trim().charAt(0).toUpperCase() || '?';
  const productFields = orgProductFields(org);
  const [categories, brands, extraNames] = await Promise.all([
    ProductCategory.find({}, { name: 1, parentId: 1 }).sort({ name: 1 }).limit(2000).lean(),
    Brand.find({}, { name: 1 }).sort({ name: 1 }).limit(1000).lean(),
    loadExtraFieldNames(Product),
  ]);
  const tf = d.stock.fields;
  // Saqlangan yo'nalish maydonlari (boshqa yo'nalishdan qolganlari ham ko'rsatiladi)
  const expiry = product.expiryDate ? new Date(product.expiryDate) : null;
  const expired = !!expiry && expiry.getTime() < Date.now();
  const extraFacts: { key: string; label: string; value: string; bad?: boolean }[] = [
    product.category ? { key: 'category', label: tf.labels.category, value: product.category } : null,
    product.unit ? { key: 'unit', label: tf.labels.unit, value: tf.units[product.unit] ?? product.unit } : null,
    product.size ? { key: 'size', label: tf.labels.size, value: product.size } : null,
    product.warrantyMonths ? { key: 'warrantyMonths', label: tf.labels.warrantyMonths, value: String(product.warrantyMonths) } : null,
    product.batchNumber ? { key: 'batchNumber', label: tf.labels.batchNumber, value: product.batchNumber } : null,
    expiry
      ? {
          key: 'expiryDate',
          label: tf.labels.expiryDate,
          value: expiry.toLocaleDateString('uz-UZ', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) + (expired ? ` · ${tf.expired}` : ''),
          bad: expired,
        }
      : null,
    product.oemCode ? { key: 'oemCode', label: tf.labels.oemCode, value: product.oemCode } : null,
    // Soliq: MXIK (IKPU) va markirovka belgisi
    product.ikpu ? { key: 'ikpu', label: d.stock.mxik.label, value: product.ikpu } : null,
    product.marked ? { key: 'marked', label: d.stock.marking.label, value: d.common.yes } : null,
    // Qo'shimcha ustunlar (Excel importi yoki qo'lda)
    ...(product.extraFields ?? []).map((e, i) => ({ key: `x${i}`, label: e.name, value: e.value })),
  ].filter((x): x is NonNullable<typeof x> => !!x);

  return (
    <div className="st-detail">
      <div className="st-back">
        <BackLink href="/app/products" className="btn btn-plain btn-sm">{d.stock.form.back}</BackLink>
      </div>

      {justAdded && (
        <section className="lb-created" role="status">
          <span className="lb-created-ic" aria-hidden="true"><Icon name="check" size={22} /></span>
          <div className="lb-created-t">
            <b>{t.createdOk}</b>
            {sp?.bc === 'new' && product.barcode && <span>{tr(d.labels.created.barcodeCreated, { code: product.barcode })}</span>}
            {createdLabel && (
              <span>
                {d.labels.created.printHint}
                {createdAuto && <> · <em>{d.labels.created.autoOn}</em></>}
              </span>
            )}
          </div>
          <div className="lb-created-a">
            {createdLabel && (
              <LabelPrint ids={[String(product._id)]} variant="primary" label={d.labels.print.buttonFull} auto={createdAuto} canSettings={isAdmin} />
            )}
            {perms.has('product.create') && (
              <Link href="/app/products/new" className="btn btn-tinted btn-with-icon">
                <Icon name="plus" size={17} /> {d.labels.created.addMore}
              </Link>
            )}
          </div>
        </section>
      )}
      {/* Excel'dan IMEI'siz qo'shilgan telefon — IMEI kiritilgach (tahrir formasi) yo'qoladi */}
      {imeiPending && (
        <div className="auth-alert auth-alert--warn st-imei-alert" role="status">
          <Icon name="alert" size={16} />
          <span>{t.imeiPending}</span>
          <a href="#imei">{t.imeiPendingAction}</a>
        </div>
      )}
      {sp?.deleteBlocked === '1' && (
        <div className="auth-alert auth-alert--error" role="alert">
          {t.deleteBlocked}
        </div>
      )}

      {/* Sahifaning asosiy "ob'ekti" — mahsulot kartasi (3D to'plam), narx oldinga chiqadi */}
      <Tilt as="section" stack max={4} className="st-hero">
        <div className="st-hero-photo">
          {product.photoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={product.photoUrl} alt={product.name} />
          ) : (
            <span className="st-thumb-letter" aria-hidden="true">{initialLetter}</span>
          )}
        </div>
        <div className="st-hero-body">
          <div className="st-hero-top">
            {stockless ? (
              <span className="st-pill st-pill--kind">{d.stock.form.kinds[kind]}</span>
            ) : (
              <span className={`st-pill st-pill--${status}`}>{d.stock.status[status] ?? status}</span>
            )}
            {kind === 'bundle' && sell && (
              <span className={`st-qty${sell.available === 0 ? ' st-qty--zero' : ''}`}>{fmtQty(sell.available)}<small> {t.left}</small></span>
            )}
            {trackQuantity && (
              <span className={`st-qty${available === 0 ? ' st-qty--zero' : available <= 2 ? ' st-qty--low' : ''}`}>
                {fmtQty(available)}<small>/{fmtQty(product.quantity ?? 0)}{unitSuffix} {t.left}</small>
              </span>
            )}
          </div>
          <h1 className="st-hero-name" id="st-hero-name">{product.name}</h1>
          <div className="st-hero-codes">
            {product.productId && <span>ID <code className="st-mono">{product.productId}</code></span>}
            {imeiPending
              ? <span>IMEI <span className="st-pill st-pill--transferred st-pill--plain">{t.imeiMissing}</span></span>
              : phoneItem && product.imei && <span>IMEI <code className="st-mono">{product.imei}</code></span>}
            {showImei && kind === 'goods' && !phoneItem && <span className="st-pill st-pill--plain">{d.stock.form.itemTypes.accessory}</span>}
            {!phoneItem && product.barcode && <span>{t.code} <code className="st-mono">{product.barcode}</code></span>}
            {(product.barcodes?.length ?? 0) > 0 && <span>{t.barcodes} <code className="st-mono">{product.barcodes!.join(', ')}</code></span>}
          </div>
          <div className="st-hero-price ux-z">
            {salePrice > 0 ? (
              <><b>{fmtMoney(salePrice)}</b><span>{t.salePriceSuffix}</span></>
            ) : (
              <span>{t.noSalePrice}</span>
            )}
          </div>
        </div>

        <dl className="st-facts" style={{ margin: 0 }}>
          <div className="st-fact">
            <dt className="st-fact-l">{d.common.branch}</dt>
            <dd className="st-fact-v" style={{ margin: 0 }}>{branchName}</dd>
          </div>
          {trackQuantity && (
            <div className="st-fact">
              <dt className="st-fact-l">{t.sold}</dt>
              <dd className="st-fact-v" style={{ margin: 0 }}>{qtyWithUnit(product.soldQuantity ?? 0, product.unit, tf.units)}</dd>
            </div>
          )}
          {canViewCost && (
            <div className="st-fact">
              <dt className="st-fact-l">{t.purchasePrice}</dt>
              <dd className="st-fact-v" style={{ margin: 0 }}>{fmtMoney(product.purchasePrice ?? 0)}</dd>
            </div>
          )}
          {canViewCost && salePrice > 0 && (
            <div className="st-fact">
              <dt className="st-fact-l">{t.profitUnit}</dt>
              <dd className={`st-fact-v ${profit >= 0 ? 'st-fact-v--ok' : 'st-fact-v--bad'}`} style={{ margin: 0 }}>
                {profit > 0 ? '+' : ''}{fmtMoney(profit)}
              </dd>
            </div>
          )}
          {product.color && (
            <div className="st-fact">
              <dt className="st-fact-l">{t.color}</dt>
              <dd className="st-fact-v" style={{ margin: 0 }}>{product.color}</dd>
            </div>
          )}
          {extraFacts.map((f) => (
            <div className="st-fact" key={f.key}>
              <dt className="st-fact-l">{f.label}</dt>
              <dd className={`st-fact-v${f.bad ? ' st-fact-v--bad' : ''}`} style={{ margin: 0 }}>{f.value}</dd>
            </div>
          ))}
          {product.createdAt && (
            <div className="st-fact">
              <dt className="st-fact-l">{t.addedAt}</dt>
              <dd className="st-fact-v" style={{ margin: 0 }}>
                {new Date(product.createdAt).toLocaleDateString('uz-UZ', { day: '2-digit', month: '2-digit', year: 'numeric' })}
              </dd>
            </div>
          )}
        </dl>
      </Tilt>

      <div className="st-actionbar" role="toolbar" aria-label={t.toolbarLabel}>
        {status === 'in_stock' && (canSell || canTransfer) && (
          <ProductRowActions
            variant="bar"
            productId={String(product._id)}
            productName={product.name}
            status={product.status}
            currentBranchId={String(product.branchId)}
            trackQuantity={sell ? sell.tracked : trackQuantity}
            available={sell ? sell.available : available}
            unit={product.unit ?? null}
            salePrice={salePrice}
            canInstallment={!!(features.variant || features.nasiya)}
            canCredit={!!features.creditKassa}
            canSell={canSell}
            canBackdate={canBackdateSale(user, org)}
            canTransfer={canTransfer}
            canEditPrice={perms.has('sale.editPrice')}
            canDiscount={perms.has('sale.discount')}
            purchasePrice={canViewCost ? product.purchasePrice ?? 0 : 0}
            branches={filialBranches}
          />
        )}
        {canLabel && !justAdded && <LabelPrint ids={[String(product._id)]} canSettings={isAdmin} />}
        <a href="#st-edit" className="btn btn-tinted btn-with-icon">
          <Icon name="edit" size={17} /> {d.common.edit}
        </a>
        {/* O'chirish — xavfli amal: asosiy panelda emas, ⋯ ichida "Xavfli zona"ga olib boradi */}
        {canDelete && (
          <MoreMenu label={t.moreLabel}>
            <a href="#st-danger" className="ux-danger"><Icon name="trash" size={18} /> {d.common.delete}</a>
          </MoreMenu>
        )}
      </div>

      <div className="st-detail-grid">
        <ProductForm
          mode="edit"
          showImei={showImei}
          mediaEnabled={features.mediaUpload}
          creditKassaEnabled={features.creditKassa}
          creditBanks={creditBanks.map((b) => ({ id: String(b._id), name: b.name }))}
          isAdmin={isAdmin}
          canViewCost={canViewCost}
          suppliers={suppliers?.map((x) => ({ id: String(x._id), name: x.name }))}
          usdRate={usd.rate}
          productFields={productFields}
          categories={categories.map((c) => ({ id: String(c._id), name: c.name, parentId: c.parentId ? String(c.parentId) : null }))}
          brands={brands.map((b) => ({ id: String(b._id), name: b.name }))}
          bundleCandidates={bundleCandidates}
          currentBranchId={user.branchId}
          branches={branches.map((b) => ({ id: String(b._id), name: b.name }))}
          initial={{
            id: String(product._id),
            kind: product.kind ?? 'goods',
            itemType: showImei ? itemTypeOf(product) : undefined,
            bundleItems: (product.bundleItems ?? []).map((i) => ({ productId: String(i.productId), qty: i.qty })),
            name: product.name,
            imei: product.imei,
            imeiPending: imeiPending || undefined,
            barcode: product.barcode ?? '',
            barcodes: product.barcodes ?? [],
            color: product.color ?? '',
            branchId: String(product.branchId),
            notes: product.notes ?? '',
            photoUrl: product.photoUrl,
            status: product.status as ProductStatus,
            soldPaymentType: product.soldPaymentType,
            soldBankName: product.soldBankName,
            // Huquqsiz xodimga kelish narxi umuman yuborilmaydi (RSC payload'da ham)
            purchasePrice: canViewCost ? product.purchasePrice : 0,
            salePrice: product.salePrice,
            wholesalePrice: product.wholesalePrice,
            oldPrice: product.oldPrice,
            brand: product.brand ?? '',
            categoryId: product.categoryId ? String(product.categoryId) : undefined,
            productId: product.productId,
            supplierId: product.supplierId ? String(product.supplierId) : undefined,
            trackQuantity: product.trackQuantity ?? false,
            quantity: product.quantity ?? 1,
            soldQuantity: product.soldQuantity ?? 0,
            extra: {
              category: product.category ?? '',
              unit: product.unit ?? '',
              size: product.size ?? '',
              warrantyMonths: product.warrantyMonths !== undefined ? String(product.warrantyMonths) : '',
              batchNumber: product.batchNumber ?? '',
              expiryDate: toDateInputValue(product.expiryDate),
              oemCode: product.oemCode ?? '',
            },
            extraFields: (product.extraFields ?? []).map((e) => ({ name: e.name, value: e.value })),
            ikpu: product.ikpu ?? '',
            marked: !!product.marked,
          }}
          extraNames={extraNames}
          // Ombor sozlamalari (setStockSettingsAction): minimal qoldiq — hamma uchun, xarid birligi — sex/xarid moduli bilan
          stockSettings={kind === 'goods' ? {
            itemCode: product.itemCode ?? null,
            purchaseUnit: product.purchaseUnit ?? null,
            purchaseFactor: product.purchaseFactor ?? null,
            minStock: product.minStock ?? null,
            purchasing: !!(features.production || features.purchasing),
          } : undefined}
        />
        <aside className="st-detail-aside">
          <ProductHistory history={product.history ?? []} />
          {canDelete && (
            <div id="st-danger">
              <DeleteProductButton productId={String(product._id)} productName={product.name} />
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
