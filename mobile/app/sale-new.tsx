import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Alert, ActivityIndicator, StyleSheet } from 'react-native';
import { Text } from '@/components/ui/Text';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { api, ApiError, errMsg } from '@/lib/api';
import { useAuth, useCan } from '@/lib/auth';
import { useDebounced, usePaged, useResource } from '@/lib/hooks';
import { takePicked, type PickedProduct } from '@/lib/pick';
import { useTheme, tabular } from '@/lib/theme';
import { digits, grouped, fmtMoney, fmtDate, fmtDateTime, payLabels, payMethodLabel, PAY_METHODS, type PayMethod, type PayType } from '@/lib/format';
import { uzPhone9, uzPhoneE164 } from '@/lib/phone';
import { useOfflinePos } from '@/lib/offlinePos';
import { getNetState, useNetState } from '@/lib/net';
import { takeChoice } from '@/lib/catalog';
import { fetchPrice, lookupCard, parseCardCode, pricingField, type PriceQuote, type PriceRequest } from '@/lib/posPricing';
import { isNetworkError, newClientSaleId, searchCatalog, toPicked } from '@/lib/offline';
import { useDict, tr } from '@/lib/i18n';
import { dayToDmy, dmyToIso, maskDmy } from '@/lib/dmy';
import {
  FIRST_PAY_MAX_MONTHS, INSTALLMENT_DEFAULT, INSTALLMENT_MAX, INSTALLMENT_PRESETS, INSTALLMENT_UNITS, addInstallmentUnits, type InstallmentUnit,
} from '@/lib/installment';
import { CustomerPicker, EMPTY_CUSTOMER, type PickedCustomer } from '@/components/CustomerPicker';
import { fmtQty, isFractionalUnit, parseQty, priceTimesQty, qtyWithUnit } from '@/lib/qty';
import { roundTotal, saleRulesOf } from '@/lib/saleRules';
import { fromDayKey, toDayKey, type DayKey } from '@/lib/homePeriod';
import { DayFilter } from '@/components/DayFlow';
import {
  Screen, NavBar, LargeTitle, SearchField, Group, Cell, AmountColumn, Pill, Button, IconButton, SegmentedControl,
  Field, Chips, Stepper, Loading, EmptyState, ErrorState, InlineError,
} from '@/components/ui';

/** Bitta sotuvda eng ko'p bank (web lib/bankCredit MAX_BANK_PARTS) va bank + qarz muddati chegarasi (MAX_BANK_DEBT_DAYS) */
const MAX_BANK_PARTS = 5;
const MAX_BANK_DEBT_DAYS = 365;
/** Mijoz qismi muddati: kun — muddatgacha bir martalik qarz, oy — oylik nasiya jadvali (web SaleForm TERM_PRESETS) */
type TermUnit = 'days' | 'months';
const TERM_PRESETS = [
  { key: 'd7', unit: 'days', n: 7 },
  { key: 'd14', unit: 'days', n: 14 },
  { key: 'm1', unit: 'months', n: 1 },
  { key: 'm3', unit: 'months', n: 3 },
  { key: 'm6', unit: 'months', n: 6 },
  { key: 'm12', unit: 'months', n: 12 },
] as const;
type TermKey = (typeof TERM_PRESETS)[number]['key'];
/** Savatda ko'pi bilan shuncha tovar (server MAX_ITEMS bilan bir xil) */
const MAX_ITEMS = 20;
/** Savatdagi qo'shimcha qator: birinchi tovar — `picked`, qolganlari shu yerda */
type CartLine = { p: PickedProduct; qty: number; qtyText: string };
const lineQty = (l: CartLine) => (l.p.trackQuantity ? (isFractionalUnit(l.p.unit) ? parseQty(l.qtyText, l.p.unit) : l.qty) : 1);

/** Ishorali summani og'irliklarga bo'lish (yaxlitlash farqi: manfiy ham bo'lishi mumkin) */
function splitSigned(weights: number[], amount: number): number[] {
  return amount < 0 ? splitByWeights(weights, -amount).map((n) => (n ? -n : 0)) : splitByWeights(weights, amount);
}

/** Summani og'irliklarga mutanosib bo'lish (butun so'm, yig'indisi aniq) — oflayn savat qatorlari uchun */
function splitByWeights(weights: number[], amount: number): number[] {
  const sum = weights.reduce((a, w) => a + w, 0);
  if (sum <= 0) return weights.map((_, i) => (i === 0 ? amount : 0));
  const raw = weights.map((w) => (w / sum) * amount);
  const out = raw.map(Math.floor);
  let rest = amount - out.reduce((a, v) => a + v, 0);
  const order = raw.map((v, i) => ({ i, f: v - Math.floor(v) })).sort((a, b) => b.f - a.f);
  for (let k = 0; rest > 0; k = (k + 1) % order.length, rest -= 1) out[order[k].i] += 1;
  return out;
}

