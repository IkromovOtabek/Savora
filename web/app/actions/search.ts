'use server';

import { getTenantSession } from '@/lib/tenantSession';
import { loadUserPermissions } from '@/lib/permissionGuard';
import { branchFilter } from '@/lib/branchScope';
import { searchWords, wordsFilter } from '@/lib/textSearch';
import { scanVariants } from '@/lib/scanCode';
import { searchPattern } from '@/lib/security';
import { customerSearchFilter } from '@/lib/customerSearch';
import { saleSearchFilter } from '@/lib/saleSearch';

/** Umumiy qidiruv natijasi: `href` — tafsilot (kartani bosish), `listHref` — shu bo'lim ro'yxati (o'ng strelka) */
export interface GlobalHit {
  kind: 'product' | 'customer' | 'sale';
  id: string;
  title: string;
  sub: string;
  amount?: number;
  status?: string;
  href: string;
  listHref: string;
}

const PER_KIND = 6;

/**
 * Yuqori paneldagi qidiruv — tovar, mijoz va sotuvlardan birdaniga (so'zma-so'z).
 * Har bo'lim faqat moduli yoqiq va huquqi bor foydalanuvchiga; filial login — o'z filiali.
 */
export async function globalSearchAction(raw: string): Promise<GlobalHit[]> {
  const q = String(raw ?? '').trim().slice(0, 60);
  if (q.length < 2) return [];
  const { user, features, Product, Customer, Sale } = await getTenantSession();
  const perms = await loadUserPermissions(user);
  const scope = branchFilter(user);
  const enc = encodeURIComponent(q);
  const tasks: Promise<GlobalHit[]>[] = [];

  if (features.products) {
    const codes = [...new Set(scanVariants(q).map((c) => searchPattern(c)))];
    const name = wordsFilter(['name', 'brand', 'deviceModel'], searchWords(q));
    const or: Record<string, unknown>[] = [...(name ? [name] : [])];
    // Kod (IMEI / shtrix / ID) — bo'shliqsiz so'rovda
    if (!/\s/.test(q)) for (const p of codes) or.push({ imei: { $regex: p, $options: 'i' } }, { barcode: { $regex: p, $options: 'i' } }, { productId: { $regex: p, $options: 'i' } });
    if (or.length) {
      tasks.push(
        Product.find({ ...scope, status: { $ne: 'sold' }, $or: or }, { name: 1, imei: 1, productId: 1, salePrice: 1, quantity: 1, trackQuantity: 1, status: 1 })
          .sort({ updatedAt: -1 }).limit(PER_KIND).lean()
          .then((rows) => rows.map((p) => ({
            kind: 'product' as const,
            id: String(p._id),
            title: p.name,
            sub: [p.imei || p.productId, p.trackQuantity ? String(p.quantity ?? 0) : ''].filter(Boolean).join(' · '),
            amount: p.salePrice || undefined,
            status: p.status,
            href: `/app/products/${p._id}`,
            listHref: `/app/products?q=${enc}`,
          }))),
      );
    }
  }

  if (features.sales && perms.has('customers.view')) {
    tasks.push(
      customerSearchFilter({ Customer, Sale }, q).then((filter) => !filter ? [] :
        Customer.find(filter, { fullName: 1, phone: 1, address: 1 }).sort({ createdAt: -1 }).limit(PER_KIND).lean()
          .then((rows) => rows.map((c) => ({
            kind: 'customer' as const,
            id: String(c._id),
            title: c.fullName,
            sub: [c.phone, c.address].filter(Boolean).join(' · '),
            href: `/app/customers/${c._id}`,
            listHref: `/app/customers?q=${enc}`,
          })))),
    );
  }

  if (features.sales) {
    const filter = saleSearchFilter(q);
    if (filter) {
      tasks.push(
        Sale.find({ ...scope, ...filter }, { saleNo: 1, 'productSnapshot.name': 1, 'customerSnapshot.fullName': 1, totalAmount: 1, status: 1, paymentType: 1 })
          .sort({ createdAt: -1 }).limit(PER_KIND).lean()
          .then((rows) => rows.map((s) => ({
            kind: 'sale' as const,
            id: String(s._id),
            title: `${s.saleNo} · ${s.productSnapshot?.name ?? ''}`,
            sub: s.customerSnapshot?.fullName ?? '',
            amount: s.totalAmount,
            status: s.status,
            href: `/app/sales/${s._id}`,
            listHref: `/app/sales?q=${enc}`,
          }))),
      );
    }
  }

  const groups = await Promise.all(tasks.map((t) => t.catch(() => [] as GlobalHit[])));
  return groups.flat();
}
