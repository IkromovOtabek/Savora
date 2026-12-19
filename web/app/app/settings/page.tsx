import Link from 'next/link';
import { getTenantAdminSession } from '@/lib/tenantSession';
import { getShopSettings } from '@/lib/shopSettings';
import { ReceiptSettingsForm, CurrencySettingsForm, NotifySettingsForm, MarkingSettingsForm, SaleRulesForm } from '@/components/tenant/ShopSettingsForms';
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
import ApiSettings from '@/components/tenant/developers/ApiSettings';
import { listApiKeys } from '@/lib/api/keys';
import { listWebhooks } from '@/lib/webhooks/manage';

export async function generateMetadata() {
  return { title: (await getDict()).shell.shopSettings.metaTitle };
}

const TABS = ['receipt', 'sale', 'label', 'currency', 'notify', 'marking', 'ecom', 'api'] as const;
type Tab = (typeof TABS)[number];

/** Do'kon sozlamalari (BILLZ: Sozlamalar) — chek, valyuta, bildirishnomalar */
export default async function ShopSettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(sp.tab ?? '') ? (sp.tab as Tab) : 'receipt';
  const { org, ShopSettings, features } = await getTenantAdminSession();
  const dict = await getDict();
  const k = dict.shell.shopSettings;
  const settings = await getShopSettings(ShopSettings);
  const label: Record<Tab, string> = { receipt: k.tabReceipt, sale: dict.sales.rules.title, label: dict.labels.settings.tab, currency: k.tabCurrency, notify: k.tabNotify, marking: dict.sales.marking.tab, ecom: dict.ecom.settings.tab, api: dict.developers.tab };
  // Valyuta tabida CBU kursi eskirgan bo'lsa yangilanadi
  const usd = tab === 'currency' ? await getUsdRate(ShopSettings) : null;

  return (
    <>
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{k.title}</h1>
          <p className="t-page-sub">{k.sub}</p>
        </div>
      </div>

      <nav className="ss-tabs" aria-label={k.title}>
        {TABS.map((t) => (
          <Link key={t} href={t === 'receipt' ? '/app/settings' : `/app/settings?tab=${t}`} aria-current={tab === t ? 'page' : undefined}>
            {label[t]}
          </Link>
        ))}
      </nav>

      {tab === 'receipt' && (
        <ReceiptSettingsForm initial={settings.receipt} shop={{ name: org.name, phone: org.phone }} />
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
      {tab === 'api' && <ApiSettings keys={await listApiKeys(String(org._id))} hooks={await listWebhooks(String(org._id))} />}
      {tab === 'ecom' && (
        <EcomSettingsForm initial={{ autoPublish: settings.ecom?.autoPublish !== false, note: settings.ecom?.note }} slug={org.slug} />
      )}
    </>
  );
}
