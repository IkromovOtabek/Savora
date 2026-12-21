import { getTenantPermSession } from '@/lib/tenantSession';

export default async function ShopSettingsLayout({ children }: { children: React.ReactNode }) {
  await getTenantPermSession('settings.manage');
  return children;
}
