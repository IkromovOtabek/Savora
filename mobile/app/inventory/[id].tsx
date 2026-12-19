import { useCallback, useEffect, useRef, useState } from 'react';
import { View, StyleSheet, Pressable, Linking, Modal, useWindowDimensions } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { api, ApiError, errMsg } from '@/lib/api';
import { newClientSaleId } from '@/lib/offline';
import { useCan } from '@/lib/auth';
import { useTheme } from '@/lib/theme';
import { useDebounced } from '@/lib/hooks';
import { useDict, tr } from '@/lib/i18n';
import { fmtQty, parseQty, qtyWithUnit } from '@/lib/qty';
import { scanToBarcode } from '@/lib/gs1';
import { signedQty, type Candidate, type CountLine, type CountView, type LineFilter } from '@/lib/inventory';
import { Text } from '@/components/ui/Text';
import {
  Screen, NavBar, LargeTitle, Group, Cell, Button, Chips, SearchField, Field, Loading, ErrorState, InlineError, EmptyState, ProgressBar, Sheet,
} from '@/components/ui';

const PAGE = 100;
const FILTERS: LineFilter[] = ['all', 'uncounted', 'counted', 'diff'];
type Input = { code?: string; productId?: string; mode: 'add' | 'set'; qty?: number | null; opId?: string };

/**
 * Inventarizatsiya — sanash ekrani (server: /api/mobile/inventory/[id], .../lines). Kamera uzluksiz skanerlaydi:
 * har skanerlash +1 (IMEI — 1, qayta skanerlash idempotent); qatorni bosib — aniq miqdor. Skanerlar navbat bilan
 * yuboriladi (tartib buzilmaydi); internet uzilsa — yuborilmaganlar saqlanib «Qayta yuborish» chiqadi.
 * Natijani ko'rib chiqish va omborga qo'llash — web'da.
 */
