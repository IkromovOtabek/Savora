import { useCallback, useRef, useState } from 'react';
import { View, Modal, Alert, Linking, Share, KeyboardAvoidingView, Platform, ScrollView, StyleSheet } from 'react-native';
import { Text } from '@/components/ui/Text';
import { useLocalSearchParams, useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errMsg, API_URL } from '@/lib/api';
import { useAuth, useCan } from '@/lib/auth';
import { useResource } from '@/lib/hooks';
import { useTheme, tabular, MONO } from '@/lib/theme';
import { fmtMoney, fmtDate, fmtDayMonth, payLabel, payMethodLabel, digits, grouped, PAY_METHODS, type PayMethod } from '@/lib/format';
import { useDict, tr } from '@/lib/i18n';
import { dayToDmy } from '@/lib/dmy';
import type { InstallmentUnit } from '@/lib/installment';
import { parseQty, qtyWithUnit } from '@/lib/qty';
import {
  Screen, NavBar, LargeTitle, Group, Cell, Pill, Ring, Button, Field, Chips, Loading, ErrorState, InlineError, CacheStamp, useLayout, type Tone, type IconName,
} from '@/components/ui';

/** left — shu oydan qolgan qism (eski server bermasa amount − paidAmount) */
interface Month { month: number; amount: number; paidAmount: number; left?: number; paid: boolean; state: string; dueDate: string }
const monthLeft = (m: Month) => m.left ?? Math.max(0, m.amount - m.paidAmount);
interface Plan { total: number; down: number; monthly: number; months: number; /** eski server bermaydi — oylik */ unit?: InstallmentUnit; monthsPaid: number; remaining: number; overdueCount: number; schedule: Month[] }
interface Payment { amount: number; paidAt: string; note: string | null; recordedBy: string | null; method?: PayMethod }
interface Sale {
  id: string; saleNo: string; product: string; imei: string | null; customer: string | null; phone: string | null;
  paymentType: string; bankName: string | null; totalAmount: number; paidAmount: number; remainingAmount: number;
  installmentMonths: number | null; dueDate: string | null; status: string; createdAt: string; soldBy: string | null;
  payments: Payment[]; plan: Plan | null;
  /** Ochiq chek havolasi (yangi sotuvlarda) */
  receiptPath?: string | null;
  /** Tahrirlash (eski server bermaydi) */
  notes?: string | null;
  edits?: { at: string; by: string; changes: { field: EditField; from: string; to: string }[] }[];
  /** Narx tuzatilishida mijozga naqd qaytarilgan pul */
  priceRefunds?: { amount: number; at: string; by: string }[];
  /** Qaytarish / bekor qilish (eski server bermaydi — tugmalar ko'rinmaydi) */
  qty?: number;
  unit?: string | null;
  itemReturns?: { qty: number; amount: number; refund: number; at: string; by: string; reason: string | null }[];
}
type EditField = 'customer' | 'notes' | 'dueDate' | 'totalAmount' | 'product' | 'installmentMonths' | 'installmentUnit' | 'firstPay' | 'payDay' | 'payment' | 'paymentDate';

/** Oy holati ko'rinishi — matni lug'atda (d.saleDetail.monthState) */
const MONTH_STATE: Record<string, { tone: Tone; icon: IconName; sq: 'o' | 'a' | 'g' | 'r' | 'b' }> = {
  paid: { tone: 'ok', icon: 'checkmark', sq: 'o' },
  partial: { tone: 'br', icon: 'pie-chart', sq: 'b' },
  upcoming: { tone: 'mut', icon: 'time', sq: 'g' },
  overdue: { tone: 'bad', icon: 'alert', sq: 'r' },
};
const STATUS_TONE: Record<string, Tone> = { paid: 'ok', partial: 'warn', cancelled: 'mut' };

