import { NextResponse, type NextRequest } from 'next/server';
import { getApiTenantContext } from '@/lib/auth';
import { getTenantModels } from '@/lib/tenantDb';
import { isFeatureEnabled } from '@/lib/features';
import { loadUserPermissions } from '@/lib/permissionGuard';
import { RECEIPT_READ_PERMS } from '@/lib/production/receipts';
import { csvCell } from '@/lib/security';
import { parsePeriod, periodRange, tashkentDayKey } from '@/lib/period';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import { ABC_METRICS, loadAbc, loadCustomers, loadReceiptSellThrough, loadSuppliers, reportScope, type AbcMetric } from '@/lib/reports/queries';
import { qtyByUnitEntries } from '@/lib/unitTotals';
import type { PermissionKey } from '@/lib/permissions';

const REPORTS = ['abc', 'customers', 'suppliers', 'receipts'] as const;
type ReportKey = (typeof REPORTS)[number];
const MAX_CUSTOMERS = 20000;
const MAX_RECEIPTS = 2000;

/**
 * Tahliliy hisobotlar eksporti (CSV, Excel ochadi): ?r=abc|customers|suppliers|receipts&p=&b=&m=.
 * Sahifa bilan bir xil yuklovchi (lib/reports/queries) va bir xil huquqlar: Hisobotlar moduli + «Hisobotlarni ko'rish»
 * + «Eksport», hisobotga xos huquq (mijozlar / yetkazib beruvchilar / kirim); foyda ustuni — «Kelish narxini ko'rish».
 */
export async function GET(req: NextRequest) {
  const ctx = await getApiTenantContext();
  const dict = await getDict();
  const x = dict.stock.export;
  if (!ctx) return NextResponse.json({ error: x.authRequired }, { status: 401 });
  const { user, org } = ctx;
  if (!isFeatureEnabled(org, 'export') || !isFeatureEnabled(org, 'monitoring') || !isFeatureEnabled(org, 'sales')) {
    return NextResponse.json({ error: x.moduleOff }, { status: 403 });
  }
  const sp = req.nextUrl.searchParams;
  const report = sp.get('r') as ReportKey;
  if (!(REPORTS as readonly string[]).includes(report)) return NextResponse.json({ error: dict.common.invalidInput }, { status: 400 });
  if (report === 'receipts' && !isFeatureEnabled(org, 'purchasing')) return NextResponse.json({ error: x.moduleOff }, { status: 403 });

  const perms = await loadUserPermissions(user);
  const denied = (key: PermissionKey) =>
    NextResponse.json({ error: tr(dict.catalog.permissionDeniedNamed, { label: dict.catalog.permissions[key].label }) }, { status: 403 });
  if (!perms.has('export.data')) return NextResponse.json({ error: x.noPermission }, { status: 403 });
  if (!perms.has('reports.view')) return denied('reports.view');
  if (report === 'customers' && !perms.has('customers.view')) return denied('customers.view');
  if (report === 'suppliers' && !perms.has('suppliers.view')) return denied('suppliers.view');
  if (report === 'receipts' && !RECEIPT_READ_PERMS.some((p) => perms.has(p))) return denied('receipt.create');
  const canViewCost = perms.has('product.viewCost');

  const m = await getTenantModels(user.dbName!);
  const branchIds = user.role === 'admin' ? (await m.Branch.find({ active: true }).select('_id').lean()).map((b) => String(b._id)) : [];
  const { match } = reportScope(user, sp.get('b'), branchIds);
  const period = parsePeriod(sp.get('p'), 'month');
  const { start, end } = periodRange(period);
  const a = dict.analytics;
  const units = dict.stock.fields.units;
  const day = (d: Date) => tashkentDayKey(new Date(d));
  const lines: (string | number)[][] = [];
  let header: readonly string[];

  if (report === 'abc') {
    const req = (ABC_METRICS as readonly string[]).includes(sp.get('m') ?? '') ? (sp.get('m') as AbcMetric) : 'revenue';
    const metric: AbcMetric = req === 'profit' && !canViewCost ? 'revenue' : req;
    const rep = await loadAbc(m.Sale, match, start, end, metric);
    header = a.csv.abc;
    for (const r of rep.rows) {
      lines.push([r.name, units[r.unit as keyof typeof units] ?? r.unit, r.qty, r.count, r.revenue, canViewCost ? r.profit : '', r.share, r.cumShare, r.cls, r.xyz?.cv ?? '', r.xyz?.cls ?? '']);
    }
  } else if (report === 'customers') {
    const rep = await loadCustomers(m.Sale, m.Customer, match, start, end, MAX_CUSTOMERS);
    header = a.csv.customers;
    for (const r of rep.rows.slice(0, MAX_CUSTOMERS)) {
      const n = rep.names.get(r.customerId);
      lines.push([n?.name ?? '', n?.phone ?? '', r.isNew ? a.customers.typeNew : a.customers.typeReturning, r.checks, r.spent, r.avgCheck, day(r.first), day(r.last)]);
    }
  } else if (report === 'suppliers') {
    const rep = await loadSuppliers(m.Sale, m.Product, m.Supplier, match, start, end);
    header = a.csv.suppliers;
    for (const r of rep.rows) {
      const qty = qtyByUnitEntries(r.qty).map(([u, n]) => `${n} ${units[u]}`).join('; ');
      lines.push([r.supplierId ? r.name : a.suppliers.none, r.products, r.count, qty, r.revenue, canViewCost ? r.profit : '', r.share]);
    }
  } else {
    const rows = await loadReceiptSellThrough(m.GoodsReceipt, m.Sale, match, start, end, { limit: MAX_RECEIPTS });
    header = a.csv.receipts;
    for (const r of rows) {
      for (const l of r.lines) {
        lines.push([r.docNo, day(r.postedAt), r.supplierName, l.name, units[l.unit as keyof typeof units] ?? l.unit, l.received, l.sold, l.left, l.pct, canViewCost ? l.amount : '', canViewCost ? l.soldValue : '']);
      }
    }
  }

  // Raqamlar — formula-himoyasiz (manfiy foyda «'-5000» matnga aylanmasin); matnlar — csvCell
  const cell = (v: string | number) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : csvCell(v));
  const body = '\ufeff' + [header.map(csvCell).join(','), ...lines.map((row) => row.map(cell).join(','))].join('\n');
  return new NextResponse(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="hisobot-${report}-${period}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}
