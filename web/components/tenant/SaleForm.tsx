'use client';

import { matchesWords, searchWords } from '@/lib/textSearch';
import Link from 'next/link';
import { useActionState, useEffect, useMemo, useState, useTransition } from 'react';
import { useToastOnState } from '@/lib/useToastOnState';
import { createSaleAction, lookupProductByImei } from '@/app/actions/sales';
import { PaymentType } from '@/lib/models/tenant/Sale';
import { OrgFeatures } from '@/lib/features';
import { MAX_BANK_DEBT_DAYS, MAX_BANK_PARTS } from '@/lib/bankCredit';
import { POS_HANDOFF_KEY, POS_HANDOFF_TTL_MS, percentOff, priceAfterPercent, type PosHandoff } from '@/lib/posCart';
import { fmtDate, fmtMoney } from '@/lib/format';
import { addMonthsClamped } from '@/lib/dates';
import {
  FIRST_PAY_MAX_MONTHS, INSTALLMENT_MAX, INSTALLMENT_UNITS, addInstallmentUnits, installmentDueDate, installmentMonthsEq, type InstallmentUnit,
} from '@/lib/installment';
import BackLink from '@/components/ui/BackLink';
import ImageUploadField from '@/components/ui/ImageUploadField';
import PriceInput from '@/components/ui/PriceInput';
import SelectAdd from '@/components/ui/SelectAdd';
import CustomerPicker, { EMPTY_CUSTOMER, type PickedCustomer } from '@/components/tenant/CustomerPicker';
import SaleDayField from '@/components/tenant/SaleDayField';
import { SALE_DAY_MIN } from '@/lib/sales/saleDay';
import { quickCreditBankAction } from '@/app/actions/finance';
import Icon from '@/components/icons/Icon';
import { PQ294_MAX_MONTHS } from '@/lib/pq294';
import { useDict } from '@/lib/i18n/client';
import { qtyWithUnit, tr } from '@/lib/i18n/fmt';
import { addQty, fmtQty, isFractionalUnit, parseQty, priceTimesQty, qtyStep } from '@/lib/qty';
import type { ProductUnit } from '@/lib/businessTypes';

interface ProductOption {
  id: string;
  name: string;
  salePrice: number;
  branchName: string;
  imei?: string;
  trackQuantity?: boolean;
  available?: number;
  unit?: ProductUnit | null;
}

/** Savatcha qatori: qty — kiritilayotgan matn ("2", "1,5"); price — shu tovar uchun birlik narx (bo'sh — ro'yxat narxi) */
interface CartItem extends ProductOption { qty: string; price?: string }

/** To'lov turlari tartibi (yorliqlar lug'atdan: d.sales.paymentTypes) */
const PAYMENT_ORDER: PaymentType[] = ['cash', 'debt', 'installment', 'bank_credit'];

/** Ro'yxatda bir vaqtda ko'rsatiladigan mahsulotlar soni (qolgani qidiruv orqali) */
const PICK_LIMIT = 60;

/** Bir xaridda eng ko'p tovar (server SALE_MAX_LINES bilan bir xil) */
const MAX_ITEMS = 20;

/** IMEI takliflari: shuncha raqamdan boshlab (oxirgi 4 raqam) va ro'yxatda eng ko'pi */
const IMEI_MIN_DIGITS = 4;
const IMEI_SUGGEST_LIMIT = 8;

function normImei(v: string): string {
  return v.trim().replace(/\s/g, '').toUpperCase();
}

/** Nasiya tartibi tanlanganda taklif qilinadigan to'lovlar soni */
const INST_UNIT_DEFAULT: Record<InstallmentUnit, string> = { day: '30', week: '12', month: '12' };

/** To'lov muddati uchun tez tanlovlar (yorliqlar: d.sales.duePresets) */
const DUE_PRESETS = [
  { key: 'week1', days: 7 },
  { key: 'week2', days: 14 },
  { key: 'month1', months: 1 },
  { key: 'month3', months: 3 },
] as const;

/** Bank + nasiya / qarz muddati: kun — muddatgacha bir martalik qarz, oy — oylik nasiya jadvali (yorliqlar: d.sales.newSale.termPresets) */
type TermUnit = 'days' | 'months';
const TERM_PRESETS = [
  { key: 'd7', unit: 'days', n: 7 },
  { key: 'd14', unit: 'days', n: 14 },
  { key: 'm1', unit: 'months', n: 1 },
  { key: 'm3', unit: 'months', n: 3 },
  { key: 'm6', unit: 'months', n: 6 },
  { key: 'm12', unit: 'months', n: 12 },
] as const;

function addDays(d: Date, n: number): Date {
  const x = new Date(d.getTime());
  x.setDate(x.getDate() + n);
  return x;
}

/** <input type="date"> qiymati — mahalliy sana, YYYY-MM-DD */
function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** YYYY-MM-DD → mahalliy sana (noto'g'ri — null) */
function parseIsoDay(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getDate() === Number(m[3]) ? d : null;
}

/** Yangi qator: miqdor 1 (kasrli birlikda qoldiq 1 dan kam bo'lsa — boricha) */
function toItem(p: ProductOption, qty?: number): CartItem {
  const max = p.trackQuantity && p.available != null ? p.available : Infinity;
  const q = Math.min(max, qty && qty > 0 ? qty : 1);
  return { ...p, imei: p.imei ?? '', qty: fmtQty(q), price: '' };
}

/** Qatorning birlik narxi: kiritilgan (bo'lsa) yoki ro'yxat narxi */
function itemUnit(it: CartItem): number {
  const v = Number(it.price);
  return v > 0 ? v : it.salePrice;
}

/** Qator miqdori (kiritilgan matndan); hisoblanmaydigan tovarda — 1 */
function itemQty(it: CartItem): number | null {
  return it.trackQuantity ? parseQty(it.qty, it.unit) : 1;
}

/** Savatcha jami — har qator o'z narxida (kiritilmagan bo'lsa ro'yxat narxi; server ham shunday hisoblaydi) */
function cartTotal(items: CartItem[]): number {
  return items.reduce((s, it) => s + priceTimesQty(itemUnit(it), itemQty(it) ?? 1), 0);
}

interface Props {
  isPhoneShop: boolean;
  products: ProductOption[];
  mediaEnabled?: boolean;
  features: OrgFeatures;
  creditBanks: string[];
  /** Do'kon egasi — bank tanlovida «+» bilan yangi bank qo'shadi */
  canAddBank?: boolean;
  preselectId?: string;
  /** Ombor menyusidan tanlangan to'lov turi (cash/installment/bank_credit) */
  preselectPayment?: string;
  /** «Yangi mijoz» formasidan qaytilganda (?customer=) — shu mijoz tanlangan holda */
  preselectCustomer?: PickedCustomer;
  /** O'tgan kun bilan kiritish (telefon do'kon egasi — lib/sales/saleDay) */
  canBackdate?: boolean;
}

