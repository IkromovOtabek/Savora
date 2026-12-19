import { requireFeature } from '@/lib/auth';
import { requirePermission } from '@/lib/permissionGuard';
import '@/components/tenant/promos/promos.css';

export default async function PromosLayout({ children }: { children: React.ReactNode }) {
  await requireFeature('sales');
  await requirePermission('promo.manage');
  return children;
}