export default function InventoryCount() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { c } = useTheme();
  const d = useDict();
  const k = d.inventory;
  const units = d.productFields.units as Record<string, string>;
  const can = useCan();
  const [view, setView] = useState<CountView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<LineFilter>('all');
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const [limit, setLimit] = useState(PAGE);
  const [msg, setMsg] = useState<{ text: string; tone: 'ok' | 'warn' | 'bad' } | null>(null);
  const [camera, setCamera] = useState(false);
  const [edit, setEdit] = useState<CountLine | null>(null);
  const [editText, setEditText] = useState('');
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [pending, setPending] = useState<Input[]>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const open = view?.status === 'counting' && !view.applying;
  const editable = open && can('inventory.count');

  const load = useCallback(async (pull = false) => {
    if (!id) return;
    if (pull) setRefreshing(true);
    try {
      const p = new URLSearchParams({ filter, limit: String(limit) });
      if (dq) p.set('q', dq);
      const r = await api<CountView>(`/api/mobile/inventory/${id}?${p.toString()}`);
      setView(r);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setRefreshing(false);
    }
  }, [id, filter, dq, limit]);

  useEffect(() => { void load(); }, [load]);

  const upsert = useCallback((line: CountLine) => {
    setView((v) => {
      if (!v) return v;
      const i = v.lines.findIndex((l) => l.id === line.id);
      const wasCounted = i !== -1 && v.lines[i].countedQty !== null;
      const lines = i === -1 ? [line, ...v.lines] : v.lines.map((l) => (l.id === line.id ? line : l));
      // Progress: sanalganlar soni (qator ro'yxatda bo'lmasa — yangi qator yoki hali yuklanmagan)
      const delta = (line.countedQty !== null ? 1 : 0) - (wasCounted ? 1 : 0);
      const counted = i === -1 ? v.akt.counted + (line.countedQty !== null ? 1 : 0) : v.akt.counted + delta;
      return { ...v, lines, total: i === -1 ? v.total + 1 : v.total, akt: { ...v.akt, counted: Math.max(0, counted), lines: i === -1 ? Math.max(v.akt.lines, v.total + 1) : v.akt.lines } };
    });
  }, []);

  const send = useCallback((raw: Input) => {
    // «add» — bitta opId (UUID); «Qayta yuborish» o'sha opId bilan ketadi → server takrorni qo'shmaydi
    const input: Input = raw.mode === 'add' && !raw.opId ? { ...raw, opId: newClientSaleId() } : raw;
    queue.current = queue.current.then(async () => {
      try {
        const r = await api<{ line: CountLine; already: boolean }>(`/api/mobile/inventory/${id}/lines`, { method: 'POST', body: input });
        upsert(r.line);
        const name = r.line.variantName ? `${r.line.name} · ${r.line.variantName}` : r.line.name;
        setMsg(r.already
          ? { text: tr(k.already, { name }), tone: 'warn' }
          : { text: tr(k.added, { name, qty: r.line.countedQty === null ? k.notCounted : qtyWithUnit(r.line.countedQty, r.line.trackQuantity ? r.line.unit : 'dona', units) }), tone: 'ok' });
      } catch (e) {
        if (e instanceof ApiError && e.code === 'ambiguous' && Array.isArray(e.details?.candidates)) {
          setCamera(false);
          setCandidates(e.details.candidates as Candidate[]);
          return;
        }
        // Javob kelmadi — sanoq yo'qolmasin: navbatda saqlaymiz, foydalanuvchi qayta yuboradi.
        // Timeout'da server yozgan bo'lsa ham xavfsiz: «add» o'sha opId bilan ketadi (no-op), «set» — aniq qiymat.
        if (e instanceof ApiError && e.status === 0) setPending((p) => [...p, input]);
        setMsg({ text: errMsg(e), tone: 'bad' });
        if (e instanceof ApiError && (e.code === 'locked' || e.code === 'badState')) void load();
      }
    });
  }, [id, upsert, k, units, load]);

  function retryPending() {
    const list = pending;
    setPending([]);
    list.forEach(send);
  }

  function openEdit(l: CountLine) {
    if (!editable) return;
    setEdit(l);
    setEditText(l.countedQty === null ? '' : String(l.countedQty).replace('.', ','));
  }

  function saveEdit() {
    if (!edit) return;
    const t = editText.trim();
    if (t === '') { send({ productId: edit.productId, mode: 'set', qty: null }); setEdit(null); return; }
    // 0 — «yo'q» (sanaldi, topilmadi); parseQty 0 ni rad etadi, shuning uchun alohida
    const zero = Number(t.replace(',', '.')) === 0;
    const n = zero ? 0 : parseQty(t, edit.trackQuantity ? edit.unit : 'dona');
    // IMEI (yakka) tovar — faqat 0 yoki 1 (server ham tekshiradi)
    if (n === null || (!edit.trackQuantity && n > 1)) { setMsg({ text: k.badQty, tone: 'bad' }); return; }
    send({ productId: edit.productId, mode: 'set', qty: n });
    setEdit(null);
  }

  if (!view && !error) return <Loading full />;
  if (!view) return <Screen header={<NavBar />}><ErrorState message={error ?? ''} onRetry={() => load()} /></Screen>;

  const pct = view.akt.lines ? view.akt.counted / view.akt.lines : 0;

  return (
    <Screen header={<NavBar />} refreshing={refreshing} onRefresh={() => load(true)} gap={14}>
      <LargeTitle title={view.docNo} subtitle={`${view.branchName} · ${k.types[view.type]} · ${k.status[view.status]}`} />
      <View style={{ gap: 6 }}>
        <ProgressBar value={pct} />
        <Text style={{ color: c.ink3, fontSize: 13 }}>{tr(k.progress, { counted: view.akt.counted, lines: view.akt.lines })}</Text>
      </View>

      {view.status === 'draft' ? <InlineError message={k.draftHint} /> : !open ? <InlineError message={k.closed} /> : !editable ? <InlineError message={k.noPerm} /> : (
        <>
          <Button title={k.scan} icon="scan-outline" size="lg" full onPress={() => setCamera(true)} />
          {msg ? <Text style={{ color: msg.tone === 'ok' ? c.ok : msg.tone === 'warn' ? c.warn : c.bad, fontWeight: '600' }}>{msg.text}</Text> : null}
          {pending.length ? <Button title={`${tr(k.pending, { n: pending.length })} · ${k.retry}`} variant="tinted" onPress={retryPending} /> : null}
        </>
      )}

      <SearchField value={q} onChangeText={setQ} placeholder={k.search} />
      <Chips options={FILTERS.map((f) => ({ key: f, label: k.filters[f] }))} value={filter} onChange={(f) => { setFilter(f); setLimit(PAGE); }} />
      {error ? <InlineError message={error} onRetry={() => load()} /> : null}

      {view.lines.length === 0 ? (
        <EmptyState icon="clipboard-outline" title={dq ? d.common.notFound : k.empty} />
      ) : (
        <>
          <Group>
            {view.lines.map((l) => {
              const book = l.countedQty !== null ? (l.bookQty ?? 0) : l.liveQty;
              const u = l.trackQuantity ? l.unit : 'dona';
              return (
                <Cell
                  key={l.id}
                  title={l.variantName ? `${l.name} · ${l.variantName}` : l.name}
                  subtitle={[l.code ?? '', tr(k.book, { n: qtyWithUnit(book, u, units) })].filter(Boolean).join(' · ')}
                  value={l.countedQty === null ? k.notCounted : tr(k.counted, { n: fmtQty(l.countedQty) })}
                  valueStrong={l.countedQty !== null}
                  valueColor={l.diff ? (l.diff < 0 ? c.bad : c.ok) : undefined}
                  onPress={editable ? () => openEdit(l) : undefined}
                  chevron={editable}
                >
                  {l.diff ? <Text style={{ color: l.diff < 0 ? c.bad : c.ok, fontSize: 13, fontWeight: '600' }}>{tr(k.diff, { n: signedQty(l.diff, fmtQty) })}</Text> : null}
                </Cell>
              );
            })}
          </Group>
          {view.total > view.lines.length ? <Button title={d.common.loadMore} variant="tinted" onPress={() => setLimit((n) => n + PAGE)} /> : null}
        </>
      )}

      <Sheet
        visible={!!edit}
        onClose={() => setEdit(null)}
        title={k.editTitle}
        subtitle={edit ? (edit.variantName ? `${edit.name} · ${edit.variantName}` : edit.name) : undefined}
        footer={<Button title={k.save} size="lg" full onPress={saveEdit} />}
      >
        <Field
          value={editText}
          onChangeText={(v) => setEditText(v.replace(/[^\d.,]/g, ''))}
          keyboardType="decimal-pad"
          autoFocus
          placeholder={k.notCounted}
          hint={k.editHint}
          suffix={edit ? (edit.trackQuantity ? units[edit.unit ?? 'dona'] : units.dona) : undefined}
        />
        {edit?.trackQuantity ? <Button title={k.plusOne} variant="tinted" onPress={() => { send({ productId: edit.productId, mode: 'add' }); setEdit(null); }} /> : null}
        {edit?.countedQty !== null ? <Button title={k.reset} variant="plain" onPress={() => { if (edit) send({ productId: edit.productId, mode: 'set', qty: null }); setEdit(null); }} /> : null}
      </Sheet>

      <Sheet visible={!!candidates} onClose={() => setCandidates(null)} title={k.pickTitle}>
        <Group>
          {(candidates ?? []).map((x) => (
            <Cell
              key={x.id}
              title={x.variantName ? `${x.name} · ${x.variantName}` : x.name}
              subtitle={[x.code ?? '', tr(k.book, { n: fmtQty(x.stock) })].filter(Boolean).join(' · ')}
              chevron
              onPress={() => { setCandidates(null); send({ productId: x.id, mode: 'add' }); }}
            />
          ))}
        </Group>
      </Sheet>

      {camera ? <ScanModal onClose={() => setCamera(false)} onCode={(code) => send({ code, mode: 'add' })} message={msg?.text ?? null} /> : null}
    </Screen>
  );
}

