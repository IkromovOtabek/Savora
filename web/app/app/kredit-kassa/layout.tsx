import { requireFeature } from '@/lib/auth';
import { getTenantPermSession } from '@/lib/tenantSession';

export default async function CreditKassaLayout({ children }: { children: React.ReactNode }) {
  await getTenantPermSession('creditKassa.manage');
  await requireFeature('creditKassa');
  return children;
}
