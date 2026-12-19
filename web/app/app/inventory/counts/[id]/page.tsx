import { notFound } from 'next/navigation';
import BackLink from '@/components/ui/BackLink';
import CountScreen from '@/components/tenant/inventory/CountScreen';
import { inventoryCtxFromSession } from '@/lib/inventoryCount/session';
import { getCount } from '@/lib/inventoryCount/ops';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await inventoryCtxFromSession();
  const r = await getCount(ctx, id, { limit: 1 });
  return { title: r.ok ? tr(ctx.d.inventoryCount.countMeta, { no: r.data.docNo }) : ctx.d.inventoryCount.metaTitle };
}

/** Sanoq: skaner bilan sanash (ochiq) yoki farq akti (yakunlangan) */
export default async function InventoryCountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await inventoryCtxFromSession();
  const r = await getCount(ctx, id);
  if (!r.ok) {
    if (r.code === 'countNotFound') notFound();
    return <div className="ux-empty"><b>{r.error}</b></div>;
  }
  const d = await getDict();
  return (
    <>
      <BackLink href="/app/inventory" className="btn btn-plain btn-sm no-print">{d.inventoryCount.tabCounts}</BackLink>
      <CountScreen
        initial={r.data}
        canCount={ctx.perms.has('inventory.count')}
        canApply={ctx.perms.has('inventory.apply')}
        username={ctx.user.username}
      />
    </>
  );
}
