import { requireFeature } from '@/lib/auth';
import { getTenantPermSession } from '@/lib/tenantSession';
import { isImeiEnabled } from '@/lib/features';
import { redirect } from 'next/navigation';
import '@/components/tenant/styles/stock.css';

export default async function ImeiLayout({ children }: { children: React.ReactNode }) {
  await getTenantPermSession('imei.manage');
  // Do'kon sessiyadan (requireFeature → sessiya organizationId)
  const { org } = await requireFeature('products');
  if (!org || !isImeiEnabled(org)) redirect('/app');
  return children;
}
