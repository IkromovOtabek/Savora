import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { api, errMsg } from '@/lib/api';
import { useTheme } from '@/lib/theme';
import { fmtDate } from '@/lib/format';
import { useDict, tr } from '@/lib/i18n';
import { Screen, NavBar, LargeTitle, Group, Cell, Pill, Loading, EmptyState, ErrorState, AmountColumn } from '@/components/ui';
import type { CountSummary } from '@/lib/inventory';

/**
 * Inventarizatsiya — ochiq sanoqlar ro'yxati (server: /api/mobile/inventory?open=1). Yaratish va omborga
 * qo'llash — web'da (farq aktini ko'rib chiqish uchun); bu yerda skaner bilan sanash.
 */
export default function InventoryList() {
  const router = useRouter();
  const { c } = useTheme();
  const d = useDict();
  const k = d.inventory;
  const [items, setItems] = useState<CountSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (pull = false) => {
    if (pull) setRefreshing(true);
    try {
      const r = await api<{ items: CountSummary[] }>('/api/mobile/inventory?open=1');
      setItems(r.items);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  return (
    <Screen header={<NavBar />} refreshing={refreshing} onRefresh={() => load(true)} gap={14}>
      <LargeTitle title={k.title} subtitle={k.subtitle} />
      {items === null && !error ? <Loading /> : error && !items ? (
        <ErrorState message={error} onRetry={() => load()} />
      ) : !items || items.length === 0 ? (
        <EmptyState icon="clipboard-outline" title={k.empty} message={k.emptyHint} />
      ) : (
        <Group>
          {items.map((x) => (
            <Cell
              key={x.id}
              icon="clipboard"
              iconColor={x.status === 'counting' ? c.sq.b : c.sq.a}
              title={`${x.docNo} · ${x.branchName}`}
              subtitle={[
                [k.types[x.type], fmtDate(x.startedAt ?? x.createdAt)].join(' · '),
                x.totals ? tr(k.progress, { counted: x.totals.counted, lines: x.totals.lines }) : x.note ?? '',
              ].filter(Boolean).join('\n')}
              subtitleLines={2}
              right={<AmountColumn amount=""><Pill label={k.status[x.status]} tone={x.status === 'counting' ? 'br' : 'mut'} /></AmountColumn>}
              chevron
              onPress={() => router.push(`/inventory/${x.id}`)}
            />
          ))}
        </Group>
      )}
    </Screen>
  );
}
