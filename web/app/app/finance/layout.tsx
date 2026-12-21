import { requireFeature } from '@/lib/auth';
import { getTenantPermSession } from '@/lib/tenantSession';

/** Moliya (tranzaksiyalar, toifalar, hisoblar holati) — butun biznes puli: egasi yoki «Kirim-chiqim» huquqi berilgan login */
export default async function FinanceLayout({ children }: { children: React.ReactNode }) {
  await getTenantPermSession('kirimChiqim.manage');
  await requireFeature('kirimChiqim');
  return children;
}
