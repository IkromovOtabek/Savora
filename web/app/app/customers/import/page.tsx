import '@/components/tenant/styles/import.css';
import { getTenantSession } from '@/lib/tenantSession';
import { requirePermission, userCan } from '@/lib/permissionGuard';
import { getDict } from '@/lib/i18n/server';
import CustomerImportWizard from '@/components/tenant/CustomerImportWizard';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.importer.customers.metaTitle };
}

export default async function CustomerImportPage() {
  await requirePermission('customers.manage');
  const { user, features } = await getTenantSession();
  // Boshlang'ich qarzlar — daftar yozuvi: modul yoqiq va huquq bo'lsa (server ham qayta tekshiradi)
  const debtsAllowed = !!features.daftar && (await userCan(user, 'daftar.manage'));
  return <CustomerImportWizard debtsAllowed={debtsAllowed} />;
}
