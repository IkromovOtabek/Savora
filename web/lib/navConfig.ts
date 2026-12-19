import type { FeatureKey } from '@/lib/features';
import type { IconName } from '@/components/icons/Icon';
import type { PermissionKey } from '@/lib/permissions';

/**
 * Tenant menyusi (sidebar + mobil tab bar) konfiguratsiyasi va foydalanuvchi
 * tartibini (navLayout) qo'llash. Server (saqlashda tekshirish) va client (chizish) bir xil ishlatadi.
 */

export type NavLink = {
  href: string;
  label: string;
  /** modul o'chiq bo'lsa yashiriladi */
  feature?: FeatureKey;
  /** xodimda huquq bo'lmasa yashiriladi */
  permission?: PermissionKey;
  /** Ro'yxatdagi huquqlardan birortasi bo'lsa yetarli; `permission` bilan birga — ikkalasi ham talab qilinadi */
  anyPermission?: PermissionKey[];
  adminOnly?: boolean;
  imeiOnly?: boolean;
  exact?: boolean;
  /** Menyuda alohida qatori yo'q, shu havola ichidan ochiladigan sahifalar — ularda ham havola faol */
  also?: string[];
};

export type NavGroup = { title: string; links: NavLink[] };

export const NAV_ICONS: Record<string, IconName> = {
  '/app': 'home',
  '/app/sales': 'cart',
  '/app/debts': 'bell',
  '/app/kassa': 'wallet',
  '/app/shifts': 'clock',
  '/app/pos': 'basket',
  '/app/revaluation': 'trendingUp',
  '/app/write-off': 'trash',
  '/app/reports': 'chart',
  '/app/finance': 'repeat',
  '/app/finance/kunlik': 'trendingUp',
  '/app/finance/kassa-bank': 'wallet',
  '/app/roles': 'shield',
  '/app/products': 'box',
  '/app/inventory': 'clipboard',
  '/app/imei': 'search',
  '/app/users': 'users',
  '/app/profile': 'settings',
  '/app/settings': 'store',
  '/app/kredit-kassa': 'plans',
  '/app/customers': 'user',
  '/app/customers/segments': 'users',
  '/app/promos': 'percent',
  '/app/suppliers': 'store',
  '/app/transferred': 'send',
  '/app/audit': 'history',
  '/app/daftar': 'edit',
  '/app/nasiya': 'clock',
  '/app/ai': 'sparkles',
  '/app/tasks': 'check',
  '/app/menu': 'clipboard',
  '/app/tables': 'grid',
  '/app/tables/cashier': 'wallet',
  '/app/tables/me': 'sun',
  '/app/kitchen': 'utensils',
  '/app/restaurant': 'qr',
  '/app/restaurant/reports': 'utensils',
  '/app/restaurant/reservations': 'clock',
  '/app/production': 'building',
  '/app/production/recipes': 'clipboard',
  '/app/receipts': 'download',
  '/app/purchase-orders': 'send',
  '/app/piecework': 'wrench',
  '/app/ecom': 'globe',
  '/app/ecom/orders': 'basket',
  '/app/ecom/instagram': 'camera',
};

/** Tor (ikonli) menyuda har bir bo'lim bitta ikonka bilan ko'rinadi */
export const GROUP_ICONS: Record<string, IconName> = {
  Mahsulotlar: 'box',
  'Ishlab chiqarish': 'building',
  Sotuvlar: 'cart',
  Mijozlar: 'user',
  Hisobotlar: 'chart',
  Moliya: 'wallet',
  'E-commerce': 'globe',
  Boshqaruv: 'users',
  Sozlamalar: 'settings',
};

/** Menyu ko'rinishi cookie'si: 'wide' — yozuvli keng menyu, aks holda tor ikonli panel */
export const NAV_MODE_COOKIE = 'savora_nav';