export default function SaleDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { c } = useTheme();
  const d = useDict();
  const can = useCan();
  const { me } = useAuth();
  const router = useRouter();
  const res = useResource<Sale>(id ? `/api/mobile/sales/${id}` : null);
  const first = useRef(true);
  useFocusEffect(useCallback(() => { if (first.current) { first.current = false; return; } res.reloadSilently(); }, [res.reloadSilently]));
  const [sheet, setSheet] = useState(false);
  const [returnSheet, setReturnSheet] = useState(false);
  const [undoBusy, setUndoBusy] = useState(false);

  const s = res.data;
  const backLabel = s?.paymentType === 'installment' ? d.tabs.nasiya : d.common.back;

  if (res.loading && !s) return <Screen header={<NavBar backLabel={backLabel} />}><Loading /></Screen>;
  if (!s) return <Screen header={<NavBar backLabel={backLabel} />}><ErrorState message={res.error} onRetry={res.retry} /></Screen>;

  const pct = s.totalAmount > 0 ? s.paidAmount / s.totalAmount : 0;
  const canPay = s.remainingAmount > 0 && s.status !== 'cancelled' && can('payment.accept');
  const canEdit = s.status !== 'cancelled' && can('sale.edit');
  // Qaytarish / bekor qilish — web sotuv sahifasi bilan bir qoida (server ham tekshiradi). Eski server qty bermaydi
  const units = d.productFields.units;
  const qtyText = (n: number) => qtyWithUnit(n, s.unit ?? null, units);
  const canReturn = s.qty !== undefined && s.qty > 0 && s.status !== 'cancelled' && s.paymentType !== 'bank_credit' && can('sale.return');
  const canCancel = s.qty !== undefined && s.status !== 'cancelled' && can('sale.cancel');
  function confirmCancel() {
    if (!s) return;
    const refund = s.paidAmount;
    Alert.alert(
      d.saleDetail.cancelTitle,
      refund > 0 ? tr(d.saleDetail.cancelMsg, { v: fmtMoney(refund, { suffix: true }) }) : d.saleDetail.cancelMsgNoPay,
      [
        { text: d.saleDetail.cancelKeep, style: 'cancel' },
        {
          text: d.saleDetail.cancelBtn, style: 'destructive', onPress: async () => {
            setUndoBusy(true);
            try {
              await api(`/api/mobile/sales/${s.id}/cancel`, { method: 'POST' });
              res.reloadSilently();
              Alert.alert(d.saleDetail.cancelled);
            } catch (e) {
              Alert.alert(d.common.error, errMsg(e, d.saleDetail.undoError));
            } finally { setUndoBusy(false); }
          },
        },
      ],
    );
  }
  /** Tahrir tarixi qiymati: narx — so'm, sana — kun, bo'sh — «yo'q» */
  const editValue = (f: EditField, v: string) => !v ? d.saleDetail.none
    : f === 'totalAmount' || f === 'payment' ? fmtMoney(Number(v), { suffix: true })
    : f === 'installmentUnit' ? d.installment[v as InstallmentUnit]?.name ?? v
    : f === 'firstPay' || f === 'paymentDate' ? dayToDmy(v)
    : f === 'dueDate' ? fmtDate(v)
    : f === 'notes' ? `«${v}»` : v;
  const nextMonth = s.plan?.schedule.find((m) => !m.paid);
  const nextDue = nextMonth ? Math.min(monthLeft(nextMonth), s.remainingAmount) : s.remainingAmount;
  const statusLabels: Record<string, string> = d.saleDetail.status;
  const monthLabels: Record<string, string> = d.saleDetail.monthState;
  const st = { label: statusLabels[s.status] ?? s.status, tone: STATUS_TONE[s.status] ?? ('mut' as Tone) };
  const w = d.installment[s.plan?.unit ?? 'month'];
  const metaLine = [`№${s.saleNo}`, s.customer ? s.product : null, s.plan ? tr(w.meta, { a: s.plan.monthsPaid, b: s.plan.months }) : payLabel(s.paymentType)].filter(Boolean).join(' · ');

  return (
    <Screen
      header={<NavBar backLabel={backLabel} right={canEdit ? <Button title={d.saleDetail.edit} variant="plain" onPress={() => router.push(`/sale-edit?id=${s.id}`)} /> : undefined} />}
      refreshing={res.refreshing}
      onRefresh={res.refresh}
      gap={18}
      footer={canPay ? (
        <Button title={d.saleDetail.acceptPayment} value={fmtMoney(nextDue)} size="lg" full onPress={() => setSheet(true)} />
      ) : undefined}
    >
      <LargeTitle
        size="medium"
        left={<Ring value={pct} size={84} stroke={9} color={s.status === 'paid' ? c.ok : c.tint} />}
        title={s.customer ?? s.product}
        subtitle={metaLine}
      />

      <CacheStamp of={res} />
      {res.error ? <InlineError message={res.error} onRetry={res.refresh} /> : null}

      <Group>
        <Cell title={d.common.remaining} right={<Text style={[st2.amount, tabular, { color: s.remainingAmount > 0 ? c.bad : c.ok }]}>{fmtMoney(s.remainingAmount, { suffix: true })}</Text>} />
        <Cell title={d.saleDetail.totalAmount} value={fmtMoney(s.totalAmount, { suffix: true })} />
        <Cell title={d.saleDetail.paid} value={fmtMoney(s.paidAmount, { suffix: true })} valueColor={c.ok} />
        <Cell title={d.saleDetail.state} right={<Pill label={st.label} tone={st.tone} />} />
      </Group>

      <Group header={d.common.info}>
        <Cell title={d.saleDetail.payType} value={payLabel(s.paymentType)} />
        {s.bankName ? <Cell title={d.saleDetail.bank} value={s.bankName} /> : null}
        {s.plan ? <Cell title={w.payment} value={fmtMoney(s.plan.monthly, { suffix: true })} /> : null}
        {s.plan && s.plan.down > 0 ? <Cell title={d.saleDetail.down} value={fmtMoney(s.plan.down, { suffix: true })} /> : null}
        {s.dueDate ? <Cell title={d.saleDetail.due} value={fmtDate(s.dueDate)} /> : null}
        {s.customer ? <Cell title={d.common.customer} value={s.customer} /> : null}
        {s.phone ? <Cell title={d.common.phone} value={s.phone} valueColor={c.tint} onPress={() => Linking.openURL(`tel:${s.phone}`)} accessibilityLabel={tr(d.saleDetail.callA11y, { v: s.phone })} /> : null}
        <Cell title={d.common.product} value={s.product} />
        {s.imei && !s.imei.startsWith('SVR-') ? <Cell title={d.saleDetail.code} value={s.imei} valueMono={MONO} /> : null}
        <Cell title={d.saleDetail.date} value={fmtDate(s.createdAt)} />
        {s.soldBy ? <Cell title={d.saleDetail.seller} value={s.soldBy} /> : null}
        {s.notes ? <Cell title={d.saleDetail.notes} subtitle={s.notes} /> : null}
      </Group>

      {s.plan && s.plan.schedule.length > 0 ? (
        <Group header={tr(d.saleDetail.schedule, { a: s.plan.monthsPaid, b: s.plan.months })}>
          {s.plan.schedule.map((m) => {
            const meta = MONTH_STATE[m.state] ?? MONTH_STATE.upcoming;
            return (
              <Cell
                key={m.month}
                icon={meta.icon}
                iconColor={c.sq[meta.sq]}
                title={fmtDayMonth(m.dueDate)}
                subtitle={m.state === 'partial' ? tr(w.partial, { n: m.month, v: fmtMoney(m.paidAmount), a: fmtMoney(m.amount) }) : tr(w.nth, { n: m.month })}
                right={
                  <View style={st2.col}>
                    {/* Qisman to'langan oy — qolgan qismi */}
                    <Text style={[st2.colAmt, tabular, { color: c.ink }]}>{fmtMoney(m.paid ? m.amount : monthLeft(m))}</Text>
                    <Pill label={monthLabels[m.state] ?? monthLabels.upcoming} tone={meta.tone} />
                  </View>
                }
              />
            );
          })}
        </Group>
      ) : null}

      {s.receiptPath ? (
        <Group>
          <Cell
            icon="share-outline"
            iconColor={c.sq.b}
            title={d.saleNew.shareReceipt}
            chevron
            onPress={() => {
              const url = `${API_URL}${s.receiptPath}`;
              const title = tr(d.saleNew.shareMsg, { shop: me?.org.name ?? 'Savora', no: s.saleNo });
              Share.share({ title, message: `${title}\n${url}`, url }).catch(() => undefined);
            }}
          />
        </Group>
      ) : null}

      {s.payments.length > 0 || (s.priceRefunds?.length ?? 0) > 0 || (s.itemReturns?.length ?? 0) > 0 ? (
        <Group header={d.saleDetail.paymentsHistory}>
          {[
            ...s.payments.map((p) => ({ at: p.paidAt, pay: p as Payment | null, refund: null as { amount: number; by: string } | null })),
            ...(s.priceRefunds ?? []).map((r) => ({ at: r.at, pay: null as Payment | null, refund: r })),
            ...(s.itemReturns ?? []).map((r) => ({ at: r.at, pay: null as Payment | null, refund: { amount: r.refund, by: r.by, qty: r.qty, reason: r.reason } })),
          ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()).map((x, i) => x.pay ? (
            <Cell
              key={`${x.at}-${i}`}
              icon="cash"
              iconColor={c.sq.o}
              title={fmtMoney(x.pay.amount, { suffix: true })}
              subtitle={[fmtDate(x.pay.paidAt), payMethodLabel(x.pay.method), x.pay.note, x.pay.recordedBy].filter(Boolean).join(' · ')}
            />
          ) : (
            <Cell
              key={`${x.at}-${i}`}
              icon="arrow-undo"
              iconColor={c.sq.r}
              title={`−${fmtMoney(x.refund?.amount ?? 0, { suffix: true })}`}
              subtitle={[
                fmtDate(x.at),
                x.refund && 'qty' in x.refund ? tr(d.saleDetail.returnRow, { n: qtyText(Number(x.refund.qty)) }) : d.saleDetail.priceRefund,
                x.refund && 'reason' in x.refund ? x.refund.reason : null,
                x.refund?.by,
              ].filter(Boolean).join(' · ')}
              subtitleLines={2}
            />
          ))}
        </Group>
      ) : null}

      {(s.edits?.length ?? 0) > 0 ? (
        <Group header={d.saleDetail.editsHistory}>
          {[...(s.edits ?? [])].reverse().map((e, i) => (
            <Cell
              key={`${e.at}-${i}`}
              icon="create-outline"
              iconColor={c.sq.b}
              title={e.changes.map((ch) => `${d.saleDetail.editFields[ch.field] ?? ch.field}: ${editValue(ch.field, ch.from)} → ${editValue(ch.field, ch.to)}`).join('\n')}
              titleLines={e.changes.length * 3}
              subtitle={[fmtDate(e.at), e.by].filter(Boolean).join(' · ')}
            />
          ))}
        </Group>
      ) : null}

      {canReturn || canCancel ? (
        <Group header={d.saleDetail.actions}>
          {canReturn ? (
            <Cell icon="arrow-undo" iconColor={c.sq.a} title={d.saleDetail.returnItems} chevron onPress={() => setReturnSheet(true)} />
          ) : null}
          {canCancel ? (
            <Cell icon="close-circle" iconColor={c.sq.r} title={d.saleDetail.cancelSale} destructive onPress={undoBusy ? undefined : confirmCancel} />
          ) : null}
        </Group>
      ) : null}

      {canReturn ? (
        <ReturnSheet
          visible={returnSheet}
          onClose={() => setReturnSheet(false)}
          sale={s}
          key={returnSheet ? 'open' : 'closed'}
          qtyText={qtyText}
          onDone={() => { setReturnSheet(false); res.reloadSilently(); }}
        />
      ) : null}

      <PaySheet
        visible={sheet}
        onClose={() => setSheet(false)}
        sale={s}
        suggested={nextDue}
        onPaid={() => { setSheet(false); res.reloadSilently(); }}
      />
    </Screen>
  );
}

