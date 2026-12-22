import { NextResponse } from 'next/server';
import { authenticateMobile } from '@/lib/mobileAuth';
import { loadUserPermissions } from '@/lib/permissionGuard';
import { getMasterModels } from '@/lib/masterDb';
import { resolveOrgFeatures } from '@/lib/features';
import { isOrganizationActive, daysUntilExpiry } from '@/lib/models/master/Organization';
import { termsFor, orgProductFields, orderedUnits, BUSINESS_TYPES } from '@/lib/businessTypes';
import { getTenantModels } from '@/lib/tenantDb';
import { ensureMainBranchId } from '@/lib/mainBranch';
import { getSaleRules } from '@/lib/shopSettings';
import { canBackdateSale } from '@/lib/sales/saleDay';
import { DEFAULT_SALE_RULES, type SaleRules } from '@/lib/sales/saleRules';

export async function GET(req: Request) {
  const auth = await authenticateMobile(req);
  if (auth instanceof NextResponse) return auth;
  const user = auth;
  if (!user || !user.organizationId) {
    return NextResponse.json({ error: 'Avtorizatsiya kerak.' }, { status: 401 });
  }
  const { Organization } = await getMasterModels();
  const org = await Organization.findById(user.organizationId).lean();
  if (!org) return NextResponse.json({ error: 'Do\'kon topilmadi.' }, { status: 404 });

  // Yangi mahsulot qaysi omborga tushadi (mobil POST /products bilan bir xil: o'z filiali yoki asosiy)
  let stockBranch: { id: string; name: string } | null = null;
  let saleRules: SaleRules = DEFAULT_SALE_RULES;
  if (user.dbName) {
    const { Branch, ShopSettings } = await getTenantModels(user.dbName);
    saleRules = await getSaleRules(ShopSettings);
    const id = user.role === 'user' && user.branchId ? user.branchId : await ensureMainBranchId(Branch);
    const b = await Branch.findById(id, { name: 1 }).lean();
    if (b) stockBranch = { id: String(b._id), name: b.name };
  }

  return NextResponse.json({
    user: { id: user.id, username: user.username, role: user.role, isAdmin: user.role === 'admin' },
    org: {
      name: org.name,
      slug: org.slug,
      active: isOrganizationActive(org),
      daysLeft: daysUntilExpiry(org),
      isTrial: !!org.plan?.isTrial,
      businessType: org.businessType ?? 'general',
      businessTypeLabel: BUSINESS_TYPES[org.businessType ?? 'general']?.label ?? 'Umumiy savdo',
    },
    // Biznes turiga qarab atamalar (mahsulot/menyu/dori ...)
    terms: termsFor(org.businessType),
    // Mahsulot formasining yo'nalishga xos maydonlari (+ ro'yxatdan o'tish ustasi qo'shganlari; yorliqlar ilova lug'atida)
    productFields: orgProductFields(org),
    // Birliklar: do'kon tavsiya qilganlari (ustadan) birinchi, qolganlari odatdagi tartibda
    productUnits: orderedUnits(org.preferredUnits),
    stockBranch,
    // Do'kon sotuv qoidalari (lib/sales/saleRules): yaxlitlash, narxni o'zgartirish, tannarx taqiqi, minus qoldiq
    saleRules,
    // Sotuvni o'tgan kun bilan kiritish — telefon do'kon egasi (lib/sales/saleDay)
    canBackdateSale: canBackdateSale(user, org),
    features: resolveOrgFeatures(org),
    // Xodim huquqlari (lib/permissions.ts) — ilova tugmalarni yashirishi uchun
    permissions: [...(await loadUserPermissions(user))],
  });
}
