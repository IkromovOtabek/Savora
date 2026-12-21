import Link from 'next/link';
import { getTenantPermSession } from '@/lib/tenantSession';
import { getShopSettings } from '@/lib/shopSettings';
import { ReceiptSettingsForm, ShopProfileForm, CurrencySettingsForm, NotifySettingsForm, MarkingSettingsForm, SaleRulesForm } from '@/components/tenant/ShopSettingsForms';
import { saleRulesOf } from '@/lib/sales/saleRules';
import { markingModeOf } from '@/lib/marking';
import { getUsdRate } from '@/lib/currency';
import { getDict } from '@/lib/i18n/server';
import EcomSettingsForm from '@/components/tenant/ecom/EcomSettingsForm';
import LabelSettingsForm from '@/components/tenant/labels/LabelSettingsForm';
import { resolveLabelSettings } from '@/lib/labels/settings';
import { isPhoneShop } from '@/lib/businessTypes';
import '@/components/tenant/styles/shopSettings.css';
import '@/components/tenant/styles/ecom.css';
import '@/components/tenant/styles/developers.css';
import '@/components/tenant/styles/sales.css';
import '@/components/tenant/styles/printer.css';
import '@/components/restaurant/settings/settings.css';
import BranchPrinterForm from '@/components/tenant/printer/BranchPrinterForm';
import PrinterSetup from '@/components/tenant/printer/PrinterSetup';
import { cleanBranchDefaults } from '@/lib/escpos/config';
import { resolvePublicFileUrl } from '@/lib/fileUrl';
import ApiSettings from '@/components/tenant/developers/ApiSettings';
import { listApiKeys } from '@/lib/api/keys';
import { listWebhooks } from '@/lib/webhooks/manage';
import LoyaltySettingsForm from '@/components/tenant/LoyaltySettingsForm';
import { userCan } from '@/lib/permissionGuard';
import { loyaltySettingsOf } from '@/lib/loyalty/calc';
import { loyaltyBotLink } from '@/lib/loyaltyCard';

export async function generateMetadata() {
  return { title: (await getDict()).shell.shopSettings.metaTitle };
}

const TABS = ['receipt', 'profile', 'printer', 'sale', 'label', 'currency', 'notify', 'marking', 'loyalty', 'ecom', 'api'] as const;
type Tab = (typeof TABS)[number];

/** Do'kon sozlamalari (BILLZ: Sozlamalar) — chek, valyuta, bildirishnomalar */
export default async function ShopSettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
  const { user, org, ShopSettings, Branch, features } = await getTenantPermSession('settings.manage');
  // «Sodiqlik» — faqat loyalty.manage huquqi bilan (huquq yo'q — tab ko'rinmaydi)
  const tabs = (await userCan(user, 'loyalty.manage')) ? TABS : TABS.filter((t) => t !== 'loyalty');
  const tab: Tab = (tabs as readonly string[]).includes(sp.tab ?? '') ? (sp.tab as Tab) : 'receipt';
  const dict = await getDict();
  const k = dict.shell.shopSettings;
  const settings = await getShopSettings(ShopSettings);
  const label: Record<Tab, string> = { receipt: k.tabReceipt, profile: k.tabProfile, printer: k.tabPrinter, sale: dict.sales.rules.title, label: dict.labels.settings.tab, currency: k.tabCurrency, notify: k.tabNotify, marking: dict.sales.marking.tab, loyalty: dict.loyalty.settings.tab, ecom: dict.ecom.settings.tab, api: dict.developers.tab };
  // Valyuta tabida CBU kursi eskirgan bo'lsa yangilanadi
  const usd = tab === 'currency' ? await getUsdRate(ShopSettings) : null;
  // Chek va printer tablari: filiallar (manzil — namuna chekda, printer sukuti)
  const branches = tab === 'receipt' || tab === 'printer'
    ? await Branch.find({ active: true }).sort({ isMain: -1, createdAt: 1 }).select('name address phone printer isMain').lean()
    : [];
  const sampleBranch = branches.find((b) => b.address) ?? null;

  return (
    <>
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{k.title}</h1>
          <p className="t-page-sub">{k.sub}</p>
        </div>
      </div>

      <nav className="ss-tabs" aria-label={k.title}>
        {tabs.map((t) => (
          <Link key={t} href={t === 'receipt' ? '/app/settings' : `/app/settings?tab=${t}`} aria-current={tab === t ? 'page' : undefined}>
            {label[t]}
          </Link>
        ))}
      </nav>

      {tab === 'receipt' && (
        <ReceiptSettingsForm
          initial={settings.receipt}
          shop={{ name: org.name, phone: org.phone }}
          branch={sampleBranch ? { address: sampleBranch.address, phone: sampleBranch.phone } : null}
          shopLogo={settings.profile?.logoUrl ? resolvePublicFileUrl(settings.profile.logoUrl) : null}
          fallbackLogo={settings.restaurant.brand.logoUrl ? resolvePublicFileUrl(settings.restaurant.brand.logoUrl) : null}
        />
      )}
      {tab === 'profile' && (
        <ShopProfileForm initialLogo={settings.profile?.logoUrl ? resolvePublicFileUrl(settings.profile.logoUrl) ?? '' : ''} />
      )}
      {tab === 'printer' && (
        <div className="pr-page">
          <div>
            <h2 className="ss-h">{dict.sales.printer.title}</h2>
            <p className="ss-hint">{dict.sales.printer.hint}</p>
          </div>
          <BranchPrinterForm branches={branches.map((b) => ({ id: String(b._id), name: b.name, printer: cleanBranchDefaults(b.printer) }))} />
          <PrinterSetup branch={{}} shopWidth={settings.receipt.paperWidth} />
        </div>
      )}
      {tab === 'sale' && <SaleRulesForm initial={saleRulesOf(settings.sale)} />}
      {tab === 'label' && (
        <LabelSettingsForm initial={resolveLabelSettings(settings.label, isPhoneShop(org))} shopName={org.name} phoneShop={isPhoneShop(org)} />
      )}
      {tab === 'currency' && usd && (
        <CurrencySettingsForm
          initial={{ rateMode: settings.currency.rateMode, manualRate: settings.currency.manualRate }}
          cbu={{ rate: usd.cbuRate, date: usd.cbuDate }}
          active={usd.rate}
        />
      )}
      {tab === 'notify' && <NotifySettingsForm initial={settings.notify} telegram={!!org.telegramChatId} restaurant={features.tables} />}
      {tab === 'marking' && <MarkingSettingsForm initial={markingModeOf(settings.stock?.markingMode)} />}
      {tab === 'loyalty' && <LoyaltySettingsForm initial={loyaltySettingsOf(settings.loyalty)} cardLink={loyaltyBotLink(String(org._id))} />}
      {tab === 'api' && <ApiSettings keys={await listApiKeys(String(org._id))} hooks={await listWebhooks(String(org._id))} />}
      {tab === 'ecom' && (
        <EcomSettingsForm initial={{ autoPublish: settings.ecom?.autoPublish !== false, note: settings.ecom?.note }} slug={org.slug} />
      )}
    </>
  );
}