// Bo'limlar bo'yicha guruhlangan standart menyu (BILLZ tartibidagi 7 bo'lim).
// Ko'rinish qoidalari (modul, huquq, admin) shu yerda.
export const NAV_GROUPS: NavGroup[] = [
  {
    title: 'Mahsulotlar',
    links: [
      { href: '/app/products', label: 'Ombor', feature: 'products', permission: 'products.view' },
      { href: '/app/inventory', label: 'Inventar', feature: 'inventory', permission: 'inventory.view' },
      { href: '/app/revaluation', label: 'Qayta baholash', feature: 'products', permission: 'stock.adjust' },
      { href: '/app/write-off', label: 'Hisobdan chiqarish', feature: 'products', permission: 'stock.writeOff' },
      { href: '/app/transferred', label: 'Filialga berildi', feature: 'transferred', permission: 'transferred.view' },
      { href: '/app/suppliers', label: 'Yetkazib beruvchilar', feature: 'products', permission: 'suppliers.view' },
      { href: '/app/imei', label: 'IMEI qidirish', imeiOnly: true, adminOnly: true },
    ],
  },
  {
    // Ishlab chiqarish sexi va ombor kirimi — docs/SEX_API.md (modullar o'chiq do'konda bo'lim ko'rinmaydi)
    title: 'Ishlab chiqarish',
    links: [
      { href: '/app/production', label: 'Ishlab chiqarish', feature: 'production', permission: 'production.view' },
      { href: '/app/production/recipes', label: 'Texkartalar', feature: 'production', permission: 'production.view' },
      { href: '/app/receipts', label: 'Kirim', feature: 'purchasing', permission: 'receipt.create' },
      { href: '/app/purchase-orders', label: 'Xaridlar', feature: 'purchasing', permission: 'po.manage' },
      { href: '/app/piecework', label: 'Ishbay', feature: 'piecework', permission: 'piecework.log' },
    ],
  },
  {
    title: 'Sotuvlar',
    links: [
      // Bosh sahifa admin uchun ham ko'rinadi (dashboard admin'da barcha filiallar bo'yicha ishlaydi)
      { href: '/app', label: 'Bosh sahifa', exact: true },
      { href: '/app/pos', label: 'Yangi sotuv', feature: 'sales', permission: 'sale.create' },
      // Restoran: stollar (ofitsant + kassadagi «Stollar») va oshxona ekrani — docs/RESTORAN_API.md
      // Restoran menyusi: taomlar, retsept (xom ashyo — Omborda); ofitsant/oshpaz — faqat stop-list
      { href: '/app/menu', label: 'Menyu', feature: 'tables', anyPermission: ['product.create', 'product.edit', 'menu.stopList'] },
      { href: '/app/tables', label: 'Stollar', feature: 'tables', anyPermission: ['order.create', 'order.viewAll'] },
      // Bronlar: ro'yxat va «Keldi» — ofitsant ham; yaratish — reservation.manage (docs/RESTORAN_API.md §18)
      { href: '/app/restaurant/reservations', label: 'Bronlar', feature: 'tables', anyPermission: ['reservation.manage', 'order.create'] },
      // Restoran kassiri: to'lov navbati va hisob — sahifa guard'i bilan bir xil: sale.create + (order.create | order.viewAll)
      { href: '/app/tables/cashier', label: 'Restoran kassasi', feature: 'tables', permission: 'sale.create', anyPermission: ['order.create', 'order.viewAll'] },
      // Ofitsant kabineti: o'z hisoblari, sotuvi, ochiq stollari (lib/restaurant/waiterDay.ts)
      { href: '/app/tables/me', label: 'Mening kunim', feature: 'tables', permission: 'order.create' },
      { href: '/app/kitchen', label: 'Oshxona', feature: 'kitchen', permission: 'kitchen.view' },
      { href: '/app/sales', label: 'Sotuvlar', feature: 'sales', permission: 'sales.view' },
      { href: '/app/shifts', label: 'Kassa smenalari', feature: 'kassa', permission: 'kassa.view' },
    ],
  },
  {
    title: 'Mijozlar',
    links: [
      { href: '/app/customers', label: 'Mijozlar', feature: 'sales', permission: 'customers.view' },
      // Mijoz guruhlari va teglari (sodiqlik dasturi — Sozlamalar → «Sodiqlik»)
      { href: '/app/customers/segments', label: 'Guruh va teglar', feature: 'sales', permission: 'loyalty.manage' },
      // Aksiyalar, promokodlar va «Aksiya samaradorligi» hisoboti
      { href: '/app/promos', label: 'Aksiyalar', feature: 'sales', permission: 'promo.manage' },
      { href: '/app/debts', label: 'Qarzdorlik', feature: 'sales', permission: 'debts.view' },
      { href: '/app/nasiya', label: 'Nasiya', feature: 'nasiya', permission: 'nasiya.view' },
      { href: '/app/daftar', label: 'Daftar', feature: 'daftar', permission: 'daftar.manage' },
    ],
  },
  {
    title: 'Hisobotlar',
    links: [
      // Umumiy hisobot (monitoring) va Ombor qiymati — hisobotlar markazidagi kartalar orqali
      { href: '/app/reports', label: 'Hisobotlar', feature: 'monitoring', permission: 'reports.view', also: ['/app/monitoring', '/app/kirim-chiqim'] },
      // Restoran: oshxona vaqtlari, ofitsant KPI, bekorlar, savdo (modul tables + reports.view)
      { href: '/app/restaurant/reports', label: 'Restoran hisobotlari', feature: 'tables', permission: 'reports.view' },
      { href: '/app/ai', label: 'AI yordamchi', feature: 'ai', permission: 'ai.view' },
    ],
  },
  {
    title: 'Moliya',
    links: [
      // Kunlik kirim-chiqim (barcha pul harakati, Bugun / Sana) — Kassa → «Kirim-chiqim» bilan bir ko'rinish
      // Kassa / bank: hisoblar qoldig'i, kirim-chiqim jurnali va yangi yozuv (telefon do'konida standart)
      // Naqd kassa — Moliya bo'limida (URL o'zgarmagan: /app/kassa; kassier ham ko'radi — kassa.view)
      { href: '/app/kassa', label: 'Naqd kassa', feature: 'kassa', permission: 'kassa.view' },
      { href: '/app/finance/kassa-bank', label: 'Kassa / bank', feature: 'kassaBank', permission: 'kirimChiqim.manage', adminOnly: true },
      { href: '/app/finance/kunlik', label: 'Kirim-chiqim', feature: 'kirimChiqim', permission: 'kirimChiqim.manage', adminOnly: true },
      // Hisoblar holati va Toifalar — /app/finance sahifasidagi tablar (FinanceTabs)
      { href: '/app/finance', label: 'Tranzaksiyalar', feature: 'kirimChiqim', permission: 'kirimChiqim.manage', adminOnly: true },
      { href: '/app/kredit-kassa', label: 'Kredit kassa', feature: 'creditKassa', adminOnly: true },
    ],
  },
  {
    // E-commerce (Savora Market) — lib/ecom; faqat do'kon egasi
    title: 'E-commerce',
    links: [
      { href: '/app/ecom', label: "Onlayn do'kon", adminOnly: true },
      { href: '/app/ecom/orders', label: 'Onlayn buyurtmalar', adminOnly: true },
      // Instagram Direct + AI sotuvchi — lib/instagram
      { href: '/app/ecom/instagram', label: 'Instagram', adminOnly: true },
    ],
  },
  {
    title: 'Boshqaruv',
    links: [
      { href: '/app/users', label: 'Filiallar va jamoa', feature: 'users', permission: 'users.manage', adminOnly: true },
      { href: '/app/roles', label: 'Rollar', feature: 'users', permission: 'users.manage', adminOnly: true },
      { href: '/app/tasks', label: 'Topshiriqlar', feature: 'tasks', permission: 'tasks.view' },
      { href: '/app/audit', label: 'Amallar', feature: 'audit', permission: 'audit.view', adminOnly: true },
    ],
  },
  {
    title: 'Sozlamalar',
    links: [
      { href: '/app/profile', label: 'Kabinet' },
      { href: '/app/settings', label: "Do'kon sozlamalari", adminOnly: true },
      { href: '/app/restaurant', label: 'Restoran sozlamalari', feature: 'tables', permission: 'tables.manage' },
    ],
  },
];

