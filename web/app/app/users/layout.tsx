import { requireFeature } from '@/lib/auth';
import { getTenantPermSession } from '@/lib/tenantSession';

export default async function UsersLayout({ children }: { children: React.ReactNode }) {
  await getTenantPermSession('users.manage');
  await requireFeature('users');
  return children;
}
