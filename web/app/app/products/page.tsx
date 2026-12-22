import Link from 'next/link';
import { searchWords, wordsFilter } from '@/lib/textSearch';
import { redirect } from 'next/navigation';
import { scanVariants } from '@/lib/scanCode';
import { fmtQty } from '@/lib/qty';
import { getStockQty } from '@/lib/productQuantity';
import type { CSSProperties } from 'react';
import { canBackdateSale } from '@/lib/sales/saleDay';
import { getTenantSession } from '@/lib/tenantSession';
import { branchFilter, isBranchScoped } from '@/lib/branchScope';
import { escapeRegExp, searchPattern } from '@/lib/security';
import { categorySubtreeIds, flattenCategories } from '@/lib/productCatalog';
import { sellableInfo, itemTypeFilter } from '@/lib/productKinds';
import { isImeiEnabled } from '@/lib/features';
import { parseBusinessType } from '@/lib/businessTypes';
import { resolveOrgPlan } from '@/lib/plans';
import { PRODUCT_STATUS_LABELS, ProductStatus } from '@/lib/models/tenant/Product';
import ProductSearch from '@/components/tenant/ProductSearch';
import ProductRowActions from '@/components/tenant/ProductRowActions';
import ProductListShell, { type ToggleCol } from '@/components/tenant/ProductListShell';
import LimitBanner from '@/components/tenant/LimitBanner';
import { loadUserPermissions, requirePermission } from '@/lib/permissionGuard';
import Icon from '@/components/icons/Icon';
import MoreMenu from '@/components/ui/MoreMenu';
import { getDict } from '@/lib/i18n/server';
import { transferTargets } from '@/lib/mainBranch';
import { tr } from '@/lib/i18n/fmt';
import { loadExtraFieldNames } from '@/lib/productFields';
import { daysUntil, expiringFilter, lowStockFilter } from '@/lib/production/catalog';
import LowStockBlock from '@/components/production/purchase/LowStockBlock';
import ExpiryBlock from '@/components/production/purchase/ExpiryBlock';
import { ensureMenuFlags, isOnMenu, stockOnlyFilter } from '@/lib/restaurant/menuFlags';
import { ingredientUsage } from '@/lib/restaurant/menuAdmin';
import '@/components/restaurant/menu/menu-stock.css';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.stock.list.metaTitle };
}