/**
 * Eski (5 bo'limli) menyu tuzilmasidagi bo'lim nomlari. Saqlangan tartibda shulardan biri bo'lsa —
 * bo'limlar tartibi yangi standartga qaytariladi, faqat yashirilgan havolalar saqlanadi.
 */
const LEGACY_TITLES = new Set(['Savdo', 'Ombor']);

// Pastki tab bar — standart tartib (foydalanuvchi o'z tartibini saqlamagan bo'lsa)
export const TAB_ORDER = ['/app', '/app/sales', '/app/products', '/app/debts', '/app/nasiya', '/app/kassa', '/app/reports', '/app/transferred'];
export const TAB_LABELS: Record<string, string> = {
  '/app': 'Asosiy', '/app/sales': 'Sotuvlar', '/app/products': 'Ombor', '/app/debts': 'Qarzlar',
  '/app/nasiya': 'Nasiya', '/app/kassa': 'Kassa', '/app/reports': 'Hisobot', '/app/transferred': 'Berildi',
};

/**
 * Menyudan olib tashlanib, boshqa havola ichiga kirgan sahifalar (eski href → endi uni ochadigan havola).
 * Saqlangan shaxsiy tartibni (User.navLayout) yangi menyuga ko'chirish uchun.
 */
export const MERGED_HREFS: Record<string, string> = {
  '/app/monitoring': '/app/reports',
  '/app/kirim-chiqim': '/app/reports',
  '/app/finance/state': '/app/finance',
  '/app/finance/categories': '/app/finance',
};

/** Yashirib bo'lmaydigan havolalar — foydalanuvchi o'zini menyusiz qoldirmasin */
export const NAV_PROTECTED = new Set(['/app', '/app/profile']);

/** Foydalanuvchi saqlagan menyu tartibi (User.navLayout) */
export type NavLayout = {
  groups: { title: string; hrefs: string[] }[];
  hidden: string[];
};

