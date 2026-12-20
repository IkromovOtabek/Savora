'use client';

import Link from 'next/link';
import { useActionState, useEffect, useRef, useState, type ReactNode } from 'react';
import { useToastOnState } from '@/lib/useToastOnState';
import { createBrandAction, createCategoryAction, createProductAction, lookupBarcodeAction, updateProductAction } from '@/app/actions/products';
import { createSupplierQuickAction } from '@/app/actions/suppliers';
import type { BarcodeLookupResult } from '@/lib/barcodeLookup';
import type { Gs1Code } from '@/lib/gs1';
import { ProductStatus, SoldPaymentType, type ItemType, type ProductKind } from '@/lib/models/tenant/Product';
import BackLink from '@/components/ui/BackLink';
import BarcodeInputField from '@/components/ui/BarcodeInputField';
import BundleComposer, { type BundleCandidate } from '@/components/tenant/BundleComposer';
import Icon from '@/components/icons/Icon';
import ImageUploadField from '@/components/ui/ImageUploadField';
import PriceInput from '@/components/ui/PriceInput';
import SelectAdd from '@/components/ui/SelectAdd';
import UsdPricePanel from '@/components/tenant/UsdPricePanel';
import { fmtMoney } from '@/lib/format';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';
import { fmtQty, isFractionalUnit, parseQty, priceTimesQty } from '@/lib/qty';
import { PRODUCT_UNITS, type ProductFieldKey, type ProductFieldSpec, type ProductUnit } from '@/lib/businessTypes';
import { flattenCategories, LEGACY_CATEGORY_VALUE, type CategoryItem } from '@/lib/productCatalog';
import ExtraFieldsEditor from '@/components/tenant/ExtraFieldsEditor';
import MxikField from '@/components/tenant/MxikField';
import StockSettingsFields, { type StockSettingsHandle, type StockSettingsInitial } from '@/components/production/purchase/StockSettingsFields';

interface BranchOption { id: string; name: string }

export type LocationStatus = 'warehouse' | 'sold';

type ProductFormState = Awaited<ReturnType<typeof updateProductAction>>;

/** Forma bo'limlari — yuqoridagi "qadam" navigatsiyasi uchun (nomlar — d.stock.form.sections) */
const FORM_SECTIONS = [
  { id: 'st-sec-main', key: 'main' },
  { id: 'st-sec-price', key: 'price' },
  { id: 'st-sec-stock', key: 'stock' },
  { id: 'st-sec-extra', key: 'extra' },
] as const;

interface Props {
  mode: 'create' | 'edit';
  branches: BranchOption[];
  /** Admin barcha filialni tanlaydi; filial-login uchun avtomatik o'z filiali */
  isAdmin: boolean;
  currentBranchId?: string;
  showImei: boolean;
  /** Telefon do'koni, yangi mahsulot: boshlang'ich tur (?type=accessory) */
  defaultItemType?: ItemType;
  /** Yangi mahsulot sarlavhasi yo'nalish atamasi bilan («Mebel qo'shish») — bo'lmasa umumiy matn */
  createTitle?: string;
  mediaEnabled?: boolean;
  creditKassaEnabled?: boolean;
  creditBanks?: { id: string; name: string }[];
  /** "product.viewCost" huquqi — yo'q bo'lsa tahrirda kelish narxi ko'rsatilmaydi (server mavjudini saqlaydi) */
  canViewCost?: boolean;
  /** Yetkazib beruvchilar ("suppliers.manage" huquqi bo'lsa) — bo'lmasa maydon ko'rsatilmaydi */
  suppliers?: { id: string; name: string }[];
  /** Do'kon dollar kursi — bo'lsa narxni dollarda kiritish paneli ko'rinadi */
  usdRate?: number | null;
  /** Yo'nalishga xos maydonlar (lib/businessTypes.ts → PRODUCT_FIELDS) */
  productFields?: ProductFieldSpec[];
  /** Turkumlar (ProductCategory) — tekis ro'yxat, formada daraxt ko'rinishida */
  categories?: CategoryItem[];
  /** Brendlar (Brand) — tanlash uchun ro'yxat; mahsulotda nomi saqlanadi */
  brands?: { id: string; name: string }[];
  /** To'plam tarkibiga qo'shsa bo'ladigan tovarlar (shu omborning sanaladigan tovarlari) */
  bundleCandidates?: BundleCandidate[];
  initial?: {
    id: string;
    kind?: ProductKind;
    /** Telefon do'koni: telefon yoki aksessuar */
    itemType?: ItemType;
    bundleItems?: { productId: string; qty: number }[];
    name: string;
    imei: string;
    /** IMEI hali kiritilmagan (Excel importi) — maydon bo'sh ko'rsatiladi, bo'sh qoldirish mumkin */
    imeiPending?: boolean;
    barcode?: string;
    /** Qo'shimcha shtrix-kodlar (lib/productBarcodes.ts) */
    barcodes?: string[];
    color: string;
    branchId: string;
    notes: string;
    photoUrl?: string;
    status: ProductStatus;
    soldPaymentType?: SoldPaymentType;
    soldBankName?: string;
    purchasePrice: number;
    salePrice: number;
    wholesalePrice?: number;
    oldPrice?: number;
    brand?: string;
    categoryId?: string;
    productId?: string;
    trackQuantity?: boolean;
    quantity?: number;
    soldQuantity?: number;
    supplierId?: string;
    /** Yo'nalish maydonlari: qiymatlar input ko'rinishida (sana — YYYY-MM-DD) */
    extra?: Partial<Record<ProductFieldKey, string>>;
    /** Qo'shimcha ustunlar (Excel importi yoki qo'lda) */
    extraFields?: { name: string; value: string }[];
    /** MXIK (IKPU) — 17 raqam */
    ikpu?: string;
    /** Markirovkali tovar (DataMatrix) */
    marked?: boolean;
  };
  /** Do'kondagi mavjud qo'shimcha ustun nomlari — taklif uchun */
  extraNames?: string[];
  /**
   * «Ombor sozlamalari» (minimal qoldiq, xarid birligi, barqaror kod) — sanaladigan tovar uchun. Tahrirda maydonlar,
   * yaratishda — izoh. `purchasing` — xarid birligi maydoni (production yoki purchasing moduli yoqiq).
   */
  stockSettings?: StockSettingsInitial & { purchasing: boolean };
  /**
   * Yaratishda «Barkod kerak» tanlovi (IMEI'siz do'kon, xizmat emas): belgilansa — zavod barkodi bo'lmasa do'kon ichki
   * barkodi yaratiladi va saqlangach yorliq chop etiladi; belgilanmasa — yorliq taklif qilinmaydi.
   * `defaultOn` — sukut (do'kon sozlamasi «qo'shilgach chop etish»).
   */
  barcodeChoice?: { defaultOn: boolean };
}

