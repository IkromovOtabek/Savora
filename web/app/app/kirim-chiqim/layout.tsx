import { requireFeature } from '@/lib/auth';
import { getTenantPermSession } from '@/lib/tenantSession';

export default async function KirimChiqimLayout({ children }: { children: React.ReactNode }) {
  await getTenantPermSession('kirimChiqim.manage');
  await requireFeature('kirimChiqim');
  return children;
}
