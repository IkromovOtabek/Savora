'use client';

import { useActionState, useMemo, useState, useTransition, type CSSProperties } from 'react';
import { saveReceiptSettingsAction, saveShopLogoAction, saveCurrencySettingsAction, refreshCbuRateAction, saveNotifySettingsAction, saveMarkingSettingsAction, saveSaleRulesAction } from '@/app/actions/shopSettings';
import type { MarkingMode } from '@/lib/marking';
import { ROUNDING_STEPS, type SaleRules } from '@/lib/sales/saleRules';
import Link from 'next/link';
import PriceInput from '@/components/ui/PriceInput';
import { toast } from '@/lib/toast';
import { tr } from '@/lib/i18n/fmt';
import type { ShopSettings } from '@/lib/shopSettings';
import { useToastOnState } from '@/lib/useToastOnState';
import { fmtMoney } from '@/lib/format';
import { useDict } from '@/lib/i18n/client';
import { RECEIPT_CODE_TYPES, RECEIPT_FONT_SIZES, buildReceiptView, receiptTemplate, type ReceiptSale } from '@/lib/receipt/view';
import { blocksToText, receiptBlocks } from '@/lib/escpos/receipt';
import { resolvePublicFileUrl } from '@/lib/fileUrl';
import ReceiptPaper from '@/components/tenant/ReceiptPaper';
import BrandImageField from '@/components/restaurant/settings/BrandImageField';

/** Namuna chek (jonli ko'rinish): ikki mahsulot, chegirma, naqd + karta, mijoz */
function sampleSales(d: ReturnType<typeof useDict>): ReceiptSale[] {
  // Qat'iy sana (mahalliy vaqt qismlaridan) — server va brauzer bir xil chizadi (hydration)
  const at = new Date(2026, 11, 1, 12, 0);
  const base = { paymentType: 'cash', remainingAmount: 0, soldBy: 'demo', createdAt: at } as const;
  return [
    {
      ...base, saleNo: 'S-0001', productSnapshot: { name: d.shell.shopSettings.sampleItem, imei: '', purchasePrice: 0, saleQuantity: 2 },
      totalAmount: 140000, paidAmount: 140000, discount: 10000, customerSnapshot: { fullName: 'Aziz', phone: '+998 90 000 00 00' },
      payments: [{ amount: 100000, method: 'cash', paidAt: at }, { amount: 40000, method: 'uzcard', paidAt: at }],
    },
    {
      ...base, saleNo: 'S-0002', productSnapshot: { name: "Oʻzbekiston choyi 100 g", imei: '', purchasePrice: 0, saleQuantity: 1 },
      totalAmount: 25000, paidAmount: 25000, payments: [{ amount: 25000, method: 'cash', paidAt: at }],
    },
  ] as unknown as ReceiptSale[];
}

/** Do'kon profili: logo yuklash / olib tashlash — darhol saqlanadi (kabinet va chek shu rasmdan oladi) */
export function ShopProfileForm({ initialLogo }: { initialLogo: string }) {
  const d = useDict();
  const k = d.shell.shopSettings;
  const [logo, setLogo] = useState(initialLogo);
  const [pending, start] = useTransition();

  function change(url: string) {
    const prev = logo;
    setLogo(url ? resolvePublicFileUrl(url) ?? url : '');
    start(async () => {
      const res = await saveShopLogoAction(url);
      if (res?.error) {
        setLogo(prev);
        toast(res.error, 'error');
      } else if (res?.success) {
        toast(res.success, 'success');
      }
    });
  }

  return (
    <div className="ss-card ss-form ss-profile">
      <div>
        <h2 className="ss-h">{k.profileTitle}</h2>
        <p className="ss-hint">{k.profileHint}</p>
      </div>
      <BrandImageField label={k.shopLogo} hint={k.shopLogoHint} value={logo} onChange={change} shape="square" disabled={pending} purpose="logo" />
    </div>
  );
}

type LogoSource = 'shop' | 'custom' | 'none';

