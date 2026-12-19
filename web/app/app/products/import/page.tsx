import '@/components/tenant/styles/import.css';
import { getTenantSession } from '@/lib/tenantSession';
import { requirePermission } from '@/lib/permissionGuard';
import { isPhoneShop } from '@/lib/businessTypes';
import { getDict } from '@/lib/i18n/server';
import { loadExtraFieldNames } from '@/lib/productFields';
import ProductImportWizard from '@/components/tenant/ProductImportWizard';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.importer.metaTitle };
}

export default async function ProductImportPage() {
  await requirePermission('product.create');
  const { user, org, Product, Branch } = await getTenantSession();
  // Mavjud qo'shimcha ustun nomlari — moslashda taklif (indeks bo'yicha distinct)
  const extraNames = await loadExtraFieldNames(Product);
  // «Filial» va filial qoldig'i ustunlari: egasi — barcha faol filiallar, filial xodimi — faqat o'z filiali
  const branches = (await Branch.find({ active: true, ...(user.role === 'user' && user.branchId ? { _id: user.branchId } : {}) }, { name: 1 }).sort({ isMain: -1, name: 1 }).lean())
    .map((b) => b.name);

  return (
    <ProductImportWizard
      ctx={{ phoneShop: isPhoneShop(org), businessType: org.businessType }}
      isAdmin={user.role === 'admin'}
      extraNames={extraNames}
      branches={branches}
    />
  );
}
