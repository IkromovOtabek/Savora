'use client';

import { matchesWords, searchWords } from '@/lib/textSearch';
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { posSaleAction, type PosDone } from '@/app/actions/pos';
import { PosDoneModal, PosPayModal, type PosPayment } from './PosCheckout';
import PosScanButton from './PosScanButton';
import { DISCOUNT_PRESETS, POS_HANDOFF_KEY, allocateDiscount, discountAmount, percentOff, priceAfterPercent, unitPriceFor, type DiscountKind, type PosHandoff } from '@/lib/posCart';
import { fmtMoney } from '@/lib/format';
import { toast } from '@/lib/toast';
import Icon from '@/components/icons/Icon';
import { useDict } from '@/lib/i18n/client';
import { qtyWithUnit, tr } from '@/lib/i18n/fmt';
import { addQty, fmtQty, isFractionalUnit, parseQty, priceTimesQty, qtyStep } from '@/lib/qty';
import type { ProductUnit } from '@/lib/businessTypes';
import type { PayMethod } from '@/lib/payMethods';
import { topCategoryChips, type CategoryItem } from '@/lib/productCatalog';
import { isExpiredOn, isMarkingCode, localDateKey, parseGs1, type Gs1Code } from '@/lib/gs1';
import { markingNeed, markingShortfall, productMatchesGtin, type MarkingMode } from '@/lib/marking';
import { codeMatches } from '@/lib/scanCode';
import './styles/pos.css';

export interface PosProduct {
  id: string;
  name: string;
  /** IMEI / shtrix-kod / mahsulot kodi — skaner va qidiruv uchun */
  codes: string[];
  salePrice: number;
  wholesalePrice?: number;
  tracked: boolean;
  available: number;
  /** O'lchov birligi: kg/m… — miqdor kasr bo'lishi mumkin (savatchada qo'lda kiritiladi) */
  unit?: ProductUnit | null;
  /** Turkum — kassada turkum bo'yicha tez tanlash uchun */
  categoryId?: string;
  /** Xizmatda qoldiq ko'rsatilmaydi (cheklovsiz) */
  service?: boolean;
  /** Markirovkali tovar — har donaga DataMatrix kodi skanerlanadi (lib/marking.ts) */
  marked?: boolean;
  /** Mahsulot rasmi — kartochkada; bo'lmasa bosh harflar */
  photo?: string;
}

/** Savatcha qatoriga skanerlangan markirovka kodi: kanonik kod, takror kaliti, seriya (ko'rsatish uchun) */
interface CartMark { code: string; key: string; serial: string }

/** qtyText — kasrli birlikda kiritilayotgan matn ("1,5"); yaroqsiz bo'lsa qty o'zgarmaydi, to'lov o'chadi */
interface CartLine { id: string; qty: number; price: string; qtyText?: string; marks?: CartMark[] }
/** Ochiq chek: «Chek 1», «Chek 2»… — bir vaqtda bir nechta xaridor (faqat shu qurilmada saqlanadi) */
interface Check {
  id: string;
  no: number;
  at: number;
  lines: CartLine[];
  wholesale: boolean;
  discountKind: DiscountKind;
  discountValue: string;
  customerName: string;
  customerPhone: string;
  note: string;
}
type Panel = 'customer' | 'discount' | 'more' | null;

/** Tovar to'rida birdaniga chiziladigan kartochkalar ("Yana ko'rsatish" bilan ko'payadi) */
const GRID_PAGE = 120;
const MAX_CHECKS = 20;
/** Pistolet skaner rejimi — kassir tanlovi qurilmada eslab qolinadi */
const GUN_KEY = 'savora_pos_scanner';
/** Pastki paneldagi tez to'lov tugmalari (qolganlari — to'lov oynasida) */
const QUICK_METHODS: { m: PayMethod; glyph?: string }[] = [{ m: 'cash' }, { m: 'uzcard', glyph: 'U' }, { m: 'humo', glyph: 'H' }];

function emptyCheck(no: number): Check {
  return { id: `${Date.now()}-${no}`, no, at: Date.now(), lines: [], wholesale: false, discountKind: 'percent', discountValue: '', customerName: '', customerPhone: '', note: '' };
}

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
function writeJson(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* xotira yo'q — shu sessiyada qoladi */ }
}

/** Saqlangan cheklar; eski «Kechiktirilganlar» (parked) ro'yxati bir marta cheklarga ko'chiriladi */
function loadChecks(storageKey: string): Check[] {
  const saved = readJson<Check[]>(`${storageKey}:checks`);
  if (Array.isArray(saved) && saved.length) return saved.slice(0, MAX_CHECKS);
  const parked = readJson<Omit<Check, 'no'>[]>(storageKey);
  const list: Check[] = Array.isArray(parked) ? parked.slice(0, MAX_CHECKS - 1).map((x, i) => ({ ...x, no: i + 2 })) : [];
  return [emptyCheck(1), ...list];
}

/** Matn maydonida yozilayotgan bo'lsa — klaviatura tugmalari ishlamaydi */
function isTyping(el: EventTarget | null): boolean {
  const t = el as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}

/** Rasm yo'q tovar — nomidan bosh harflar va barqaror rang */
function Thumb({ p, small }: { p: PosProduct; small?: boolean }) {
  const cls = `pos-thumb${small ? ' pos-thumb--sm' : ''}`;
  if (p.photo) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={p.photo} alt="" className={`${cls} pos-thumb--img`} loading="lazy" />;
  }
  let h = 0;
  for (let i = 0; i < p.name.length; i++) h = (h * 31 + p.name.charCodeAt(i)) % 360;
  const letters = p.name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return <span className={cls} style={{ '--pos-hue': h } as React.CSSProperties} aria-hidden="true">{letters}</span>;
}