/** Uzluksiz skaner: bitta kod qayta-qayta o'qilmasin — bir xil kod 1,5 s ichida takrorlansa e'tiborsiz */
function ScanModal({ onClose, onCode, message }: { onClose: () => void; onCode: (code: string) => void; message: string | null }) {
  const d = useDict();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [permission, requestPermission] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const last = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const onScan = useCallback(({ data }: { data: string }) => {
    const code = scanToBarcode(String(data || ''));
    if (!code) return;
    const now = Date.now();
    if (last.current.code === code && now - last.current.at < 1500) return;
    last.current = { code, at: now };
    onCode(code);
  }, [onCode]);

  const frameW = Math.min(width * 0.76, 360);

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      {!permission ? <Loading full /> : !permission.granted ? (
        <Screen header={<NavBar backLabel={d.common.close} onBack={onClose} />}>
          <EmptyState icon="camera-outline" title={d.scan.permTitle} message={permission.canAskAgain ? d.scan.permAsk : d.scan.permBlocked} />
          <Button
            title={permission.canAskAgain ? d.scan.grant : d.scan.openSettings}
            size="lg"
            full
            onPress={() => (permission.canAskAgain ? requestPermission() : Linking.openSettings())}
          />
        </Screen>
      ) : (
        <View style={{ flex: 1, backgroundColor: '#000' }}>
          <CameraView
            style={StyleSheet.absoluteFill}
            enableTorch={torch}
            barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'qr', 'datamatrix'] }}
            onBarcodeScanned={onScan}
          />
          <View style={[s.top, { paddingTop: insets.top + 8 }]}>
            <Pressable style={({ pressed }) => [s.round, pressed && { opacity: 0.5 }]} onPress={() => setTorch((t) => !t)} hitSlop={8} accessibilityLabel={d.scan.torch}>
              <Ionicons name={torch ? 'flash' : 'flash-outline'} size={22} color="#fff" />
            </Pressable>
            <Text style={s.title}>{d.inventory.title}</Text>
            <Pressable style={({ pressed }) => [s.round, pressed && { opacity: 0.5 }]} onPress={onClose} hitSlop={8} accessibilityLabel={d.common.close}>
              <Ionicons name="close" size={24} color="#fff" />
            </Pressable>
          </View>
          <View pointerEvents="none" style={s.center}>
            <View style={[s.frame, { width: frameW, height: frameW * 0.55 }]} />
          </View>
          <View style={[s.hint, { bottom: insets.bottom + 40 }]}>
            <Text style={s.hintT}>{message ?? d.inventory.scanHint}</Text>
          </View>
        </View>
      )}
    </Modal>
  );
}

const s = StyleSheet.create({
  top: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 },
  title: { color: '#fff', fontSize: 17, fontWeight: '600' },
  round: { width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center' },
  center: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  frame: { borderWidth: 3, borderColor: '#fff', borderRadius: 18 },
  hint: { position: 'absolute', left: 0, right: 0, alignItems: 'center', paddingHorizontal: 20 },
  hintT: { color: '#fff', fontSize: 15, fontWeight: '600', backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, overflow: 'hidden', textAlign: 'center' },
});