const KNOWN_TITLES = new Set(NAV_GROUPS.map((g) => g.title));
const KNOWN_HREFS = new Set(NAV_GROUPS.flatMap((g) => g.links.map((l) => l.href)));

/**
 * Menyu havolasi faolmi: `exact`, prefiks yoki `also`. Ichidagi aniqroq menyu havolasi ochiq bo'lsa — faol emas
 * (/app/production/recipes da faqat «Texkartalar», «Ishlab chiqarish» emas; /app/restaurant/reports ham shunday).
 */
export function isNavLinkActive(link: Pick<NavLink, 'href' | 'exact' | 'also'>, pathname: string): boolean {
  const hit = (h: string) => pathname === h || pathname.startsWith(`${h}/`);
  if (link.exact) return pathname === link.href;
  if (hit(link.href)) {
    for (const h of KNOWN_HREFS) {
      if (h.startsWith(`${link.href}/`) && hit(h)) return false;
    }
    return true;
  }
  return !!link.also?.some(hit);
}

/** Kelgan (ishonchsiz) qiymatni tekshirib, faqat ma'lum guruh/havolalarni qoldiradi. Yaroqsiz bo'lsa null. */
export function sanitizeNavLayout(raw: unknown): NavLayout | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { groups?: unknown; hidden?: unknown };
  if (!Array.isArray(r.groups)) return null;
  const legacy = r.groups.some((g) => !!g && typeof g === 'object' && LEGACY_TITLES.has((g as { title?: unknown }).title as string));
  const rawHidden = new Set(Array.isArray(r.hidden) ? r.hidden.filter((h): h is string => typeof h === 'string') : []);
  // Eski tartibda ko'rinib turgan sahifa endi boshqa havola ichida — o'sha havola yashirilib qolmasin
  const keepVisible = new Set<string>();

  const seenTitles = new Set<string>();
  const seenHrefs = new Set<string>();
  const groups: NavLayout['groups'] = [];
  for (const g of r.groups.slice(0, 20)) {
    if (!g || typeof g !== 'object') continue;
    const { title, hrefs } = g as { title?: unknown; hrefs?: unknown };
    if (typeof title !== 'string' || !KNOWN_TITLES.has(title) || seenTitles.has(title)) continue;
    seenTitles.add(title);
    const list: string[] = [];
    if (Array.isArray(hrefs)) {
      for (const raw of hrefs.slice(0, 50)) {
        if (typeof raw !== 'string') continue;
        const h = MERGED_HREFS[raw] ?? raw;
        if (h !== raw && !rawHidden.has(raw)) keepVisible.add(h);
        if (!KNOWN_HREFS.has(h) || seenHrefs.has(h)) continue;
        seenHrefs.add(h);
        list.push(h);
      }
    }
    groups.push({ title, hrefs: list });
  }

  const hidden = [...rawHidden].filter((h) => KNOWN_HREFS.has(h) && !NAV_PROTECTED.has(h) && !keepVisible.has(h));

  // Eski tuzilmadagi tartib yangi bo'limlarga mos kelmaydi — standart tartib + yashirilganlar
  return { groups: legacy ? [] : groups, hidden };
}

/**
 * Standart guruhlarga foydalanuvchi tartibini qo'llaydi.
 * Saqlangan tartibda yo'q (yangi qo'shilgan) havolalar o'zining standart guruhi oxiriga tushadi.
 */
export function applyNavLayout(defaults: NavGroup[], layout: NavLayout | null | undefined): NavGroup[] {
  if (!layout) return defaults;
  const linkByHref = new Map<string, NavLink>();
  const defaultTitleOf = new Map<string, string>();
  for (const g of defaults) {
    for (const l of g.links) {
      linkByHref.set(l.href, l);
      defaultTitleOf.set(l.href, g.title);
    }
  }

  const used = new Set<string>();
  const result: NavGroup[] = [];
  const defaultTitles = new Set(defaults.map((g) => g.title));
  for (const g of layout.groups) {
    if (!defaultTitles.has(g.title) || result.some((x) => x.title === g.title)) continue;
    const links: NavLink[] = [];
    for (const h of g.hrefs) {
      const link = linkByHref.get(h);
      if (!link || used.has(h)) continue;
      used.add(h);
      links.push(link);
    }
    result.push({ title: g.title, links });
  }
  for (const g of defaults) {
    if (!result.some((x) => x.title === g.title)) result.push({ title: g.title, links: [] });
  }
  for (const [href, link] of linkByHref) {
    if (used.has(href)) continue;
    result.find((x) => x.title === defaultTitleOf.get(href))?.links.push(link);
  }
  return result;
}
