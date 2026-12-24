import { useEffect, useState } from 'react';
import { View, Alert, ActivityIndicator } from 'react-native';
import { Text } from '@/components/ui/Text';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { api, errMsg } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useDebounced, usePaged, useResource } from '@/lib/hooks';
import type { PickedProduct } from '@/lib/pick';
import { computeProductSwap, type SwapSettle } from '@/lib/saleSwap';
import { priceTimesQty, qtyWithUnit } from '@/lib/qty';
import { useTheme } from '@/lib/theme';
import { fmtMoney, digits, grouped, startOfToday, payMethodLabel, PAY_METHODS, type PayMethod } from '@/lib/format';
import { uzPhoneE164 } from '@/lib/phone';
import { useDict, tr } from '@/lib/i18n';
import { dayToDmy, dmyToIso, maskDmy } from '@/lib/dmy';
import { fromDayKey, toDayKey, type DayKey } from '@/lib/homePeriod';
import { INSTALLMENT_DEFAULT, INSTALLMENT_MAX, INSTALLMENT_UNITS, addInstallmentUnits, type InstallmentUnit } from '@/lib/installment';
import { CustomerPicker, EMPTY_CUSTOMER, type PickedCustomer } from '@/components/CustomerPicker';
import { Screen, NavBar, LargeTitle, Field, Chips, Button, Loading, ErrorState, EmptyState, SearchField, SegmentedControl, Group, Cell, AmountColumn } from '@/components/ui';

/** GET /api/mobile/sales/[id] — tahrirlash uchun kerakli maydonlar */
interface Sale {
  id: string; saleNo: string; product: string; customer: string | null; phone: string | null; customerId?: string | null;
  notes?: string | null; paymentType: string; bankParts?: { bankName: string; amount: number }[];
  totalAmount: number; paidAmount: number; remainingAmount: number; dueDate: string | null; status: string;
  plan: { down: number } | null; checkoutItems?: number;
  // Server 94e8b1b+ (eski serverda yo'q — almashtirish/muddat bloklari ko'rinmaydi)
  qty?: number; unit?: string | null; productId?: string | null; branchId?: string; swapBlocked?: boolean;
  bank?: number; down?: number; installmentMonths?: number | null; payDay?: number | null;
  // Kunlik / haftalik nasiya (eski serverda yo'q — faqat oylik tahrirlanadi)
  installmentUnit?: InstallmentUnit; firstPay?: string | null; saleDay?: DayKey;
}

type DuePreset = '7' | '14' | '30' | 'none';
const DAY = 24 * 60 * 60 * 1000;

/** Server sanasi (UTC kun) → "05.11.2026" */
function isoToDmy(v: string | null): string {
  if (!v) return '';
  const [y, mo, da] = new Date(v).toISOString().slice(0, 10).split('-');
  return `${da}.${mo}.${y}`;
}
/** Bugun + N kun (mahalliy) → "KK.OO.YYYY" */
function inDays(n: number): string {
  const t = new Date(startOfToday() + n * DAY);
  return `${String(t.getDate()).padStart(2, '0')}.${String(t.getMonth() + 1).padStart(2, '0')}.${t.getFullYear()}`;
}

export default function SaleEdit() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const res = useResource<Sale>(id ? `/api/mobile/sales/${id}` : null);
  const d = useDict();
  const s = res.data;

  if (!s) {
    return (
      <Screen header={<NavBar backLabel={d.common.back} />}>
        {res.loading ? <Loading /> : <ErrorState message={res.error} onRetry={res.retry} />}
      </Screen>
    );
  }
  return <EditForm sale={s} />;
}