export default function SaleForm({ isPhoneShop, products, mediaEnabled, features, creditBanks, canAddBank, preselectId, preselectPayment, preselectCustomer, canBackdate }: Props) {
  const [state, formAction, isPending] = useActionState(createSaleAction, null);
  useToastOnState(state);
  const d = useDict();
  const k = d.sales.newSale;
  const preselected = preselectId ? products.find((p) => p.id === preselectId) : undefined;
  const [imei, setImei] = useState('');
  // Bitta mijozga bir nechta tovar (qarz/bank krediti) — har biri alohida sotuv, bitta xarid
  const [items, setItems] = useState<CartItem[]>(() => (preselected ? [toItem(preselected)] : []));
  const [lookupError, setLookupError] = useState('');
  const [searching, startSearch] = useTransition();
  const initialPayment: PaymentType =
    preselectPayment === 'installment' && (features.variant || features.nasiya) ? 'installment'
    : preselectPayment === 'bank_credit' && features.creditKassa ? 'bank_credit'
    : preselectPayment === 'debt' ? 'debt'
    : 'cash';
  const [paymentType, setPaymentType] = useState<PaymentType>(initialPayment);
  const [totalAmount, setTotalAmount] = useState(preselected ? String(preselected.salePrice) : '');
  // Jonli hisob-kitob uchun (forma maydon nomlari o'zgarmagan)
  const [paidAmount, setPaidAmount] = useState('0');
  const [months, setMonths] = useState('12');
  // Nasiya tartibi: kunlik / haftalik / oylik (bank + nasiyada — oylik)
  const [instUnit, setInstUnit] = useState<InstallmentUnit>('month');
  const unit: InstallmentUnit = paymentType === 'installment' ? instUnit : 'month';
  const [query, setQuery] = useState('');
  const [dueDate, setDueDate] = useState('');
  // Nasiya: birinchi to'lov sanasi (kalendar) — to'lov kuni shu sananing kuni, jadval shu sanadan (standart — bir oydan keyin)
  const [firstPay, setFirstPay] = useState('');
  // Mijoz — har qanday to'lov turida majburiy (naqd ham); F.I.O katagida mavjud mijozlardan tanlanadi
  const [customer, setCustomer] = useState<PickedCustomer>(preselectCustomer ?? EMPTY_CUSTOMER);
  const [notes, setNotes] = useState('');
  // Bank krediti: bir yoki bir nechta bank. Bitta bank bo'lsa — qolgan summa to'liq unga yoziladi
  const [bankRows, setBankRows] = useState<{ bank: string; amount: string }[]>([{ bank: '', amount: '' }]);
  // Bank krediti + nasiya: qolgan summaning bir qismini mijoz oyma-oy do'konga to'laydi
  const [nasiyaOn, setNasiyaOn] = useState(false);
  const [nasiyaAmount, setNasiyaAmount] = useState('');
  // Shu qism muddati: oy (nasiya moduli yoqilgan bo'lsa) yoki kun (qarz)
  const [termUnit, setTermUnit] = useState<TermUnit>(features.variant || features.nasiya ? 'months' : 'days');
  const [debtDays, setDebtDays] = useState('7');
  // Sana faqat brauzerda (server/klient vaqt mintaqasi farqi hydration xatosiga olib kelmasin)
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const n = new Date();
    setNow(n);
    setFirstPay((v) => v || isoDay(addMonthsClamped(n, 1)));
  }, []);
  // Sotuv sanasi: bo'sh — bugun; o'tgan kun — muddatlar (nasiya, qarz) ham shu kundan hisoblanadi (server bilan bir xil)
  const [saleDay, setSaleDay] = useState('');
  const pastDay = (v: string) => (now && v >= SALE_DAY_MIN && v < isoDay(now) ? parseIsoDay(v) : null);
  const base = pastDay(saleDay) ?? now;
  function changeSaleDay(v: string) {
    setSaleDay(v);
    const from = pastDay(v) ?? now;
    if (from) setFirstPay(isoDay(addInstallmentUnits(from, 1, unit)));
  }
  /** Tartib almashsa — odatdagi muddat va birinchi to'lov (ertaga / bir hafta / bir oydan keyin) */
  function pickInstUnit(u: InstallmentUnit) {
    if (u === instUnit) return;
    setInstUnit(u);
    setMonths(INST_UNIT_DEFAULT[u]);
    if (base) setFirstPay(isoDay(addInstallmentUnits(base, 1, u)));
  }

  // Kassadan (POS) «Nasiya / bank krediti» orqali kelinsa — savatcha va mijoz shu yerga o'tadi (IMEI qayta so'ralmaydi)
  useEffect(() => {
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem(POS_HANDOFF_KEY);
      sessionStorage.removeItem(POS_HANDOFF_KEY);
    } catch { /* xotira yo'q — oddiy forma */ }
    if (!raw) return;
    let h: PosHandoff;
    try { h = JSON.parse(raw) as PosHandoff; } catch { return; }
    if (!h || !Array.isArray(h.lines) || Date.now() - (h.at ?? 0) > POS_HANDOFF_TTL_MS) return;
    const byId = new Map(products.map((p) => [p.id, p]));
    const next = h.lines.flatMap((l) => {
      const p = byId.get(l.id);
      return p ? [toItem(p, l.qty)] : [];
    }).slice(0, MAX_ITEMS);
    if (next.length === 0) return;
    setItems(next);
    // Kassadagi jami (chegirma/ulgurji bilan) — o'zgarmagan bo'lsa ro'yxat narxi
    setTotalAmount(String(h.total && h.total > 0 ? h.total : cartTotal(next)));
    if (h.customerName || h.customerPhone) setCustomer({ id: '', name: h.customerName ?? '', phone: h.customerPhone ?? '' });
    if (h.note) setNotes(h.note);
    if (canBackdate && h.saleDay) {
      setSaleDay(h.saleDay);
      const from = parseIsoDay(h.saleDay);
      if (from) setFirstPay(isoDay(addMonthsClamped(from, 1)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- faqat birinchi ochilishda
  }, []);

  const paymentTypes = useMemo(() => {
    return PAYMENT_ORDER.filter((t) => {
      if (t === 'installment' && !features.variant) return false;
      if (t === 'bank_credit' && !features.creditKassa) return false;
      return true;
    });
  }, [features.variant, features.creditKassa]);

  // Bank krediti faqat Kredit kassa yoqilganda — banklar o'sha ro'yxatdan (server ham shuni tekshiradi)
  const [bankOptions, setBankOptions] = useState(creditBanks);
  // Egasi bank tanlovining o'zida yangi bank qo'shadi (Kredit kassaga o'tmasdan)
  const addBank = canAddBank
    ? async (name: string) => {
        const res = await quickCreditBankAction(name);
        if (!res.ok) return { error: res.error };
        setBankOptions((prev) => (prev.includes(res.name) ? prev : [...prev, res.name].sort((a, b) => a.localeCompare(b))));
        return { value: res.name, label: res.name };
      }
    : undefined;

  const hasItems = items.length > 0;
  const inCart = useMemo(() => new Set(items.map((it) => it.id)), [items]);
  // Nasiya — bitta tovar (har tovarning o'z oylik jadvali bo'lardi); ko'p tovar — qarz yoki bank krediti
  const installmentMulti = paymentType === 'installment' && items.length > 1;
  // Miqdori noto'g'ri qator (kasr xato yoki qoldiqdan ko'p) — tasdiqlab bo'lmaydi
  const qtyBad = items.some((it) => {
    if (!it.trackQuantity) return false;
    const q = parseQty(it.qty, it.unit);
    return q === null || (it.available != null && q > it.available);
  });
  const itemsJson = JSON.stringify(items.map((it) => ({
    productId: it.id,
    ...(it.trackQuantity ? { qty: itemQty(it) ?? undefined } : {}),
    ...(Number(it.price) > 0 && Number(it.price) !== it.salePrice ? { price: Number(it.price) } : {}),
  })));

  const visibleProducts = useMemo(() => {
    const q = query.trim().toLowerCase();
    const words = searchWords(q);
    const list = q
      ? products.filter((p) =>
          matchesWords([p.name, p.branchName], words) ||
          (!/\s/.test(q) && (p.imei ?? '').toLowerCase().includes(q)))
      : products;
    return { items: list.slice(0, PICK_LIMIT), more: Math.max(0, list.length - PICK_LIMIT) };
  }, [products, query]);

  // Telefon do'kon: IMEI'ning oxirgi 4+ raqami yozilsa — mos telefonlar (oxiri mos kelganlari birinchi)
  const imeiQuery = normImei(imei);
  const imeiMatches = useMemo(() => {
    if (!isPhoneShop || imeiQuery.length < IMEI_MIN_DIGITS) return [];
    const ends: ProductOption[] = [];
    const has: ProductOption[] = [];
    for (const p of products) {
      const code = (p.imei ?? '').toUpperCase();
      if (!code) continue;
      if (code.endsWith(imeiQuery)) ends.push(p);
      else if (code.includes(imeiQuery)) has.push(p);
    }
    return [...ends, ...has];
  }, [isPhoneShop, imeiQuery, products]);
  const showImeiMatches = imeiMatches.length > 0;

  /** Savatchani yangilaydi va jami summani ro'yxat narxi bo'yicha qayta hisoblaydi */
  function applyItems(next: CartItem[]) {
    setItems(next);
    setTotalAmount(next.length ? String(cartTotal(next)) : '');
  }

  function addItem(p: ProductOption) {
    setLookupError('');
    if (inCart.has(p.id)) return;
    // Nasiyada bitta tovar — yangisi avvalgisining o'rnini oladi
    if (paymentType === 'installment') return applyItems([toItem(p)]);
    if (items.length >= MAX_ITEMS) {
      setLookupError(tr(d.sales.actions.tooManyItems, { n: MAX_ITEMS }));
      return;
    }
    applyItems([...items, toItem(p)]);
  }

  function removeItem(id: string) {
    applyItems(items.filter((it) => it.id !== id));
  }

  function setItemQty(id: string, v: string) {
    applyItems(items.map((it) => (it.id === id ? { ...it, qty: v } : it)));
  }

  /** Qator narxi (arzonroq — chegirma); jami summa qayta hisoblanadi */
  function setItemPrice(id: string, v: string) {
    applyItems(items.map((it) => (it.id === id ? { ...it, price: v } : it)));
  }

  function stepItemQty(it: CartItem, delta: number) {
    const max = it.available ?? Infinity;
    const next = Math.min(max, addQty(itemQty(it) ?? 1, delta));
    if (next < qtyStep(it.unit)) return;
    setItemQty(it.id, fmtQty(next));
  }

  function pickImeiOption(p: ProductOption) {
    addItem(p);
    setImei('');
  }

  /** Enter / «Qidirish»: aniq yoki yagona mos telefon — darhol; bir nechta — ro'yxatdan tanlanadi */
  function submitImei() {
    if (!imeiQuery || searching) return;
    const exact = imeiMatches.find((p) => (p.imei ?? '').toUpperCase() === imeiQuery);
    if (exact) return pickImeiOption(exact);
    if (imeiMatches.length === 1) return pickImeiOption(imeiMatches[0]);
    if (imeiMatches.length === 0) handleImeiSearch();
  }

  function handleImeiSearch() {
    setLookupError('');
    startSearch(async () => {
      const result = await lookupProductByImei(imei);
      if (!result) {
        setLookupError(d.sales.productNotFound);
        return;
      }
      addItem({
        id: result.id,
        name: result.name,
        salePrice: result.salePrice,
        branchName: result.branchName,
        imei: result.imei,
        trackQuantity: result.trackQuantity,
        available: result.available,
        unit: result.unit,
      });
      setImei('');
    });
  }

  // Jonli ko'rinish (faqat ko'rsatish uchun — server o'zi qayta hisoblaydi)
  const total = Number(totalAmount) || 0;
  const paid = paymentType === 'cash' ? total : Number(paidAmount) || 0;
  const rest = Math.max(0, total - paid);
  const monthsN = Math.min(INSTALLMENT_MAX[unit], Math.max(0, Math.floor(Number(months) || 0)));
  const monthly = monthsN > 0 ? Math.floor(rest / monthsN) : 0;
  const lastMonth = monthsN > 0 ? rest - monthly * (monthsN - 1) : 0;
  const firstPayAt = parseIsoDay(firstPay);
  const payDayN = unit === 'month' ? firstPayAt?.getDate() : undefined;
  const w = d.sales.periods[unit];
  // Jadval boshi: birinchi to'lov − 1 davr (server bilan bir xil — lib/sales/terms)
  const schedStart = firstPayAt ? addInstallmentUnits(firstPayAt, -1, unit) : base;
  const pq294Over = installmentMonthsEq(monthsN, unit) > PQ294_MAX_MONTHS;
  const overpaid = paymentType !== 'cash' && paid > total && total > 0;
  const fieldsOff = isPending || !hasItems;

  // Bank krediti + nasiya / qarz: shu qism qolgan summadan kam (banklarga ham qolsin).
  // Muddat oyda — oylik nasiya jadvali (Nasiya moduli kerak); kunda — muddatgacha bir martalik qarz
  const canNasiya = features.variant || features.nasiya;
  const withNasiya = paymentType === 'bank_credit' && nasiyaOn;
  const nasiyaN = withNasiya ? Math.max(0, Math.floor(Number(nasiyaAmount) || 0)) : 0;
  const nasiyaBad = withNasiya && (nasiyaN < 1 || nasiyaN >= rest);
  const bankTermUnit: TermUnit = canNasiya ? termUnit : 'days';
  const bankDebtMode = withNasiya && bankTermUnit === 'days';
  const bankInstallment = withNasiya && !bankDebtMode;
  const debtDaysN = Math.floor(Number(debtDays) || 0);
  const debtDaysBad = bankDebtMode && (debtDaysN < 1 || debtDaysN > MAX_BANK_DEBT_DAYS);
  const bankDue = bankDebtMode && base && !debtDaysBad ? addDays(base, debtDaysN) : null;
  const termPresets = TERM_PRESETS.filter((p) => canNasiya || p.unit === 'days');
  const nasiyaMonthly = bankInstallment && monthsN > 0 ? Math.floor(nasiyaN / monthsN) : 0;
  const nasiyaLastMonth = bankInstallment && monthsN > 0 ? nasiyaN - nasiyaMonthly * (monthsN - 1) : 0;
  // Nasiyada bitta tovar — bank + nasiya ham shunday
  const bankNasiyaMulti = withNasiya && items.length > 1;

  // Bank ulushlari: bitta bank — qolgan summa (nasiya qismidan tashqari) to'liq; bir nechta — har biri qo'lda
  const bankRest = rest - nasiyaN;
  const multiBank = bankRows.length > 1;
  const bankAmount = (r: { amount: string }) => (multiBank ? Number(r.amount) || 0 : bankRest);
  const unallocated = bankRest - bankRows.reduce((a, r) => a + bankAmount(r), 0);
  const bankPartsJson = JSON.stringify(bankRows.map((r) => ({ bankName: r.bank, amount: bankAmount(r) })));
  // Har bank summasi > 0 va jami = qolgan summa bo'lmaguncha tasdiqlab bo'lmaydi
  const bankZeroRow = multiBank && bankRows.some((r) => bankAmount(r) < 1);
  const bankBlocked = paymentType === 'bank_credit' && ((multiBank && (unallocated !== 0 || bankZeroRow)) || nasiyaBad || bankNasiyaMulti || debtDaysBad);

  function toggleNasiya(on: boolean) {
    setNasiyaOn(on);
    // Bir nechta bankda taqsimlanmagan qoldiq bo'lsa — nasiya qismi shu summadan boshlanadi
    if (on && !nasiyaAmount && multiBank && unallocated > 0) setNasiyaAmount(String(unallocated));
  }

  function pickTerm(unit: TermUnit, n: number) {
    setTermUnit(unit);
    if (unit === 'days') setDebtDays(String(n));
    else setMonths(String(n));
  }

  function updateBankRow(i: number, patch: Partial<{ bank: string; amount: string }>) {
    setBankRows((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  }
  function addBankRow() {
    setBankRows((rows) => {
      if (rows.length >= MAX_BANK_PARTS) return rows;
      // Birinchi qo'shishda: 1-bank hozirgi qoldiqni oladi, yangisi bo'sh — foydalanuvchi bo'lib chiqadi
      if (rows.length === 1) return [{ ...rows[0], amount: String(bankRest) }, { bank: '', amount: '' }];
      return [...rows, { bank: '', amount: unallocated > 0 ? String(unallocated) : '' }];
    });
  }
  function removeBankRow(i: number) {
    setBankRows((rows) => (rows.length > 1 ? rows.filter((_, j) => j !== i) : rows));
  }

  return (
    <form action={formAction}>
      <div className="t-page-head">
        <div>
          <BackLink href="/app/sales">{d.common.sales}</BackLink>
          <h1 className="t-page-title">{k.title}</h1>
          <p className="t-page-sub">{k.sub}</p>
        </div>
      </div>

      {state?.error && <div className="auth-alert auth-alert--error" role="alert" style={{ marginBottom: 16 }}>{state.error}</div>}

      <div className="sl-pos">
        <div className="sl-pos-left">
          <section className="sl-card" aria-labelledby="sl-step1">
            <div className="sl-card-head">
              <h2 id="sl-step1"><span className="sl-step">1</span>{d.common.product}</h2>
              {items.length > 1 && <small>{tr(k.itemsCount, { n: items.length })}</small>}
            </div>
            <div className="sl-fields">
              <input type="hidden" name="items" value={itemsJson} />

              {/* Tanlangan tovarlar — har biri alohida sotuv bo'lib yoziladi (bitta xarid) */}
              {hasItems && (
                <ul className="sl-items" aria-label={k.selectedItems}>
                  {items.map((it) => {
                    const fractional = it.trackQuantity === true && isFractionalUnit(it.unit);
                    const q = itemQty(it);
                    const bad = it.trackQuantity === true && (q === null || (it.available != null && q > it.available));
                    return (
                      <li key={it.id} className="sl-picked sl-picked--item">
                        <span className="sl-picked-ic" aria-hidden><Icon name="check" size={20} strokeWidth={2.5} /></span>
                        <div style={{ minWidth: 0 }}>
                          <b>{it.name}</b>
                          <div className="sl-picked-meta">
                            {isPhoneShop && it.imei && <code>{it.imei}</code>}
                            <span>{d.common.branch}: {it.branchName}</span>
                            <span>{d.common.price}: {Number(it.price) > 0 && Number(it.price) !== it.salePrice ? <><s>{fmtMoney(it.salePrice)}</s> {fmtMoney(Number(it.price))}</> : fmtMoney(it.salePrice)} {d.common.sum}</span>
                            {it.trackQuantity && it.available != null && <span>{d.common.remaining}: {qtyWithUnit(it.available, it.unit, d.stock.fields.units)}</span>}
                          </div>
                          {it.trackQuantity && (
                            <div className="sl-item-qty">
                              <div className="sl-qty">
                                <button type="button" onClick={() => stepItemQty(it, -1)} disabled={isPending || (q ?? 1) - 1 < qtyStep(it.unit)} aria-label={`${k.decrease}: ${it.name}`}>−</button>
                                {fractional ? (
                                  <input
                                    type="text"
                                    value={it.qty}
                                    onChange={(e) => setItemQty(it.id, e.target.value.replace(/[^\d.,]/g, ''))}
                                    disabled={isPending}
                                    inputMode="decimal"
                                    aria-label={`${k.qtyLabel} ${it.name}`}
                                    aria-invalid={bad || undefined}
                                  />
                                ) : (
                                  <input
                                    type="number"
                                    min={1}
                                    max={it.available ?? undefined}
                                    value={it.qty}
                                    onChange={(e) => setItemQty(it.id, e.target.value)}
                                    disabled={isPending}
                                    inputMode="numeric"
                                    aria-label={`${k.qtyLabel} ${it.name}`}
                                    aria-invalid={bad || undefined}
                                  />
                                )}
                                <button
                                  type="button"
                                  onClick={() => stepItemQty(it, 1)}
                                  disabled={isPending || (it.available != null && (q ?? 1) >= it.available)}
                                  aria-label={`${k.increase}: ${it.name}`}
                                >+</button>
                                {fractional && it.unit && <small className="sl-qty-unit">{d.stock.fields.units[it.unit]}</small>}
                              </div>
                            </div>
                          )}
                          {/* Shu tovar narxi: arzonroq berilsa — asl narx va chegirma foizi ko'rinadi (chekda ham) */}
                          <div className="sl-item-price">
                            <PriceInput
                              value={it.price ?? ''}
                              onValueChange={(v) => setItemPrice(it.id, v)}
                              placeholder={it.salePrice > 0 ? fmtMoney(it.salePrice) : k.linePricePh}
                              disabled={isPending}
                              ariaLabel={`${k.linePrice}: ${it.name}`}
                            />
                            {it.salePrice > 0 && (
                              <label className="sl-item-pct">
                                <input
                                  inputMode="numeric"
                                  maxLength={2}
                                  value={percentOff(it.salePrice, itemUnit(it)) > 0 ? String(Math.round(percentOff(it.salePrice, itemUnit(it)))) : ''}
                                  placeholder="0"
                                  onChange={(e) => {
                                    const pct = Math.min(99, Number(e.target.value.replace(/\D/g, '')) || 0);
                                    setItemPrice(it.id, pct > 0 ? String(priceAfterPercent(it.salePrice, pct)) : '');
                                  }}
                                  disabled={isPending}
                                  aria-label={`${k.linePercent}: ${it.name}`}
                                />
                                <span>%</span>
                              </label>
                            )}
                            {percentOff(it.salePrice, itemUnit(it)) > 0 && (
                              <span className="sl-item-off">−{percentOff(it.salePrice, itemUnit(it))}%</span>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="sl-bank-del"
                          onClick={() => removeItem(it.id)}
                          disabled={isPending}
                          aria-label={`${k.removeItem}: ${it.name}`}
                          title={k.removeItem}
                        >
                          <Icon name="close" size={16} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {installmentMulti && (
                <div className="auth-alert auth-alert--warn" role="alert">{d.sales.actions.installmentOneItem}</div>
              )}

              {isPhoneShop ? (
                <>
                  <div className="sl-imei-row">
                    <div className="auth-field">
                      <label htmlFor="imei">{hasItems && paymentType !== 'installment' ? k.imeiAddMore : k.imeiSearch}</label>
                      <input
                        id="imei"
                        type="text"
                        value={imei}
                        onChange={(e) => { setImei(e.target.value.toUpperCase()); setLookupError(''); }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            submitImei();
                          }
                        }}
                        className="imei-input"
                        disabled={isPending}
                        inputMode="numeric"
                        autoComplete="off"
                        placeholder={k.imeiPlaceholder}
                      />
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-with-icon sl-imei-btn"
                      onClick={submitImei}
                      disabled={searching || !imei.trim()}
                      aria-label={searching ? d.sales.searching : d.common.search}
                    >
                      <Icon name="search" size={16} />
                      <span className="ux-hide-mobile">{searching ? d.sales.searching : d.common.search}</span>
                    </button>
                  </div>
                  {showImeiMatches && (
                    <ul className="sl-picker" role="group" aria-label={k.imeiMatches}>
                      {imeiMatches.slice(0, IMEI_SUGGEST_LIMIT).map((p) => (
                        <li key={p.id}>
                          <button
                            type="button"
                            className="sl-pick"
                            aria-pressed={inCart.has(p.id)}
                            onClick={() => pickImeiOption(p)}
                            disabled={isPending}
                          >
                            <b>{p.name}</b>
                            <span><code>{p.imei}</code> · {p.branchName}</span>
                            <strong>{fmtMoney(p.salePrice)}</strong>
                          </button>
                        </li>
                      ))}
                      {imeiMatches.length > IMEI_SUGGEST_LIMIT && (
                        <li className="sl-picker-more">{tr(k.imeiMatchesMore, { n: imeiMatches.length - IMEI_SUGGEST_LIMIT })}</li>
                      )}
                    </ul>
                  )}
                  {lookupError && <div className="auth-alert auth-alert--warn" role="alert">{lookupError}</div>}
                </>
              ) : products.length === 0 ? (
                <div className="sl-empty" style={{ padding: '24px 8px' }}>
                  <div className="sl-empty-ic"><Icon name="box" size={28} /></div>
                  <h3>{k.noStockTitle}</h3>
                  <p>{k.noStockHint}</p>
                  <Link href="/app/products" className="btn btn-ghost">{k.goStock}</Link>
                </div>
              ) : (
                <>
                  <div className="auth-field">
                    <label htmlFor="productSearch">{hasItems && paymentType !== 'installment' ? k.listAddMore : k.productSearch}</label>
                    <div className="sl-search">
                      <Icon name="search" size={16} />
                      <input
                        id="productSearch"
                        type="search"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder={tr(k.productSearchPlaceholder, { n: products.length })}
                        disabled={isPending}
                        autoComplete="off"
                      />
                    </div>
                  </div>
                  <ul className="sl-picker" role="group" aria-label={d.common.products}>
                    {visibleProducts.items.length === 0 && (
                      <li className="sl-picker-more">{d.common.nothingFound}</li>
                    )}
                    {visibleProducts.items.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          className="sl-pick"
                          aria-pressed={inCart.has(p.id)}
                          // Bosilgan tovar qayta bosilsa — savatchadan chiqadi
                          onClick={() => (inCart.has(p.id) ? removeItem(p.id) : addItem(p))}
                          disabled={isPending}
                        >
                          <b>{p.name}</b>
                          <span>
                            {p.branchName}
                            {p.trackQuantity && p.available != null ? ` · ${tr(k.leftN, { n: qtyWithUnit(p.available, p.unit, d.stock.fields.units) })}` : ''}
                          </span>
                          <strong>{fmtMoney(p.salePrice)}</strong>
                        </button>
                      </li>
                    ))}
                    {visibleProducts.more > 0 && (
                      <li className="sl-picker-more">{tr(k.moreN, { n: visibleProducts.more })}</li>
                    )}
                  </ul>
                  {lookupError && <div className="auth-alert auth-alert--warn" role="alert">{lookupError}</div>}
                </>
              )}
            </div>
          </section>

          <section className="sl-card sl-pos-extra" aria-labelledby="sl-extra">
            <div className="sl-card-head"><h2 id="sl-extra">{k.extra}</h2></div>
            <div className="sl-fields">
              {mediaEnabled && (
                <div className="auth-field">
                  <label>{k.salePhoto}</label>
                  <ImageUploadField disabled={fieldsOff} />
                </div>
              )}
              <div className="auth-field">
                <label htmlFor="notes">{d.common.note}</label>
                <textarea id="notes" name="notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={fieldsOff} className="text-area" placeholder={d.common.optional} />
              </div>
            </div>
          </section>
        </div>

        <aside className="sl-pos-right">
          <section className="sl-card" aria-labelledby="sl-step2">
            <div className="sl-card-head"><h2 id="sl-step2"><span className="sl-step">2</span>{d.common.payment}</h2></div>
            <div className="sl-fields">
              {canBackdate && <SaleDayField id="saleDay" name="saleDay" value={saleDay} onChange={changeSaleDay} disabled={isPending} />}
              <fieldset className="sl-payseg">
                <legend>{d.sales.paymentType}</legend>
                {paymentTypes.map((t) => (
                  <label key={t}>
                    <input
                      type="radio"
                      name="paymentType"
                      value={t}
                      checked={paymentType === t}
                      onChange={() => setPaymentType(t)}
                      disabled={fieldsOff}
                    />
                    {d.sales.paymentTypes[t]}
                  </label>
                ))}
              </fieldset>

              <div className="auth-field">
                <label htmlFor="totalAmount">{k.totalAmount}</label>
                <PriceInput id="totalAmount" name="totalAmount" required value={totalAmount} onValueChange={setTotalAmount} disabled={fieldsOff} />
              </div>

              {paymentType === 'installment' && (
                <div className="auth-field" role="group" aria-labelledby="sl-unit-l">
                  <span id="sl-unit-l" className="sl-pm-l">{k.schedule}</span>
                  <input type="hidden" name="installmentUnit" value={unit} />
                  <div className="sl-due-quick">
                    {INSTALLMENT_UNITS.map((u) => (
                      <button key={u} type="button" className="sl-quick" aria-pressed={unit === u} onClick={() => pickInstUnit(u)} disabled={fieldsOff}>{d.sales.periods[u].name}</button>
                    ))}
                  </div>
                </div>
              )}
              {paymentType !== 'cash' && (
                <div className={paymentType === 'installment' ? 'sl-fields-2' : undefined}>
                  <div className="auth-field">
                    <label htmlFor="paidAmount">{paymentType === 'bank_credit' ? k.bankCash : paymentType === 'installment' ? k.downPayment : k.paidNow}</label>
                    <PriceInput id="paidAmount" name="paidAmount" value={paidAmount} onValueChange={setPaidAmount} disabled={fieldsOff} />
                  </div>
                  {paymentType === 'installment' && (
                    <div className="auth-field">
                      <label htmlFor="installmentMonths">{w.term}</label>
                      <input
                        id="installmentMonths"
                        name="installmentMonths"
                        type="number"
                        min={1}
                        max={INSTALLMENT_MAX[unit]}
                        value={months}
                        onChange={(e) => setMonths(e.target.value)}
                        disabled={fieldsOff}
                        inputMode="numeric"
                      />
                      {pq294Over && (
                        <small className="field-hint" style={{ color: 'var(--warn)' }}>
                          {tr(k.pq294Warn, { n: PQ294_MAX_MONTHS })}
                        </small>
                      )}
                    </div>
                  )}
                </div>
              )}

              {paymentType === 'bank_credit' && (
                <div className="auth-field">
                  <label id="sl-banks-l">{multiBank ? k.banksLabel : k.bank}</label>
                  {bankOptions.length === 0 && !canAddBank ? (
                    <p className="field-hint">
                      {k.noBank} <Link href="/app/kredit-kassa">{k.creditKassa}</Link>
                    </p>
                  ) : (
                    <>
                      <div className="sl-banks" role="group" aria-labelledby="sl-banks-l">
                        {bankRows.map((r, i) => (
                          <div key={i} className={`sl-bank-row${multiBank ? ' sl-bank-row--multi' : ''}`}>
                            <div className="sl-bank-pick">
                              <SelectAdd
                                id={`sl-bank-${i}`}
                                ariaLabel={tr(k.bankRowAria, { n: i + 1 })}
                                value={r.bank}
                                onChange={(v) => updateBankRow(i, { bank: v })}
                                required
                                disabled={fieldsOff}
                                placeholder={k.selectPlaceholder}
                                // Bir bank ikki qatorda tanlanmasin
                                options={bankOptions
                                  .filter((b) => b === r.bank || !bankRows.some((x, j) => j !== i && x.bank === b))
                                  .map((b) => ({ value: b, label: b }))}
                                maxLength={80}
                                onAdd={addBank}
                              />
                            </div>
                            {multiBank && (
                              <>
                                <PriceInput
                                  ariaLabel={tr(k.bankAmountAria, { n: i + 1 })}
                                  value={r.amount}
                                  onValueChange={(v) => updateBankRow(i, { amount: v })}
                                  disabled={fieldsOff}
                                  placeholder="0"
                                />
                                <button
                                  type="button"
                                  className="sl-bank-del"
                                  onClick={() => removeBankRow(i)}
                                  disabled={fieldsOff}
                                  aria-label={k.removeBankRow}
                                  title={k.removeBankRow}
                                >
                                  <Icon name="close" size={16} />
                                </button>
                              </>
                            )}
                          </div>
                        ))}
                      </div>
                      <input type="hidden" name="bankParts" value={bankPartsJson} />
                      {multiBank ? (
                        <span
                          className={`field-hint sl-bank-sum${unallocated === 0 && !bankZeroRow ? ' sl-bank-sum--ok' : ' sl-bank-sum--bad'}`}
                          aria-live="polite"
                        >
                          {unallocated === 0
                            ? bankZeroRow ? d.sales.actions.bankPartsBadAmount : k.allocated
                            : unallocated > 0
                              ? tr(k.unallocated, { sum: fmtMoney(unallocated) })
                              : tr(k.overAllocated, { sum: fmtMoney(-unallocated) })}
                        </span>
                      ) : (
                        <span className="field-hint">
                          {withNasiya ? tr(k.bankSingleNasiyaHint, { sum: fmtMoney(Math.max(0, bankRest)) }) : k.bankSingleHint}
                        </span>
                      )}
                      {bankRows.length < Math.min(MAX_BANK_PARTS, bankOptions.length) && (
                        <button type="button" className="sl-quick sl-bank-add" onClick={addBankRow} disabled={fieldsOff}>
                          <Icon name="plus" size={14} /> {k.addBankRow}
                        </button>
                      )}
                      {!nasiyaOn && (
                        <button type="button" className="sl-quick sl-bank-add" onClick={() => toggleNasiya(true)} disabled={fieldsOff}>
                          <Icon name="plus" size={14} /> {k.addNasiyaPart}
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Bank krediti + nasiya: banklardan qolgan qismini mijoz oyma-oy do'konga to'laydi (Nasiya bo'limi) */}
              {withNasiya && (
                <div className="auth-field" role="group" aria-labelledby="sl-nasiya-l">
                  <label id="sl-nasiya-l" htmlFor="nasiyaAmount">{k.nasiyaPart}</label>
                  <div className="sl-bank-row sl-bank-row--multi">
                    <div className="sl-bank-pick">
                      <PriceInput
                        id="nasiyaAmount"
                        name="nasiyaAmount"
                        value={nasiyaAmount}
                        onValueChange={setNasiyaAmount}
                        disabled={fieldsOff}
                        placeholder="0"
                      />
                    </div>
                    <button
                      type="button"
                      className="sl-bank-del"
                      onClick={() => toggleNasiya(false)}
                      disabled={fieldsOff}
                      aria-label={k.removeNasiyaPart}
                      title={k.removeNasiyaPart}
                    >
                      <Icon name="close" size={16} />
                    </button>
                  </div>
                  {nasiyaN >= rest && rest > 0 ? (
                    <span className="field-hint sl-bank-sum sl-bank-sum--bad" aria-live="polite">
                      {tr(d.sales.actions.nasiyaPartTooBig, { sum: fmtMoney(rest) })}
                    </span>
                  ) : (
                    <span className="field-hint">
                      {bankDebtMode ? tr(k.debtPartHint, { date: bankDue ? fmtDate(bankDue) : '—' }) : k.nasiyaPartHint}
                    </span>
                  )}
                  {bankNasiyaMulti && (
                    <div className="auth-alert auth-alert--warn" role="alert">{d.sales.actions.bankNasiyaOneItem}</div>
                  )}

                  {/* Muddat: 7 kun / 14 kun — bir martalik qarz; 1–12 oy — oylik nasiya jadvali */}
                  <div className="auth-field" role="group" aria-labelledby="sl-term-l">
                    <label id="sl-term-l" htmlFor="sl-term-n">{k.termLabel}</label>
                    <div className="sl-due-quick" role="group" aria-label={k.termQuickAria}>
                      {termPresets.map((p) => (
                        <button
                          key={p.key}
                          type="button"
                          className="sl-quick"
                          aria-pressed={bankTermUnit === p.unit && (p.unit === 'days' ? debtDays : months) === String(p.n)}
                          onClick={() => pickTerm(p.unit, p.n)}
                          disabled={fieldsOff}
                        >
                          {k.termPresets[p.key]}
                        </button>
                      ))}
                    </div>
                    <input type="hidden" name="bankTermUnit" value={bankTermUnit} />
                    <div className="sl-term-row">
                      <input
                        id="sl-term-n"
                        name={bankDebtMode ? 'debtDays' : 'installmentMonths'}
                        type="number"
                        min={1}
                        max={bankDebtMode ? MAX_BANK_DEBT_DAYS : INSTALLMENT_MAX.month}
                        value={bankDebtMode ? debtDays : months}
                        onChange={(e) => (bankDebtMode ? setDebtDays(e.target.value) : setMonths(e.target.value))}
                        disabled={fieldsOff}
                        inputMode="numeric"
                        aria-label={k.termValueAria}
                        aria-invalid={debtDaysBad || undefined}
                      />
                      <select
                        value={bankTermUnit}
                        onChange={(e) => setTermUnit(e.target.value as TermUnit)}
                        disabled={fieldsOff || !canNasiya}
                        aria-label={k.termUnitAria}
                      >
                        <option value="days">{k.termUnits.days}</option>
                        {canNasiya && <option value="months">{k.termUnits.months}</option>}
                      </select>
                    </div>
                    {debtDaysBad && (
                      <small className="field-hint sl-bank-sum--bad">{tr(d.sales.actions.debtDaysRequired, { n: MAX_BANK_DEBT_DAYS })}</small>
                    )}
                    {bankInstallment && pq294Over && (
                      <small className="field-hint" style={{ color: 'var(--warn)' }}>
                        {tr(k.pq294Warn, { n: PQ294_MAX_MONTHS })}
                      </small>
                    )}
                  </div>

                  {bankDebtMode && bankDue && <input type="hidden" name="dueDate" value={isoDay(bankDue)} />}
                  {bankInstallment && (
                    <div className="auth-field">
                      <label htmlFor="payDay">{k.firstPayDate}</label>
                      <input
                        id="payDay"
                        name="firstPayAt"
                        type="date"
                        value={firstPay}
                        min={base ? isoDay(base) : undefined}
                        max={base ? isoDay(addMonthsClamped(base, FIRST_PAY_MAX_MONTHS)) : undefined}
                        onChange={(e) => setFirstPay(e.target.value)}
                        disabled={fieldsOff || !base}
                        required
                      />
                      {payDayN && <input type="hidden" name="payDay" value={payDayN} />}
                    </div>
                  )}
                </div>
              )}

              {paymentType === 'installment' && (
                <div className="auth-field">
                  <label htmlFor="payDay">{k.firstPayDate}</label>
                  <input
                    id="payDay"
                    name="firstPayAt"
                    type="date"
                    value={firstPay}
                    min={base ? isoDay(base) : undefined}
                    max={base ? isoDay(addMonthsClamped(base, FIRST_PAY_MAX_MONTHS)) : undefined}
                    onChange={(e) => setFirstPay(e.target.value)}
                    disabled={fieldsOff || !base}
                    required
                  />
                  {payDayN && <input type="hidden" name="payDay" value={payDayN} />}
                  <small className="field-hint">
                    {payDayN ? `${k.payDayLabel}: ${tr(k.payDayEvery, { n: payDayN })}. ` : ''}{w.firstPayHint}{(payDayN ?? 0) >= 29 ? ` ${k.payDayEndHint}` : ''}
                  </small>
                </div>
              )}

              {paymentType === 'debt' && (
                <div className="auth-field">
                  <label htmlFor="dueDate">{d.sales.dueDate} *</label>
                  {/* Tez tanlov — brauzer sana oynasi (ko'pincha ruscha) ikkilamchi bo'lib qoladi */}
                  <div className="sl-due-quick" role="group" aria-label={k.quickDueAria}>
                    {DUE_PRESETS.map((p) => {
                      const v = base ? isoDay('days' in p ? addDays(base, p.days) : addMonthsClamped(base, p.months)) : '';
                      return (
                        <button
                          key={p.key}
                          type="button"
                          className="sl-quick"
                          aria-pressed={!!v && dueDate === v}
                          onClick={() => setDueDate(v)}
                          disabled={fieldsOff || !base}
                        >
                          {d.sales.duePresets[p.key]}
                        </button>
                      );
                    })}
                  </div>
                  <input
                    id="dueDate"
                    name="dueDate"
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    disabled={fieldsOff}
                  />
                </div>
              )}

              {paymentType === 'cash' && <input type="hidden" name="paidAmount" value={totalAmount || '0'} />}

              {hasItems && paymentType === 'installment' && (
                <div className="sl-preview" aria-live="polite">
                  <div className="sl-preview-big">
                    <span>{w.payment}</span>
                    <strong>{monthsN > 0 ? `${fmtMoney(monthly)} ${d.common.sum}` : '—'}</strong>
                  </div>
                  <div className="sl-preview-row"><span>{k.restInstallment}</span><strong>{fmtMoney(rest)} {d.common.sum}</strong></div>
                  {monthsN > 1 && lastMonth !== monthly && (
                    <div className="sl-preview-row"><span>{tr(w.lastN, { n: monthsN })}</span><strong>{fmtMoney(lastMonth)} {d.common.sum}</strong></div>
                  )}
                  {monthsN > 0 && schedStart && (
                    <div className="sl-preview-row">
                      <span>{k.firstPayment}</span>
                      <strong>{fmtDate(installmentDueDate(schedStart, 1, payDayN, unit))}</strong>
                    </div>
                  )}
                  {monthsN > 1 && schedStart && (
                    <div className="sl-preview-row">
                      <span>{k.lastPayment}</span>
                      <strong>{fmtDate(installmentDueDate(schedStart, monthsN, payDayN, unit))}</strong>
                    </div>
                  )}
                  {overpaid && <div className="sl-preview-warn">{k.overpaidDown}</div>}
                </div>
              )}
              {hasItems && paymentType === 'debt' && (
                <div className="sl-preview sl-preview--debt" aria-live="polite">
                  <div className="sl-preview-big"><span>{k.restDebt}</span><strong>{fmtMoney(rest)} {d.common.sum}</strong></div>
                  {overpaid && <div className="sl-preview-warn">{k.overpaidPaid}</div>}
                </div>
              )}
              {hasItems && paymentType === 'bank_credit' && (
                <div className="sl-preview sl-preview--bank" aria-live="polite">
                  <div className="sl-preview-big"><span>{k.viaBank}</span><strong>{fmtMoney(Math.max(0, bankRest))} {d.common.sum}</strong></div>
                  {multiBank && bankRows.filter((r) => r.bank).map((r) => (
                    <div key={r.bank} className="sl-preview-row"><span>{r.bank}</span><strong>{fmtMoney(bankAmount(r))} {d.common.sum}</strong></div>
                  ))}
                  {/* Sotuv bo'laklari to'liq ko'rinsin: naqd + bank (Kredit kassada) + nasiya / qarz */}
                  <div className="sl-preview-row"><span>{k.bankCash}</span><strong>{fmtMoney(Math.min(paid, total))} {d.common.sum}</strong></div>
                  {bankDebtMode && (
                    <>
                      <div className="sl-preview-row"><span>{k.restDebt}</span><strong>{fmtMoney(nasiyaN)} {d.common.sum}</strong></div>
                      <div className="sl-preview-row"><span>{d.sales.dueDate}</span><strong>{bankDue ? fmtDate(bankDue) : '—'}</strong></div>
                    </>
                  )}
                  {bankInstallment && (
                    <>
                      <div className="sl-preview-row"><span>{k.restInstallment}</span><strong>{fmtMoney(nasiyaN)} {d.common.sum}</strong></div>
                      <div className="sl-preview-row">
                        <span>{w.payment}</span>
                        <strong>{monthsN > 0 && nasiyaN > 0 ? `${fmtMoney(nasiyaMonthly)} ${d.common.sum}` : '—'}</strong>
                      </div>
                      {monthsN > 1 && nasiyaN > 0 && nasiyaLastMonth !== nasiyaMonthly && (
                        <div className="sl-preview-row"><span>{tr(w.lastN, { n: monthsN })}</span><strong>{fmtMoney(nasiyaLastMonth)} {d.common.sum}</strong></div>
                      )}
                      {monthsN > 0 && schedStart && (
                        <div className="sl-preview-row">
                          <span>{k.firstPayment}</span>
                          <strong>{fmtDate(installmentDueDate(schedStart, 1, payDayN, unit))}</strong>
                        </div>
                      )}
                    </>
                  )}
                  {overpaid && <div className="sl-preview-warn">{k.overpaidDown}</div>}
                </div>
              )}
            </div>
          </section>

          <section className="sl-card" aria-labelledby="sl-step3">
            <div className="sl-card-head"><h2 id="sl-step3"><span className="sl-step">3</span>{d.common.customer}</h2></div>
            <div className="sl-fields">
              <CustomerPicker value={customer} onChange={setCustomer} disabled={fieldsOff} named optional={paymentType === 'cash'} />
            </div>
          </section>

          {/* Jami — desktopda o'ng ustun pastida, mobilda tab bar ustidagi qotirilgan panel */}
          <section className={`sl-card sl-pos-total${hasItems ? '' : ' sl-pos-total--empty'}`} aria-label={d.common.total}>
            {hasItems ? (
              <div className="sl-summary-total" aria-live="polite">
                <span>{paymentType === 'cash' ? k.payNow : k.payNowPart}</span>
                <strong>{fmtMoney(Math.min(paid, total))} <small>{d.common.sum}</small></strong>
              </div>
            ) : (
              <div className="sl-sum-hint">
                <span className="sl-sum-hint-ic" aria-hidden><Icon name={isPhoneShop ? 'search' : 'box'} size={18} /></span>
                <div>
                  <b>{k.noProductTitle}</b>
                  <span>{tr(k.noProductHint, { how: isPhoneShop ? k.noProductImei : k.noProductList })}</span>
                </div>
              </div>
            )}
            <div className="sl-card-body sl-pos-submit">
              <button type="submit" className="btn btn-primary sl-submit" disabled={isPending || !hasItems || qtyBad || bankBlocked || installmentMulti}>
                {isPending ? k.selling : (
                  <>
                    <span className="ux-hide-mobile">{hasItems ? k.confirmSale : d.common.confirm}</span>
                    <span className="ux-only-mobile">{d.common.confirm}</span>
                  </>
                )}
              </button>
            </div>
          </section>
        </aside>
      </div>
    </form>
  );
}
