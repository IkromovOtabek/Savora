import { notFound } from 'next/navigation';
import BackLink from '@/components/ui/BackLink';
import { Types } from 'mongoose';
import { getTenantSession } from '@/lib/tenantSession';
import { requireSaleViewScope } from '@/lib/permissionGuard';
import { branchFilter } from '@/lib/branchScope';
import { getShopSettings } from '@/lib/shopSettings';
import { withSellerNames } from '@/lib/staffNames';
import { withSaleIkpu } from '@/lib/receiptIkpu';
import PrintReceiptButton from '@/components/tenant/PrintReceiptButton';
import ReceiptPaper from '@/components/tenant/ReceiptPaper';
import { getDict } from '@/lib/i18n/server';
import { buildReceiptView } from '@/lib/receipt/view';
import { receiptPageContext } from '@/lib/receipt/context';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.sales.receipt.metaTitle };
}

export default async function SaleReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, org, Sale, ShopSettings, User, Product, Branch } = await getTenantSession();
  const d = await getDict();
  if (!Types.ObjectId.isValid(id)) notFound();
  const scope = await requireSaleViewScope(user);
  const [sale, settings] = await Promise.all([
    Sale.findOne({ _id: id, ...branchFilter(user), ...scope }).lean(),
    getShopSettings(ShopSettings),
  ]);
  if (!sale || sale.status === 'cancelled') notFound();
  // Brauzer cheki va termal printer (ESC/POS) — bitta ko'rinish-modeli
  const ctx = await receiptPageContext(Branch, settings, sale.branchId);
  const view = buildReceiptView({
    sales: await withSellerNames(User, await withSaleIkpu(Product, [sale])), org, branch: ctx.branch, receipt: settings.receipt, d, logoUrl: ctx.logoUrl,
  });

  return (
    <div className="sl-receipt-wrap">
      <div className="sl-receipt-bar no-print">
        <BackLink href={`/app/sales/${id}`} className="btn btn-ghost btn-sm">{d.common.back}</BackLink>
        <PrintReceiptButton defaultWidth={settings.receipt.paperWidth} view={view} branchPrinter={ctx.branchPrinter} />
      </div>
      <ReceiptPaper view={view} />
    </div>
  );
}