function EditForm({ sale: s }: { sale: Sale }) {
  const router = useRouter();
  const qc = useQueryClient();
  const can = useCan();
  const { c } = useTheme();
  const d = useDict();
  const k = d.saleEdit;

  const initialCustomer: PickedCustomer = s.customer || s.phone
    ? { id: s.customerId ?? '', name: s.customer ?? '', phone: s.phone ?? '' }
    : EMPTY_CUSTOMER;
  const hadCustomer = !!(s.customer || s.phone);
  const [customer, setCustomer] = useState<PickedCustomer>(initialCustomer);
  const [custOn, setCustOn] = useState(hadCustomer || s.paymentType !== 'cash' || s.remainingAmount > 0);
  const [notes, setNotes] = useState(s.notes ?? '');
  const initialDue = isoToDmy(s.dueDate);
  const [due, setDue] = useState(initialDue);
  const [price, setPrice] = useState(String(s.totalAmount));
  const [busy, setBusy] = useState(false);
  // Tovar almashtirish
  const swapSupported = s.branchId !== undefined;
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const [picked, setPicked] = useState<PickedProduct | null>(null);
  const [settle, setSettle] = useState<SwapSettle>('now');
  const [method, setMethod] = useState<PayMethod>('cash');
  // Nasiya muddati
  const isInstallment = s.paymentType === 'installment';
  const termsOn = isInstallment && swapSupported;
  const initialMonths = s.installmentMonths ? String(s.installmentMonths) : '';
  const initialPayDay = s.payDay ? String(s.payDay) : '';
  const [months, setMonths] = useState(initialMonths);
  const [payDay, setPayDay] = useState(initialPayDay);
  const initialUnit: InstallmentUnit = s.installmentUnit ?? 'month';
  const initialFirst = s.firstPay ? dayToDmy(s.firstPay) : '';
  const [unit, setUnit] = useState<InstallmentUnit>(initialUnit);
  const [firstPay, setFirstPay] = useState(initialFirst);
  const w = d.installment[unit];
  /** Tartib almashsa — odatdagi son va sotuv kunidan bir davr keyingi birinchi to'lov */
  function pickUnit(u: InstallmentUnit) {
    if (u === unit) return;
    setUnit(u);
    const back = u === initialUnit;
    setMonths(back ? initialMonths : INSTALLMENT_DEFAULT[u]);
    setFirstPay(back || !s.saleDay ? initialFirst : dayToDmy(toDayKey(addInstallmentUnits(fromDayKey(s.saleDay), 1, u))));
  }

  const list = usePaged<PickedProduct>(searching && s.branchId
    ? `/api/mobile/products?inStock=1&branch=${encodeURIComponent(s.branchId)}&q=${encodeURIComponent(dq)}`
    : null);

  const canPrice = can('sale.editPrice');
  const bankTotal = s.bank ?? 0;
  // Eski server: bank sotuvida narx tahrirlanmaydi (yangi serverda — bank ulushi o'zgarmay qoladi)
  const bankLocked = !swapSupported && (s.paymentType === 'bank_credit' || (s.bankParts?.length ?? 0) > 0);
  const saleQty = s.qty ?? 1;
  const newQty = picked ? (picked.trackQuantity ? saleQty : 1) : saleQty;
  const priceN = Number(digits(price)) || 0;
  const priceChanged = priceN > 0 && priceN !== s.totalAmount;
  const calcRes = (picked || (canPrice && !bankLocked && priceChanged))
    ? computeProductSwap({
      totalAmount: s.totalAmount, paidAmount: s.paidAmount, remainingAmount: s.remainingAmount,
      paymentType: s.paymentType as 'cash', status: s.status, bank: bankTotal, downPayment: s.down ?? s.plan?.down ?? 0,
    }, priceN, settle)
    : null;
  const calc = calcRes?.ok ? calcRes.calc : null;
  const calcErr = calcRes && !calcRes.ok ? calcRes.error : null;
  const remainingAfter = calc ? calc.newRemaining : s.remainingAmount;
  const customerRequired = s.paymentType !== 'cash' || remainingAfter > 0;
  const showDue = (s.paymentType === 'debt' || s.paymentType === 'cash') && (remainingAfter > 0 || !!initialDue);
  const dueIso = due ? dmyToIso(due) : null;
  const dueBad = !!due && !dueIso;
  const monthsN = Number(months);
  const monthsBad = termsOn && (months !== initialMonths || unit !== initialUnit) && !(Number.isInteger(monthsN) && monthsN >= 1 && monthsN <= INSTALLMENT_MAX[unit]);
  const payDayN = Number(payDay);
  const firstIso = firstPay ? dmyToIso(firstPay) : null;
  // Oylikda to'lov kuni tanlanadi, kunlik / haftalikda — birinchi to'lov sanasi
  const firstBad = termsOn && unit !== 'month' && (!firstIso || (!!s.saleDay && firstIso < s.saleDay));
  const payDayBad = termsOn && unit === 'month' && !!payDay && !(Number.isInteger(payDayN) && payDayN >= 1 && payDayN <= 31);
  const financed = Math.max(0, (calc ? calc.newTotal : s.totalAmount) - bankTotal - (calc?.newDown ?? s.down ?? 0));
  const monthly = termsOn && monthsN > 0 ? Math.round(financed / monthsN) : 0;

  // Summa oshib qoldiq paydo bo'lsa — mijoz shart
  useEffect(() => { if (customerRequired) setCustOn(true); }, [customerRequired]);

  const duePreset: DuePreset | null = !due ? 'none' : due === inDays(7) ? '7' : due === inDays(14) ? '14' : due === inDays(30) ? '30' : null;

  function choose(p: PickedProduct) {
    setPicked(p);
    setSearching(false);
    setQ('');
    const list = priceTimesQty(p.salePrice, p.trackQuantity ? saleQty : 1);
    setPrice(list > 0 ? String(list) : '');
  }
  function keepProduct() {
    setPicked(null);
    setPrice(String(s.totalAmount));
  }

  async function save() {
    const body: Record<string, unknown> = {};
    if (custOn) {
      const same = customer.id === initialCustomer.id && customer.name === initialCustomer.name && customer.phone === initialCustomer.phone;
      if (!same) {
        body.customer = {
          id: customer.id || undefined,
          name: customer.name.trim(),
          phone: customer.id ? customer.phone : uzPhoneE164(customer.phone) || customer.phone,
        };
      }
    } else if (hadCustomer) {
      body.customer = null;
    }
    if (notes.trim() !== (s.notes ?? '')) body.notes = notes.trim();
    if (showDue && due !== initialDue) {
      if (dueBad) { Alert.alert(d.common.error, k.dueBad); return; }
      body.dueDate = dueIso;
    }
    if (picked) {
      body.product = { id: picked.id };
      // Huquq bo'lsa — kiritilgan summa (katalog narxidan farq qilsa ham)
      if (canPrice && priceN) body.totalAmount = priceN;
    } else if (canPrice && !bankLocked && priceChanged) {
      body.totalAmount = priceN;
    }
    if (calc && calc.delta > 0) {
      body.settle = calc.canDebt ? settle : 'now';
      if (calc.collectNow > 0) body.method = method;
    }
    if (termsOn) {
      if (months !== initialMonths) body.installmentMonths = monthsN;
      if (unit !== initialUnit) body.installmentUnit = unit;
      if (unit !== 'month') {
        if (firstPay !== initialFirst || unit !== initialUnit) body.firstPayAt = firstIso;
      } else if (payDay !== initialPayDay) body.payDay = payDay ? payDayN : null;
    }
    if (Object.keys(body).length === 0) { Alert.alert(k.title, k.noChanges); return; }

    const send = async () => {
      setBusy(true);
      try {
        const r = await api<{ ok: boolean; message: string }>(`/api/mobile/sales/${s.id}`, { method: 'PATCH', body });
        // Sotuv kartasi, ro'yxatlar va ombor yangilansin
        void qc.invalidateQueries({ queryKey: ['res', `/api/mobile/sales/${s.id}`] });
        void qc.invalidateQueries({ queryKey: ['paged'] });
        Alert.alert(k.saved, r.message);
        router.back();
      } catch (e) {
        Alert.alert(k.error, errMsg(e, k.error));
      } finally { setBusy(false); }
    };
    if (calc && calc.refundAmount > 0) {
      Alert.alert(k.confirmTitle, tr(k.confirmRefund, { v: fmtMoney(calc.refundAmount, { suffix: true }) }), [
        { text: d.common.cancel, style: 'cancel' },
        { text: k.save, onPress: () => { void send(); } },
      ]);
      return;
    }
    if (calc && calc.collectNow > 0) {
      Alert.alert(k.confirmCollectTitle, tr(k.confirmCollect, { v: fmtMoney(calc.collectNow, { suffix: true }) }), [
        { text: d.common.cancel, style: 'cancel' },
        { text: k.save, onPress: () => { void send(); } },
      ]);
      return;
    }
    await send();
  }

  // Yangi tovar qidiruvi — sotuv filialidagi, omborda bor tovarlar
  if (searching) {
    return (
      <Screen keyboard header={<NavBar backLabel={d.common.cancel} onBack={() => { setSearching(false); setQ(''); }} />}>
        <LargeTitle size="medium" title={k.productChange} subtitle={`№${s.saleNo} · ${s.product}`} />
        <SearchField value={q} onChangeText={setQ} placeholder={k.productSearchPh} autoFocus />
        {list.loading && list.items.length === 0 ? <Loading />
          : list.error && list.items.length === 0 ? <ErrorState message={list.error} onRetry={list.retry} />
          : list.items.filter((p) => p.id !== s.productId).length === 0 ? <EmptyState icon="search" title={k.productNone} />
          : (
            <Group>
              {list.items.filter((p) => p.id !== s.productId).map((p) => {
                const ok = p.status === 'in_stock' && p.available > 0;
                return (
                  <Cell
                    key={p.id}
                    icon="cube"
                    iconColor={ok ? c.sq.b : c.sq.g}
                    title={p.name}
                    subtitle={p.trackQuantity && p.kind !== 'service' ? tr(d.saleNew.leftPcs, { n: qtyWithUnit(p.available, p.unit, d.productFields.units) }) : ((p as PickedProduct & { imei?: string }).imei || undefined)}
                    right={<AmountColumn amount={fmtMoney(p.salePrice)} />}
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

  const blocked = busy || dueBad || !!calcErr || monthsBad || payDayBad || firstBad || (!!picked && !(priceN > 0));
  const box = (txt: string, tone: 'ok' | 'bad' | 'mut') => (
    <View style={{ padding: 14, borderRadius: 12, gap: 6, backgroundColor: tone === 'bad' ? c.badSoft : c.fill2 }}>
      {calc ? (
        <>
          <Row label={k.swapOld} value={fmtMoney(s.totalAmount)} />
          <Row label={k.swapNew} value={fmtMoney(calc.newTotal)} />
          {calc.delta !== 0 ? <Row label={k.swapDiff} value={`${calc.delta > 0 ? '+' : '−'}${fmtMoney(Math.abs(calc.delta))}`} /> : null}
          <Row label={k.swapPaid} value={fmtMoney(s.paidAmount)} />
          {bankTotal > 0 ? <Row label={k.swapBank} value={fmtMoney(bankTotal)} /> : null}
          {s.paymentType !== 'bank_credit' && s.remainingAmount > 0 ? <Row label={k.swapDebt} value={fmtMoney(s.remainingAmount)} /> : null}
        </>
      ) : null}
      <Text style={{ color: tone === 'bad' ? c.bad : c.ink, fontSize: 16, fontWeight: '700', marginTop: 4 }}>{txt}</Text>
    </View>
  );

  return (
    <Screen
      header={<NavBar backLabel={d.common.back} />}
      keyboard
      footer={<Button title={k.save} size="lg" full loading={busy} disabled={blocked} onPress={save} />}
    >
      <LargeTitle size="medium" title={k.title} subtitle={`№${s.saleNo} · ${s.product}`} />
      <Text style={{ color: c.ink3, fontSize: 14, lineHeight: 20 }}>{k.hint}</Text>

      {custOn ? (
        <View style={{ gap: 8 }}>
          <CustomerPicker value={customer} onChange={setCustomer} />
          {(s.checkoutItems ?? 1) > 1 ? <Text style={{ color: c.ink3, fontSize: 13 }}>{tr(k.customerAllItems, { n: s.checkoutItems ?? 1 })}</Text> : null}
          {!customerRequired ? <Button title={k.customerRemove} variant="plain" icon="close" onPress={() => setCustOn(false)} style={{ alignSelf: 'flex-start' }} /> : null}
        </View>
      ) : (
        <View style={{ gap: 8 }}>
          <Text style={{ color: c.ink3, fontSize: 14 }}>{hadCustomer ? k.customerRemoved : k.customerNone}</Text>
          <Button title={k.customerAdd} variant="tinted" icon="person-add-outline" onPress={() => { setCustomer(initialCustomer); setCustOn(true); }} style={{ alignSelf: 'flex-start' }} />
        </View>
      )}

      {/* Tovar */}
      {swapSupported ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: c.ink3, fontSize: 13, fontWeight: '600' }}>{k.product}</Text>
          {s.swapBlocked ? (
            <Text style={{ color: c.ink3, fontSize: 14 }}>{k.productMarked}</Text>
          ) : picked ? (
            <>
              <Text style={{ color: c.ink, fontSize: 16, fontWeight: '600' }}>{s.product} → {picked.name}</Text>
              <Text style={{ color: c.ink3, fontSize: 13 }}>{tr(k.productHint, { n: qtyWithUnit(newQty, picked.unit, d.productFields.units) })}</Text>
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                <Button title={k.productOther} variant="tinted" icon="swap-horizontal" onPress={() => setSearching(true)} />
                <Button title={k.productKeep} variant="plain" icon="close" onPress={keepProduct} />
              </View>
            </>
          ) : (
            <Button title={k.productChange} variant="tinted" icon="swap-horizontal" onPress={() => setSearching(true)} style={{ alignSelf: 'flex-start' }} />
          )}
        </View>
      ) : null}

      {/* Summa */}
      {canPrice && !bankLocked ? (
        <Field
          label={picked ? k.swapPrice : k.price}
          value={grouped(price)}
          onChangeText={(v) => setPrice(digits(v))}
          keyboardType="numeric"
          suffix={d.format.currency}
          hint={picked ? k.swapPriceHint : `${swapSupported ? k.priceAny : k.priceHint}${isInstallment ? ` ${k.priceInstallment}` : ''}`}
          error={calcErr === 'belowDown' ? k.priceBelowDown : calcErr === 'belowBank' ? k.belowBank : calcErr ? k.badAmount : null}
        />
      ) : picked ? (
        <Field label={k.swapPrice} value={grouped(price)} editable={false} suffix={d.format.currency} hint={k.priceNoPerm}
          error={calcErr === 'belowDown' ? k.priceBelowDown : calcErr === 'belowBank' ? k.belowBank : calcErr ? k.badAmount : null} />
      ) : (
        <Text style={{ color: c.ink3, fontSize: 14 }}>{bankLocked ? k.priceLocked : k.priceNoPerm}</Text>
      )}

      {calc && (calc.delta !== 0 || picked) ? (
        calc.delta === 0 ? box(k.swapEven, 'mut')
          : calc.collectNow > 0 ? box(tr(k.swapCollect, { v: fmtMoney(calc.collectNow, { suffix: true }) }), 'ok')
          : calc.addedToDebt > 0 ? box(tr(k.swapToDebt, { v: fmtMoney(calc.addedToDebt, { suffix: true }), r: fmtMoney(calc.newRemaining, { suffix: true }) }), 'ok')
          : calc.refundAmount > 0 ? box(tr(k.swapRefund, { v: fmtMoney(calc.refundAmount, { suffix: true }) }), 'bad')
          : box(tr(k.swapDebtDown, { v: fmtMoney(calc.debtReduced, { suffix: true }), r: fmtMoney(calc.newRemaining, { suffix: true }) }), 'ok')
      ) : null}

      {calc && calc.delta > 0 ? (calc.canDebt ? (
        <Chips<SwapSettle>
          options={[{ key: 'now', label: k.settleNow }, { key: 'debt', label: isInstallment ? k.settleInstallment : k.settleDebt }]}
          value={settle}
          onChange={setSettle}
        />
      ) : (
        <Text style={{ color: c.ink3, fontSize: 13 }}>{k.settleBankOnly}</Text>
      )) : null}
      {calc && calc.collectNow > 0 ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: c.ink3, fontSize: 13, fontWeight: '600' }}>{k.method}</Text>
          <Chips options={PAY_METHODS.map((m) => ({ key: m, label: payMethodLabel(m) }))} value={method} onChange={setMethod} />
        </View>
      ) : null}

      {/* Nasiya muddati */}
      {termsOn ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: c.ink3, fontSize: 13, fontWeight: '600' }}>{k.terms}</Text>
          {s.installmentUnit ? (
            <SegmentedControl options={INSTALLMENT_UNITS.map((u) => ({ key: u, label: d.installment[u].name }))} value={unit} onChange={pickUnit} />
          ) : null}
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <Field label={k.months} value={months} onChangeText={(v) => setMonths(digits(v).slice(0, unit === 'day' ? 3 : 2))} keyboardType="numeric" maxLength={unit === 'day' ? 3 : 2} suffix={w.suffix} error={monthsBad ? w.bad : null} />
            </View>
            <View style={{ flex: 1 }}>
              {unit === 'month' ? (
                <Field label={k.payDay} value={payDay} onChangeText={(v) => setPayDay(digits(v).slice(0, 2))} keyboardType="numeric" maxLength={2} placeholder={k.payDayPh} error={payDayBad ? k.badPayDay : null} />
              ) : (
                <Field label={d.saleNew.firstPay} value={firstPay} onChangeText={(v) => setFirstPay(maskDmy(v))} keyboardType="numeric" maxLength={10} placeholder={k.duePh} error={firstBad ? k.dueBad : null} />
              )}
            </View>
          </View>
          <Text style={{ color: c.ink3, fontSize: 13 }}>
            {monthly > 0 ? `${tr(w.preview, { v: fmtMoney(monthly, { suffix: true }) })}. ` : ''}{k.termsHint}
          </Text>
        </View>
      ) : null}

      {showDue ? (
        <View style={{ gap: 8 }}>
          <Field
            label={k.due}
            value={due}
            onChangeText={(v) => setDue(maskDmy(v))}
            placeholder={k.duePh}
            keyboardType="numeric"
            maxLength={10}
            error={dueBad ? k.dueBad : null}
          />
          <Chips<DuePreset>
            options={[
              { key: '7', label: k.week1 },
              { key: '14', label: k.week2 },
              { key: '30', label: k.month1 },
              { key: 'none', label: k.dueNone },
            ]}
            value={duePreset}
            onChange={(p) => setDue(p === 'none' ? '' : inDays(Number(p)))}
          />
        </View>
      ) : null}

      <Field label={d.saleDetail.notes} value={notes} onChangeText={setNotes} placeholder={k.notesPh} maxLength={500} multiline />
    </Screen>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 10 }}>
      <Text style={{ color: c.ink3, fontSize: 14 }}>{label}</Text>
      <Text style={{ color: c.ink, fontSize: 14, fontWeight: '600' }}>{value}</Text>
    </View>
  );
}
