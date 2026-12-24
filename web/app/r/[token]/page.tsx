import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { getMasterModels } from '@/lib/masterDb';
import { getTenantModels } from '@/lib/tenantDb';
import { getShopSettings } from '@/lib/shopSettings';
import { parseReceiptToken } from '@/lib/receiptLink';
import { withSellerNames } from '@/lib/staffNames';
import { saleIkpuList } from '@/lib/receiptIkpu';
import { markingLabel } from '@/lib/gs1';
import PrintReceiptButton from '@/components/tenant/PrintReceiptButton';
import ReceiptPaper from '@/components/tenant/ReceiptPaper';
import { buildReceiptView } from '@/lib/receipt/view';
import { receiptPageContext } from '@/lib/receipt/context';
import { getDict } from '@/lib/i18n/server';
import '@/components/tenant/styles/sales.css';

export async function generateMetadata(): Promise<Metadata> {
  const d = await getDict();
  // Mijoz cheki — qidiruv tizimlariga chiqmaydi
  return { title: d.sales.receipt.metaTitle, robots: { index: false, follow: false } };
}

/**
 * Ochiq chek (login talab qilinmaydi): kassadan "Chekni ulashish" orqali mijozga yuboriladi.
 * Havola imzolangan (lib/receiptLink) — faqat shu xarid qatorlari ko'rinadi, boshqa ma'lumot yo'q.
 */
export default async function PublicReceiptPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ref = parseReceiptToken(decodeURIComponent(token));
  if (!ref) notFound();

  const { Organization } = await getMasterModels();
  const org = await Organization.findById(ref.orgId).select('name phone dbName').lean();
  if (!org) notFound();

  const { Sale, ShopSettings, User, Product, Branch } = await getTenantModels(org.dbName);
  const [sales, settings] = await Promise.all([
    // Proyeksiya: tannarx, mijoz telefoni va ichki maydonlar umuman o'qilmaydi (productId — faqat serverda MXIK uchun)
    Sale.find({ checkoutId: ref.checkoutId, status: { $ne: 'cancelled' } })
      .select('-_id saleNo createdAt soldBy seller roundingAdjustment tableNumber forTableNumber paymentType bankName bankParts totalAmount paidAmount remainingAmount installmentMonths downPayment installmentStartAt installmentUnit payDay installmentAmounts dueDate discount listTotal productId productSnapshot.name productSnapshot.imei productSnapshot.saleQuantity productSnapshot.unit productSnapshot.ikpu markingCodes customerSnapshot.fullName payments.amount payments.paidAt payments.note payments.method returns.kind returns.qty returns.amount returns.refundAmount returns.bonusRefund promoDiscount bonusRedeemed branchId')
      .sort({ saleNo: 1 }).limit(100).lean(),
    getShopSettings(ShopSettings),
  ]);
  if (!sales.length) notFound();
  const d = await getDict();
  const ikpus = await saleIkpuList(Product, sales);
  // Faqat chekka kerakli maydonlar — tannarx, mijoz telefoni, ichki id'lar sahifaga (RSC) tushmasin
  const safe = sales.map((s, i) => ({
    saleNo: s.saleNo,
    createdAt: s.createdAt,
    soldBy: s.soldBy,
    seller: s.seller,
    roundingAdjustment: s.roundingAdjustment,
    paymentType: s.paymentType,
    bankName: s.bankName,
    bankParts: s.bankParts?.map((p) => ({ bankName: p.bankName, amount: p.amount })),
    totalAmount: s.totalAmount,
    paidAmount: s.paidAmount,
    remainingAmount: s.remainingAmount,
    installmentMonths: s.installmentMonths,
    downPayment: s.downPayment,
    installmentUnit: s.installmentUnit,
    installmentStartAt: s.installmentStartAt,
    payDay: s.payDay,
    installmentAmounts: s.installmentAmounts,
    dueDate: s.dueDate,
    discount: s.discount,
    tableNumber: s.tableNumber,
    forTableNumber: s.forTableNumber,
    productSnapshot: { name: s.productSnapshot.name, imei: s.productSnapshot.imei, saleQuantity: s.productSnapshot.saleQuantity, unit: s.productSnapshot.unit, ikpu: ikpus[i] },
    // Markirovka — ochiq chekka faqat seriyasi (kriptografik dumi sahifaga tushmaydi)
    markingCodes: s.markingCodes?.map(markingLabel),
    customerSnapshot: s.customerSnapshot?.fullName ? { fullName: s.customerSnapshot.fullName, phone: '' } : undefined,
    payments: (s.payments ?? []).map((x) => ({ amount: x.amount, paidAt: x.paidAt, note: x.note, method: x.method })),
    // Qisman qaytarish — chekda alohida qator (summalar mos kelsin); sabab va kim qilgani ochiq chekka tushmaydi
    returns: s.returns?.map((r) => ({ kind: r.kind, qty: r.qty, amount: r.amount, refundAmount: r.refundAmount, debtReduced: 0, returnedAt: new Date(0), by: '' })),
  }));
  // Shablon: filial manzili/telefoni va logo (printer sozlamasi ochiq chekka kerak emas)
  const ctx = await receiptPageContext(Branch, settings, sales[0].branchId);
  const view = buildReceiptView({
    sales: await withSellerNames(User, safe), org: { name: org.name, phone: org.phone }, branch: ctx.branch, receipt: settings.receipt, d, publicView: true, logoUrl: ctx.logoUrl,
  });

  return (
    <main className="sl-receipt-wrap" style={{ padding: '24px 16px' }}>
      <div className="sl-receipt-bar no-print" style={{ justifyContent: 'flex-end' }}>
        <PrintReceiptButton defaultWidth={settings.receipt.paperWidth} />
      </div>
      <ReceiptPaper view={view} />
    </main>
  );
}