/** Chek sozlamalari va shablon (BILLZ: «Chek shablonlari») + jonli ko'rinish: brauzer cheki va termal printer matni */
export function ReceiptSettingsForm({ initial, shop, branch, shopLogo, fallbackLogo }: {
  initial: ShopSettings['receipt'];
  shop: { name: string; phone?: string };
  /** Namuna uchun asosiy filial manzili */
  branch?: { address?: string; phone?: string } | null;
  /** Do'kon logosi (Sozlamalar → Profil) */
  shopLogo?: string | null;
  /** Do'kon logosi ham bo'lmasa — restoran logosi */
  fallbackLogo?: string | null;
}) {
  const d = useDict();
  const k = d.shell.shopSettings;
  const [state, action, pending] = useActionState(saveReceiptSettingsAction, null);
  useToastOnState(state);
  const [v, setV] = useState(initial);
  const set = <K extends keyof typeof v>(key: K, val: (typeof v)[K]) => setV((p) => ({ ...p, [key]: val }));
  const tpl = receiptTemplate(v);
  const [previewMode, setPreviewMode] = useState<'paper' | 'printer'>('paper');

  // Chekdagi rasm: rasmsiz / do'kon logosi / alohida rasm (alohida rasm bo'lsa — u ustun)
  const [source, setSource] = useState<LogoSource>(!tpl.showLogo ? 'none' : v.logoUrl ? 'custom' : 'shop');
  const pickSource = (s: LogoSource) => {
    setSource(s);
    setV((p) => ({ ...p, showLogo: s !== 'none', logoUrl: s === 'custom' ? p.logoUrl : undefined }));
  };
  const logo = v.logoUrl ? resolvePublicFileUrl(v.logoUrl) : shopLogo ?? fallbackLogo ?? null;
  const view = useMemo(
    () => buildReceiptView({ sales: sampleSales(d), org: shop, branch, receipt: v, d, logoUrl: logo }),
    [d, shop, branch, v, logo],
  );
  const mono = useMemo(() => blocksToText(receiptBlocks(view, { width: v.paperWidth }), v.paperWidth), [view, v.paperWidth]);

  return (
    <div className="ss-split">
      <form action={action} className="ss-card ss-form">
        <div>
          <h2 className="ss-h">{k.receiptTitle}</h2>
          <p className="ss-hint">{k.receiptHint}</p>
        </div>
        <div className="auth-field">
          <label htmlFor="ss-header">{k.headerNote}</label>
          <input id="ss-header" name="headerNote" maxLength={120} value={v.headerNote ?? ''} onChange={(e) => set('headerNote', e.target.value)} placeholder={k.headerNotePh} autoComplete="off" />
        </div>
        <div className="auth-field">
          <label htmlFor="ss-phone">{k.receiptPhone}</label>
          <input id="ss-phone" name="receiptPhone" type="tel" inputMode="tel" data-no-prefix maxLength={60} value={v.phone ?? ''} onChange={(e) => set('phone', e.target.value)} placeholder={shop.phone || '+998 99 000 00 00'} autoComplete="off" />
          <small className="field-hint">{k.receiptPhoneHint}</small>
        </div>
        <div className="auth-field">
          <label htmlFor="ss-hours">{k.workHours}</label>
          <input id="ss-hours" name="workHours" maxLength={40} value={v.workHours ?? ''} onChange={(e) => set('workHours', e.target.value)} placeholder={k.workHoursPh} autoComplete="off" />
        </div>
        <div className="auth-field">
          <label htmlFor="ss-footer">{k.footer}</label>
          <input id="ss-footer" name="footer" maxLength={160} value={v.footer ?? ''} onChange={(e) => set('footer', e.target.value)} placeholder={k.footerPh} autoComplete="off" />
        </div>
        <fieldset className="ss-field">
          <legend>{k.paperWidth}</legend>
          <div className="ss-seg">
            {([58, 80] as const).map((w) => (
              <label key={w} className={v.paperWidth === w ? 'is-on' : ''}>
                <input type="radio" name="paperWidth" value={w} checked={v.paperWidth === w} onChange={() => set('paperWidth', w)} />
                {w === 58 ? k.paper58 : k.paper80}
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <h2 className="ss-h">{k.tplTitle}</h2>
          <p className="ss-hint">{k.tplHint}</p>
        </div>
        <fieldset className="ss-field">
          <legend>{k.logoSourceLegend}</legend>
          <div className="ss-seg">
            {(['shop', 'custom', 'none'] as const).map((s) => (
              <label key={s} className={source === s ? 'is-on' : ''}>
                <input type="radio" name="logoSource" value={s} checked={source === s} onChange={() => pickSource(s)} />
                {s === 'shop' ? k.logoSourceShop : s === 'custom' ? k.logoSourceCustom : k.logoSourceNone}
              </label>
            ))}
          </div>
          {source === 'shop' && !shopLogo && (
            <small className="field-hint">
              {k.logoShopMissing} <Link href="/app/settings?tab=profile">{k.logoShopMissingLink}</Link>
            </small>
          )}
        </fieldset>
        {source === 'custom' && (
          <BrandImageField label={k.logo} hint={k.logoHint} value={v.logoUrl ? resolvePublicFileUrl(v.logoUrl) ?? '' : ''} onChange={(url) => set('logoUrl', url || undefined)} shape="square" disabled={pending} purpose="logo" />
        )}
        <input type="hidden" name="showLogo" value={source === 'none' ? '' : '1'} />
        <input type="hidden" name="logoUrl" value={source === 'custom' ? v.logoUrl ?? '' : ''} />
        <label className="ss-check">
          <input type="checkbox" name="showAddress" value="1" checked={tpl.showAddress} onChange={(e) => set('showAddress', e.target.checked)} />
          {k.showAddress}
        </label>
        <label className="ss-check">
          <input type="checkbox" name="showPhone" value="1" checked={tpl.showPhone} onChange={(e) => set('showPhone', e.target.checked)} />
          {k.showPhone}
        </label>
        <label className="ss-check">
          <input type="checkbox" name="showSeller" value="1" checked={tpl.showSeller} onChange={(e) => set('showSeller', e.target.checked)} />
          {k.showSeller}
        </label>
        <label className="ss-check">
          <input type="checkbox" name="showCustomer" value="1" checked={tpl.showCustomer} onChange={(e) => set('showCustomer', e.target.checked)} />
          {k.showCustomer}
        </label>
        <fieldset className="ss-field">
          <legend>{k.codeType}</legend>
          <div className="ss-seg">
            {RECEIPT_CODE_TYPES.map((c) => (
              <label key={c} className={tpl.codeType === c ? 'is-on' : ''}>
                <input type="radio" name="codeType" value={c} checked={tpl.codeType === c} onChange={() => set('codeType', c)} />
                {c === 'none' ? k.codeNone : c === 'barcode' ? k.codeBarcode : k.codeQr}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="ss-field">
          <legend>{k.fontSize}</legend>
          <div className="ss-seg">
            {RECEIPT_FONT_SIZES.map((f) => (
              <label key={f} className={tpl.fontSize === f ? 'is-on' : ''}>
                <input type="radio" name="fontSize" value={f} checked={tpl.fontSize === f} onChange={() => set('fontSize', f)} />
                {f === 'large' ? k.fontLarge : k.fontNormal}
              </label>
            ))}
          </div>
        </fieldset>
        <button type="submit" className="btn btn-primary" disabled={pending}>{k.save}</button>
      </form>

      <aside className="ss-preview" aria-label={k.preview}>
        <div className="ss-seg" role="group" aria-label={k.preview}>
          {(['paper', 'printer'] as const).map((m) => (
            <label key={m} className={previewMode === m ? 'is-on' : ''}>
              <input type="radio" name="ss-preview-mode" checked={previewMode === m} onChange={() => setPreviewMode(m)} />
              {m === 'paper' ? k.preview : tr(k.previewPrinter, { cols: v.paperWidth === 58 ? 32 : 48 })}
            </label>
          ))}
        </div>
        {previewMode === 'paper' ? (
          <div className="sl-receipt-wrap" style={{ '--sl-rw': `${v.paperWidth}mm` } as CSSProperties}>
            <ReceiptPaper view={view} />
          </div>
        ) : (
          <pre className="pr-mono" aria-label={tr(k.previewPrinter, { cols: v.paperWidth === 58 ? 32 : 48 })}>{mono}</pre>
        )}
      </aside>
    </div>
  );
}

/** Dollar kursi: Markaziy bank yoki qo'lda */
export function CurrencySettingsForm({ initial, cbu, active }: {
  initial: { rateMode: 'cbu' | 'manual'; manualRate?: number };
  cbu: { rate?: number; date?: string };
  active: number | null;
}) {
  const d = useDict();
  const k = d.shell.shopSettings;
  const [state, action, pending] = useActionState(saveCurrencySettingsAction, null);
  useToastOnState(state);
  const [mode, setMode] = useState(initial.rateMode);
  const [manual, setManual] = useState(initial.manualRate ? String(Math.round(initial.manualRate)) : '');
  const [refreshing, startRefresh] = useTransition();

  function refresh() {
    startRefresh(async () => {
      const res = await refreshCbuRateAction();
      if (res?.success) toast(res.success, 'success');
      else if (res?.error) toast(res.error, 'error');
    });
  }

  return (
    <div className="ss-split">
      <form action={action} className="ss-card ss-form">
        <div>
          <h2 className="ss-h">{k.currencyTitle}</h2>
          <p className="ss-hint">{k.currencyHint}</p>
        </div>
        <div className="ss-seg">
          {(['cbu', 'manual'] as const).map((m) => (
            <label key={m} className={mode === m ? 'is-on' : ''}>
              <input type="radio" name="rateMode" value={m} checked={mode === m} onChange={() => setMode(m)} />
              {m === 'cbu' ? k.modeCbu : k.modeManual}
            </label>
          ))}
        </div>
        <div className="ss-rate">
          <span>{k.cbuNow}</span>
          {cbu.rate ? (
            <b>1 $ = {fmtMoney(Math.round(cbu.rate))} {d.common.sum} <small>{cbu.date ? tr(k.cbuOf, { date: cbu.date.split('-').reverse().join('.') }) : ''}</small></b>
          ) : <b className="ss-muted">{k.cbuNone}</b>}
          <button type="button" className="btn btn-sm btn-ghost" onClick={refresh} disabled={refreshing}>{k.refresh}</button>
        </div>
        {mode === 'manual' && (
          <div className="auth-field">
            <label htmlFor="ss-rate">{k.manualRate}</label>
            <PriceInput id="ss-rate" name="manualRate" value={manual} onValueChange={setManual} placeholder={k.manualRatePh} required />
          </div>
        )}
        {mode === 'cbu' && manual && <input type="hidden" name="manualRate" value={manual} />}
        <button type="submit" className="btn btn-primary" disabled={pending}>{k.save}</button>
      </form>

      <aside className="ss-card ss-active">
        <span className="ss-preview-l">{k.activeRate}</span>
        <b>{active ? <>1 $ = {fmtMoney(Math.round(active))} <small>{d.common.sum}</small></> : '—'}</b>
        <small>{mode === 'manual' ? k.modeManual : k.modeCbu}</small>
      </aside>
    </div>
  );
}

/** Bildirishnomalar: Telegram va mobil ilova (push) */
export function NotifySettingsForm({ initial, telegram, restaurant }: { initial: ShopSettings['notify']; telegram: boolean; restaurant: boolean }) {
  const k = useDict().shell.shopSettings;
  const [state, action, pending] = useActionState(saveNotifySettingsAction, null);
  useToastOnState(state);
  const items: { key: keyof ShopSettings['notify']; title: string; sub: string }[] = [
    { key: 'shiftDiff', title: k.shiftDiff, sub: k.shiftDiffSub },
    { key: 'dailySummary', title: k.dailySummary, sub: k.dailySummarySub },
    { key: 'newSale', title: k.newSale, sub: k.newSaleSub },
    // Restoran xabarlari — faqat `tables` moduli yoqiq do'konda
    ...(restaurant ? [
      { key: 'restaurantDigest' as const, title: k.restaurantDigest, sub: k.restaurantDigestSub },
      { key: 'restaurantAlerts' as const, title: k.restaurantAlerts, sub: k.restaurantAlertsSub },
    ] : []),
  ];
  return (
    <form action={action} className="ss-card ss-form ss-notify">
      <div>
        <h2 className="ss-h">{k.notifyTitle}</h2>
        <p className="ss-hint">{k.notifyHint}</p>
      </div>
      <div className={`ss-tg${telegram ? ' is-on' : ''}`}>
        <span>{telegram ? k.tgOn : k.tgOff}</span>
        {!telegram && <Link href="/app/profile#telegram">{k.tgConnect}</Link>}
      </div>
      {items.map((it) => (
        <label key={it.key} className="ss-toggle">
          <span><b>{it.title}</b><small>{it.sub}</small></span>
          <input type="checkbox" name={it.key} value="1" defaultChecked={initial[it.key]} />
        </label>
      ))}
      <button type="submit" className="btn btn-primary" disabled={pending}>{k.save}</button>
    </form>
  );
}

/** Markirovka (DataMatrix): kassada kod skanerlash rejimi — ogohlantirish yoki majburiy. Fiskal chek emas */
export function MarkingSettingsForm({ initial }: { initial: MarkingMode }) {
  const t = useDict().sales.marking;
  const [state, action, pending] = useActionState(saveMarkingSettingsAction, null);
  useToastOnState(state);
  const modes = [
    { key: 'warn' as const, title: t.modeWarn, sub: t.modeWarnSub },
    { key: 'require' as const, title: t.modeRequire, sub: t.modeRequireSub },
  ];
  return (
    <form action={action} className="ss-card ss-form ss-notify">
      <div>
        <h2 className="ss-h">{t.title}</h2>
        <p className="ss-hint">{t.hint}</p>
        <p className="ss-hint">{t.law}</p>
      </div>
      {modes.map((m) => (
        <label key={m.key} className="ss-toggle">
          <span><b>{m.title}</b><small>{m.sub}</small></span>
          <input type="radio" name="markingMode" value={m.key} defaultChecked={initial === m.key} />
        </label>
      ))}
      <p className="ss-hint">{t.notFiscal}</p>
      <button type="submit" className="btn btn-primary" disabled={pending}>{t.save}</button>
    </form>
  );
}

/** Sotuv qoidalari: chek jamini yaxlitlash, narxni o'zgartirish, tannarxdan arzon sotish, minus qoldiq */
export function SaleRulesForm({ initial }: { initial: SaleRules }) {
  const t = useDict().sales.rules;
  const save = useDict().shell.shopSettings.save;
  const [state, action, pending] = useActionState(saveSaleRulesAction, null);
  useToastOnState(state);
  const [step, setStep] = useState<number>(initial.roundingStep);
  const toggles: { key: 'allowPriceChange' | 'forbidBelowCost' | 'allowNegativeStock'; title: string; sub: string }[] = [
    { key: 'allowPriceChange', title: t.allowPriceChange, sub: t.allowPriceChangeHint },
    { key: 'forbidBelowCost', title: t.forbidBelowCost, sub: t.forbidBelowCostHint },
    { key: 'allowNegativeStock', title: t.allowNegativeStock, sub: t.allowNegativeStockHint },
  ];
  return (
    <form action={action} className="ss-card ss-form ss-notify">
      <div>
        <h2 className="ss-h">{t.title}</h2>
        <p className="ss-hint">{t.sub}</p>
      </div>
      <fieldset className="ss-fieldset">
        <legend className="ss-h">{t.roundingLabel}</legend>
        {ROUNDING_STEPS.map((n) => (
          <label key={n} className="ss-toggle">
            <span><b>{n ? tr(t.roundingStep, { n: fmtMoney(n) }) : t.roundingNone}</b></span>
            <input type="radio" name="roundingStep" value={n} checked={step === n} onChange={() => setStep(n)} />
          </label>
        ))}
      </fieldset>
      {step > 0 && (
        <fieldset className="ss-fieldset">
          <legend className="ss-h">{t.roundingMode}</legend>
          {(['down', 'nearest'] as const).map((m) => (
            <label key={m} className="ss-toggle">
              <span><b>{m === 'down' ? t.modeDown : t.modeNearest}</b></span>
              <input type="radio" name="roundingMode" value={m} defaultChecked={initial.roundingMode === m} />
            </label>
          ))}
        </fieldset>
      )}
      <p className="ss-hint">{t.roundingHint}</p>
      {toggles.map((it) => (
        <label key={it.key} className="ss-toggle">
          <span><b>{it.title}</b><small>{it.sub}</small></span>
          <input type="checkbox" name={it.key} value="1" defaultChecked={initial[it.key]} />
        </label>
      ))}
      <button type="submit" className="btn btn-primary" disabled={pending}>{save}</button>
    </form>
  );
}