export default function SaleNew() {
  const router = useRouter();
  const params = useLocalSearchParams<{ productId?: string; name?: string; price?: string; track?: string; available?: string; unit?: string; pay?: string; kind?: string }>();
  const { me } = useAuth();
  const can = useCan();
  const { c } = useTheme();
  const d = useDict();
  const f = me?.features ?? {};
  const nasiyaOn = !!(f.variant || f.nasiya);
  // Do'kon sotuv qoidalari (server bilan bir xil): chek jamini yaxlitlash, narxni oshirish, minus qoldiq
  const rules = saleRulesOf(me);
  const allowNeg = rules.allowNegativeStock;
  /** Qatorga ko'pi bilan (Stepper / tekshiruv): minus qoldiqda — cheklovsiz */
  const maxOf = (p: PickedProduct) => (allowNeg && p.trackQuantity ? 9999 : Math.max(1, p.available));

  // Bank krediti — Kredit kassa moduli yoqilganda (banklar GET /api/mobile/banks dan)
  const bankOn = !!f.creditKassa;
  const payTypes: PayType[] = ['cash', 'debt', ...(nasiyaOn ? ['installment' as PayType] : []), ...(bankOn ? ['bank_credit' as PayType] : [])];

  const initial: PickedProduct | null = params.productId && params.name ? {
    id: String(params.productId), name: String(params.name), salePrice: Number(params.price) || 0,
    available: Number(params.available) || 1, trackQuantity: params.track === '1', status: 'in_stock',
    unit: params.unit || null,
    kind: params.kind || undefined,
  } : null;

  const [picked, setPicked] = useState<PickedProduct | null>(initial);
  // Savat: qo'shimcha tovarlar (naqd / qarz) va «Tovar qo'shish» rejimi (ro'yxat ochiq)
  const [extra, setExtra] = useState<CartLine[]>([]);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);

  const [pay, setPay] = useState<PayType>(
    params.pay === 'installment' && nasiyaOn ? 'installment' : params.pay === 'bank_credit' && bankOn ? 'bank_credit' : 'cash',
  );
  // Pul qanday keldi: naqd / UzCard / HUMO / Click / Payme (qarz/nasiyada — hozir to'langan qism)
  const [method, setMethod] = useState<PayMethod>('cash');
  const [qty, setQty] = useState(1);
  // kg/m… — miqdor matn bilan kiritiladi ("1,5"); dona — Stepper
  const [qtyText, setQtyText] = useState(initial ? fmtQty(Math.min(1, initial.available)) : '1');
  const [total, setTotal] = useState(initial ? String(initial.salePrice) : '');
  const [totalEdited, setTotalEdited] = useState(false);
  const [paid, setPaid] = useState('');
  const [months, setMonths] = useState('6');
  // Nasiya tartibi: kunlik / haftalik / oylik (bank + nasiya qismi — oylik); birinchi to'lov bo'sh — bir davrdan keyin
  const [instUnit, setInstUnit] = useState<InstallmentUnit>('month');
  const payUnit: InstallmentUnit = pay === 'installment' ? instUnit : 'month';
  const w = d.installment[payUnit];
  const [firstPay, setFirstPay] = useState('');
  // Bank krediti: bir yoki bir nechta bank (bitta bo'lsa — qolgan summa to'liq unga); mijoz qismi — nasiya yoki qarz
  const [bankRows, setBankRows] = useState<{ bank: string; amount: string }[]>([{ bank: '', amount: '' }]);
  const [partOn, setPartOn] = useState(false);
  const [partAmount, setPartAmount] = useState('');
  const [termUnit, setTermUnit] = useState<TermUnit>(nasiyaOn ? 'months' : 'days');
  const [debtDays, setDebtDays] = useState('7');
  const [newBank, setNewBank] = useState('');
  const [bankFormOpen, setBankFormOpen] = useState(false);
  const [addingBank, setAddingBank] = useState(false);
  const banks = useResource<{ banks: string[]; canAdd?: boolean }>(bankOn && pay === 'bank_credit' ? '/api/mobile/banks' : null);
  // Mijoz — har qanday to'lov turida majburiy (naqd ham, web bilan bir xil); F.I.O katagida mavjud mijozlardan tanlanadi
  const [customer, setCustomer] = useState<PickedCustomer>(EMPTY_CUSTOMER);
  const [notes, setNotes] = useState('');
  // Sotuv sanasi (telefon do'kon egasi): null — bugun; o'tgan kun — sotuv, to'lov va muddatlar shu kundan (server hisoblaydi)
  const canBackdate = !!me?.canBackdateSale;
  const [saleDay, setSaleDay] = useState<DayKey | null>(null);
  const pastDay = canBackdate && saleDay && saleDay < toDayKey(new Date()) ? saleDay : null;
  // Server narxlash: promokod (qo'llanganda), bonus summasi, oxirgi narx javobi
  const [promoInput, setPromoInput] = useState('');
  const [promoCode, setPromoCode] = useState('');
  const [bonusText, setBonusText] = useState('');
  const [quote, setQuote] = useState<{ key: string; data: PriceQuote } | null>(null);
  const [quoteErr, setQuoteErr] = useState<{ key: string; message: string; code?: string; network: boolean } | null>(null);
  const [priceTick, setPriceTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  // Bitta sotuv — bitta kalit: javob kelmay qolsa (timeout) qayta yuborish ham, oflayn navbat ham shu kalit
  // bilan ketadi — server sotuvni ikki marta yozmaydi. Boshqa mahsulot tanlansa — yangi sotuv, yangi kalit.
  const saleKey = useRef<string | null>(null);
  const cartSig = extra.map((l) => `${l.p.id}:${l.qty}:${l.qtyText}`).join('|');
  useEffect(() => { saleKey.current = null; }, [picked?.id, cartSig]);

  const list = usePaged<PickedProduct>(picked && !adding ? null : `/api/mobile/products?q=${encodeURIComponent(dq)}`);

  // Oflayn: server ro'yxati tarmoq xatosi bilan tugasa — qurilmadagi katalogdan qidiramiz
  const pos = useOfflinePos();
  // Xato turi bo'yicha (matn bilan emas — til almashsa ham ishlaydi). Javob kelmasa — telefondagi katalog ustun:
  // u navbatdagi sotuvlarni qoldiqdan ayirgan, keshdagi server ro'yxati esa eskirgan bo'lishi mumkin
  const listNetErr = list.errorKind === 'network' || list.errorKind === 'timeout';
  const listOffline = listNetErr && !!pos.catalog;
  const offlineItems = useMemo(
    () => (listOffline ? searchCatalog(pos.catalog, dq).map(toPicked) : []),
    [listOffline, pos.catalog, dq],
  );

  const addingRef = useRef(false);
  addingRef.current = adding;
  const pickedId = picked?.id;
  const choose = useCallback((p: PickedProduct) => {
    const first = p.trackQuantity && isFractionalUnit(p.unit) ? Math.min(1, p.available) : 1;
    if (addingRef.current) {
      // Savatga: shu tovar allaqachon bor bo'lsa — qo'shilmaydi (miqdorini qatorda oshiring)
      setAdding(false); setQ('');
      if (p.id === pickedId) return;
      setExtra((xs) => (xs.some((x) => x.p.id === p.id) ? xs : [...xs, { p, qty: 1, qtyText: fmtQty(first) }]));
      setTotalEdited(false);
      return;
    }
    setPicked(p); setExtra([]); setQty(1); setQtyText(fmtQty(first)); setTotal(String(priceTimesQty(p.salePrice, first))); setTotalEdited(false);
  }, [pickedId]);

  // Skanerdan (mode=pick) qaytganda
  useFocusEffect(useCallback(() => { const p = takePicked(); if (p) choose(p); }, [choose]));
  // Sodiqlik kartasi skaneri (/scan?mode=capture) — LC + 10 raqam bo'lsa mijoz topilib biriktiriladi
  useFocusEffect(useCallback(() => {
    const code = takeChoice('barcode');
    if (!code) return;
    const card = parseCardCode(code);
    if (!card) { Alert.alert(d.saleNew.cardScan, d.saleNew.notCard); return; }
    lookupCard(card)
      .then((r) => { setCustomer({ id: r.customer.id, name: r.customer.name, phone: r.customer.phone }); setBonusText(''); })
      .catch((e) => Alert.alert(d.saleNew.cardScan, errMsg(e)));
  }, [d]));

  function changeQty(n: number) {
    setQty(n);
  }

  const fractional = !!picked?.trackQuantity && isFractionalUnit(picked?.unit);
  const fracQty = fractional ? parseQty(qtyText, picked?.unit) : null;
  /** Sotiladigan miqdor: kasrli birlikda kiritilgan matndan, aks holda Stepper qiymati */
  const saleQty = fractional ? fracQty : qty;

  function changeQtyText(v: string) {
    const text = v.replace(/[^\d.,]/g, '');
    setQtyText(text);
  }

  const totalN = Number(digits(total)) || 0;
  // Narx huquqlari (server bilan bir xil): arzonroq — sale.discount, qimmatroq — sale.editPrice.
  // Ikkalasi ham yo'q bo'lsa summa narx × miqdorga qulflanadi; narxi 0 mahsulotda cheklov yo'q.
  const canDiscount = can('sale.discount');
  // Do'kon qoidasi «narxni o'zgartirish» o'chiq — huquq bo'lsa ham oshirib bo'lmaydi (server ham rad etadi)
  const canRaise = can('sale.editPrice') && rules.allowPriceChange;
  const baseQty = picked?.trackQuantity ? saleQty : 1;
  const firstTotal = picked && picked.salePrice > 0 && baseQty !== null ? priceTimesQty(picked.salePrice, baseQty) : null;
  // Savat: ro'yxat narxlari yig'indisi (qo'shimcha qatorlar narxsiz bo'lmaydi — server ham talab qiladi)
  const multi = extra.length > 0;
  const extraTotal = extra.reduce((a, l) => { const n = lineQty(l); return a + (n !== null ? priceTimesQty(l.p.salePrice, n) : 0); }, 0);
  const baseTotal = firstTotal !== null ? firstTotal + extraTotal : null;
  // Jami summa — foydalanuvchi o'zgartirmaguncha narx × miqdor (savat bilan)
  const autoTotal = picked ? (firstTotal ?? 0) + extraTotal : 0;
  // Chek jamini yaxlitlash: avtomatik jamida qo'llanadi; qo'lda o'zgartirilsa — yaxlitlanmaydi (farq 0)
  const autoRound = roundTotal(autoTotal, rules);

  // Server narxlash (onlayn): aksiya, daraja chegirmasi, bonus, promokod — jami serverdan (lib/posPricing).
  // Summa qo'lda o'zgartirilsa yoki internet yo'q bo'lsa — eski hisob (aksiya/bonus qo'llanmaydi)
  const online = useNetState() !== 'offline';
  const custPhone = customer.id ? '' : uzPhone9(customer.phone) ? uzPhoneE164(customer.phone) : '';
  const bonusN = Number(digits(bonusText)) || 0;
  const cartOk = !!picked && picked.salePrice > 0 && (!picked.trackQuantity || (saleQty !== null && saleQty > 0))
    && extra.every((l) => { const n = lineQty(l); return l.p.salePrice > 0 && n !== null && n > 0; });
  const priceReq: PriceRequest | null = picked && cartOk && !totalEdited && online ? {
    items: [
      { productId: picked.id, qty: picked.trackQuantity ? saleQty ?? undefined : undefined },
      ...extra.map((l) => ({ productId: l.p.id, qty: l.p.trackQuantity ? lineQty(l) ?? undefined : undefined })),
    ],
    ...(customer.id ? { customerId: customer.id } : custPhone ? { customerPhone: custPhone } : {}),
    ...(promoCode ? { promoCode } : {}),
    ...(bonusN > 0 ? { bonus: bonusN } : {}),
  } : null;
  const priceKey = priceReq ? JSON.stringify(priceReq) : '';
  const debKey = useDebounced(priceKey, 400);
  useEffect(() => {
    if (!debKey) return;
    let alive = true;
    fetchPrice(JSON.parse(debKey) as PriceRequest)
      .then((data) => { if (alive) { setQuote({ key: debKey, data }); setQuoteErr(null); } })
      .catch((e) => { if (alive) setQuoteErr({ key: debKey, message: errMsg(e), code: e instanceof ApiError ? e.code : undefined, network: isNetworkError(e) }); });
    return () => { alive = false; };
  }, [debKey, priceTick]);
  const fresh = quote && quote.key === priceKey ? quote.data : null;
  const priceErr = quoteErr && quoteErr.key === priceKey ? quoteErr : null;
  /** Narx so'ralmoqda (savat/mijoz/bonus o'zgardi) — summa oldingicha turadi */
  const pricePending = !!priceReq && !fresh && !priceErr;
  /** Ko'rsatish uchun: yangisi kelguncha oldingi natija */
  const shown: PriceQuote | null = fresh ?? (pricePending ? quote?.data ?? null : null);
  useEffect(() => {
    if (!picked || totalEdited || pricePending) return;
    setTotal(String(fresh ? fresh.total : autoRound.total));
  }, [fresh, autoRound.total, picked, totalEdited, pricePending]);
  /** Sotuv server narxi bilan ketadi (`pricing` maydoni) */
  const usePricing = !!fresh && !totalEdited && totalN === fresh.total;
  const roundingAdj = usePricing ? 0 : !totalEdited && totalN === autoRound.total ? autoRound.adjustment : 0;
  const shownRounding = usePricing && fresh ? fresh.rounding : roundingAdj;
  /** Narx huquqi yaxlitlashdan oldingi jami bo'yicha (server: totalAmount − roundingAdjustment) */
  const preRoundN = totalN - roundingAdj;
  // Bir nechta tovar — naqd yoki qarz (nasiya va bank — bitta tovar, server qoidasi)
  useEffect(() => { if (multi && (pay === 'installment' || pay === 'bank_credit')) setPay('cash'); }, [multi, pay]);
  function updateLine(i: number, patch: Partial<CartLine>) {
    setExtra((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  }
  function removeLine(i: number) {
    setExtra((xs) => xs.filter((_, j) => j !== i));
  }
  const priceLocked = baseTotal !== null && !canDiscount && !canRaise;
  const paidN = pay === 'cash' ? totalN : Number(digits(paid)) || 0;
  const monthsN = Number(months) || 0;
  /** Qarz/nasiya: hozir to'langan qism va qoldiq ko'rsatiladi */
  const credit = pay !== 'cash';

  // Bank krediti: qolgan summa (jami − bosh to'lov) = banklar + mijoz qismi (web SaleForm bilan bir xil hisob)
  const isBank = pay === 'bank_credit';
  const rest = Math.max(0, totalN - paidN);
  const unit: TermUnit = nasiyaOn ? termUnit : 'days';
  const partN = isBank && partOn ? Number(digits(partAmount)) || 0 : 0;
  const partDebt = isBank && partOn && unit === 'days';
  const partNasiya = isBank && partOn && !partDebt;
  const debtDaysN = Number(debtDays) || 0;
  const bankRest = rest - partN;
  const multiBank = bankRows.length > 1;
  const rowAmount = (r: { amount: string }) => (multiBank ? Number(digits(r.amount)) || 0 : bankRest);
  const bankTotal = bankRows.reduce((a, r) => a + rowAmount(r), 0);
  const unallocated = bankRest - bankTotal;
  const bankList = banks.data?.banks ?? [];
  const partDue = partDebt && debtDaysN >= 1 && debtDaysN <= MAX_BANK_DEBT_DAYS
    ? new Date((pastDay ? fromDayKey(pastDay).getTime() : Date.now()) + debtDaysN * 86_400_000) : null;

  // Birinchi to'lov: sotuv kunidan 3 oygacha (server bilan bir xil)
  const baseDay = pastDay ?? toDayKey(new Date());
  const firstDefault = dayToDmy(toDayKey(addInstallmentUnits(fromDayKey(baseDay), 1, payUnit)));
  const firstMax = toDayKey(addInstallmentUnits(fromDayKey(baseDay), FIRST_PAY_MAX_MONTHS, 'month'));
  const firstIso = dmyToIso(firstPay || firstDefault);
  function pickInstUnit(u: InstallmentUnit) {
    if (u === instUnit) return;
    setInstUnit(u);
    setMonths(INSTALLMENT_DEFAULT[u]);
    setFirstPay('');
  }

  const errors = {
    qty: fractional && (fracQty === null || (!allowNeg && fracQty > (picked?.available ?? 0))) ? d.saleNew.errQty : null,
    items: multi && (!(picked && picked.salePrice > 0) || extra.some((l) => { const n = lineQty(l); return n === null || n <= 0 || (l.p.trackQuantity && !allowNeg && n > l.p.available) || !(l.p.salePrice > 0); }))
      ? d.saleNew.errItems : null,
    // Server narxida aksiya/bonus summani kamaytiradi — narx huquqi tekshiruvi serverda
    total: totalN <= 0 ? d.saleNew.errTotal
      : usePricing || (priceReq && !priceErr) ? null
      : baseTotal !== null && preRoundN < baseTotal && !canDiscount ? d.saleNew.errDiscount
      : baseTotal !== null && preRoundN > baseTotal && !canRaise ? (rules.allowPriceChange ? d.saleNew.errRaise : d.saleNew.errPriceOff)
      : null,
    // Promokod yoki bonus server tomonidan rad etildi — tuzatilmaguncha yakunlanmaydi
    pricing: priceErr && !priceErr.network && (promoCode || bonusN > 0) ? priceErr.message : null,
    paid: credit && paidN > totalN ? d.saleNew.errPaid : null,
    months: (pay === 'installment' || partNasiya) && (monthsN < 1 || monthsN > INSTALLMENT_MAX[payUnit]) ? w.bad : null,
    firstPay: pay === 'installment' && !(firstIso && firstIso >= baseDay && firstIso <= firstMax) ? tr(d.saleNew.errFirstPay, { max: dayToDmy(firstMax) }) : null,
    bank: isBank && bankRows.some((r) => !r.bank) ? d.saleNew.errBank : null,
    bankSum: isBank && bankRest < 1 ? d.saleNew.errBankNothing
      : isBank && multiBank && (unallocated !== 0 || bankRows.some((r) => rowAmount(r) < 1)) ? tr(d.saleNew.errBankSum, { sum: fmtMoney(bankRest, { suffix: true }) })
      : null,
    part: isBank && partOn && (partN < 1 || partN >= rest) ? tr(d.saleNew.errPart, { sum: fmtMoney(rest, { suffix: true }) }) : null,
    days: partDebt && (debtDaysN < 1 || debtDaysN > MAX_BANK_DEBT_DAYS) ? d.saleNew.errDays : null,
    // Ro'yxatdan tanlangan mijozning telefoni eski formatda bo'lishi mumkin — tekshirilmaydi
    // Naqdda mijoz ixtiyoriy (server bilan bir xil); kiritilsa — telefon to'g'ri bo'lsin
    name: credit && !customer.name.trim() ? d.saleNew.errName : null,
    phone: !customer.id && (credit || customer.phone.trim()) && !uzPhone9(customer.phone) ? d.saleNew.errPhone : null,
  };
  const show = (k: keyof typeof errors) => (tried ? errors[k] : null);
  const valid = !Object.values(errors).some(Boolean);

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
  function togglePart(on: boolean) {
    setPartOn(on);
    // Bir nechta bankda bo'linmagan qoldiq bo'lsa — mijoz qismi shu summadan boshlanadi
    if (on && !partAmount && multiBank && unallocated > 0) setPartAmount(String(unallocated));
    if (!on) setPartAmount('');
  }
  function pickTerm(key: TermKey) {
    const p = TERM_PRESETS.find((x) => x.key === key);
    if (!p) return;
    setTermUnit(p.unit);
    if (p.unit === 'days') setDebtDays(String(p.n));
    else setMonths(String(p.n));
  }
  async function addBank() {
    const name = newBank.trim();
    if (!name) return;
    setAddingBank(true);
    try {
      const r = await api<{ name: string }>('/api/mobile/banks', { method: 'POST', body: { name } });
      banks.setData((prev) => {
        const list = prev?.banks ?? [];
        return { ...(prev ?? {}), banks: list.includes(r.name) ? list : [...list, r.name].sort((a, b) => a.localeCompare(b)) };
      });
      // Bo'sh qatorga yangi bank darhol tanlanadi
      setBankRows((rows) => {
        const i = rows.findIndex((x) => !x.bank);
        return i >= 0 ? rows.map((x, j) => (j === i ? { ...x, bank: r.name } : x)) : rows;
      });
      setNewBank(''); setBankFormOpen(false);
    } catch (e) {
      Alert.alert(d.common.error, errMsg(e));
    } finally { setAddingBank(false); }
  }

  async function submit() {
    setTried(true);
    if (!picked) { Alert.alert(d.saleNew.pickTitle, d.saleNew.pickMsg); return; }
    if (!valid) return;
    setBusy(true);
    // Narx javobi hali kelmagan — hozir so'raymiz; jami o'zgarsa foydalanuvchi yangi summani ko'rib qayta bosadi
    let priced: PriceQuote | null = usePricing ? fresh : null;
    if (priceReq && !priced && !priceErr) {
      try {
        const data = await fetchPrice(priceReq);
        setQuote({ key: priceKey, data });
        if (data.total !== totalN) {
          setTotal(String(data.total));
          setBusy(false);
          Alert.alert(d.saleNew.failTitle, d.saleNew.priceChanged);
          return;
        }
        priced = data;
      } catch (e) {
        if (!isNetworkError(e)) { setBusy(false); Alert.alert(d.saleNew.failTitle, errMsg(e)); return; }
      }
    }
    if (!saleKey.current) saleKey.current = newClientSaleId();
    const clientSaleId = saleKey.current;
    // Savat: hamma qatorlar items'da (server jamini narxlarga mutanosib bo'ladi); bitta tovar — eski shakl
    const cartItems = multi ? [
      { productId: picked.id, qty: picked.trackQuantity ? saleQty ?? undefined : undefined },
      ...extra.map((l) => ({ productId: l.p.id, qty: l.p.trackQuantity ? lineQty(l) ?? undefined : undefined })),
    ] : null;
    const body = {
      clientSaleId,
      ...(cartItems ? { items: cartItems } : { productId: picked.id }),
      paymentType: pay,
      totalAmount: totalN,
      // Server narxi: aksiya/bonus/yaxlitlash serverda qayta hisoblanadi (farq — 409 priceChanged)
      ...(priced && priceReq ? { pricing: pricingField(priceReq) } : roundingAdj ? { roundingAdjustment: roundingAdj } : {}),
      paidAmount: paidN,
      installmentMonths: pay === 'installment' || partNasiya ? monthsN : undefined,
      ...(pay === 'installment' ? { installmentUnit: instUnit, firstPayAt: firstIso ?? undefined } : {}),
      // Bank krediti: ulushlar, mijoz qismi va uning muddati (server web createSaleAction qoidasini takrorlaydi)
      ...(isBank ? {
        bankParts: bankRows.map((r) => ({ bankName: r.bank, amount: rowAmount(r) })),
        ...(partOn ? { nasiyaAmount: partN, bankTermUnit: unit, debtDays: partDebt ? debtDaysN : undefined } : {}),
      } : {}),
      customerId: customer.id || undefined,
      customerName: customer.name.trim(),
      customerPhone: customer.id ? customer.phone : uzPhoneE164(customer.phone),
      ...(cartItems ? {} : { saleQty: picked.trackQuantity ? saleQty ?? undefined : undefined }),
      notes: notes.trim() || undefined,
      saleDay: pastDay ?? undefined,
      payMethod: paidN > 0 ? method : undefined,
    };
    const offlineQty = picked.trackQuantity ? saleQty ?? 1 : 1;
    // Oflayn navbat har tovarni alohida sotuv qilib yuboradi: savat jami narxlarga mutanosib bo'linadi,
    // har qatorga o'z kaliti (birinchisi — shu sotuv kaliti)
    const offlineLines = [
      { p: picked, qty: offlineQty },
      ...extra.map((l) => ({ p: l.p, qty: l.p.trackQuantity ? lineQty(l) ?? 1 : 1 })),
    ];
    const offlineWeights = offlineLines.map((l) => priceTimesQty(l.p.salePrice, l.qty));
    const offlineTotals = multi ? splitByWeights(offlineWeights, totalN) : [totalN];
    // Yaxlitlash farqi ham qatorlarga bo'linadi (server har qator ulushini tekshiradi)
    const offlineRound = multi ? splitSigned(offlineWeights, roundingAdj) : [roundingAdj];
    /** Naqd sotuv telefondagi navbatga (o'sha kalit bilan — server uni ikki marta yozmaydi) */
    async function saveOffline() {
      // Oflayn navbat sotuvni hozirgi vaqt bilan yozadi — tanlangan kun yo'qolmasin
      if (pastDay) { Alert.alert(d.offline.bannerTitle, d.saleNew.saleDayOnline); return; }
      try {
        for (const [i, l] of offlineLines.entries()) {
          await pos.enqueue({
            clientSaleId: i === 0 ? clientSaleId : newClientSaleId(),
            productId: l.p.id,
            name: l.p.name,
            qty: l.qty,
            unit: l.p.unit ?? null,
            totalAmount: offlineTotals[i],
            ...(offlineRound[i] ? { roundingAdjustment: offlineRound[i] } : {}),
            notes: notes.trim(),
            customerId: customer.id || undefined,
            customerName: customer.name.trim(),
            customerPhone: customer.id ? customer.phone : uzPhoneE164(customer.phone),
          });
        }
        Alert.alert(d.offline.savedTitle, d.offline.savedMsg, [{ text: 'OK', onPress: () => router.back() }]);
      } catch (err) {
        Alert.alert(d.saleNew.failTitle, errMsg(err, d.saleNew.failFallback));
      }
    }
    try {
      // Tarmoq oflayn deb aniqlangan — naqd sotuv serverni kutmasdan navbatga. Aks holda «ulangan, lekin javob yo'q»
      // tarmoqda (balans tugagan, signal yo'q) har sotuv 15 s timeout kutardi. Internet qaytsa navbat o'zi yuboriladi.
      if (pay === 'cash' && method === 'cash' && getNetState() === 'offline') {
        await saveOffline();
        return;
      }
      const r = await api<{ id: string; saleNo: string; totalAmount: number; remainingAmount: number; receiptPath: string | null }>('/api/mobile/sales', { method: 'POST', body });
      // Telefondagi oflayn katalog ham kamaysin — aks holda internet uzilsa sotilgan dona yana «bor» ko'rinadi
      for (const l of offlineLines) void pos.noteSold(l.p.id, l.qty);
      router.replace({
        pathname: '/sale-done',
        params: {
          id: r.id, no: r.saleNo, total: String(r.totalAmount), remaining: String(r.remainingAmount), receipt: r.receiptPath ?? '',
          // Bank krediti: bank qismi alohida; to'liq bank kreditida qoldiq — bank zimmasida (mijoz qarzi emas)
          ...(isBank ? { bank: String(bankTotal), bankOnly: partOn ? '0' : '1' } : {}),
        },
      });
    } catch (e) {
      // Narx/bonus/aksiya limiti shu orada o'zgardi — narx qayta so'raladi, foydalanuvchi yangi summani ko'radi
      if (priced && e instanceof ApiError && e.status === 409 && (e.code === 'priceChanged' || e.code === 'bonusChanged' || e.code === 'promoLimit')) {
        setQuote(null);
        setPriceTick((n) => n + 1);
        Alert.alert(d.saleNew.failTitle, e.code === 'priceChanged' ? d.saleNew.priceChanged : errMsg(e));
        return;
      }
      if (!isNetworkError(e)) {
        Alert.alert(d.saleNew.failTitle, errMsg(e, d.saleNew.failFallback));
        return;
      }
      // Aksiya/bonusli summa oflayn navbatga ketmaydi (oflaynda aksiya/bonus yo'q) — summa narxga qaytadi, qayta bosiladi
      if (priced && (priced.promoTotal > 0 || priced.tierTotal > 0 || priced.bonusUsed > 0)) {
        pos.markOffline();
        Alert.alert(d.offline.bannerTitle, d.saleNew.promoOffline);
        return;
      }
      // Internet yo'q: naqd sotuv telefonda saqlanadi va keyin yuboriladi; qarz/nasiya — yo'q
      pos.markOffline();
      // Oflayn faqat naqd: karta/o'tkazma to'lovini tasdiqlab bo'lmaydi.
      // Timeout — natija noma'lum (server yozgan bo'lishi mumkin); qayta bosish xavfsiz: kalit o'sha (saleKey)
      if (pay !== 'cash' || method !== 'cash') {
        if (e instanceof ApiError && e.kind === 'timeout') Alert.alert(d.saleNew.failTitle, errMsg(e));
        else Alert.alert(d.offline.bannerTitle, d.offline.cashOnly);
        return;
      }
      await saveOffline();
    } finally { setBusy(false); }
  }

  /* ───── 1-qadam: mahsulot tanlash (yoki savatga qo'shish) ───── */
  if (!picked || adding) {
    return (
      <Screen keyboard header={<NavBar backLabel={d.common.cancel} onBack={adding ? () => { setAdding(false); setQ(''); } : undefined} />}>
        <LargeTitle title={adding ? d.saleNew.addItem : d.saleNew.title} subtitle={adding ? d.saleNew.addItemSub : d.saleNew.subtitle} />
        <SearchField
          value={q}
          onChangeText={setQ}
          placeholder={d.saleNew.searchPlaceholder}
          right={<IconButton icon="barcode-outline" label={d.common.scanner} tone="plain" onPress={() => router.push('/scan?mode=pick')} />}
        />
        {listOffline ? (
          <Text style={[s.offline, { color: c.warn }]}>
            {d.offline.bannerTitle}. {tr(d.offline.bannerCatalog, { time: fmtDateTime(pos.catalog?.savedAt) })}
          </Text>
        ) : null}
        {list.loading && list.items.length === 0 ? <Loading />
          : listOffline ? (
            offlineItems.length === 0
              ? <EmptyState icon="search" title={d.saleNew.notFound} message={dq ? tr(d.saleNew.notFoundQ, { q: dq }) : d.saleNew.notFoundEmpty} />
              : (
                <Group>
                  {offlineItems.map((p) => {
                    const ok = p.available > 0;
                    return (
                      <Cell
                        key={p.id}
                        icon="cube"
                        iconColor={ok ? c.sq.b : c.sq.g}
                        title={p.name}
                        subtitle={p.trackQuantity && p.kind !== 'service' ? tr(d.saleNew.leftPcs, { n: qtyWithUnit(p.available, p.unit, d.productFields.units) }) : undefined}
                        right={<AmountColumn amount={fmtMoney(p.salePrice)}>{ok ? null : <Pill label={d.saleNew.notInSale} tone="mut" />}</AmountColumn>}
                        disabled={!ok}
                        onPress={() => choose(p)}
                      />
                    );
                  })}
                </Group>
              )
          )
          : list.error && list.items.length === 0 ? <ErrorState message={listNetErr ? d.offline.noCatalog : list.error} onRetry={list.retry} />
          : list.items.length === 0 ? <EmptyState icon="search" title={d.saleNew.notFound} message={dq ? tr(d.saleNew.notFoundQ, { q: dq }) : d.saleNew.notFoundEmpty} />
          : (
            <Group>
              {list.items.map((p) => {
                // Minus qoldiq yoqiq — qoldig'i tugagan sanaladigan tovar ham sotuvda (server: sellableStatus)
                const ok = (p.status === 'in_stock' && p.available > 0)
                  || (allowNeg && p.trackQuantity && p.kind !== 'service' && p.kind !== 'bundle' && (p.status === 'in_stock' || p.status === 'sold'));
                return (
                  <Cell
                    key={p.id}
                    icon="cube"
                    iconColor={ok ? c.sq.b : c.sq.g}
                    title={p.name}
                    subtitle={p.trackQuantity && p.kind !== 'service' ? tr(d.saleNew.leftPcs, { n: qtyWithUnit(p.available, p.unit, d.productFields.units) }) : undefined}
                    right={<AmountColumn amount={fmtMoney(p.salePrice)}>{ok ? null : <Pill label={d.saleNew.notInSale} tone="mut" />}</AmountColumn>}
                    disabled={!ok}
                    onPress={() => choose(p)}
                  />
                );
              })}
            </Group>
          )}
        {list.loadingMore ? <ActivityIndicator color={c.tint} /> : list.hasMore ? <Button title={d.common.showMore} variant="plain" onPress={list.loadMore} style={{ alignSelf: 'center' }} /> : null}
      </Screen>
    );
  }

  /* ───── 2-qadam: to'lov ───── */
  const left = Math.max(0, totalN - paidN);
  const monthly = pay === 'installment' && monthsN > 0 ? Math.ceil(left / monthsN)
    : partNasiya && monthsN > 0 && partN > 0 ? Math.ceil(partN / monthsN)
    : 0;
  const termPresets = TERM_PRESETS.filter((p) => nasiyaOn || p.unit === 'days');
  const termKey = termPresets.find((p) => p.unit === unit && (p.unit === 'days' ? debtDaysN : monthsN) === p.n)?.key ?? null;

  return (
    <Screen
      keyboard
      header={<NavBar backLabel={d.common.cancel} />}
      footer={<Button title={d.saleNew.finish} value={fmtMoney(totalN)} size="lg" full loading={busy} onPress={submit} />}
    >
      <LargeTitle title={d.saleNew.title} />

      {canBackdate ? (
        <View style={{ gap: 8 }}>
          <Text style={[s.label, { color: c.ink3 }]}>{d.saleNew.saleDay}</Text>
          <DayFilter day={pastDay ?? toDayKey(new Date())} onChange={(v) => setSaleDay(v === toDayKey(new Date()) ? null : v)} />
          {pastDay ? <Text style={[s.hint, { color: c.warn }]}>{tr(d.saleNew.saleDayPast, { date: fmtDate(fromDayKey(pastDay)) })}</Text> : null}
        </View>
      ) : null}

      <Group>
        <Cell
          icon="cube"
          iconColor={c.sq.b}
          title={picked.name}
          subtitle={`${fmtMoney(picked.salePrice, { suffix: true })}${picked.trackQuantity && picked.kind !== 'service' ? tr(d.saleNew.available, { n: qtyWithUnit(picked.available, picked.unit, d.productFields.units) }) : ''}`}
          right={<Button title={d.common.change} size="sm" variant="tinted" onPress={() => setPicked(null)} />}
        />
        {picked.trackQuantity && !fractional ? (
          <Cell title={d.common.qty} right={<Stepper value={qty} onChange={changeQty} min={1} max={maxOf(picked)} />} />
        ) : null}
      </Group>

      {fractional ? (
        <Field
          label={d.common.qty}
          value={qtyText}
          onChangeText={changeQtyText}
          keyboardType="decimal-pad"
          placeholder="1,5"
          suffix={picked.unit ? d.productFields.units[picked.unit] : undefined}
          error={show('qty')}
          hint={d.saleNew.qtyHint}
        />
      ) : null}

      {/* Savat: qo'shimcha tovarlar — har biri alohida sotuv, bitta xarid (chek) */}
      {extra.length > 0 ? (
        <Group header={tr(d.saleNew.cartHeader, { n: extra.length + 1 })} footer={show('items') ?? undefined}>
          {extra.map((l, i) => {
            const frac = l.p.trackQuantity && isFractionalUnit(l.p.unit);
            const n = lineQty(l);
            return (
              <View key={l.p.id}>
                <Cell
                  icon="cube"
                  iconColor={c.sq.b}
                  title={l.p.name}
                  subtitle={`${fmtMoney(l.p.salePrice, { suffix: true })}${n !== null && n > 0 && n !== 1 ? ` × ${fmtQty(n)} = ${fmtMoney(priceTimesQty(l.p.salePrice, n), { suffix: true })}` : ''}`}
                  right={<IconButton icon="close" tone="plain" label={d.saleNew.removeItem} onPress={() => removeLine(i)} />}
                />
                {l.p.trackQuantity && !frac ? (
                  <Cell title={d.common.qty} right={<Stepper value={l.qty} onChange={(v) => updateLine(i, { qty: v })} min={1} max={maxOf(l.p)} />} />
                ) : null}
                {frac ? (
                  <Field
                    label={d.common.qty}
                    value={l.qtyText}
                    onChangeText={(v) => updateLine(i, { qtyText: v.replace(/[^\d.,]/g, '') })}
                    keyboardType="decimal-pad"
                    placeholder="1,5"
                    suffix={l.p.unit ? d.productFields.units[l.p.unit] : undefined}
                  />
                ) : null}
              </View>
            );
          })}
        </Group>
      ) : null}
      {(pay === 'cash' || pay === 'debt') && extra.length + 1 < MAX_ITEMS && picked.salePrice > 0 ? (
        <Button title={d.saleNew.addItem} icon="add" size="sm" variant="tinted" onPress={() => { setQ(''); setAdding(true); }} style={{ alignSelf: 'flex-start' }} />
      ) : null}

      {/* Mijoz — yuqorida: Android'da klaviatura ekranni siqmaydi (edge-to-edge), takliflar klaviatura ustida ko'rinsin */}
      <CustomerPicker value={customer} onChange={(v) => { setCustomer(v); if (v.id !== customer.id) setBonusText(''); }} nameError={show('name')} phoneError={show('phone')} />
      {online ? (
        <View style={s.loyRow}>
          <Button title={d.saleNew.cardScan} icon="card-outline" size="sm" variant="tinted" onPress={() => router.push('/scan?mode=capture')} />
          {shown?.customer && (shown.customer.balance > 0 || shown.customer.cashbackPercent > 0) ? (
            <Text style={[s.hint, { color: c.ink3, flexShrink: 1 }]}>
              {tr(d.saleNew.customerLoyalty, { sum: fmtMoney(shown.customer.balance, { suffix: true }), pct: shown.customer.cashbackPercent })}
            </Text>
          ) : null}
        </View>
      ) : null}

      <View style={{ gap: 8 }}>
        <Text style={[s.label, { color: c.ink3 }]}>{d.saleNew.payType}</Text>
        <SegmentedControl options={(multi ? payTypes.filter((k) => k === 'cash' || k === 'debt') : payTypes).map((k) => ({ key: k, label: payLabels()[k] }))} value={pay} onChange={setPay} />
        {multi && (nasiyaOn || bankOn) ? <Text style={[s.hint, { color: c.ink3 }]}>{d.saleNew.multiPayHint}</Text> : null}
      </View>

      <Field
        label={d.saleNew.amount}
        value={grouped(total)}
        onChangeText={(v) => { setTotal(digits(v)); setTotalEdited(true); }}
        keyboardType="numeric"
        placeholder="0"
        suffix={d.format.currency}
        editable={!priceLocked}
        style={priceLocked ? { color: c.ink2 } : undefined}
        error={show('total')}
        hint={priceLocked ? d.saleNew.priceLocked : undefined}
      />

      {/* Server narxlash: oflaynda yoki qo'lda summada aksiya/bonus yo'q — ogohlantirish */}
      {!online && picked.salePrice > 0 ? <Text style={[s.hint, { color: c.warn }]}>{d.saleNew.promoOffline}</Text> : null}
      {online && totalEdited && cartOk ? (
        <View style={s.loyRow}>
          <Text style={[s.hint, { color: c.ink3, flexShrink: 1 }]}>{d.saleNew.manualNoPromo}</Text>
          <Button title={d.saleNew.resetPrice} size="sm" variant="gray" onPress={() => setTotalEdited(false)} />
        </View>
      ) : null}
      {priceReq || promoCode ? (
        <Field
          label={d.saleNew.promoCode}
          value={promoCode || promoInput}
          onChangeText={(v) => { setPromoCode(''); setPromoInput(v.toUpperCase()); }}
          placeholder={d.saleNew.promoCodePh}
          autoCapitalize="characters"
          maxLength={40}
          editable={!promoCode}
          error={priceErr?.code?.startsWith('code') ? priceErr.message : null}
          right={promoCode
            ? <Button title={d.saleNew.promoClear} size="sm" variant="gray" onPress={() => { setPromoCode(''); setPromoInput(''); }} />
            : promoInput.trim() ? <Button title={d.saleNew.promoApply} size="sm" variant="tinted" onPress={() => setPromoCode(promoInput.trim())} /> : undefined}
        />
      ) : null}
      {priceReq && shown?.customer && shown.redeemEnabled && (shown.customer.balance > 0 || bonusN > 0) ? (
        <Field
          label={d.saleNew.bonusLabel}
          value={grouped(bonusText)}
          onChangeText={(v) => setBonusText(digits(v))}
          keyboardType="numeric"
          placeholder="0"
          suffix={d.format.currency}
          error={priceErr?.code?.startsWith('bonus') ? priceErr.message : null}
          hint={tr(d.saleNew.bonusHint, { bal: fmtMoney(shown.customer.balance, { suffix: true }), max: fmtMoney(shown.bonusMax, { suffix: true }) })}
          right={shown.bonusMax > 0 ? <Button title={d.saleNew.bonusAll} size="sm" variant="tinted" onPress={() => setBonusText(String(shown.bonusMax))} /> : undefined}
        />
      ) : null}

      {credit ? (
        <Field
          label={isBank ? d.saleNew.bankDown : pay === 'installment' ? d.saleNew.down : d.saleNew.paidNow}
          value={grouped(paid)}
          onChangeText={(v) => setPaid(digits(v))}
          keyboardType="numeric"
          placeholder="0"
          suffix={d.format.currency}
          error={show('paid')}
        />
      ) : null}

      {pay === 'cash' || paidN > 0 ? (
        <View style={{ gap: 8 }}>
          <Text style={[s.label, { color: c.ink3 }]}>{d.saleNew.payMethod}</Text>
          <Chips options={PAY_METHODS.map((m) => ({ key: m, label: payMethodLabel(m) }))} value={method} onChange={setMethod} />
        </View>
      ) : null}

      {isBank ? (
        <View style={{ gap: 10 }}>
          <Text style={[s.label, { color: c.ink3 }]}>{multiBank ? d.saleNew.banks : d.saleNew.bank}</Text>
          {banks.error && !banks.data ? <InlineError message={banks.error} onRetry={banks.retry} />
            : !banks.data ? <Loading />
            : (
              <>
                {bankList.length === 0 ? <Text style={[s.hint, { color: c.ink3 }]}>{d.saleNew.noBanks}</Text> : null}
                {bankList.length > 0 && bankRows.map((r, i) => (
                  <View key={i} style={[s.bankRow, { backgroundColor: c.fill2 }]}>
                    {/* Bir bank ikki qatorda tanlanmasin */}
                    <Chips
                      options={bankList.filter((b) => b === r.bank || !bankRows.some((x, j) => j !== i && x.bank === b)).map((b) => ({ key: b, label: b }))}
                      value={r.bank || null}
                      onChange={(b) => updateBankRow(i, { bank: b })}
                    />
                    {multiBank ? (
                      <Field
                        label={tr(d.saleNew.bankAmount, { n: i + 1 })}
                        value={grouped(r.amount)}
                        onChangeText={(v) => updateBankRow(i, { amount: digits(v) })}
                        keyboardType="numeric"
                        placeholder="0"
                        suffix={d.format.currency}
                        right={<IconButton icon="close" tone="plain" label={d.saleNew.removeBank} onPress={() => removeBankRow(i)} />}
                      />
                    ) : null}
                  </View>
                ))}
                {show('bank') ? <Text style={[s.hint, { color: c.bad }]}>{show('bank')}</Text> : null}
                {bankList.length > 0 ? (
                  <Text style={[s.hint, { color: show('bankSum') ? c.bad : multiBank && unallocated === 0 ? c.ok : c.ink3 }]}>
                    {show('bankSum')
                      ?? (multiBank
                        ? unallocated === 0 ? d.saleNew.bankAllocated
                          : unallocated > 0 ? tr(d.saleNew.bankUnallocated, { sum: fmtMoney(unallocated, { suffix: true }) })
                          : tr(d.saleNew.bankOver, { sum: fmtMoney(-unallocated, { suffix: true }) })
                        : tr(d.saleNew.bankSingleHint, { sum: fmtMoney(Math.max(0, bankRest), { suffix: true }) }))}
                  </Text>
                ) : null}
                <View style={s.bankActions}>
                  {bankRows.length < Math.min(MAX_BANK_PARTS, bankList.length) ? (
                    <Button title={d.saleNew.addBankRow} icon="add" size="sm" variant="tinted" onPress={addBankRow} />
                  ) : null}
                  {banks.data?.canAdd && !bankFormOpen ? (
                    <Button title={d.saleNew.newBank} icon="add" size="sm" variant="gray" onPress={() => setBankFormOpen(true)} />
                  ) : null}
                  {!partOn ? <Button title={d.saleNew.partAdd} icon="add" size="sm" variant="gray" onPress={() => togglePart(true)} /> : null}
                </View>
                {bankFormOpen ? (
                  <Field
                    label={d.saleNew.newBank}
                    value={newBank}
                    onChangeText={setNewBank}
                    placeholder={d.saleNew.newBankPh}
                    autoFocus
                    returnKeyType="done"
                    onSubmitEditing={addBank}
                    right={<Button title={d.saleNew.addBank} size="sm" variant="tinted" loading={addingBank} onPress={addBank} />}
                  />
                ) : null}
              </>
            )}
        </View>
      ) : null}

      {isBank && partOn ? (
        <View style={{ gap: 8 }}>
          <Field
            label={d.saleNew.partLabel}
            value={grouped(partAmount)}
            onChangeText={(v) => setPartAmount(digits(v))}
            keyboardType="numeric"
            placeholder="0"
            suffix={d.format.currency}
            error={show('part')}
            hint={partDebt ? tr(d.saleNew.partDebtHint, { date: partDue ? fmtDate(partDue) : '—' }) : d.saleNew.partNasiyaHint}
            right={<IconButton icon="close" tone="plain" label={d.saleNew.partRemove} onPress={() => togglePart(false)} />}
          />
          <Text style={[s.label, { color: c.ink3 }]}>{d.saleNew.partTerm}</Text>
          <Chips options={termPresets.map((p) => ({ key: p.key, label: d.saleNew.termPresets[p.key] }))} value={termKey} onChange={pickTerm} />
          {nasiyaOn ? (
            <SegmentedControl
              options={[{ key: 'days', label: d.saleNew.unitDays }, { key: 'months', label: d.saleNew.unitMonths }]}
              value={unit}
              onChange={setTermUnit}
            />
          ) : null}
          {partDebt ? (
            <Field value={debtDays} onChangeText={(v) => setDebtDays(digits(v).slice(0, 3))} keyboardType="numeric" placeholder={d.saleNew.otherTerm} suffix={d.saleNew.daySuffix} error={show('days')} />
          ) : (
            <Field value={months} onChangeText={(v) => setMonths(digits(v).slice(0, 2))} keyboardType="numeric" placeholder={d.saleNew.otherTerm} suffix={d.saleNew.monthSuffix} error={show('months')} />
          )}
        </View>
      ) : null}

      {pay === 'installment' ? (
        <View style={{ gap: 8 }}>
          <Text style={[s.label, { color: c.ink3 }]}>{d.saleNew.schedule}</Text>
          <SegmentedControl options={INSTALLMENT_UNITS.map((u) => ({ key: u, label: d.installment[u].name }))} value={instUnit} onChange={pickInstUnit} />
          <Text style={[s.label, { color: c.ink3 }]}>{d.saleNew.term}</Text>
          <Chips options={INSTALLMENT_PRESETS[instUnit].map((m) => ({ key: m, label: tr(w.count, { n: m }) }))} value={INSTALLMENT_PRESETS[instUnit].includes(monthsN) ? monthsN : null} onChange={(m) => setMonths(String(m))} />
          <Field value={months} onChangeText={(v) => setMonths(digits(v).slice(0, instUnit === 'day' ? 3 : 2))} keyboardType="numeric" placeholder={d.saleNew.otherTerm} suffix={w.suffix} error={show('months')} />
          <Field label={d.saleNew.firstPay} value={firstPay || firstDefault} onChangeText={(v) => setFirstPay(maskDmy(v))} keyboardType="numeric" maxLength={10} error={show('firstPay')} />
        </View>
      ) : null}

      <Field label={d.common.noteOptional} value={notes} onChangeText={setNotes} placeholder={d.saleNew.notesPlaceholder} />

      <Group header={d.saleNew.summary} footer={pricePending ? d.saleNew.priceChecking : show('pricing') ?? undefined}>
        {usePricing && fresh && (fresh.promoTotal > 0 || fresh.tierTotal > 0 || fresh.bonusUsed > 0) ? (
          <>
            <Cell title={d.saleNew.subtotal} value={fmtMoney(fresh.subtotal, { suffix: true })} />
            {fresh.promos.map((p) => <Cell key={p.name} title={p.name} value={`−${fmtMoney(p.amount, { suffix: true })}`} valueColor={c.ok} />)}
            {fresh.tierTotal > 0 ? <Cell title={tr(d.saleNew.tier, { pct: fresh.tierPercent })} value={`−${fmtMoney(fresh.tierTotal, { suffix: true })}`} valueColor={c.ok} /> : null}
            {fresh.bonusUsed > 0 ? <Cell title={d.saleNew.bonusPaid} value={`−${fmtMoney(fresh.bonusUsed, { suffix: true })}`} valueColor={c.tint} /> : null}
          </>
        ) : null}
        {shownRounding ? <Cell title={d.saleNew.rounding} value={`${shownRounding > 0 ? '+' : '−'}${fmtMoney(Math.abs(shownRounding), { suffix: true })}`} /> : null}
        <Cell title={d.common.total} value={fmtMoney(totalN, { suffix: true })} valueStrong />
        {credit ? <Cell title={d.saleNew.payNow} value={fmtMoney(paidN, { suffix: true })} valueColor={c.ok} /> : null}
        {isBank ? <Cell title={d.saleNew.toBank} value={fmtMoney(Math.max(0, bankTotal), { suffix: true })} valueColor={c.tint} /> : null}
        {isBank && partOn ? <Cell title={d.saleNew.partLabel} value={fmtMoney(partN, { suffix: true })} valueColor={c.bad} /> : null}
        {partDue ? <Cell title={d.saleNew.dueBy} value={fmtDate(partDue)} /> : null}
        {credit && !isBank ? <Cell title={d.common.remaining} value={fmtMoney(left, { suffix: true })} valueColor={left > 0 ? c.bad : c.ok} /> : null}
        {monthly > 0 ? <Cell title={w.approx} right={<Text style={[s.gold, tabular, { color: c.gold }]}>{fmtMoney(monthly, { suffix: true })}</Text>} /> : null}
      </Group>
    </Screen>
  );
}

const s = StyleSheet.create({
  label: { fontSize: 13, fontWeight: '500' },
  offline: { fontSize: 13, fontWeight: '500', lineHeight: 18 },
  gold: { fontSize: 15, fontWeight: '600' },
  hint: { fontSize: 13, fontWeight: '500', lineHeight: 18 },
  bankRow: { gap: 10, padding: 12, borderRadius: 16 },
  bankActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  loyRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 },
});
