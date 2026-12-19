import { useCallback, useRef, useState } from 'react';
import { View, StyleSheet, Alert, Linking, Pressable, useWindowDimensions } from 'react-native';
import { Text } from '@/components/ui/Text';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { api, errMsg } from '@/lib/api';
import { useOfflinePos } from '@/lib/offlinePos';
import { useCan } from '@/lib/auth';
import { findByCode, isNetworkError, toPicked } from '@/lib/offline';
import { putPicked, isSellable, saleHref, type PickedProduct } from '@/lib/pick';
import { fmtMoney } from '@/lib/format';
import { putChoice } from '@/lib/catalog';
import { Screen, NavBar, EmptyState, Button, Loading } from '@/components/ui';
import { useDict, tr } from '@/lib/i18n';
import { gtinToBarcode, isMarkingCode, parseGs1 } from '@/lib/gs1';

interface Item extends PickedProduct { imei: string; barcode: string | null; barcodes?: string[]; productId?: string | null }

export default function Scan() {
  const router = useRouter();
  const { mode } = useLocalSearchParams<{ mode?: string }>();
  const pickMode = mode === 'pick';
  // capture — kodni o'qib, chaqirgan formaga qaytaradi (mahsulot qidirilmaydi)
  const captureMode = mode === 'capture';
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const d = useDict();
  const pos = useOfflinePos();
  const can = useCan();
  const canCreate = can('product.create');
  const canView = can('products.view');
  const canSell = can('sale.create');
  const [permission, requestPermission] = useCameraPermissions();
  const [busy, setBusy] = useState(false);
  const [torch, setTorch] = useState(false);
  const lock = useRef(false);

  const unlock = () => { lock.current = false; setBusy(false); };

  const onScan = useCallback(async ({ data }: { data: string }) => {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    // DataMatrix markirovka kodi (GS1) → mahsulot shtrix-kodi (GTIN → EAN-13); qidiruv va forma shu bilan ishlaydi
    const raw = String(data || '').trim();
    const gs1 = parseGs1(raw);
    const marking = isMarkingCode(gs1);
    const code = gs1 ? gtinToBarcode(gs1.gtin) : raw;
    if (captureMode) {
      putChoice('barcode', code);
      if (marking) putChoice('markingScan', true);
      router.back();
      return;
    }
    try {
      const r = await api<{ items: Item[] }>(`/api/mobile/products?q=${encodeURIComponent(code)}`);
      // Aniq mos kelganini birinchi olamiz (IMEI/shtrix/yorliqdagi mahsulot ID), bo'lmasa birinchisi
      const norm = code.replace(/\s/g, '').toUpperCase();
      const hit = r.items.find((p) => p.imei?.toUpperCase() === norm || p.barcode === code || !!p.barcodes?.includes(code) || p.productId?.toUpperCase() === norm) ?? r.items[0];
      if (hit) {
        if (pickMode) {
          if (hit.status !== 'in_stock' || hit.available <= 0) {
            Alert.alert(d.scan.notInSale, tr(d.scan.notInSaleMsg, { name: hit.name }), [{ text: d.scan.rescan, onPress: unlock }]);
            return;
          }
          putPicked({ id: hit.id, name: hit.name, salePrice: hit.salePrice, available: hit.available, trackQuantity: hit.trackQuantity, status: hit.status, unit: hit.unit ?? null });
          router.back();
        } else if (canView) {
          router.replace(`/product/${hit.id}`);
        } else if (canSell && isSellable(hit)) {
          router.replace(saleHref(hit) as never);
        } else {
          Alert.alert(hit.name, tr(d.scan.priceMsg, { price: fmtMoney(hit.salePrice, { suffix: true }) }), [{ text: d.scan.rescan, onPress: unlock }]);
        }
      } else {
        Alert.alert(d.common.notFound, tr(d.scan.notFoundMsg, { code }), [
          { text: d.scan.rescan, style: 'cancel', onPress: unlock },
          ...(pickMode || !canCreate ? [] : [{ text: d.scan.addNew, onPress: () => router.replace(`/product-new?code=${encodeURIComponent(code)}`) }]),
        ]);
      }
    } catch (e) {
      // Internet yo'q, sotish rejimi — qurilmadagi oflayn katalogdan qidiramiz
      const local = pickMode && isNetworkError(e) ? findByCode(pos.catalog, code) : null;
      if (local) {
        if (local.available <= 0) {
          Alert.alert(d.scan.notInSale, tr(d.scan.notInSaleMsg, { name: local.name }), [{ text: d.scan.rescan, onPress: unlock }]);
          return;
        }
        pos.markOffline();
        putPicked(toPicked(local));
        router.back();
        return;
      }
      Alert.alert(d.common.error, errMsg(e, d.scan.searchError), [{ text: d.common.retry, onPress: unlock }]);
    }
  }, [router, pickMode, captureMode, d, pos, canCreate, canView, canSell]);

  if (!permission) return <Loading full />;

  if (!permission.granted) {
    const blocked = !permission.canAskAgain;
    return (
      <Screen header={<NavBar backLabel={d.common.close} />}>
        <EmptyState
          icon="camera-outline"
          title={d.scan.permTitle}
          message={blocked ? d.scan.permBlocked : d.scan.permAsk}
        />
        <Button
          title={blocked ? d.scan.openSettings : d.scan.grant}
          size="lg"
          full
          onPress={() => (blocked ? Linking.openSettings() : requestPermission())}
        />
      </Screen>
    );
  }

  const frameW = Math.min(width * 0.76, 360);

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <CameraView
        style={StyleSheet.absoluteFill}
        enableTorch={torch}
        barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'qr', 'datamatrix'] }}
        onBarcodeScanned={busy ? undefined : onScan}
      />
      <View style={[s.top, { paddingTop: insets.top + 8 }]}>
        <Pressable style={({ pressed }) => [s.round, pressed && { opacity: 0.5 }]} onPress={() => setTorch((t) => !t)} hitSlop={8} accessibilityLabel={d.scan.torch}>
          <Ionicons name={torch ? 'flash' : 'flash-outline'} size={22} color="#fff" />
        </Pressable>
        <Text style={s.title}>{captureMode ? d.common.barcodeScanner : pickMode ? d.scan.titlePick : d.scan.title}</Text>
        <Pressable style={({ pressed }) => [s.round, pressed && { opacity: 0.5 }]} onPress={() => router.back()} hitSlop={8} accessibilityLabel={d.common.close}>
          <Ionicons name="close" size={24} color="#fff" />
        </Pressable>
      </View>
      <View pointerEvents="none" style={s.center}>
        <View style={[s.frame, { width: frameW, height: frameW * 0.55 }]} />
      </View>
      <View style={[s.hint, { bottom: insets.bottom + 40 }]}>
        <Text style={s.hintT}>{busy && !captureMode ? d.scan.searching : d.scan.hint}</Text>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  top: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 },
  title: { color: '#fff', fontSize: 17, fontWeight: '600' },
  round: { width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center' },
  center: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  frame: { borderWidth: 3, borderColor: '#fff', borderRadius: 18 },
  hint: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  hintT: { color: '#fff', fontSize: 15, fontWeight: '600', backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, overflow: 'hidden' },
});