export default function ProductForm({
  mode,
  branches,
  isAdmin,
  currentBranchId,
  showImei,
  defaultItemType,
  createTitle,
  mediaEnabled,
  creditKassaEnabled = false,
  creditBanks = [],
  canViewCost = true,
  suppliers,
  usdRate,
  productFields = [],
  categories = [],
  brands = [],
  bundleCandidates = [],
  initial,
  extraNames = [],
  stockSettings,
  barcodeChoice,
}: Props) {
  const d = useDict();
  const t = d.stock.form;
  // Yangi mahsulotda kelish narxi kiritiladi (kirim hujjati), tahrirda esa huquqsiz yashiriladi
  const showCost = canViewCost || mode === 'create';
  // Tahrirda: mahsulot saqlangach «Ombor sozlamalari» (o'zgargan bo'lsa) alohida action bilan saqlanadi
  const stockRef = useRef<StockSettingsHandle>(null);
  const action = mode === 'create'
    ? createProductAction
    : async (prev: ProductFormState, fd: FormData): Promise<ProductFormState> => {
        const r = await updateProductAction(prev, fd);
        if (r?.error || !stockRef.current) return r;
        const st = await stockRef.current.save();
        return st && !st.ok ? { error: st.error } : r;
      };
  const [state, formAction, isPending] = useActionState(action, null);
  useToastOnState(state);

  const [locationStatus, setLocationStatus] = useState<LocationStatus>(
    initial?.status === 'sold' ? 'sold' : 'warehouse'
  );
  const [soldPaymentType, setSoldPaymentType] = useState<SoldPaymentType>(
    initial?.soldPaymentType ?? 'cash'
  );
  // Tur: tovar / xizmat / to'plam — faqat yaratishda tanlanadi (keyin o'zgarmaydi)
  const [kind, setKind] = useState<ProductKind>(initial?.kind ?? 'goods');
  const isGoods = kind === 'goods';
  // Telefon do'koni: telefon (IMEI) yoki aksessuar (shtrix-kod, soni) — yaratishda ham, tahrirda ham o'zgaradi
  const [itemType, setItemType] = useState<ItemType>(initial?.itemType ?? defaultItemType ?? 'phone');
  const phoneItem = showImei && isGoods && itemType === 'phone';
  const [trackQuantity, setTrackQuantity] = useState(initial?.trackQuantity ?? (showImei && defaultItemType === 'accessory'));
  const [qtyRaw, setQtyRaw] = useState(fmtQty(initial?.quantity ?? 1));
  // O'lchov birligi: kg/m… — miqdor kasr (1,5), aks holda butun
  const [unit, setUnit] = useState(initial?.extra?.unit || 'dona');
  const fractional = isFractionalUnit(unit);
  const [supplierId, setSupplierId] = useState(initial?.supplierId ?? '');
  const [marked, setMarked] = useState(!!initial?.marked);
  const [needBarcode, setNeedBarcode] = useState(!!barcodeChoice?.defaultOn);
  // Yangi mahsulot: xarid birligi tanlovi (koeffitsient maydoni shu tanlovga qarab chiqadi)
  const [purchaseUnit, setPurchaseUnit] = useState('');
  const activeCreditBanks = creditBanks.filter(Boolean);

  // Narxlar — faqat jonli foyda ko'rinishi uchun (forma baribir shu inputlardan yuboriladi)
  const [purchaseRaw, setPurchaseRaw] = useState(
    initial?.purchasePrice !== undefined ? String(initial.purchasePrice) : ''
  );
  const [saleRaw, setSaleRaw] = useState(
    initial?.salePrice !== undefined ? String(initial.salePrice) : ''
  );
  const [wholesaleRaw, setWholesaleRaw] = useState(initial?.wholesalePrice ? String(initial.wholesalePrice) : '');
  const [oldPriceOn, setOldPriceOn] = useState(!!initial?.oldPrice);
  const [oldPriceRaw, setOldPriceRaw] = useState(initial?.oldPrice ? String(initial.oldPrice) : '');
  // Foyda ko'rinishi faqat kelish narxini ko'rish huquqi bo'lsa
  const showProfit = showCost && canViewCost;
  const purchaseNum = Number(purchaseRaw) || 0;
  const saleNum = Number(saleRaw) || 0;
  const profit = saleNum - purchaseNum;
  const margin = saleNum > 0 ? (profit / saleNum) * 100 : 0;
  const markup = purchaseNum > 0 ? (profit / purchaseNum) * 100 : 0;
  // Deterministik format — Intl('uz-UZ') server va brauzerda farq qilib, hydration xatosi berardi
  const fmt = fmtMoney;
  const pct = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;

  const isCreate = mode === 'create';

  // Shtrix-kod: omborda bormi va ochiq bazadan nomi (faqat yangi mahsulotda). Nom bo'sh bo'lsa — o'zi yoziladi
  const nameRef = useRef<HTMLInputElement>(null);
  const [bcInfo, setBcInfo] = useState<(BarcodeLookupResult & { filled: boolean }) | null>(null);
  const lookupSeq = useRef(0);
  function onBarcodeChange(raw: string) {
    if (!isCreate) return;
    const code = raw.replace(/\s/g, '');
    const seq = ++lookupSeq.current;
    if (code.length < 8) { setBcInfo(null); return; }
    setTimeout(async () => {
      if (seq !== lookupSeq.current) return;
      const r = await lookupBarcodeAction(code).catch(() => null);
      if (!r || seq !== lookupSeq.current) return;
      const nameEl = nameRef.current;
      const fill = !!r.suggestion && !!nameEl && !nameEl.value.trim();
      if (fill && nameEl && r.suggestion) nameEl.value = r.suggestion.name;
      setBcInfo(r.existing || r.suggestion ? { ...r, filled: fill } : null);
    }, 450);
  }
  // DataMatrix (markirovka) skanerlandi: shtrix-kod maydoniga EAN yozilgan; tovar — markirovkali,
  // yo'nalish maydonlari bo'sh bo'lsa — koddagi yaroqlilik (17) va partiya (10)
  function onGs1Scan(c: Gs1Code) {
    if (kind === 'goods') setMarked(true);
    const fill = (id: string, v: string | undefined) => {
      const el = document.getElementById(id) as HTMLInputElement | null;
      if (el && v && !el.value) el.value = v;
    };
    fill('pf-expiryDate', c.expiry);
    fill('pf-batchNumber', c.batch?.toUpperCase());
  }
  // Rang yo'nalish maydoni bo'lsa (kiyim) — umumiy "Rang / xususiyat" o'rniga o'sha chiziladi
  const colorInFields = productFields.some((f) => f.key === 'color');
  // Kategoriya — matn emas, turkumlar daraxtidan tanlanadi (mobil kabi); qolgan yo'nalish maydonlari odatdagidek
  const categoryInFields = productFields.some((f) => f.key === 'category');
  const extraFields = productFields.filter((f) => f.key !== 'category');

  // Bo'lim navigatsiyasi — uzun formada "qadam" hissi: ko'rinib turgan bo'lim belgilanadi
  const [activeSec, setActiveSec] = useState<string>(FORM_SECTIONS[0].id);
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const els = FORM_SECTIONS.map((s) => document.getElementById(s.id)).filter((el): el is HTMLElement => !!el);
    const io = new IntersectionObserver(
      (entries) => {
        const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (vis[0]) setActiveSec(vis[0].target.id);
      },
      { rootMargin: '-25% 0px -55% 0px' },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <div className={`st-form-page${isCreate ? ' st-form-page--create' : ' st-form-page--edit'}`} id="st-edit">
      {isCreate ? (
        <div className="st-form-head">
          <BackLink href="/app/products" className="btn btn-plain btn-sm st-form-back">{t.back}</BackLink>
          <div>
            <h1>{createTitle || t.newTitle}</h1>
            <p>{isAdmin ? t.newHintAdmin : t.newHintBranch}</p>
          </div>
        </div>
      ) : (
        <div className="st-ghead"><span>{d.common.edit}</span></div>
      )}

      {state?.error && <div className="auth-alert auth-alert--error st-alert" role="alert">{state.error}</div>}
      {state?.success && <div className="auth-alert auth-alert--info st-alert" role="status">{state.success}</div>}

      {branches.length === 0 && !isAdmin ? (
        <div className="st-group st-empty">
          <span className="st-empty-ic"><Icon name="building" size={24} /></span>
          <p>{t.noBranch}</p>
        </div>
      ) : (
        <>
        <nav className="st-fnav ux-scrollx" aria-label={t.navLabel}>
          {FORM_SECTIONS.filter((s) => !(s.key === 'stock' && kind === 'service')).map((s, i) => (
            <a key={s.id} href={`#${s.id}`} aria-current={activeSec === s.id ? 'step' : undefined}>
              <span className="st-fnav-n" aria-hidden="true">{i + 1}</span>{s.key === 'stock' && kind === 'bundle' ? t.kinds.bundleSection : t.sections[s.key]}
            </a>
          ))}
        </nav>
        <form action={formAction} className="st-form">
          {mode === 'edit' && initial && <input type="hidden" name="productId" value={initial.id} />}
          <input type="hidden" name="kind" value={kind} />

          {/* Tur: yaratishda tanlanadi (BILLZ kabi: tovar / xizmat / to'plam) */}
          {isCreate ? (
            <div className="st-kind" role="radiogroup" aria-label={t.kinds.label}>
              {(['goods', 'service', 'bundle'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={kind === k}
                  className="st-kind-opt"
                  onClick={() => setKind(k)}
                  disabled={isPending}
                >
                  <Icon name={k === 'goods' ? 'box' : k === 'service' ? 'wrench' : 'grid'} size={20} />
                  <span><b>{t.kinds[k]}</b><small>{t.kinds[`${k}Hint`]}</small></span>
                </button>
              ))}
            </div>
          ) : !isGoods ? (
            <p className="st-kind-fixed"><Icon name={kind === 'service' ? 'wrench' : 'grid'} size={15} /> {t.kinds[kind]}</p>
          ) : null}

          {showImei && isGoods && (
            <>
              <input type="hidden" name="itemType" value={itemType} />
              <div className="st-kind st-kind--2" role="radiogroup" aria-label={t.itemTypes.label}>
                {(['phone', 'accessory'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={itemType === k}
                    className="st-kind-opt"
                    onClick={() => {
                      setItemType(k);
                      // Aksessuar odatda dona bilan sotiladi — yangi mahsulotda soni yoqiladi
                      if (isCreate && k === 'accessory') setTrackQuantity(true);
                    }}
                    disabled={isPending}
                  >
                    <Icon name={k === 'phone' ? 'phone' : 'barcode'} size={20} />
                    <span><b>{t.itemTypes[k]}</b><small>{t.itemTypes[`${k}Hint`]}</small></span>
                  </button>
                ))}
              </div>
            </>
          )}

          {/* Filial tanlovi YO'Q — mahsulot joriy profilga qo'shiladi (admin → asosiy ombor,
              filial → o'z filiali). Boshqa filialga "Filialga berish" orqali o'tkaziladi. */}

          {/* ---- Asosiy ---- */}
          <section id="st-sec-main" className="st-fsec" aria-labelledby="st-f-main">
            <div className="st-ghead st-ghead--form">
              <span id="st-f-main"><span className="st-fgroup-ic" aria-hidden="true"><Icon name="box" size={13} /></span>{t.sections.main}</span>
            </div>
            <div className="st-group">
              {mode === 'edit' && initial?.productId && (
                <div className="st-idrow">
                  <span>{t.productIdLabel}</span>
                  <code>{initial.productId}</code>
                </div>
              )}
              <div className="st-fgroup-body">
                <div className="auth-field">
                  <label htmlFor="name">{t.nameLabel}</label>
                  <input ref={nameRef} id="name" name="name" type="text" required defaultValue={initial?.name} disabled={isPending} placeholder={t.namePlaceholder} />
                </div>

                {phoneItem ? (
                  <div className="form-row">
                    <div className="auth-field">
                      <label htmlFor="imei">{t.imeiLabel}</label>
                      <input id="imei" name="imei" type="text" required={!initial?.imeiPending} defaultValue={initial?.imeiPending ? '' : initial?.imei} disabled={isPending} className="imei-input" placeholder="353456789012345" inputMode="numeric" autoComplete="off" aria-describedby={initial?.imeiPending ? 'imei-pending-hint' : undefined} />
                      {initial?.imeiPending && <span id="imei-pending-hint" className="field-hint st-imei-hint">{t.imeiPendingHint}</span>}
                    </div>
                    <div className="auth-field">
                      <label htmlFor="color">{t.colorLabel}</label>
                      <input id="color" name="color" type="text" defaultValue={initial?.color} disabled={isPending} />
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="auth-field">
                      <label htmlFor="barcode">{t.barcodeLabel}</label>
                      <BarcodeInputField
                        id="barcode"
                        name="barcode"
                        defaultValue={initial?.barcode}
                        disabled={isPending}
                        onValueChange={onBarcodeChange}
                        onGs1={onGs1Scan}
                      />
                      {bcInfo?.existing ? (
                        <span className="st-bc-hint st-bc-hint--warn" role="status">
                          <Icon name="alert" size={15} />
                          {tr(t.barcodeExists, { name: bcInfo.existing.name })}{' '}
                          <Link href={`/app/products/${bcInfo.existing.id}`}>{t.barcodeOpen}</Link>
                        </span>
                      ) : bcInfo?.suggestion ? (
                        <span className="st-bc-hint" role="status">
                          <Icon name="sparkles" size={15} />
                          {bcInfo.filled
                            ? (bcInfo.suggestion.source === 'savora' ? t.barcodeFilledShared : t.barcodeFilled)
                            : tr(t.barcodeFound, { name: bcInfo.suggestion.name })}
                          {!bcInfo.filled && (
                            <button
                              type="button"
                              className="st-bc-apply"
                              onClick={() => { if (nameRef.current && bcInfo.suggestion) nameRef.current.value = bcInfo.suggestion.name; setBcInfo({ ...bcInfo, filled: true }); }}
                            >
                              {t.barcodeApply}
                            </button>
                          )}
                        </span>
                      ) : (
                        <span className="field-hint">{t.barcodeHint}</span>
                      )}
                    </div>
                    <div className="auth-field">
                      <label htmlFor="barcodes">{t.barcodesLabel}</label>
                      <textarea
                        id="barcodes"
                        name="barcodes"
                        rows={2}
                        defaultValue={(initial?.barcodes ?? []).join('\n')}
                        disabled={isPending}
                        className="text-area st-mono"
                        autoComplete="off"
                        spellCheck={false}
                        aria-describedby="barcodes-hint"
                      />
                      <span id="barcodes-hint" className="field-hint">{t.barcodesHint}</span>
                    </div>
                    {barcodeChoice && isCreate && kind !== 'service' && (
                      <label className="st-switch-row">
                        <input type="hidden" name="barcodeAsked" value="1" />
                        <span className="st-switch-row-t">
                          <b>{d.labels.need.label}</b>
                          <small>{needBarcode ? d.labels.need.hintOn : d.labels.need.hintOff}</small>
                        </span>
                        <input
                          type="checkbox"
                          role="switch"
                          className="st-switch"
                          name="needBarcode"
                          checked={needBarcode}
                          onChange={(e) => setNeedBarcode(e.target.checked)}
                          disabled={isPending}
                        />
                      </label>
                    )}
                    {!colorInFields && (
                      <div className="auth-field">
                        <label htmlFor="color">{t.colorFeatureLabel}</label>
                        <input id="color" name="color" type="text" defaultValue={initial?.color} disabled={isPending} />
                      </div>
                    )}
                  </>
                )}
                <div className="form-row">
                  <BrandField brands={brands} initial={initial?.brand} disabled={isPending} />
                  {categoryInFields && (
                    <CategoryField
                      categories={categories}
                      initialId={initial?.categoryId}
                      initialName={initial?.extra?.category}
                      disabled={isPending}
                    />
                  )}
                </div>
                {extraFields.length > 0 && (
                  <ProductExtraFields
                    fields={extraFields}
                    initial={{ color: initial?.color, ...initial?.extra }}
                    disabled={isPending}
                    onUnitChange={setUnit}
                  />
                )}
                {/* Soliq: MXIK (hamma turga) va markirovka belgisi (faqat tovar) — fiskal chek emas, docs/SOLIQ.md */}
                <MxikField
                  initial={initial?.ikpu}
                  disabled={isPending}
                  queryHint={() => nameRef.current?.value || (document.getElementById('barcode') as HTMLInputElement | null)?.value || ''}
                  onMarkedHint={isGoods ? () => setMarked(true) : undefined}
                />
                {isGoods && (
                  <label className="st-switch-row">
                    <input type="hidden" name="markedField" value="1" />
                    <span className="st-switch-row-t">
                      <b>{d.stock.marking.label}</b>
                      <small>{d.stock.marking.hint}</small>
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      className="st-switch"
                      name="marked"
                      checked={marked}
                      onChange={(e) => setMarked(e.target.checked)}
                      disabled={isPending}
                    />
                  </label>
                )}
              </div>
            </div>
          </section>

          {/* ---- Narx ---- */}
          <section id="st-sec-price" className="st-fsec" aria-labelledby="st-f-price">
            <div className="st-ghead st-ghead--form">
              <span id="st-f-price"><span className="st-fgroup-ic" aria-hidden="true"><Icon name="wallet" size={13} /></span>{t.sections.price}</span>
            </div>
            <div className="st-group">
              <div className="st-fgroup-body">
                <div className="form-row">
                  {showCost && (
                    <div className="auth-field">
                      <label htmlFor="purchasePrice">{isGoods ? t.purchaseLabel : t.purchaseLabel.replace(/\s*\*$/, '')}</label>
                      {/* To'plamda bo'sh qolsa — tarkib tannarxi; xizmatda — ixtiyoriy */}
                      <PriceInput id="purchasePrice" name="purchasePrice" required={isGoods} value={purchaseRaw} onValueChange={setPurchaseRaw} disabled={isPending} placeholder={isGoods ? '0' : d.common.optional} />
                    </div>
                  )}
                  <div className="auth-field">
                    <label htmlFor="salePrice">{t.saleLabel}</label>
                    <PriceInput id="salePrice" name="salePrice" value={saleRaw} onValueChange={setSaleRaw} disabled={isPending} placeholder={d.common.optional} />
                  </div>
                </div>
                {/* Yetkazib beruvchi — kelish narxi yonida (pastdagi «Qo'shimcha»da ko'rinmay qolardi).
                    Ro'yxat bo'sh bo'lsa ham ko'rinadi — yangi yetkazib beruvchini shu yerdan qo'shish mumkin */}
                {suppliers && isGoods && (
                  <div className="auth-field">
                    <SupplierField suppliers={suppliers} value={supplierId} onChange={setSupplierId} disabled={isPending} />
                    {isCreate && supplierId && purchaseNum > 0 && (
                      <label className="st-switch-row">
                        <span className="st-switch-row-t">
                          <b>{tr(d.stock.suppliers.productAsDebt, { sum: fmt(priceTimesQty(purchaseNum, trackQuantity ? parseQty(qtyRaw, unit) ?? 1 : 1)) })}</b>
                          <small>{d.stock.suppliers.productAsDebtHint}</small>
                        </span>
                        <input type="checkbox" role="switch" className="st-switch" name="supplierDebt" disabled={isPending} />
                      </label>
                    )}
                  </div>
                )}
                <div className="auth-field">
                  <label htmlFor="wholesalePrice">{t.wholesaleLabel}</label>
                  <PriceInput id="wholesalePrice" name="wholesalePrice" value={wholesaleRaw} onValueChange={setWholesaleRaw} disabled={isPending} placeholder={d.common.optional} />
                  <span className="field-hint">{t.wholesaleHint}</span>
                </div>
                <label className="st-switch-row">
                  <span className="st-switch-row-t">
                    <b>{t.oldPriceToggle}</b>
                    <small>{t.oldPriceHint}</small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="st-switch"
                    name="oldPriceOn"
                    checked={oldPriceOn}
                    onChange={(e) => setOldPriceOn(e.target.checked)}
                    disabled={isPending}
                  />
                </label>
                {oldPriceOn && (
                  <div className="auth-field">
                    <label htmlFor="oldPrice">{t.oldPriceLabel}</label>
                    <PriceInput id="oldPrice" name="oldPrice" value={oldPriceRaw} onValueChange={setOldPriceRaw} disabled={isPending} placeholder="0" />
                  </div>
                )}

                {usdRate ? (
                  <UsdPricePanel
                    rate={usdRate}
                    disabled={isPending}
                    targets={[
                      ...(showCost ? [{ key: 'purchase' as const, label: t.purchaseLabel.replace(/\s*\*$/, '') }] : []),
                      { key: 'sale' as const, label: t.saleLabel },
                      { key: 'wholesale' as const, label: t.wholesaleLabel },
                    ]}
                    onApply={(key, som) => (key === 'purchase' ? setPurchaseRaw : key === 'sale' ? setSaleRaw : setWholesaleRaw)(som)}
                  />
                ) : null}

                {/* Jonli foyda kartasi — doim joyida (sakramaydi), narxlar kiritilgach to'ladi */}
                {showProfit && (() => {
                  const ready = saleNum > 0 && purchaseNum > 0;
                  const tone = !ready ? 'gray' : profit >= 0 ? 'green' : 'red';
                  return (
                    <div className={`st-profit st-profit--${tone}`} aria-live="polite">
                      <span className={`ux-clay ux-clay--${tone}`} aria-hidden="true">
                        <Icon name={ready && profit < 0 ? 'alert' : 'trendingUp'} size={20} />
                      </span>
                      <div className="st-profit-main">
                        <div className="st-profit-l">{d.stock.detail.profitUnit}</div>
                        <div className={`st-profit-v${ready ? (profit >= 0 ? ' st-profit-v--ok' : ' st-profit-v--bad') : ''}`}>
                          {ready ? <>{profit > 0 ? '+' : ''}{fmt(profit)} <small>{d.common.sum}</small></> : '—'}
                        </div>
                      </div>
                      {ready ? (
                        <dl className="st-profit-side">
                          <div><dt>{t.margin}</dt><dd className={profit < 0 ? 'st-profit-v--bad' : ''}>{pct(margin)}</dd></div>
                          <div><dt>{t.markup}</dt><dd className={profit < 0 ? 'st-profit-v--bad' : ''}>{pct(markup)}</dd></div>
                        </dl>
                      ) : (
                        <p className="st-profit-hint">{t.profitHint}</p>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          </section>

          {/* ---- To'plam tarkibi (o'z qoldig'i yo'q) ---- */}
          {kind === 'bundle' && (
            <section id="st-sec-stock" className="st-fsec" aria-labelledby="st-f-bundle">
              <div className="st-ghead st-ghead--form">
                <span id="st-f-bundle"><span className="st-fgroup-ic" aria-hidden="true"><Icon name="grid" size={13} /></span>{t.kinds.bundleSection}</span>
              </div>
              <div className="st-group">
                <div className="st-fgroup-body">
                  <p className="field-hint">{t.kinds.bundleSectionHint}</p>
                  <BundleComposer candidates={bundleCandidates} initial={initial?.bundleItems} disabled={isPending} showCost={showCost} />
                </div>
              </div>
            </section>
          )}

          {/* ---- Ombor ---- */}
          {isGoods && (
          <section id="st-sec-stock" className="st-fsec" aria-labelledby="st-f-stock">
            <div className="st-ghead st-ghead--form">
              <span id="st-f-stock"><span className="st-fgroup-ic" aria-hidden="true"><Icon name="building" size={13} /></span>{t.sections.stock}</span>
            </div>
            <div className="st-group">
              <div className="st-fgroup-body">
                <label className="st-switch-row">
                  <span className="st-switch-row-t">
                    <b>{t.trackQty}</b>
                    <small>{t.trackQtyHint}</small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="st-switch"
                    name="trackQuantity"
                    checked={trackQuantity}
                    onChange={(e) => setTrackQuantity(e.target.checked)}
                    disabled={isPending}
                  />
                </label>
                {trackQuantity && (
                  <div className="auth-field">
                    <label htmlFor="quantity">
                      {mode === 'create' ? t.qtyCreate : t.qtyEdit}
                      {fractional ? ` (${d.stock.fields.units[unit as ProductUnit]})` : ''}
                    </label>
                    {fractional ? (
                      <input
                        id="quantity"
                        name="quantity"
                        type="text"
                        inputMode="decimal"
                        required
                        value={qtyRaw}
                        onChange={(e) => setQtyRaw(e.target.value.replace(/[^\d.,]/g, ''))}
                        aria-invalid={parseQty(qtyRaw, unit) === null || undefined}
                        disabled={isPending}
                      />
                    ) : (
                      <input
                        id="quantity"
                        name="quantity"
                        type="number"
                        min={1}
                        required
                        value={qtyRaw}
                        onChange={(e) => setQtyRaw(e.target.value)}
                        disabled={isPending}
                      />
                    )}
                    {mode === 'edit' && initial?.trackQuantity && (
                      <span className="field-hint">
                        {tr(t.soldRemaining, { sold: fmtQty(initial.soldQuantity ?? 0), left: fmtQty(Math.max(0, (initial.quantity ?? 0) - (initial.soldQuantity ?? 0))) })}
                      </span>
                    )}
                  </div>
                )}

                {/* Ombor sozlamalari: minimal qoldiq, xarid birligi («1 qop = 50 kg»), barqaror kod */}
                {stockSettings && trackQuantity && (
                  isCreate || !initial ? (
                    <CreateStockSettings
                      baseUnit={unit}
                      purchasing={stockSettings.purchasing}
                      purchaseUnit={purchaseUnit}
                      onPurchaseUnit={setPurchaseUnit}
                      disabled={isPending}
                    />
                  ) : (
                    <StockSettingsFields
                      ref={stockRef}
                      productId={initial.id}
                      baseUnit={unit}
                      initial={stockSettings}
                      purchasing={stockSettings.purchasing}
                      disabled={isPending}
                    />
                  )
                )}

                {mode === 'edit' && (
                  <fieldset className="auth-field" style={{ border: 0, padding: 0, margin: 0 }}>
                    <legend className="st-profit-l" style={{ marginBottom: 6 }}>{d.common.status}</legend>
                    <div className="st-seg">
                      <label>
                        <input
                          type="radio"
                          name="locationStatus"
                          value="warehouse"
                          checked={locationStatus === 'warehouse'}
                          onChange={() => setLocationStatus('warehouse')}
                          disabled={isPending}
                        />
                        <span>{t.inWarehouse}</span>
                      </label>
                      <label>
                        <input
                          type="radio"
                          name="locationStatus"
                          value="sold"
                          checked={locationStatus === 'sold'}
                          onChange={() => setLocationStatus('sold')}
                          disabled={isPending}
                        />
                        <span>{t.soldOpt}</span>
                      </label>
                    </div>
                  </fieldset>
                )}

                {mode === 'edit' && locationStatus === 'sold' && trackQuantity && (
                  <div className="auth-field">
                    <label htmlFor="sellQty">{t.sellQtyLabel}</label>
                    <input
                      id="sellQty"
                      name="sellQty"
                      type="number"
                      min={1}
                      defaultValue={1}
                      required
                      disabled={isPending}
                    />
                  </div>
                )}

                {mode === 'edit' && locationStatus === 'sold' && creditKassaEnabled && (
                  <>
                    <fieldset className="auth-field" style={{ border: 0, padding: 0, margin: 0 }}>
                      <legend className="st-profit-l" style={{ marginBottom: 6 }}>{t.paymentType}</legend>
                      <div className="st-seg">
                        <label>
                          <input
                            type="radio"
                            name="soldPaymentType"
                            value="cash"
                            checked={soldPaymentType === 'cash'}
                            onChange={() => setSoldPaymentType('cash')}
                            disabled={isPending}
                          />
                          <span>{d.common.cash}</span>
                        </label>
                        <label>
                          <input
                            type="radio"
                            name="soldPaymentType"
                            value="credit"
                            checked={soldPaymentType === 'credit'}
                            onChange={() => setSoldPaymentType('credit')}
                            disabled={isPending}
                          />
                          <span>{t.bankCredit}</span>
                        </label>
                      </div>
                    </fieldset>
                    {soldPaymentType === 'credit' && (
                      <div className="auth-field">
                        <label htmlFor="soldBankName">{t.bankLabel}</label>
                        {activeCreditBanks.length === 0 ? (
                          <p className="field-hint">
                            {t.noBankBefore}
                            <Link href="/app/kredit-kassa">{t.noBankLink}</Link>
                            {t.noBankAfter}
                          </p>
                        ) : (
                          <select
                            id="soldBankName"
                            name="soldBankName"
                            required
                            defaultValue={initial?.soldBankName ?? activeCreditBanks[0]?.name}
                            disabled={isPending}
                          >
                            {activeCreditBanks.map((b) => (
                              <option key={b.id} value={b.name}>{b.name}</option>
                            ))}
                          </select>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </section>
          )}

          {/* ---- Qo'shimcha ---- */}
          <section id="st-sec-extra" className="st-fsec" aria-labelledby="st-f-extra">
            <div className="st-ghead st-ghead--form">
              <span id="st-f-extra"><span className="st-fgroup-ic" aria-hidden="true"><Icon name="edit" size={13} /></span>{t.sections.extra}</span>
            </div>
            <div className="st-group">
              <div className="st-fgroup-body">
                {mediaEnabled && (
                  <div className="auth-field">
                    <span className="st-profit-l">{t.photo}</span>
                    <ImageUploadField defaultValue={initial?.photoUrl} disabled={isPending} />
                  </div>
                )}
                <div className="auth-field">
                  <label htmlFor="notes">{d.common.note}</label>
                  <textarea id="notes" name="notes" rows={3} defaultValue={initial?.notes} disabled={isPending} className="text-area" />
                </div>
                <ExtraFieldsEditor initial={initial?.extraFields} suggestions={extraNames} disabled={isPending} />
              </div>
            </div>
          </section>

          <div className="st-form-submit">
            <button type="submit" className="btn btn-primary" disabled={isPending}>
              {isPending ? d.common.saving : isCreate ? t.submitCreate : d.common.save}
            </button>
          </div>
        </form>
        </>
      )}
    </div>
  );
}

/**
 * Yangi mahsulotda «Ombor sozlamalari»: minimal qoldiq va (sex/xarid moduli bilan) xarid birligi + koeffitsient.
 * Forma bilan birga yuboriladi (createProductAction → readCreateStockSettings); tahrirda — StockSettingsFields.
 */
function CreateStockSettings({ baseUnit, purchasing, purchaseUnit, onPurchaseUnit, disabled }: {
  baseUnit: string;
  purchasing: boolean;
  purchaseUnit: string;
  onPurchaseUnit: (u: string) => void;
  disabled: boolean;
}) {
  const d = useDict();
  const t = d.stock.stockSettings;
  const units = d.stock.fields.units;
  const base = (baseUnit || 'dona') as ProductUnit;
  const fractional = isFractionalUnit(base);
  const puName = purchaseUnit ? units[purchaseUnit as ProductUnit] ?? purchaseUnit : '';
  return (
    <div className={purchasing ? 'form-row' : undefined}>
      <div className="auth-field">
        <label htmlFor="minStock">{tr(t.minStockUnit, { unit: units[base] ?? base })}</label>
        <input id="minStock" name="minStock" type="text" inputMode={fractional ? 'decimal' : 'numeric'} autoComplete="off" placeholder={t.minStockPh} disabled={disabled} />
        <span className="field-hint">{purchasing ? t.minStockHintDaily : t.minStockHint} {t.createHint}</span>
      </div>
      {purchasing && (
        <div className="auth-field">
          <label htmlFor="purchaseUnit">{t.purchaseUnit}</label>
          <div className="form-row">
            <select id="purchaseUnit" name="purchaseUnit" value={purchaseUnit} onChange={(e) => onPurchaseUnit(e.target.value)} disabled={disabled}>
              <option value="">{t.purchaseUnitNone}</option>
              {PRODUCT_UNITS.filter((u) => u !== base).map((u) => <option key={u} value={u}>{units[u]}</option>)}
            </select>
            {purchaseUnit && (
              <input
                name="purchaseFactor"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                required
                placeholder={t.factorPh}
                aria-label={tr(t.factorLabel, { unit: puName, base: units[base] ?? base })}
                disabled={disabled}
              />
            )}
          </div>
          <span className="field-hint">{purchaseUnit ? tr(t.factorLabel, { unit: puName, base: units[base] ?? base }) : t.hint}</span>
        </div>
      )}
    </div>
  );
}

/** Yo'nalishga xos maydonlar — konfiguratsiyadan dinamik (ikki ustunli qatorlar) */
function ProductExtraFields({
  fields,
  initial,
  disabled,
  onUnitChange,
}: {
  fields: ProductFieldSpec[];
  initial: Partial<Record<ProductFieldKey, string>>;
  disabled: boolean;
  /** Birlik o'zgarsa — miqdor maydoni kasr/butun rejimiga o'tadi */
  onUnitChange?: (unit: string) => void;
}) {
  const f = useDict().stock.fields;
  const inputs = fields.map(({ key, required }) => {
    const id = `pf-${key}`;
    const label = `${f.labels[key]}${required ? ' *' : ''}`;
    const common = { id, name: key, required, disabled, defaultValue: initial[key] ?? '' };
    let input: ReactNode;
    let hint: string | null = null;
    switch (key) {
      case 'unit':
        input = (
          <select {...common} defaultValue={initial.unit || 'dona'} onChange={(e) => onUnitChange?.(e.target.value)}>
            {PRODUCT_UNITS.map((u) => <option key={u} value={u}>{f.units[u]}</option>)}
          </select>
        );
        hint = f.unitHint;
        break;
      case 'warrantyMonths':
        input = <input {...common} type="number" min={0} max={120} step={1} inputMode="numeric" placeholder={f.placeholders[key]} />;
        break;
      case 'expiryDate':
        input = <input {...common} type="date" />;
        break;
      default:
        input = <input {...common} type="text" maxLength={key === 'size' ? 20 : 40} placeholder={f.placeholders[key]} autoComplete="off" />;
    }
    return (
      <div className="auth-field" key={key}>
        <label htmlFor={id}>{label}</label>
        {input}
        {hint && <span className="field-hint">{hint}</span>}
      </div>
    );
  });

  const rows: ReactNode[] = [];
  for (let i = 0; i < inputs.length; i += 2) {
    rows.push(
      inputs[i + 1]
        ? <div className="form-row" key={i}>{inputs[i]}{inputs[i + 1]}</div>
        : inputs[i],
    );
  }
  return <>{rows}</>;
}

/** Yetkazib beruvchi: ro'yxatdan tanlash (supplierId yuboriladi) yoki maydon ichidagi «+» bilan yangisini qo'shish */
function SupplierField({ suppliers, value, onChange, disabled }: {
  suppliers: { id: string; name: string }[];
  value: string;
  onChange: (id: string) => void;
  disabled: boolean;
}) {
  const t = useDict().stock.suppliers;
  const [list, setList] = useState(suppliers);
  return (
    <>
      <label htmlFor="supplierId">{t.productField}</label>
      <SelectAdd
        id="supplierId"
        name="supplierId"
        value={value}
        onChange={onChange}
        options={list.map((sp) => ({ value: sp.id, label: sp.name }))}
        placeholder={t.productNone}
        disabled={disabled}
        addLabel={t.productNew}
        addPlaceholder={t.productNewPlaceholder}
        maxLength={120}
        onAdd={async (name) => {
          const res = await createSupplierQuickAction(name);
          if (!res.ok) return { error: res.error };
          setList((prev) => prev.some((x) => x.id === res.item.id)
            ? prev
            : [...prev, res.item].sort((a, b) => a.name.localeCompare(b.name)));
          return { value: res.item.id, label: res.item.name };
        }}
      />
    </>
  );
}

/** Brend: ro'yxatdan tanlash (mahsulotda nomi saqlanadi) yoki maydon ichidagi «+» bilan yangisini qo'shish */
function BrandField({ brands, initial, disabled }: { brands: { id: string; name: string }[]; initial?: string; disabled: boolean }) {
  const t = useDict().stock.form;
  const [list, setList] = useState(brands);
  const [value, setValue] = useState(initial ?? '');
  // Ro'yxatda yo'q eski brend nomi (mobil/eski yozuv) — yo'qolmasin, tanlovda ko'rinadi
  const missing = value && !list.some((b) => b.name === value) ? value : null;
  return (
    <div className="auth-field">
      <label htmlFor="brand">{t.brandLabel}</label>
      <SelectAdd
        id="brand"
        name="brand"
        value={value}
        onChange={setValue}
        options={list.map((b) => ({ value: b.name, label: b.name }))}
        extraOptions={missing ? <option value={missing}>{missing}</option> : undefined}
        placeholder={t.notSelected}
        disabled={disabled}
        addLabel={t.newBrand}
        addPlaceholder={t.newBrandPlaceholder}
        onAdd={async (name) => {
          const res = await createBrandAction(name);
          if (!res.ok) return { error: res.error };
          setList((prev) => prev.some((b) => b.id === res.item.id)
            ? prev
            : [...prev, res.item].sort((a, b) => a.name.localeCompare(b.name)));
          return { value: res.item.name, label: res.item.name };
        }}
      />
    </div>
  );
}

/** Turkum: ichma-ich daraxtdan tanlash (categoryId yuboriladi) yoki yangi turkum/subturkum qo'shish */
function CategoryField({
  categories,
  initialId,
  initialName,
  disabled,
}: {
  categories: CategoryItem[];
  initialId?: string;
  /** Mahsulotdagi kategoriya matni */
  initialName?: string;
  disabled: boolean;
}) {
  const d = useDict();
  const t = d.stock.form;
  const [list, setList] = useState(categories);
  // Turkumga bog'lanmagan (eski matn) yoki turkumi o'chirilgan kategoriya — o'zgartirilmaguncha saqlanadi
  const known = !!initialId && categories.some((c) => c.id === initialId);
  const initialLegacy = !known && initialName ? initialName : null;
  const [value, setValue] = useState(known && initialId ? initialId : initialLegacy ? LEGACY_CATEGORY_VALUE : '');
  const [parentId, setParentId] = useState(known && initialId ? initialId : '');
  const options = flattenCategories(list);
  // Daraxt ko'rinishi: native select'da chuqurlik bo'shliq bilan
  const indent = (depth: number) => '\u00A0\u00A0\u00A0'.repeat(depth) + (depth ? '└ ' : '');
  return (
    <div className="auth-field">
      <label htmlFor="categoryId">{d.stock.fields.labels.category}</label>
      <SelectAdd
        id="categoryId"
        name="categoryId"
        value={value}
        onChange={(v) => {
          setValue(v);
          // Yangi turkum odatda tanlangan turkum ichiga (subturkum) qo'shiladi
          setParentId(options.some((o) => o.id === v) ? v : '');
        }}
        options={options.map((o) => ({ value: o.id, label: indent(o.depth) + o.name, title: o.path }))}
        extraOptions={initialLegacy ? <option value={LEGACY_CATEGORY_VALUE}>{tr(t.categoryLegacy, { name: initialLegacy })}</option> : undefined}
        placeholder={t.notSelected}
        disabled={disabled}
        addLabel={t.newCategory}
        addPlaceholder={t.newCategoryPlaceholder}
        addExtra={
          <select value={parentId} onChange={(e) => setParentId(e.target.value)} disabled={disabled} aria-label={t.newCategoryParent}>
            <option value="">{t.newCategoryParent}: {t.newCategoryRoot}</option>
            {options.map((o) => <option key={o.id} value={o.id}>{indent(o.depth)}{o.name}</option>)}
          </select>
        }
        onAdd={async (name) => {
          const res = await createCategoryAction(name, parentId || null);
          if (!res.ok) return { error: res.error };
          setList((prev) => prev.some((c) => c.id === res.item.id)
            ? prev
            : [...prev, res.item].sort((a, b) => a.name.localeCompare(b.name)));
          return { value: res.item.id, label: res.item.name };
        }}
      />
    </div>
  );
}