const PAGE_SIZES = [25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 50;

function fmtMoney(n: number) {
  return new Intl.NumberFormat('uz-UZ').format(n);
}

function fmtDate(d?: Date | string | null) {
  if (!d) return null;
  return new Date(d).toLocaleDateString('uz-UZ', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

export default async function ProductsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; type?: string; branch?: string; status?: string; cat?: string; brand?: string; page?: string; ps?: string; created?: string; deleted?: string; imei?: string; low?: string; exp?: string; mxik?: string }>;
}) {
  const sp = await searchParams;
  await requirePermission('products.view');
  const d = await getDict();
  const t = d.stock.list;
  const { user, Product, Branch, org, features, ProductCategory, Brand, ShopSettings, Order } = await getTenantSession();
  const showImei = isImeiEnabled(org);
  // Yo'nalish atamalari: «Mebel qo'shish», «Menyu» … (d.catalog.terms)
  const terms = d.catalog.terms[parseBusinessType(org.businessType || 'general')];
  const perms = await loadUserPermissions(user);
  const canViewCost = perms.has('product.viewCost');
  const canInstallment = !!(features.variant || features.nasiya);
  const canCredit = !!features.creditKassa;
  // Restoran (stollar moduli): ombor — faqat xom ashyo va tayyor tovar; taom/xizmat — «Menyu» bo'limida (/app/menu)
  const restaurant = !!features.tables;
  if (restaurant) await ensureMenuFlags({ Product, ShopSettings, Order });
  const kindFilter = restaurant ? stockOnlyFilter() : {};

  const [branches, catDocs, brandDocs, extraCols] = await Promise.all([
    Branch.find({ active: true }).sort({ name: 1 }).lean(),
    ProductCategory.find({}, { name: 1, parentId: 1 }).sort({ name: 1 }).limit(2000).lean(),
    Brand.find({}, { name: 1 }).sort({ name: 1 }).limit(1000).lean(),
    // Qo'shimcha ustunlar (Excel importi) — ro'yxatda yoqib-o'chiriladigan ustunlar
    loadExtraFieldNames(Product, 12),
  ]);
  const catItems = catDocs.map((c) => ({ id: String(c._id), name: c.name, parentId: c.parentId ? String(c.parentId) : null }));
  const catOptions = flattenCategories(catItems).map((c) => ({ id: c.id, name: c.path }));
  const brandOptions = brandDocs.map((b) => b.name);
  const branchMap = Object.fromEntries(branches.map((b) => [String(b._id), b.name]));
  // "Filialga berish" maqsadi — faqat filiallar (asosiy ombor emas)
  const filialBranches = transferTargets(branches, (name) => tr(d.crm.team.staff.mainBranch, { name }));

  const filter: Record<string, unknown> = {};
  const q = (sp.q ?? '').trim();
  if (q) {
    // Kod variantlari: asl ko'rinish va — skaner kirill tartibida yozgan bo'lsa (ЗКВ-…) — lotinga qaytarilgani
    const codes = scanVariants(q);
    // Skaner (yoki to'liq kod): IMEI / shtrix / ID aniq BITTA tovarga mos kelsa — ro'yxat o'rniga kartochkasi ochiladi
    // (sotilgani ham — «bu telefon sotilgan» darhol ko'rinadi). Bir nechta mos kelsa — oddiy ro'yxat.
    if (!/\s/.test(q) && q.length >= 4 && !sp.page) {
      const upper = codes.map((c) => c.toUpperCase());
      const hits = await Product.find({
        ...branchFilter(user),
        $or: [{ imei: { $in: upper } }, { productId: { $in: upper } }, { barcode: { $in: codes } }, { barcodes: { $in: codes } }],
      }, { _id: 1 }).limit(2).lean();
      if (hits.length === 1) redirect(`/app/products/${hits[0]._id}`);
    }
    // Regex injection/ReDoS himoyasi: ekranlangan, 50 belgigacha
    const pattern = searchPattern(q);
    const codePatterns = [...new Set(codes.map((c) => searchPattern(c)))];
    // Nom — so'zma-so'z («iphone 18 pro max»: har so'z nom/brend/modelda so'z boshi sifatida)
    const nameMatch = wordsFilter(['name', 'brand', 'deviceModel'], searchWords(q)) ?? { name: { $regex: pattern, $options: 'i' } };
    filter.$or = [
      nameMatch,
      ...(/\s/.test(q) ? [] : codePatterns).flatMap((p) => [
        { imei: { $regex: p, $options: 'i' } },
        { barcode: { $regex: p, $options: 'i' } },
        { barcodes: { $regex: p, $options: 'i' } },
        { productId: { $regex: p, $options: 'i' } },
      ]),
    ];
  }
  if (sp.branch && /^[a-f0-9]{24}$/i.test(sp.branch)) filter.branchId = sp.branch;
  // Turkum — o'zi va barcha ichki turkumlari; brend — nomi bo'yicha (katta-kichik harfsiz)
  const activeCat = sp.cat && catItems.some((c) => c.id === sp.cat) ? sp.cat : '';
  if (activeCat) filter.categoryId = { $in: [...categorySubtreeIds(catItems, activeCat)] };
  const activeBrand = (sp.brand ?? '').trim().slice(0, 60);
  if (activeBrand) filter.brand = { $regex: `^${escapeRegExp(activeBrand)}$`, $options: 'i' };
  // Ombor faqat QOLDIQ mahsulotlarni ko'rsatadi — sotilganlar bu yerda emas, "Sotildi" sahifasida.
  if (sp.status && sp.status !== 'sold' && sp.status in PRODUCT_STATUS_LABELS) {
    filter.status = sp.status;
  } else if (restaurant) {
    // Restoran omborida tugagan xom ashyo/tovar ham ko'rinadi (0 kg — to'ldirish kerakligi ko'rinsin)
    filter.$and = [...((filter.$and as unknown[]) ?? []), { $or: [{ status: { $ne: 'sold' } }, { trackQuantity: true }] }];
  } else {
    filter.status = { $ne: 'sold' };
  }
  // Telefon do'koni: «Telefon» / «Aksessuar» (?type=) — alohida ro'yxat va qoldiq
  const activeType = showImei && (sp.type === 'phone' || sp.type === 'accessory') ? sp.type : '';
  if (activeType) Object.assign(filter, itemTypeFilter(activeType));
  // «IMEI kiriting» — Excel'dan IMEI'siz qo'shilgan telefonlar
  const imeiFilter = showImei && sp.imei === 'pending';
  if (imeiFilter) filter.imeiPending = true;
  // «Minimal qoldiqdan kam» (?low=1): minStock o'rnatilgan va qoldig'i undan kam — tugagan (sotilgan) tovarlar ham
  const lowFilter = sp.low === '1';
  if (lowFilter) Object.assign(filter, lowStockFilter());
  // «Muddati yaqin» (?exp=1): ShopSettings.stock.expiryWarnDays kun ichida tugaydigan yoki o'tgan, qoldig'i bor tovarlar
  const expDays = (await ShopSettings.findOne({ key: 'main' }).select('stock').lean())?.stock?.expiryWarnDays ?? 0;
  const expFilter = expDays > 0 && sp.exp === '1';
  if (expFilter) filter.$and = [...((filter.$and as unknown[]) ?? []), expiringFilter(expDays)];
  // «MXIK yo'q» (?mxik=none): MXIK (IKPU) kiritilmagan — maydon yo'q yoki bo'sh
  const NO_MXIK = { ikpu: { $in: [null, ''] } };
  const mxikFilter = sp.mxik === 'none';
  if (mxikFilter) Object.assign(filter, NO_MXIK);
  // Filial login — faqat o'z filiali mahsulotlari (admin tanlovini ham bekor qiladi)
  Object.assign(filter, branchFilter(user), kindFilter);

  const page = Math.max(1, parseInt(sp.page ?? '1', 10) || 1);
  const psNum = Number(sp.ps);
  const PAGE_SIZE: number = (PAGE_SIZES as readonly number[]).includes(psNum) ? psNum : DEFAULT_PAGE_SIZE;
  const skip = (page - 1) * PAGE_SIZE;

  const lowBase = { ...lowStockFilter(), ...branchFilter(user) };
  const expBase = expDays > 0 ? { ...expiringFilter(expDays), ...branchFilter(user) } : null;
  const [products, total, imeiPendingCount, lowCount, lowTop, lowIds, expCount, expTop, noMxikCount] = await Promise.all([
    Product.find(filter).sort({ createdAt: -1 }).skip(skip).limit(PAGE_SIZE).lean(),
    Product.countDocuments(filter),
    // Bildirishnoma: ombordagi IMEI'siz tovarlar (hammasiga IMEI kiritilgach yo'qoladi)
    showImei ? Product.countDocuments({ imeiPending: true, status: { $ne: 'sold' }, ...branchFilter(user) }) : 0,
    Product.countDocuments(lowBase),
    Product.find(lowBase).select('name unit quantity soldQuantity status minStock trackQuantity kind').sort({ name: 1 }).limit(6).lean(),
    // Kirim/xarid formasini oldindan to'ldirish (?items=) — ko'pi bilan 50 ta
    Product.find(lowBase).select('_id').sort({ name: 1 }).limit(50).lean(),
    expBase ? Product.countDocuments(expBase) : 0,
    expBase ? Product.find(expBase).select('name unit quantity soldQuantity status expiryDate trackQuantity kind').sort({ expiryDate: 1 }).limit(6).lean() : [],
    // «MXIK yo'q» chipi — ombordagi MXIK'siz mahsulotlar soni
    Product.countDocuments({ ...NO_MXIK, status: { $ne: 'sold' }, ...branchFilter(user), ...kindFilter }),
  ]);

  const totalPages = Math.ceil(total / PAGE_SIZE);
  // Xizmat/to'plam: sotuvda mavjud son (to'plam — tarkibdan), ko'chirib bo'lmaydi
  const sellOf = await sellableInfo(Product, products);
  // Restoran: xom ashyo qaysi taomlar retseptida ishlatiladi
  const usage = restaurant ? await ingredientUsage({ Product }, products.map((p) => String(p._id))) : new Map<string, { id: string; name: string }[]>();
  const addLabel = restaurant ? d.menu.stock.add : terms.addItem;

  // Yumshoq mahsulot chegarasi — faqat admin uchun (org bo'yicha umumiy son)
  const isAdmin = user.role === 'admin';
  const maxProducts = resolveOrgPlan(org).maxProducts ?? 0;
  const orgProductCount = isAdmin ? await Product.countDocuments({ status: { $ne: 'sold' } }) : 0;

  function pageUrl(p: number, ps = PAGE_SIZE) {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (sp.branch) params.set('branch', sp.branch);
    if (sp.status) params.set('status', sp.status);
    if (activeCat) params.set('cat', activeCat);
    if (activeBrand) params.set('brand', activeBrand);
    if (imeiFilter) params.set('imei', 'pending');
    if (lowFilter) params.set('low', '1');
    if (expFilter) params.set('exp', '1');
    if (mxikFilter) params.set('mxik', 'none');
    if (activeType) params.set('type', activeType);
    if (p > 1) params.set('page', String(p));
    if (ps !== DEFAULT_PAGE_SIZE) params.set('ps', String(ps));
    const s = params.toString();
    return `/app/products${s ? `?${s}` : ''}`;
  }

  // Holat chiplari — qidiruv va filial saqlanadi, sahifa 1 ga qaytadi
  function statusUrl(status: string, mxik = mxikFilter, type: string = activeType) {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (sp.branch) params.set('branch', sp.branch);
    if (activeCat) params.set('cat', activeCat);
    if (activeBrand) params.set('brand', activeBrand);
    if (imeiFilter) params.set('imei', 'pending');
    if (lowFilter) params.set('low', '1');
    if (expFilter) params.set('exp', '1');
    if (mxik) params.set('mxik', 'none');
    if (status) params.set('status', status);
    if (type) params.set('type', type);
    if (PAGE_SIZE !== DEFAULT_PAGE_SIZE) params.set('ps', String(PAGE_SIZE));
    const s = params.toString();
    return `/app/products${s ? `?${s}` : ''}`;
  }
  const activeStatus = sp.status && sp.status !== 'sold' && sp.status in PRODUCT_STATUS_LABELS ? sp.status : '';
  const statusChips = (Object.keys(PRODUCT_STATUS_LABELS) as ProductStatus[]).filter((s) => s !== 'sold');

  // Xulosa — faqat shu sahifada yuklangan mahsulotlardan (qo'shimcha so'rovsiz)
  const mainBranchIds = new Set(branches.filter((b) => b.isMain).map((b) => String(b._id)));
  const availableOf = (p: (typeof products)[number]) => (p.trackQuantity ? getStockQty(p) : 1);
  const LOW_STOCK = 2;
  const pageInStock = products.filter((p) => p.status === 'in_stock').length;
  const pageLow = products.filter((p) => p.trackQuantity && availableOf(p) <= LOW_STOCK).length;
  const pageInBranches = products.filter((p) => !mainBranchIds.has(String(p.branchId))).length;
  const perPageNote = totalPages > 1;

  // Filial login — filial tanlovi va "Filiallarda" ko'rsatkichi ma'nosiz (faqat o'z filiali)
  const scoped = isBranchScoped(user);
  const canCreate = perms.has('product.create');
  const canExport = !!features.export && perms.has('export.data');
  const hasFilter = !!(q || activeType || activeStatus || sp.branch || activeCat || activeBrand || imeiFilter || lowFilter || mxikFilter);
  // Belgilash ustuni: ommaviy amallar (qayta baholash/hisobdan chiqarish) va barkod yorlig'i (restorandan boshqa hammaga)
  const labelPrint = !restaurant;
  const canBulk = perms.has('stock.adjust') || perms.has('stock.writeOff') || labelPrint;
  const toggleCols: { key: ToggleCol; label: string }[] = [
    ...(scoped ? [] : [{ key: 'branch' as const, label: d.common.branch }]),
    { key: 'status', label: t.colStatus },
    { key: 'price', label: t.colPrice },
  ];
  // Bo'sh omborda nol kartalar o'rniga darhol bo'sh holat ko'rinadi
  const showStats = total > 0 || hasFilter;
  // Izoh endi kartaning title'ida (sichqoncha) va ekran o'quvchisi uchun sr-only matnda
  const pageHint = perPageNote ? tr(t.pageHint, { n: products.length }) : undefined;

  return (
    <>
      {isAdmin && <LimitBanner label={d.common.products} current={orgProductCount} max={maxProducts} />}
      <div className="t-page-head st-head">
        <div>
          <h1 className="t-page-title">{restaurant ? d.menu.stock.title : terms.items}</h1>
          <p className="t-page-sub">
            {restaurant ? d.menu.stock.sub : t.subtitle}
            {totalPages > 1 ? tr(t.pageOf, { page, total: totalPages }) : ''}
          </p>
        </div>
        <div className="t-page-actions">
          {restaurant && (
            <Link href="/app/menu" className="btn btn-tinted btn-with-icon ux-hide-mobile">
              <Icon name="clipboard" size={18} /> {d.menu.stock.toMenu}
            </Link>
          )}
          {canCreate && showImei && (
            <Link href="/app/products/new?type=accessory" className="btn btn-tinted btn-with-icon ux-hide-mobile">
              <Icon name="plus" size={18} /> {d.stock.form.itemTypes.addAccessory}
            </Link>
          )}
          {canCreate && (
            <Link href="/app/products/new" className="btn btn-primary btn-with-icon ux-hide-mobile">
              <Icon name="plus" size={18} /> {addLabel}
            </Link>
          )}
          <MoreMenu label={t.menuLabel}>
            {canCreate && (
              <Link href="/app/products/import"><Icon name="download" size={18} /> {d.importer.menuLink}</Link>
            )}
            {canCreate && (
              <Link href="/app/migrate"><Icon name="repeat" size={18} /> {d.importer.migrate.menuLink}</Link>
            )}
            <Link href="/app/inventory"><Icon name="clipboard" size={18} /> {t.inventory}</Link>
            {perms.has('catalog.manage') && (
              <Link href="/app/products/catalog"><Icon name="grid" size={18} /> {d.stock.catalog.menuLink}</Link>
            )}
            {canExport && (
              <a href="/api/export/products"><Icon name="download" size={18} /> {t.exportCsv}</a>
            )}
          </MoreMenu>
        </div>
      </div>

      {sp?.created === '1' && <div className="auth-alert auth-alert--info st-alert" role="status">{t.created}</div>}
      {sp?.deleted === '1' && <div className="auth-alert auth-alert--info st-alert" role="status">{t.deleted}</div>}
      <LowStockBlock
        d={d}
        count={lowCount}
        items={lowTop.map((p) => ({ id: String(p._id), name: p.name, unit: p.unit ?? null, available: p.status === 'in_stock' ? getStockQty(p) : 0, minStock: p.minStock ?? 0 }))}
        active={lowFilter}
        showHref="/app/products?low=1"
        allHref="/app/products"
        canReceive={!!features.purchasing && perms.has('receipt.create')}
        canOrder={!!features.purchasing && perms.has('po.manage')}
        prefillIds={lowIds.map((p) => String(p._id))}
      />
      <ExpiryBlock
        d={d}
        days={expDays}
        count={expCount}
        items={expTop.filter((p) => p.expiryDate).map((p) => ({
          id: String(p._id), name: p.name, unit: p.unit ?? null, available: getStockQty(p),
          expiry: new Date(p.expiryDate!).toISOString().slice(0, 10), days: daysUntil(p.expiryDate!),
        }))}
        active={expFilter}
        showHref="/app/products?exp=1"
        allHref="/app/products"
      />
      {imeiPendingCount > 0 && (
        <div className="auth-alert auth-alert--warn st-alert st-imei-alert" role="status">
          <Icon name="alert" size={16} />
          <span>{tr(t.imeiPending, { n: imeiPendingCount })}</span>
          {imeiFilter
            ? <Link href="/app/products">{t.imeiPendingAll}</Link>
            : <Link href="/app/products?imei=pending">{t.imeiPendingShow}</Link>}
        </div>
      )}

      {showStats && (
        <section
          className="ux-strip st-strip"
          style={{ '--ux-cols': scoped ? 3 : 4 } as CSSProperties}
          aria-label={t.summaryLabel}
        >
          <div className="ux-stat">
            <div className="ux-stat-l"><span className="ux-clay st-clay-sm" aria-hidden="true"><Icon name="box" size={15} /></span>{d.common.total}</div>
            <div className="ux-stat-v">{fmtMoney(total)}<small>{d.common.pcs}</small></div>
          </div>
          <div className="ux-stat" title={pageHint}>
            <div className="ux-stat-l"><span className="ux-clay ux-clay--green st-clay-sm" aria-hidden="true"><Icon name="check" size={15} /></span>{t.inStock}</div>
            <div className="ux-stat-v">{pageInStock}{perPageNote && <small>/ {products.length}</small>}</div>
            {pageHint && <span className="sr-only">{pageHint}</span>}
          </div>
          <div
            className="ux-stat"
            title={`${tr(t.lowStockTitle, { n: LOW_STOCK })}${pageHint ? `. ${pageHint}` : ''}`}
          >
            <div className="ux-stat-l">
              <span className={`ux-clay ${pageLow > 0 ? 'ux-clay--gold' : 'ux-clay--gray'} st-clay-sm`} aria-hidden="true"><Icon name="alert" size={15} /></span>
              {t.lowStock}
              <span className="st-info" aria-hidden="true">i</span>
            </div>
            <div className="ux-stat-v">{pageLow}</div>
            <span className="sr-only">{tr(t.lowStockSr, { n: LOW_STOCK })} {pageHint}</span>
          </div>
          {!scoped && (
            <div className="ux-stat" title={pageHint}>
              <div className="ux-stat-l"><span className="ux-clay ux-clay--gold st-clay-sm" aria-hidden="true"><Icon name="building" size={15} /></span>{t.inBranches}</div>
              <div className="ux-stat-v">{pageInBranches}</div>
              {pageHint && <span className="sr-only">{pageHint}</span>}
            </div>
          )}
        </section>
      )}

      <ProductSearch
        branches={scoped ? [] : branches.map((b) => ({ id: String(b._id), name: b.name }))}
        categories={catOptions}
        brands={brandOptions}
        initial={{ q: sp.q ?? '', branch: sp.branch ?? '', status: activeStatus, cat: activeCat, brand: activeBrand }}
        showImei={showImei}
      >
        <Link href={statusUrl('')} className="st-chip" aria-current={activeStatus === '' ? 'page' : undefined}>{d.common.all}</Link>
        {statusChips.map((s) => (
          <Link key={s} href={statusUrl(s)} className="st-chip" aria-current={activeStatus === s ? 'page' : undefined}>
            {d.stock.status[s]}
          </Link>
        ))}
        {showImei && (
          <>
            <span className="st-filterbar-sep" aria-hidden="true" />
            {(['phone', 'accessory'] as const).map((k) => (
              <Link
                key={k}
                href={statusUrl(activeStatus, mxikFilter, activeType === k ? '' : k)}
                className="st-chip"
                aria-current={activeType === k ? 'page' : undefined}
              >
                {d.stock.form.itemTypes[k]}
              </Link>
            ))}
          </>
        )}
        {/* Soliq: MXIK kiritilmagan mahsulotlar (fiskal chekda MXIK majburiy) */}
        {(noMxikCount > 0 || mxikFilter) && (
          <>
            <span className="st-filterbar-sep" aria-hidden="true" />
            <Link
              href={statusUrl(activeStatus, !mxikFilter)}
              className="st-chip"
              aria-current={mxikFilter ? 'page' : undefined}
              title={d.stock.mxik.filterTitle}
            >
              {d.stock.mxik.filter} · {noMxikCount}
            </Link>
          </>
        )}
      </ProductSearch>

      {products.length === 0 ? (
        <div className="st-group st-list-wrap">
          <div className="ux-empty">
            <span className="ux-empty-ic"><Icon name={q ? 'search' : 'box'} size={26} /></span>
            <b>{q ? d.common.nothingFound : hasFilter ? t.emptyFilter : t.emptyNoProducts}</b>
            <p>
              {q
                ? tr(showImei ? t.emptyQueryHintImei : t.emptyQueryHint, { q })
                : hasFilter
                  ? t.emptyFilterHint
                  : t.emptyHint}
            </p>
            {hasFilter ? (
              <Link href="/app/products" className="btn btn-tinted">{t.clearFilter}</Link>
            ) : canCreate && (
              <Link href="/app/products/new" className="btn btn-primary btn-with-icon">
                <Icon name="plus" size={18} /> {addLabel}
              </Link>
            )}
          </div>
        </div>
      ) : (
        <ProductListShell columns={toggleCols} extraColumns={extraCols} canBulk={canBulk} canReval={perms.has('stock.adjust')} canWriteOff={perms.has('stock.writeOff')} labelPrint={labelPrint} canLabelSettings={isAdmin} exportHref={canExport ? '/api/export/products' : undefined}>
          <div className="st-list-head">
            {canBulk && (
              <span className="st-chk"><input type="checkbox" className="st-check-all" aria-label={t.selectAll} /></span>
            )}
            <span aria-hidden="true" />
            <span aria-hidden="true" className="st-c-name">{d.common.product}</span>
            <span aria-hidden="true" className="st-c-branch">{d.common.branch}</span>
            <span aria-hidden="true" className="st-c-status">{t.colQtyStatus}</span>
            {extraCols.length > 0 && (
              <span aria-hidden="true" className="st-c-extra">
                {extraCols.map((n, i) => <span key={n} className="st-x" data-x={i} title={n}>{n}</span>)}
              </span>
            )}
            <span aria-hidden="true" className="r st-c-price">{d.common.price}</span>
            <span aria-hidden="true" />
          </div>
          <ul className="st-list">
            {products.map((p) => {
              const avail = availableOf(p);
              const code = p.productId ?? String(p._id).slice(-8).toUpperCase();
              const branchName = branchMap[String(p.branchId)] ?? '—';
              // Ikkinchi kod (IMEI yoki shtrix) — mobilda ichki kod o'rniga shu ko'rinadi
              const noImei = showImei && !!p.imeiPending;
              const secCode = noImei ? '' : showImei ? p.imei || '' : p.barcode && p.barcode !== code ? p.barcode : '';
              const qtyCls = p.trackQuantity
                ? avail === 0 ? ' st-qty--zero' : (p.minStock ? avail < p.minStock : avail <= LOW_STOCK) ? ' st-qty--low' : ''
                : '';
              // Xizmat/to'plam — qoldiq o'rniga turi ko'rsatiladi
              const qtyPill = p.kind === 'service' || p.kind === 'bundle' ? (
                <span className="st-pill st-pill--kind">{d.stock.form.kinds[p.kind]}</span>
              ) : p.trackQuantity ? (
                <span className={`st-qty${qtyCls}`} title={t.qtyTitle}>
                  {fmtQty(avail)}<small>/{fmtQty(p.quantity ?? 0)}{p.unit && p.unit !== 'dona' ? ` ${d.stock.fields.units[p.unit]}` : ''}</small>
                </span>
              ) : (
                <span className="st-qty">1 <small>{d.stock.unit}</small></span>
              );
              return (
                <li key={String(p._id)} className="st-row">
                  {canBulk && (
                    <span className="st-chk">
                      <input type="checkbox" className="st-check" value={String(p._id)} aria-label={tr(t.selectRow, { name: p.name })} />
                    </span>
                  )}
                  <span className="st-thumb" aria-hidden="true">
                    {p.photoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.photoUrl} alt="" loading="lazy" />
                    ) : (
                      <span className="st-thumb-letter">{(p.name ?? '').trim().charAt(0).toUpperCase() || '?'}</span>
                    )}
                  </span>
                  <div className="st-row-main">
                    <Link href={`/app/products/${p._id}`} className="st-row-name">{p.name}</Link>
                    <div className="st-row-meta">
                      <code className={`st-mono${secCode ? ' st-meta-code' : ''}`}>{code}</code>
                      {secCode && <code className="st-mono st-dotsep st-meta-sec">{secCode}</code>}
                      {noImei && <span className="st-pill st-pill--transferred st-pill--plain st-noimei">{t.noImeiPill}</span>}
                      {!scoped && <span className="st-row-meta-branch st-dotsep">{branchName}</span>}
                      <span className="st-dotsep st-meta-date">{fmtDate(p.createdAt) ?? '—'}</span>
                      {/* Qo'shimcha ustunlar uchun joy yetmasa — shu yerda (ProductListShell → data-xinline) */}
                      {extraCols.map((n, i) => {
                        const v = p.extraFields?.find((e) => e.name === n)?.value;
                        return v ? <span key={n} className="st-x st-meta-x st-dotsep" data-x={i}>{n}: {v}</span> : null;
                      })}
                    </div>
                  </div>
                  <div className="st-row-branch st-c-branch">
                    <Icon name="building" size={14} />
                    <span>{branchName}</span>
                  </div>
                  <div className="st-row-status st-c-status">
                    {qtyPill}
                    {p.status !== 'in_stock' && (
                      <span className={`st-pill st-pill--${p.status}`}>
                        {/* Restoran omborida tugagan xom ashyo — «Tugagan» («Sotilgan» emas) */}
                        {restaurant && p.status === 'sold' && p.trackQuantity ? d.menu.soldOut : d.stock.status[p.status as ProductStatus]}
                      </span>
                    )}
                    {restaurant && isOnMenu(p) && <span className="st-pill mn-inmenu">{d.menu.stock.inMenu}</span>}
                    {restaurant && (usage.get(String(p._id))?.length ?? 0) > 0 && (
                      <details className="mn-used">
                        <summary className="st-pill mn-used-pill" title={d.menu.stock.usedInTitle}>
                          {tr(d.menu.stock.usedIn, { n: usage.get(String(p._id))!.length })}
                        </summary>
                        <ul aria-label={d.menu.stock.usedInTitle}>
                          <li className="mn-used-h" aria-hidden="true">{d.menu.stock.usedInTitle}</li>
                          {usage.get(String(p._id))!.map((x) => (
                            <li key={x.id}><Link href={`/app/menu/${x.id}`}>{x.name}</Link></li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                  {extraCols.length > 0 && (
                    <div className="st-row-extra st-c-extra">
                      {extraCols.map((n, i) => {
                        const v = p.extraFields?.find((e) => e.name === n)?.value;
                        return <span key={n} className={`st-x${v ? '' : ' st-x--none'}`} data-x={i} title={v ? `${n}: ${v}` : undefined}>{v ?? '—'}</span>;
                      })}
                    </div>
                  )}
                  <div className="st-row-price r st-c-price">
                    {p.salePrice > 0 ? <b>{fmtMoney(p.salePrice)}</b> : <b className="st-noprice">{t.noPrice}</b>}
                    {canViewCost && <small>{tr(t.cost, { sum: fmtMoney(p.purchasePrice) })}</small>}
                  </div>
                  <div className="st-row-actions">
                    <ProductRowActions
                      productId={String(p._id)}
                      productName={p.name}
                      status={p.status}
                      currentBranchId={String(p.branchId)}
                      trackQuantity={sellOf(p).tracked}
                      available={p.kind === 'service' || p.kind === 'bundle' ? sellOf(p).available : avail}
                      unit={p.unit ?? null}
                      salePrice={p.salePrice ?? 0}
                      canInstallment={canInstallment}
                      canCredit={canCredit}
                      canSell={features.sales && perms.has('sale.create')}
                      canBackdate={canBackdateSale(user, org)}
                      canTransfer={perms.has('transfer.create') && p.kind !== 'service' && p.kind !== 'bundle'}
                      canEditPrice={perms.has('sale.editPrice')}
                      canDiscount={perms.has('sale.discount')}
                      purchasePrice={canViewCost ? p.purchasePrice ?? 0 : 0}
                      branches={filialBranches}
                    />
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="st-foot">
            <nav className="st-ps" aria-label={t.rowsPerPage}>
              <span>{t.rowsPerPage}</span>
              {PAGE_SIZES.map((n) => (
                <Link key={n} href={pageUrl(1, n)} aria-current={n === PAGE_SIZE ? 'page' : undefined}>{n}</Link>
              ))}
            </nav>
            {totalPages > 1 && (
              <nav className="st-pager" aria-label={t.pagerLabel}>
                {page > 1 && (
                  <Link href={pageUrl(page - 1)} className="btn btn-ghost btn-sm">{t.prevPage}</Link>
                )}
                <span className="st-pager-info">{page} / {totalPages}</span>
                {page < totalPages && (
                  <Link href={pageUrl(page + 1)} className="btn btn-ghost btn-sm">{t.nextPage}</Link>
                )}
              </nav>
            )}
          </div>
        </ProductListShell>
      )}

      {canCreate && (
        <Link href="/app/products/new" className="ux-fab" aria-label={addLabel}>
          <Icon name="plus" size={20} /> {t.fab}
        </Link>
      )}
    </>
  );
}
