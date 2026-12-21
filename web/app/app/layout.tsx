import Link from 'next/link';
import { getTenantSession } from '@/lib/tenantSession';
import { isImeiEnabled } from '@/lib/features';
import { branchFilter } from '@/lib/branchScope';
import { openTaskFilter } from '@/lib/tasks';
import { sanitizeNavLayout } from '@/lib/navConfig';
import LogoutButton from '@/components/LogoutButton';
import TenantNav from '@/components/tenant/TenantNav';
import ThemeToggle from '@/components/ThemeToggle';
import SearchParamToast from '@/components/ui/SearchParamToast';
import { Suspense } from 'react';
import BrandMark from '@/components/BrandMark';
import { resolvePublicFileUrl } from '@/lib/fileUrl';
import { isOrganizationActive } from '@/lib/models/master/Organization';
import { loadUserPermissions } from '@/lib/permissionGuard';
import Icon from '@/components/icons/Icon';
import { SaleFab, SideModeToggle, ToolbarTitle } from '@/components/tenant/ShellChrome';
import { NAV_MODE_COOKIE } from '@/lib/navConfig';
import { cookies } from 'next/headers';
import LangSwitch from '@/components/LangSwitch';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import { countNewShopOrders } from '@/lib/ecom/orders';
import NotifyBell from '@/components/notify/NotifyBell';
import GlobalSearch from '@/components/tenant/GlobalSearch';
import './tenant.css';
import '@/components/ui/ux.css';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, org, features, Sale, Task, User, ShopSettings } = await getTenantSession({ allowExpired: true });
  const d = await getDict();
  const showImei = isImeiEnabled(org);
  const permissions = [...(await loadUserPermissions(user))];

  // Sidebar badge'lar — faol qarzdor sotuvlar. Filial login faqat o'zinikini sanaydi.
  const scope = branchFilter(user);
  const [debtCount, nasiyaCount, openTaskCount, navUser, shopProfile] = await Promise.all([
    // Qarzdorlik — mijoz qarzi bor sotuvlar (bank krediti — bank qarzi, Kredit kassada)
    features.sales
      ? Sale.countDocuments({ ...scope, status: 'partial', remainingAmount: { $gt: 0 }, paymentType: { $ne: 'bank_credit' } })
      : Promise.resolve(0),
    // Nasiya — faqat bo'lib to'lash (installment) turidagi qoldiqli sotuvlar
    features.nasiya
      ? Sale.countDocuments({ ...scope, paymentType: 'installment', status: 'partial', remainingAmount: { $gt: 0 } })
      : Promise.resolve(0),
    // Topshiriqlar — bajarilmagan (indeksli countDocuments, arzon)
    features.tasks
      ? Task.countDocuments(openTaskFilter(user)).catch(() => 0)
      : Promise.resolve(0),
    // Shaxsiy menyu tartibi (Menyuni sozlash)
    User.findById(user.id).select('navLayout fullName').lean().catch(() => null),
    // Do'kon logosi (Sozlamalar → Profil) — sidebar pastidagi profil rasmi
    ShopSettings.findOne({ key: 'main' }).select('profile.logoUrl').lean().catch(() => null),
  ]);
  const shopLogo = shopProfile?.profile?.logoUrl ? resolvePublicFileUrl(shopProfile.profile.logoUrl) : null;
  const fullName = navUser?.fullName?.trim() || user.username;
  // E-commerce: yangi (hali qabul qilinmagan) onlayn buyurtmalar — faqat do'kon egasi menyusida
  const ecomNew = user.role === 'admin' ? await countNewShopOrders(String(org._id)).catch(() => 0) : 0;
  const navBadges: Record<string, number> = { '/app/debts': debtCount, '/app/nasiya': nasiyaCount, '/app/tasks': openTaskCount, '/app/ecom/orders': ecomNew };

  // Muddati tugagan — sidebarsiz, faqat to'lov devori (children = /app/expired)
  if (!isOrganizationActive(org)) {
    return (
      <div className="t-expired">
        <header className="t-toolbar t-toolbar--plain">
          <span className="t-toolbar-brand t-toolbar-brand--show"><BrandMark size={24} /></span>
          <div className="t-toolbar-title">{org.name}</div>
          <div className="t-toolbar-actions">
            <ThemeToggle />
            <LogoutButton iconOnly />
          </div>
        </header>
        <main className="t-main">{children}</main>
      </div>
    );
  }

  const isAdmin = user.role === 'admin';
  const canSell = features.sales && permissions.includes('sale.create');
  // Bildirishnomalar qo'ng'iroqchasi (lib/notify.ts) — hozircha restoran (stollar) moduli bilan; bunda qarzdorlik tugmasi hamyon ikonkasida
  const showNotify = !!features.tables;
  const navProps = { isAdmin, features, showImei, permissions, badges: navBadges, layout: sanitizeNavLayout(navUser?.navLayout) };
  // Menyu rejimi: sukut — tor ikonli panel; foydalanuvchi kengaytirgan bo'lsa cookie'da 'wide'
  const navWide = (await cookies()).get(NAV_MODE_COOKIE)?.value === 'wide';

  return (
    <div className={`t-shell${navWide ? '' : ' t-shell--rail'}`}>
      <a href="#t-main" className="t-skip">{d.common.skipToContent}</a>
      <aside className="t-side" aria-label={d.shell.layout.sidePanel}>
        <div className="t-side-head">
          <Link href="/app" className="t-org" aria-label={org.name}>
            <span className="t-org-mark"><BrandMark size={26} /></span>
            <span className="t-org-text">
              <b>{org.name}</b>
              <small>Savora</small>
            </span>
          </Link>
          <SideModeToggle initialWide={navWide} />
        </div>
        <div className="t-side-scroll">
          <TenantNav {...navProps} />
        </div>
        <div className="t-side-user">
          <div className="t-side-lang"><LangSwitch compact /></div>
          <Link href="/app/profile" className="t-side-user-link" title={`${fullName} · ${d.common.profile}`}>
            {shopLogo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={shopLogo} alt="" className="t-avatar t-avatar--logo" />
            ) : (
              <span className="t-avatar" aria-hidden="true">{fullName.slice(0, 1).toUpperCase()}</span>
            )}
            <span className="t-side-user-text">
              <b>{fullName}</b>
              <small>{d.catalog.roles[isAdmin ? 'admin' : 'user']}</small>
            </span>
          </Link>
          <LogoutButton iconOnly />
        </div>
      </aside>
      <div className="t-body">
        <header className="t-toolbar">
          <Link href="/app" className="t-toolbar-brand" aria-label={d.common.home}>
            <BrandMark size={24} />
          </Link>
          <ToolbarTitle orgName={org.name} />
          {/* Umumiy qidiruv: tovar, mijoz, sotuv (Enter — ombor ro'yxati) */}
          {(features.products || features.sales) && <GlobalSearch fallbackAction={features.products ? '/app/products' : '/app/sales'} />}
          <div className="t-toolbar-actions">
            {canSell && (
              <Link href="/app/pos" className="t-btn t-btn--filled t-toolbar-sale ux-hide-mobile">
                <Icon name="plus" size={16} />
                <span>{d.shell.layout.newSale}</span>
              </Link>
            )}
            {features.sales && (
              <Link href="/app/debts" className="t-icon-btn" aria-label={`${d.shell.layout.debts}${debtCount > 0 ? `: ${tr(d.common.nPcs, { n: debtCount })}` : ''}`} title={d.shell.layout.debts}>
                <Icon name={showNotify ? 'wallet' : 'bell'} size={18} />
                {debtCount > 0 && <span className="t-icon-dot" aria-hidden="true" />}
              </Link>
            )}
            {showNotify && <NotifyBell />}
            <ThemeToggle />
          </div>
        </header>
        <main className={`t-main${canSell ? ' t-main--fab' : ''}`} id="t-main" tabIndex={-1}>
          <Suspense fallback={null}><SearchParamToast /></Suspense>
          {children}
        </main>
        {/* Mobil asosiy amal — faqat sotuv huquqi va moduli bo'lsa (toolbar tugmasi bilan bir xil shart) */}
        {canSell && <SaleFab />}
        {/* Pastki tab panel + «Yana» oynasi — faqat mobil (CSS bilan) */}
        <TenantNav variant="tabbar" {...navProps} orgName={org.name} username={user.username} />
      </div>
    </div>
  );
}
