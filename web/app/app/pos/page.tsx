import { getTenantSession } from '@/lib/tenantSession';
import { requireFeature } from '@/lib/auth';
import { requirePermission, userCan } from '@/lib/permissionGuard';
import { branchFilter, isBranchScoped } from '@/lib/branchScope';
import { sellableInfo } from '@/lib/productKinds';
import PosScreen, { type PosProduct } from '@/components/tenant/PosScreen';
import type { CategoryItem } from '@/lib/productCatalog';
import { getDict } from '@/lib/i18n/server';
import { getShopSettings } from '@/lib/shopSettings';
import { saleRulesOf } from '@/lib/sales/saleRules';
import { canBackdateSale } from '@/lib/sales/saleDay';
import { listSellers } from '@/lib/sales/seller';
import { markingModeOf } from '@/lib/marking';
import { loadLoyaltySettings } from '@/lib/loyalty/ops';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.sales.pos.metaTitle };
}

/** Kassada bir vaqtda yuklanadigan mahsulotlar soni (qidiruv brauzerda, skaner darhol) */
const POS_PRODUCT_LIMIT = 3000;

export default async function PosPage() {
  await requireFeature('sales');
  await requirePermission('sale.create');
  const { user, org, features, Product, CashShift, ProductCategory, ShopSettings, User, Promo } = await getTenantSession();
  const settings = await getShopSettings(ShopSettings);
  const rules = saleRulesOf(settings.sale);
  // Minus qoldiq yoqiq — qoldig'i tugagan sanaladigan tovar ham kassada (lib/sales/createSales → sellableStatus)
  const statusFilter = rules.allowNegativeStock
    ? { $or: [{ status: 'in_stock' }, { status: 'sold', trackQuantity: true, kind: { $nin: ['service', 'bundle'] } }] }
    : { status: 'in_stock' };

  const [products, canDiscount, canEditPrice, openShift, cats, sellers, loyalty, anyPromo] = await Promise.all([
    Product.find({ ...branchFilter(user), ...statusFilter })
      .select('name imei barcode barcodes productId salePrice wholesalePrice trackQuantity quantity soldQuantity status unit categoryId kind bundleItems marked photoUrl')
      .sort({ name: 1 })
      .limit(POS_PRODUCT_LIMIT)
      .lean(),
    userCan(user, 'sale.discount'),
    userCan(user, 'sale.editPrice'),
    // Filial xodimi — o'z filiali smenasi; egasi — istalgan ochiq smena
    features.kassa
      ? CashShift.exists(isBranchScoped(user) ? { status: 'open', branchId: user.branchId } : { status: 'open' })
      : Promise.resolve(true),
    ProductCategory.find({}, { name: 1, parentId: 1 }).sort({ name: 1 }).limit(2000).lean(),
    listSellers(User, user),
    loadLoyaltySettings({ ShopSettings }),
    // Faol aksiya bor — kassa savatchani server bilan oldindan hisoblaydi (aks holda avvalgidek, so'rovsiz)
    Promo.exists({ active: true }),
  ]);
  const sellOf = await sellableInfo(Product, products);
  const categories: CategoryItem[] = cats.map((c) => ({ id: String(c._id), name: c.name, parentId: c.parentId ? String(c.parentId) : null }));

  const list: PosProduct[] = products.map((p) => ({
    id: String(p._id),
    name: p.name,
    codes: [p.imei, p.barcode, p.productId, ...(p.barcodes ?? [])].filter((c): c is string => !!c),
    salePrice: p.salePrice ?? 0,
    wholesalePrice: p.wholesalePrice && p.wholesalePrice > 0 ? p.wholesalePrice : undefined,
    tracked: sellOf(p).tracked,
    available: sellOf(p).available,
    unit: p.unit ?? null,
    categoryId: p.categoryId ? String(p.categoryId) : undefined,
    service: p.kind === 'service' || undefined,
    marked: (p.kind ?? 'goods') === 'goods' && !!p.marked ? true : undefined,
    photo: p.photoUrl || undefined,
  }));

  return (
    <PosScreen
      products={list}
      categories={categories}
      canDiscount={canDiscount}
      // Do'kon qoidasi «narxni o'zgartirish» o'chiq — huquq bo'lsa ham narx katagi yo'q (server ham rad etadi)
      canEditPrice={canEditPrice && rules.allowPriceChange}
      noShift={features.kassa && !openShift}
      storageKey={`savora_pos_parked:${org._id}:${user.username}`}
      shopName={org.name}
      canInstallment={!!(features.variant || features.nasiya)}
      markingMode={markingModeOf(settings.stock?.markingMode)}
      rules={{ roundingStep: rules.roundingStep, roundingMode: rules.roundingMode, allowNegativeStock: rules.allowNegativeStock, allowPriceChange: rules.allowPriceChange }}
      sellers={sellers}
      loyaltyEnabled={loyalty.enabled}
      promosActive={!!anyPromo}
      canBackdate={canBackdateSale(user, org)}
    />
  );
}
