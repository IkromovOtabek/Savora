import { redirect } from 'next/navigation';
import { getTenantSession } from '@/lib/tenantSession';
import { isBranchScoped } from '@/lib/branchScope';
import { requirePermission } from '@/lib/permissionGuard';
import BackLink from '@/components/ui/BackLink';
import NewCountForm from '@/components/tenant/inventory/NewCountForm';
import { getDict } from '@/lib/i18n/server';

export async function generateMetadata() {
  return { title: (await getDict()).inventoryCount.newMeta };
}

export default async function NewInventoryCountPage() {
  await requirePermission('inventory.count');
  const { user, Branch, ProductCategory } = await getTenantSession();
  const d = await getDict();
  const k = d.inventoryCount;
  const scoped = isBranchScoped(user);
  const [branches, cats] = await Promise.all([
    Branch.find({ active: true, ...(scoped ? { _id: user.branchId } : {}) }).select('name isMain').sort({ isMain: -1, name: 1 }).lean<{ _id: unknown; name: string }[]>(),
    ProductCategory.find({}).select('name parentId').sort({ name: 1 }).lean<{ _id: unknown; name: string; parentId?: unknown }[]>(),
  ]);
  if (!branches.length) redirect('/app/inventory');
  return (
    <>
      <BackLink href="/app/inventory" className="btn btn-plain btn-sm">{d.inventoryCount.tabCounts}</BackLink>
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{k.new.title}</h1>
          <p className="t-page-sub">{k.new.sub}</p>
        </div>
      </div>
      <NewCountForm
        branches={branches.map((b) => ({ id: String(b._id), name: b.name }))}
        categories={cats.map((c) => ({ id: String(c._id), name: c.name, parentId: c.parentId ? String(c.parentId) : null }))}
        fixedBranch={scoped}
      />
    </>
  );
}