export default function PosScreen({ products, categories = [], canDiscount, canEditPrice, noShift, storageKey, shopName, canInstallment = false, markingMode = 'warn' }: {
  products: PosProduct[];
  /** Do'kon sozlamasi: warn — kodsiz ham sotiladi (ogohlantirish), require — kod skanerlanmaguncha to'lov yo'q */
  markingMode?: MarkingMode;
  /** «Nasiya» moduli — naqd yetmaganda qoldiqni nasiyaga o'tkazish (bitta tovarda) */
  canInstallment?: boolean;
  categories?: CategoryItem[];
  canDiscount: boolean;
  canEditPrice: boolean;
  noShift: boolean;
  storageKey: string;
  shopName: string;
}) {
  const d = useDict();
  const k = d.sales.pos;
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('');
  const [hit, setHit] = useState(0);
  const [limit, setLimit] = useState(GRID_PAGE);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [sel, setSel] = useState(-1);
  const [wholesale, setWholesale] = useState(false);
  const [discountKind, setDiscountKind] = useState<DiscountKind>('percent');
  const [discountValue, setDiscountValue] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [note, setNote] = useState('');
  // Ochiq cheklar: faol chekning joriy holati yuqoridagi state'larda, qolganlari shu ro'yxatda
  const [checks, setChecks] = useState<Check[]>([]);
  const [activeId, setActiveId] = useState('');
  const [panel, setPanel] = useState<Panel>(null);
  const [favs, setFavs] = useState<Set<string>>(new Set());
  // Oxirgi yakunlangan sotuv — kassa chekini chop etish uchun
  const [lastSaleIds, setLastSaleIds] = useState<string[]>([]);
  // To'lov oynasi (tanlangan tez usul bilan) va sotuvdan keyingi muvaffaqiyat oynasi
  const [payMethod, setPayMethod] = useState<PayMethod | null>(null);
  const [done, setDone] = useState<PosDone | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const customerRef = useRef<HTMLInputElement>(null);
  const discountRef = useRef<HTMLInputElement>(null);
  const favKey = `${storageKey}:favs`;

  const loadCheck = useCallback((c: Check) => {
    setCart(c.lines); setWholesale(c.wholesale); setDiscountKind(c.discountKind); setDiscountValue(c.discountValue);
    setCustomerName(c.customerName); setCustomerPhone(c.customerPhone); setNote(c.note); setSel(-1);
  }, []);

  useEffect(() => {
    const list = loadChecks(storageKey);
    setChecks(list);
    setActiveId(list[0].id);
    loadCheck(list[0]);
    const f = readJson<string[]>(`${storageKey}:favs`);
    if (Array.isArray(f)) setFavs(new Set(f));
  }, [storageKey, loadCheck]);
  const [gun, setGun] = useState(false);
  useEffect(() => { try { setGun(localStorage.getItem(GUN_KEY) === '1'); } catch { /* xotira yo'q */ } }, []);
  useEffect(() => { searchRef.current?.focus(); }, []);

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  // Faol chek joriy holati bilan — tablar, saqlash va almashtirish shu ro'yxatdan
  const allChecks = useMemo(() => checks.map((c) => (c.id === activeId
    ? { ...c, lines: cart, wholesale, discountKind, discountValue, customerName, customerPhone, note }
    : c)), [checks, activeId, cart, wholesale, discountKind, discountValue, customerName, customerPhone, note]);
  const activeNo = allChecks.find((c) => c.id === activeId)?.no ?? 1;

  // Har o'zgarishda qurilmaga yoziladi — sahifa yangilansa ham cheklar yo'qolmaydi
  useEffect(() => { if (activeId) writeJson(`${storageKey}:checks`, allChecks); }, [allChecks, activeId, storageKey]);

  // Faqat mahsuloti bor yuqori darajadagi turkumlar chip bo'lib chiqadi (ichki turkumlari bilan)
  const catChips = useMemo(
    () => topCategoryChips(categories, new Set(products.flatMap((p) => (p.categoryId ? [p.categoryId] : [])))),
    [categories, products],
  );
  const catIds = useMemo(() => catChips.find((c) => c.id === cat)?.ids ?? null, [catChips, cat]);

  // Tovar to'ri: turkum / sevimlilar / qidiruv bo'yicha (sevimlilar oldinda)
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const words = searchWords(q);
    const list = products
      .filter((p) => cat !== '★' || favs.has(p.id))
      .filter((p) => !catIds || (p.categoryId && catIds.has(p.categoryId)))
      .filter((p) => !q || matchesWords([p.name], words) || (!/\s/.test(q) && p.codes.some((c) => c.toLowerCase().includes(q))));
    return favs.size && !q ? [...list.filter((p) => favs.has(p.id)), ...list.filter((p) => !favs.has(p.id))] : list;
  }, [query, products, catIds, cat, favs]);
  const grid = filtered.slice(0, limit);
  const searching = query.trim() !== '';
  useEffect(() => { setLimit(GRID_PAGE); }, [query, cat]);

  const toggleFav = useCallback((id: string) => {
    setFavs((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      writeJson(favKey, [...next]);
      return next;
    });
  }, [favKey]);

  // Savatcha qatorlari — narx va jami (server bilan bir xil qoida)
  const rows = useMemo(() => cart.flatMap((line) => {
    const p = byId.get(line.id);
    if (!p) return [];
    const base = unitPriceFor(p, wholesale);
    const custom = Number(line.price) || 0;
    const needsPrice = base <= 0;
    // Qator narxi: arzonroq — «Chegirma» huquqi bilan, qimmatroq — «Narxni o'zgartirish» bilan
    const canLower = canEditPrice || canDiscount;
    const priceOver = !needsPrice && custom > base && !canEditPrice;
    const unit = needsPrice || (canLower && custom > 0 && !priceOver) ? custom : base;
    const off = needsPrice ? 0 : percentOff(base, unit);
    const fractional = p.tracked && isFractionalUnit(p.unit);
    const badQty = fractional && line.qtyText !== undefined && parseQty(line.qtyText, p.unit) === null;
    // Markirovka: har donaga bitta kod (kasrli birlikda — qatorga bitta)
    const marks = line.marks ?? [];
    const need = p.marked ? markingNeed(line.qty, p.unit) : marks.length;
    const missing = p.marked ? markingShortfall(line.qty, p.unit, marks.length) : 0;
    return [{ line, p, base, unit, off, priceOver, needsPrice, fractional, badQty, marks, need, missing, isWholesale: wholesale && !!p.wholesalePrice, total: priceTimesQty(unit, line.qty) }];
  }), [cart, byId, wholesale, canEditPrice, canDiscount]);

  const subtotal = rows.reduce((s, r) => s + r.total, 0);
  const discount = canDiscount ? discountAmount(subtotal, { kind: discountKind, value: Number(discountValue) || 0 }) : 0;
  const total = subtotal - discount;
  const missingPrice = rows.some((r) => r.unit <= 0 || r.badQty || r.priceOver);
  // Yetishmagan markirovka kodlari: majburiy rejimda to'lov yopiq, aks holda ogohlantirish
  const markMissing = rows.reduce((s, r) => s + r.missing, 0);
  const markBlocked = markingMode === 'require' && markMissing > 0;
  const inCart = useMemo(() => new Map(cart.map((l) => [l.id, l.qty])), [cart]);

  const add = useCallback((p: PosProduct) => {
    setCart((prev) => {
      const i = prev.findIndex((l) => l.id === p.id);
      if (i >= 0) {
        if (!p.tracked || prev[i].qty >= p.available) return prev; // dona mahsulot — bitta, qoldiqdan oshmaydi
        const next = [...prev];
        next[i] = { ...next[i], qty: Math.min(p.available, addQty(next[i].qty, 1)), qtyText: undefined };
        setSel(i);
        return next;
      }
      if (p.tracked && p.available <= 0) return prev;
      setSel(prev.length);
      // Kasrli birlikda qoldiq 1 dan kam bo'lishi mumkin (0,4 kg) — boricha
      return [...prev, { id: p.id, qty: p.tracked ? Math.min(1, p.available) : 1, price: '' }];
    });
    setQuery('');
    setHit(0);
  }, []);

  /**
   * Markirovka kodi (GS1 DataMatrix): GTIN bo'yicha tovar topiladi, kod qatorga bog'lanadi — avval kodsiz donalarga,
   * keyin miqdor +1. Bir kod savatchada ikki marta bo'lmaydi; muddati o'tgan — majburiy rejimda qo'shilmaydi.
   */
  const addMarked = useCallback((c: Gs1Code & { serial: string; key: string }) => {
    setQuery('');
    setHit(0);
    const p = products.find((x) => productMatchesGtin(x.codes, c.gtin));
    if (!p) { toast(tr(k.markNoProduct, { gtin: c.gtin }), 'error'); return; }
    if (cart.some((l) => l.marks?.some((m) => m.key === c.key))) { toast(k.markDup, 'error'); return; }
    if (c.expiry && isExpiredOn(c.expiry, localDateKey())) {
      const date = c.expiry.split('-').reverse().join('.');
      if (markingMode === 'require') { toast(tr(k.markExpired, { date }), 'error'); return; }
      if (!window.confirm(tr(k.markExpiredConfirm, { date }))) return;
    }
    const mark: CartMark = { code: c.normalized, key: c.key, serial: c.serial };
    const i = cart.findIndex((l) => l.id === p.id);
    if (i < 0) {
      setCart([...cart, { id: p.id, qty: p.tracked ? Math.min(1, p.available) : 1, price: '', marks: [mark] }]);
      setSel(cart.length);
      return;
    }
    const l = cart[i];
    const marks = l.marks ?? [];
    const next = [...cart];
    if (marks.length < markingNeed(l.qty, p.unit)) {
      next[i] = { ...l, marks: [...marks, mark] };
    } else {
      const max = p.tracked ? p.available : 1;
      if (l.qty >= max || isFractionalUnit(p.unit)) { toast(tr(k.markNoStock, { name: p.name }), 'error'); return; }
      next[i] = { ...l, qty: Math.min(max, addQty(l.qty, 1)), qtyText: undefined, marks: [...marks, mark] };
    }
    setCart(next);
    setSel(i);
  }, [products, cart, markingMode, k.markNoProduct, k.markDup, k.markExpired, k.markExpiredConfirm, k.markNoStock]);

  /**
   * GS1 kod: markirovka kodi (seriyali) — addMarked; seriyasiz GS1 (qutidagi GS1-128) — GTIN bo'yicha oddiy qo'shish.
   * true — kod GS1 sifatida ishlandi.
   */
  const handleGs1 = useCallback((raw: string): boolean => {
    const g = parseGs1(raw);
    if (!g) return false;
    if (isMarkingCode(g)) { addMarked(g); return true; }
    const p = products.find((x) => productMatchesGtin(x.codes, g.gtin));
    if (!p) return false;
    add(p);
    return true;
  }, [products, add, addMarked]);

  /** Skanerlangan kod: aniq mos tovar savatchaga, topilmasa — xabar */
  const addByCode = useCallback((code: string) => {
    const q = code.trim().toLowerCase();
    if (!q) return;
    if (handleGs1(code)) { searchRef.current?.focus(); return; }
    // Klaviatura kirill tartibida qolgan bo'lsa ham (ЗКВ-… → PRD-…) — lib/scanCode.ts
    const p = products.find((x) => codeMatches(x.codes, code));
    if (p) add(p);
    else { toast(tr(k.scanNotFound, { code: code.trim() }), 'error'); setQuery(''); }
    searchRef.current?.focus();
  }, [products, add, handleGs1, k.scanNotFound]);

  const setGunMode = useCallback((on: boolean) => {
    setGun(on);
    try { if (on) localStorage.setItem(GUN_KEY, '1'); else localStorage.removeItem(GUN_KEY); } catch { /* xotira yo'q */ }
    if (on) searchRef.current?.focus();
  }, []);

  const changeQty = useCallback((i: number, delta: number) => {
    setCart((prev) => prev.flatMap((l, idx) => {
      if (idx !== i) return [l];
      const p = byId.get(l.id);
      const max = p?.tracked ? p.available : 1;
      const qty = Math.min(max, addQty(l.qty, delta));
      if (qty <= 0) return [];
      // Miqdor kamaysa — oxirgi skanerlangan kodlar ham olib tashlanadi (kod soni donadan oshmaydi)
      const need = markingNeed(qty, p?.unit);
      const marks = l.marks && l.marks.length > need ? l.marks.slice(0, need) : l.marks;
      return [{ ...l, qty, qtyText: undefined, marks }];
    }));
  }, [byId]);

  /** Kasrli birlikda miqdorni qo'lda kiritish: yaroqli bo'lsa qoldiqqacha cheklanadi */
  const typeQty = useCallback((i: number, text: string) => {
    setCart((prev) => prev.map((l, idx) => {
      if (idx !== i) return l;
      const p = byId.get(l.id);
      const n = parseQty(text, p?.unit);
      return n === null ? { ...l, qtyText: text } : { ...l, qty: Math.min(p?.available ?? n, n), qtyText: text };
    }));
  }, [byId]);

  const removeLine = useCallback((i: number) => {
    setCart((prev) => prev.filter((_, idx) => idx !== i));
    setSel((s) => Math.max(-1, Math.min(s, cart.length - 2)));
  }, [cart.length]);

  const resetSale = useCallback(() => {
    setCart([]); setSel(-1); setDiscountValue(''); setDiscountKind('percent');
    setCustomerName(''); setCustomerPhone(''); setNote(''); setWholesale(false);
  }, []);

  const clearCart = useCallback(() => {
    if (!cart.length || !window.confirm(k.clearConfirm)) return;
    resetSale();
    searchRef.current?.focus();
  }, [cart.length, resetSale, k.clearConfirm]);

  // ── Cheklar ──
  const switchCheck = useCallback((id: string) => {
    if (id === activeId) return;
    const target = allChecks.find((c) => c.id === id);
    if (!target) return;
    setChecks(allChecks);
    setActiveId(id);
    loadCheck({ ...target, lines: target.lines.filter((l) => byId.has(l.id)) }); // qoldig'i tugaganlar tushadi
    setPanel(null);
    searchRef.current?.focus();
  }, [activeId, allChecks, loadCheck, byId]);

  const addCheck = useCallback(() => {
    if (allChecks.length >= MAX_CHECKS) return;
    const c = emptyCheck(Math.max(0, ...allChecks.map((x) => x.no)) + 1);
    setChecks([...allChecks, c]);
    setActiveId(c.id);
    loadCheck(c);
    setPanel(null);
    searchRef.current?.focus();
  }, [allChecks, loadCheck]);

  /** Chekni yopish; faol bo'lsa — qo'shnisiga o'tiladi, hammasi yopilsa yangi «Chek 1» */
  const dropCheck = useCallback((id: string, ask = true) => {
    const c = allChecks.find((x) => x.id === id);
    if (!c) return;
    if (ask && c.lines.length && !window.confirm(k.closeCheckConfirm)) return;
    const idx = allChecks.indexOf(c);
    const rest = allChecks.filter((x) => x.id !== id);
    const list = rest.length ? rest : [emptyCheck(1)];
    setChecks(list);
    if (id === activeId) {
      const next = list[Math.min(idx, list.length - 1)];
      setActiveId(next.id);
      loadCheck(next);
    }
  }, [allChecks, activeId, loadCheck, k.closeCheckConfirm]);

  const canPay = cart.length > 0 && !pending && !missingPrice && total > 0 && !markBlocked;
  const openPay = useCallback((m: PayMethod = 'cash') => { if (canPay) { setPanel(null); setPayMethod(m); } }, [canPay]);

  const pay = useCallback((payment: PosPayment) => {
    if (!cart.length || pending || missingPrice || markBlocked) return;
    const paidCheck = activeId;
    startTransition(async () => {
      const res = await posSaleAction({
        lines: rows.map((r) => ({
          productId: r.p.id,
          qty: r.line.qty,
          price: r.needsPrice || r.unit !== r.base ? r.unit : undefined,
          ...(r.marks.length ? { markingCodes: r.marks.map((m) => m.code) } : {}),
        })),
        wholesale,
        discount: { kind: discountKind, value: canDiscount ? Number(discountValue) || 0 : 0 },
        customerName: customerName.trim() || undefined,
        customerPhone: customerPhone.trim() || undefined,
        note: note.trim() || undefined,
        payment,
      });
      if (res?.success) {
        setLastSaleIds(res.saleIds ?? []);
        setPayMethod(null);
        if (res.done) setDone(res.done); else toast(res.success, 'success');
        // To'langan chek yopiladi (yolg'iz bo'lsa — tozalanadi)
        if (allChecks.length > 1) dropCheck(paidCheck, false); else resetSale();
        router.refresh();
        searchRef.current?.focus();
      } else if (res?.error) {
        toast(res.error, 'error');
      }
    });
  }, [cart.length, pending, missingPrice, markBlocked, activeId, rows, wholesale, discountKind, discountValue, canDiscount, canEditPrice, customerName, customerPhone, note, allChecks.length, dropCheck, resetSale, router]);

  /** «Nasiya / bank krediti»: savatcha va mijoz sotuv formasiga o'tadi — IMEI qayta kiritilmaydi */
  const handOff = useCallback(() => {
    if (!rows.length) return;
    const h: PosHandoff = {
      at: Date.now(),
      lines: rows.map((r) => ({ id: r.p.id, qty: r.line.qty })),
      total,
      customerName: customerName.trim() || undefined,
      customerPhone: customerPhone.trim() || undefined,
      note: note.trim() || undefined,
    };
    try { sessionStorage.setItem(POS_HANDOFF_KEY, JSON.stringify(h)); } catch { /* xotira yo'q — forma bo'sh ochiladi */ }
  }, [rows, total, customerName, customerPhone, note]);

  const openPanel = useCallback((p: Exclude<Panel, null>) => {
    setPanel(p);
    requestAnimationFrame(() => (p === 'customer' ? customerRef : p === 'discount' ? discountRef : null)?.current?.focus());
  }, []);

  // Klaviatura: / qidiruv · J mijoz · K chegirma · L to'lash · O yangi chek · ↑↓ qator · +/− son · Delete
  useEffect(() => {
    if (payMethod || done) return; // oyna ochiq — o'z tugmalari bor
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') { (document.activeElement as HTMLElement | null)?.blur(); setPanel(null); return; }
      if (isTyping(e.target)) return;
      // Pistolet skaner: fokus boshqa joyda bo'lsa ham raqamlar qidiruv katagiga tushadi
      if (gun && /^[0-9]$/.test(e.key)) { searchRef.current?.focus(); return; }
      const key = e.key.toLowerCase();
      if (key === '/') { e.preventDefault(); searchRef.current?.focus(); }
      else if (key === 'j') { e.preventDefault(); openPanel('customer'); }
      else if (key === 'k' && canDiscount) { e.preventDefault(); openPanel('discount'); }
      else if (key === 'l') { e.preventDefault(); openPay(); }
      else if (key === 'o') { e.preventDefault(); addCheck(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(cart.length - 1, s + 1)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
      else if ((e.key === '+' || e.key === '=') && sel >= 0) { e.preventDefault(); changeQty(sel, 1); }
      else if (e.key === '-' && sel >= 0) { e.preventDefault(); changeQty(sel, -1); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && sel >= 0) { e.preventDefault(); removeLine(sel); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cart.length, sel, canDiscount, openPay, addCheck, openPanel, changeQty, removeLine, payMethod, done, gun]);

  function onSearchKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { if (searching) { e.preventDefault(); setHit((h) => Math.min(grid.length - 1, h + 1)); } }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { if (searching) { e.preventDefault(); setHit((h) => Math.max(0, h - 1)); } }
    else if (e.key === 'Enter') {
      e.preventDefault();
      // Pistolet skaner DataMatrix'ni shu katakka yozadi — GS1 kod (katta-kichik harf muhim, asl matn bilan)
      if (handleGs1(query)) return;
      const q = query.trim().toLowerCase();
      // Skaner: kod aniq mos kelsa — darhol savatchaga
      const exact = q ? products.find((p) => codeMatches(p.codes, query)) : undefined;
      const pick = exact ?? (q ? grid[hit] : undefined);
      if (pick) add(pick);
      else if (q) { toast(tr(k.scanNotFound, { code: query.trim() }), 'error'); setQuery(''); }
    }
  }

  const lineDiscounts = allocateDiscount(rows.map((r) => r.total), discount);
  const kbd = (s: string) => <kbd className="pos-kbd" aria-hidden="true">{s}</kbd>;
  const money = (n: number) => `${fmtMoney(n)} ${d.common.sum}`;
  const methodLabel = (m: PayMethod) => d.sales.payMethods[m];
  const unitLabel = (p: PosProduct) => (p.unit ? d.stock.fields.units[p.unit] : '');

  return (
    <div className="pos">
      {/* ── Chap: qidiruv, turkumlar, tovar to'ri ── */}
      <section className="pos-main" aria-label={k.title}>
        <div className={`pos-search${gun ? ' is-gun' : ''}`}>
          <Icon name="search" size={18} />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setHit(0); }}
            onKeyDown={(e) => { if (e.key === 'Escape' && (query || cat)) { e.preventDefault(); if (query) setQuery(''); else setCat(''); return; } onSearchKey(e); }}
            placeholder={gun ? k.scanGunReady : k.searchPh}
            aria-label={k.searchPh}
            aria-controls="pos-grid"
            autoComplete="off"
          />
          <PosScanButton gunOn={gun} onGunChange={setGunMode} onCode={addByCode} />
        </div>

        {(catChips.length > 0 || favs.size > 0) && (
          <div className="pos-cats" role="group" aria-label={k.categories}>
            <button type="button" className="pos-cat" aria-pressed={!cat} onClick={() => { setCat(''); setHit(0); }}>{k.allCategories}</button>
            {favs.size > 0 && (
              <button type="button" className="pos-cat pos-cat--fav" aria-pressed={cat === '★'} onClick={() => { setCat(cat === '★' ? '' : '★'); setHit(0); }}>
                <Icon name="star" size={14} />{k.favorites}
              </button>
            )}
            {catChips.map((c) => (
              <button
                key={c.id}
                type="button"
                className="pos-cat"
                aria-pressed={cat === c.id}
                onClick={() => { setCat(cat === c.id ? '' : c.id); setHit(0); searchRef.current?.focus(); }}
              >
                {c.name}
              </button>
            ))}
          </div>
        )}

        <div className="pos-grid-wrap">
          {grid.length === 0 ? (
            <div className="pos-empty"><b>{k.noResults}</b><span>{k.searchHint}</span></div>
          ) : (
            <ul className="pos-grid" id="pos-grid">
              {grid.map((p, i) => {
                const out = p.tracked && p.available <= 0;
                const fav = favs.has(p.id);
                const qty = inCart.get(p.id);
                return (
                  <li key={p.id} className={`pos-tile${searching && i === hit ? ' is-hit' : ''}${out ? ' is-out' : ''}${qty ? ' is-in' : ''}`}>
                    <button type="button" className="pos-tile-btn" onClick={() => add(p)} disabled={out} onMouseEnter={() => searching && setHit(i)}>
                      <span className="pos-tile-top">
                        <Thumb p={p} />
                        {!p.service && (
                          <span className="pos-stock">{out ? k.outOfStock : qtyWithUnit(p.available, p.unit, d.stock.fields.units)}</span>
                        )}
                      </span>
                      <b className="pos-tile-name">{p.name}</b>
                      <small className="pos-tile-code">{p.codes[0] ?? ''}</small>
                      <span className="pos-tile-price">{money(unitPriceFor(p, wholesale))}</span>
                      {qty ? <span className="pos-tile-qty" aria-hidden="true">{fmtQty(qty)}</span> : null}
                    </button>
                    <button
                      type="button"
                      className={`pos-fav${fav ? ' is-on' : ''}`}
                      onClick={() => toggleFav(p.id)}
                      aria-pressed={fav}
                      aria-label={fav ? k.favRemove : k.favAdd}
                      title={fav ? k.favRemove : k.favAdd}
                    >
                      <Icon name="star" size={16} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {filtered.length > grid.length && (
            <button type="button" className="btn btn-ghost btn-full pos-more-btn" onClick={() => setLimit((n) => n + GRID_PAGE)}>
              {tr(k.showMore, { n: filtered.length - grid.length })}
            </button>
          )}
        </div>
      </section>

      {/* ── O'ng: savatcha ── */}
      <aside className="pos-side" aria-label={k.cart}>
        <header className="pos-cart-head">
          <div className="pos-cart-title">
            <h1>{k.cart} <span>({rows.length})</span></h1>
            <small>{customerName.trim() ? `${customerName.trim()}${customerPhone ? ` · ${customerPhone}` : ''}` : shopName}</small>
          </div>
          <div className="pos-head-acts">
            <button type="button" className={`pos-ib${customerName.trim() ? ' is-set' : ''}`} aria-pressed={panel === 'customer'} onClick={() => (panel === 'customer' ? setPanel(null) : openPanel('customer'))} title={`${k.customer} (J)`} aria-label={k.customer}>
              <Icon name="user" size={18} />
            </button>
            {canDiscount && (
              <button type="button" className={`pos-ib${discount > 0 ? ' is-set' : ''}`} aria-pressed={panel === 'discount'} onClick={() => (panel === 'discount' ? setPanel(null) : openPanel('discount'))} title={`${k.discount} (K)`} aria-label={k.discount}>
                <Icon name="percent" size={18} />
              </button>
            )}
            <button type="button" className={`pos-ib${wholesale || note ? ' is-set' : ''}`} aria-pressed={panel === 'more'} onClick={() => setPanel(panel === 'more' ? null : 'more')} title={k.more} aria-label={k.more}>
              <Icon name="dots" size={18} />
            </button>
            <button type="button" className="pos-ib pos-ib--danger" onClick={clearCart} disabled={!cart.length} title={k.clear} aria-label={k.clear}>
              <Icon name="trash" size={18} />
            </button>
          </div>
        </header>

        <div className="pos-checks" role="tablist" aria-label={k.cart}>
          {allChecks.map((c) => (
            <span key={c.id} className={`pos-check${c.id === activeId ? ' is-on' : ''}`}>
              <button type="button" role="tab" aria-selected={c.id === activeId} onClick={() => switchCheck(c.id)}>
                {tr(k.check, { n: c.no })}
                {c.id !== activeId && c.lines.length > 0 && <i>{c.lines.length}</i>}
              </button>
              {allChecks.length > 1 && (
                <button type="button" className="pos-check-x" onClick={() => dropCheck(c.id)} aria-label={`${k.closeCheck}: ${tr(k.check, { n: c.no })}`} title={k.closeCheck}>
                  <Icon name="close" size={12} />
                </button>
              )}
            </span>
          ))}
          {allChecks.length < MAX_CHECKS && (
            <button type="button" className="pos-check-add" onClick={addCheck} title={`${k.addCheck} (O)`}>
              <Icon name="plus" size={15} />{k.addCheck}
            </button>
          )}
        </div>

        {panel && (
          <div className="pos-pop" role="region" aria-label={panel === 'customer' ? k.customer : panel === 'discount' ? k.discount : k.more}>
            {panel === 'customer' && (
              <>
                <label className="pos-label" htmlFor="pos-customer">{k.customer} {kbd('J')}</label>
                <input id="pos-customer" ref={customerRef} className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder={k.customerName} maxLength={100} autoComplete="off" />
                <input className="input" type="tel" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} placeholder={k.customerPhone} maxLength={30} inputMode="tel" autoComplete="off" aria-label={k.customerPhone} />
              </>
            )}
            {panel === 'discount' && canDiscount && (
              <>
                <label className="pos-label" htmlFor="pos-discount">{k.discount} {kbd('K')}</label>
                <div className="pos-discount">
                  <input id="pos-discount" ref={discountRef} className="input" inputMode="numeric" value={discountValue} onChange={(e) => setDiscountValue(e.target.value.replace(/\D/g, ''))} placeholder={k.discountPh} />
                  <div className="pos-seg" role="group" aria-label={k.discount}>
                    <button type="button" aria-pressed={discountKind === 'percent'} onClick={() => setDiscountKind('percent')}>%</button>
                    <button type="button" aria-pressed={discountKind === 'amount'} onClick={() => setDiscountKind('amount')}>{d.common.sum}</button>
                  </div>
                </div>
                <div className="pos-presets">
                  {DISCOUNT_PRESETS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      aria-pressed={discountKind === 'percent' && discountValue === String(p)}
                      onClick={() => { setDiscountKind('percent'); setDiscountValue(discountKind === 'percent' && discountValue === String(p) ? '' : String(p)); }}
                    >
                      {p}%
                    </button>
                  ))}
                </div>
              </>
            )}
            {panel === 'more' && (
              <>
                <label className="pos-switch">
                  <input type="checkbox" checked={wholesale} onChange={(e) => setWholesale(e.target.checked)} />
                  <span className="pos-switch-ui" aria-hidden="true" />
                  {k.wholesale}
                </label>
                <label className="pos-label" htmlFor="pos-note">{k.note}</label>
                <input id="pos-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder={k.notePh} maxLength={300} autoComplete="off" />
                {lastSaleIds.length > 0 && (
                  <a href={`/app/sales/receipt?ids=${lastSaleIds.join(',')}&print=1`} target="_blank" rel="noopener" className="pos-receipt">
                    <Icon name="clipboard" size={16} />
                    <span>{k.lastSale}</span>
                    <b>{k.printReceipt}</b>
                  </a>
                )}
                <Link href="/app/sales/new?payment=bank_credit" className="pos-other" onClick={handOff}>{k.otherPayments}<Icon name="arrowRight" size={14} /></Link>
                <p className="pos-muted pos-small">{k.checksLocal}</p>
              </>
            )}
          </div>
        )}

        {noShift && (
          <Link href="/app/shifts" className="pos-warn">
            <Icon name="alert" size={16} />
            <span>{k.noShift}</span>
            <b>{k.openShift}</b>
          </Link>
        )}

        <div className="pos-cart-body">
          {rows.length === 0 ? (
            <div className="pos-empty pos-empty--cart">
              <Icon name="cart" size={28} />
              <b>{k.emptyCart}</b>
              <span>{k.searchHint}</span>
            </div>
          ) : (
            <ul className="pos-cart">
              {rows.map((r, i) => (
                <li key={r.line.id} className={`pos-line${i === sel ? ' is-sel' : ''}`}>
                  <button type="button" className="pos-line-main" onClick={() => setSel(i === sel ? -1 : i)} aria-expanded={i === sel}>
                    <Thumb p={r.p} small />
                    <span className="pos-line-name">
                      <b>{r.p.name}</b>
                      <small>
                        {r.p.codes[0]}
                        {r.isWholesale && <span className="pos-tag">{k.wholesaleTag}</span>}
                        {r.off > 0 && <span className="pos-tag pos-off">−{r.off}%</span>}
                        {(r.p.marked || r.marks.length > 0) && (
                          <span
                            className={`pos-tag pos-mark${r.missing ? ' is-missing' : ''}`}
                            title={r.marks.length ? r.marks.map((m) => m.serial).join(', ') : k.markScan}
                          >
                            {tr(k.markBadge, { n: r.marks.length, need: r.need })}
                          </span>
                        )}
                      </small>
                    </span>
                    <span className="pos-line-sum">
                      <small>
                        {fmtQty(r.line.qty)} {unitLabel(r.p) || ''} × {r.unit > 0 ? fmtMoney(r.unit) : '—'}
                      </small>
                      <b>
                        {/* Ustidan chizilgan — asl narx (qator narxi tushirilgan va/yoki kassa chegirmasi) */}
                        {(lineDiscounts[i] > 0 || r.off > 0) && <s>{fmtMoney(r.off > 0 ? priceTimesQty(r.base, r.line.qty) : r.total)}</s>}
                        {money(r.total - (lineDiscounts[i] ?? 0))}
                      </b>
                    </span>
                  </button>
                  {(i === sel || r.needsPrice || r.badQty) && (
                    <div className="pos-line-edit">
                      <div className={`pos-qty${r.badQty ? ' is-bad' : ''}`}>
                        <button type="button" onClick={() => changeQty(i, -1)} aria-label={k.qtyDec}>−</button>
                        {r.fractional ? (
                          <input
                            className="pos-qty-input"
                            inputMode="decimal"
                            value={r.line.qtyText ?? fmtQty(r.line.qty)}
                            onChange={(e) => typeQty(i, e.target.value.replace(/[^\d.,]/g, ''))}
                            onBlur={() => setCart((prev) => prev.map((l, idx) => idx === i && !r.badQty ? { ...l, qtyText: undefined } : l))}
                            aria-label={`${k.qty}: ${r.p.name}`}
                            aria-invalid={r.badQty || undefined}
                            title={tr(k.qtyHint, { step: fmtQty(qtyStep(r.p.unit)) })}
                          />
                        ) : (
                          <span aria-live="polite">{r.line.qty}</span>
                        )}
                        <button type="button" onClick={() => changeQty(i, 1)} aria-label={k.qtyInc} disabled={!r.p.tracked || r.line.qty >= r.p.available}>+</button>
                        {r.fractional && <small className="pos-qty-unit">{unitLabel(r.p)}</small>}
                      </div>
                      {(r.needsPrice || canEditPrice || canDiscount) && (
                        <input
                          className={`pos-price-input${r.priceOver ? ' is-bad' : ''}`}
                          inputMode="numeric"
                          value={r.line.price}
                          placeholder={r.needsPrice ? k.priceNeeded : fmtMoney(r.unit)}
                          aria-label={`${k.price}: ${r.p.name}`}
                          aria-invalid={r.priceOver || undefined}
                          title={r.priceOver ? k.priceOverHint : k.linePriceHint}
                          onChange={(e) => setCart((prev) => prev.map((l, idx) => idx === i ? { ...l, price: e.target.value.replace(/\D/g, '') } : l))}
                        />
                      )}
                      {/* Foiz bilan: 15 → narx 15% arzon (asl narxdan) */}
                      {!r.needsPrice && (canEditPrice || canDiscount) && (
                        <label className="pos-pct">
                          <input
                            inputMode="numeric"
                            maxLength={3}
                            value={r.off > 0 ? String(Math.round(r.off)) : ''}
                            placeholder="0"
                            aria-label={`${k.linePercent}: ${r.p.name}`}
                            onChange={(e) => {
                              const pct = Math.min(99, Number(e.target.value.replace(/\D/g, '')) || 0);
                              const v = pct > 0 ? String(priceAfterPercent(r.base, pct)) : '';
                              setCart((prev) => prev.map((l, idx) => idx === i ? { ...l, price: v } : l));
                            }}
                          />
                          <span>%</span>
                        </label>
                      )}
                      <button type="button" className="pos-del" onClick={() => removeLine(i)} aria-label={k.remove} title={k.remove}>
                        <Icon name="trash" size={16} />
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="pos-foot">
          {(discount > 0 || markMissing > 0) && (
            <div className="pos-foot-sums">
              {discount > 0 && (
                <>
                  <div className="pos-sum"><span>{k.subtotal}</span><b>{money(subtotal)}</b></div>
                  <div className="pos-sum pos-sum--disc"><span>{k.discount}</span><b>− {money(discount)}</b></div>
                </>
              )}
              {markMissing > 0 && (
                <p className={`pos-mark-warn${markBlocked ? ' is-block' : ''}`} role="status">
                  <Icon name="alert" size={15} />
                  <span>{tr(markBlocked ? k.markMissingRequire : k.markMissingWarn, { n: markMissing })}</span>
                </p>
              )}
            </div>
          )}
          <div className="pos-foot-bar">
            <div className="pos-methods" role="group" aria-label={k.keyPay}>
              {QUICK_METHODS.map(({ m, glyph }) => (
                <button key={m} type="button" className={`pos-mb${m === 'cash' ? ' is-main' : ''}`} onClick={() => openPay(m)} disabled={!canPay} title={methodLabel(m)} aria-label={methodLabel(m)}>
                  {glyph ? <b>{glyph}</b> : <Icon name="wallet" size={19} />}
                </button>
              ))}
              <button type="button" className="pos-mb" onClick={() => openPay()} disabled={!canPay} title={k.payMore} aria-label={k.payMore}>
                <Icon name="grid" size={18} />
              </button>
            </div>
            <button type="button" className="pos-pay-btn" onClick={() => openPay()} disabled={!canPay} title={`${k.pay} (L)`}>
              <span className="pos-pay-lbl">{k.pay}</span>
              <b>{money(total)}</b>
            </button>
          </div>
        </footer>
      </aside>

      {payMethod && (
        <PosPayModal
          total={total}
          pending={pending}
          lineCount={rows.length}
          canInstallment={canInstallment}
          initialMethod={payMethod}
          customerName={customerName}
          customerPhone={customerPhone}
          onCustomerName={setCustomerName}
          onCustomerPhone={setCustomerPhone}
          onCancel={() => setPayMethod(null)}
          onConfirm={pay}
        />
      )}
      {done && (
        <PosDoneModal
          done={done}
          shopName={shopName}
          onClose={() => { setDone(null); searchRef.current?.focus(); }}
        />
      )}
      {/* Joriy chek raqami ekran o'quvchilar uchun */}
      <span className="sr-only" aria-live="polite">{tr(k.check, { n: activeNo })}</span>
    </div>
  );
}