/** Qisman qaytarish: miqdor va sabab — server avval qarzni kamaytiradi, ortig'ini naqd qaytarishni aytadi */
function ReturnSheet({ visible, onClose, sale, qtyText, onDone }: {
  visible: boolean; onClose: () => void; sale: Sale; qtyText: (n: number) => string; onDone: () => void;
}) {
  const { c } = useTheme();
  const d = useDict();
  const L = useLayout();
  const insets = useSafeAreaInsets();
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const sold = sale.qty ?? 1;
  const val = parseQty(qty, sale.unit);
  const bad = qty !== '' && (val === null || val <= 0 || val >= sold);

  async function submit() {
    if (val === null || val <= 0 || val >= sold) { Alert.alert(d.saleDetail.returnTitle, d.saleDetail.returnBadQty); return; }
    setBusy(true);
    try {
      const r = await api<{ refundAmount: number }>(`/api/mobile/sales/${sale.id}/return`, { method: 'POST', body: { qty: val, reason: reason.trim() } });
      setQty(''); setReason('');
      onDone();
      Alert.alert(d.saleDetail.returned, r.refundAmount > 0
        ? tr(d.saleDetail.returnedRefund, { n: qtyText(val), v: fmtMoney(r.refundAmount, { suffix: true }) })
        : tr(d.saleDetail.returnedNoRefund, { n: qtyText(val) }));
    } catch (e) {
      Alert.alert(d.common.error, errMsg(e, d.saleDetail.undoError));
    } finally { setBusy(false); }
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose} transparent={false}>
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={[L.content, { paddingTop: Platform.OS === 'ios' ? 16 : insets.top + 12, paddingBottom: insets.bottom + 24, gap: 18 }]} keyboardShouldPersistTaps="handled">
          <View style={st2.sheetBar}>
            <Button title={d.common.cancel} variant="plain" onPress={onClose} />
            <Text style={[st2.sheetTitle, { color: c.ink }]}>{d.saleDetail.returnTitle}</Text>
            <View style={{ width: 90 }} />
          </View>
          <Group footer={tr(d.saleDetail.returnQtyHint, { v: qtyText(sold) })}>
            <Cell title={sale.product} subtitle={`№${sale.saleNo}`} />
          </Group>
          <Field
            label={d.saleDetail.returnQty}
            value={qty}
            onChangeText={setQty}
            keyboardType="decimal-pad"
            placeholder="1"
            autoFocus
            error={bad ? d.saleDetail.returnBadQty : null}
          />
          <Field label={d.saleDetail.returnReason} value={reason} onChangeText={setReason} maxLength={300} />
          <Button title={d.saleDetail.returnBtn} size="lg" full loading={busy} disabled={!qty || bad} onPress={submit} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function PaySheet({ visible, onClose, sale, suggested, onPaid }: {
  visible: boolean; onClose: () => void; sale: Sale; suggested: number; onPaid: () => void;
}) {
  const { c } = useTheme();
  const d = useDict();
  const L = useLayout();
  const insets = useSafeAreaInsets();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PayMethod>('cash');
  const [busy, setBusy] = useState(false);
  const val = Number(digits(amount)) || 0;
  const tooMuch = val > sale.remainingAmount;

  async function pay() {
    if (!val) { Alert.alert(d.saleDetail.sumTitle, d.saleDetail.sumMsg); return; }
    if (tooMuch) { Alert.alert(d.saleDetail.sumTitle, tr(d.saleDetail.sumMax, { v: fmtMoney(sale.remainingAmount, { suffix: true }) })); return; }
    setBusy(true);
    try {
      await api(`/api/mobile/sales/${sale.id}`, { method: 'POST', body: { amount: val, note: 'Mobil to\'lov', method } });
      setAmount('');
      onPaid();
      Alert.alert(d.saleDetail.accepted, tr(d.saleDetail.acceptedMsg, { v: fmtMoney(val, { suffix: true }) }));
    } catch (e) {
      Alert.alert(d.common.error, errMsg(e, d.saleDetail.payError));
    } finally { setBusy(false); }
  }

  const quick = [
    ...(sale.plan && suggested > 0 && suggested < sale.remainingAmount ? [{ key: suggested, label: tr(d.installment[sale.plan.unit ?? 'month'].one, { v: fmtMoney(suggested) }) }] : []),
    { key: sale.remainingAmount, label: tr(d.saleDetail.full, { v: fmtMoney(sale.remainingAmount) }) },
  ];

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose} transparent={false}>
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={[L.content, { paddingTop: Platform.OS === 'ios' ? 16 : insets.top + 12, paddingBottom: insets.bottom + 24, gap: 18 }]} keyboardShouldPersistTaps="handled">
          <View style={st2.sheetBar}>
            <Button title={d.common.cancel} variant="plain" onPress={onClose} />
            <Text style={[st2.sheetTitle, { color: c.ink }]}>{d.saleDetail.payTitle}</Text>
            <View style={{ width: 90 }} />
          </View>
          <Group>
            <Cell title={sale.customer ?? sale.product} subtitle={`№${sale.saleNo}`} />
            <Cell title={d.common.remaining} value={fmtMoney(sale.remainingAmount, { suffix: true })} valueColor={c.bad} />
          </Group>
          <Field
            label={d.saleDetail.payAmount}
            value={grouped(amount)}
            onChangeText={(v) => setAmount(digits(v))}
            keyboardType="numeric"
            placeholder="0"
            suffix={d.format.currency}
            autoFocus
            error={tooMuch ? d.saleDetail.tooMuch : null}
          />
          <Chips options={quick} value={val || null} onChange={(k) => setAmount(String(k))} />
          <Chips options={PAY_METHODS.map((m) => ({ key: m, label: payMethodLabel(m) }))} value={method} onChange={setMethod} />
          <Button title={d.saleDetail.accept} value={val ? fmtMoney(val) : undefined} size="lg" full loading={busy} disabled={!val || tooMuch} onPress={pay} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const st2 = StyleSheet.create({
  amount: { fontSize: 15, fontWeight: '700' },
  col: { alignItems: 'flex-end', gap: 3 },
  colAmt: { fontSize: 15, fontWeight: '600' },
  sheetBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sheetTitle: { fontSize: 17, fontWeight: '600' },
});
