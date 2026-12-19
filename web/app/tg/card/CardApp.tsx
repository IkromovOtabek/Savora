'use client';

import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';
import { fmtMoney } from '@/lib/format';
import type { LoyaltyCardView } from '@/lib/loyaltyCard';

/** Telegram WebApp (faqat kerakli qismi). `window.Telegram` global turi app/tg/TgEntry.tsx da e'lon qilingan. */
interface TgWebAppLite {
  initData: string;
  ready: () => void;
  expand: () => void;
}

function getInitData(): Promise<string> {
  return new Promise((resolve) => {
    let tries = 0;
    const tick = () => {
      const wa = (window as unknown as { Telegram?: { WebApp?: TgWebAppLite } }).Telegram?.WebApp;
      if (wa) {
        try { wa.ready(); wa.expand(); } catch { /* ignore */ }
        resolve(wa.initData || '');
        return;
      }
      if (tries++ < 20) setTimeout(tick, 150);
      else resolve('');
    };
    tick();
  });
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'noTelegram' }
  | { kind: 'error'; rate?: boolean }
  | { kind: 'ready'; cards: LoyaltyCardView[] };

// Telegram mavzu ranglari (telegram-web-app.js `--tg-theme-*` o'zgaruvchilarini qo'yadi), bo'lmasa — yorug' zaxira
const C = {
  bg: 'var(--tg-theme-secondary-bg-color, #f2f3f5)',
  card: 'var(--tg-theme-bg-color, #ffffff)',
  text: 'var(--tg-theme-text-color, #111827)',
  hint: 'var(--tg-theme-hint-color, #6b7280)',
  accent: 'var(--tg-theme-button-color, #2563eb)',
  accentText: 'var(--tg-theme-button-text-color, #ffffff)',
};

const S: Record<string, CSSProperties> = {
  page: { minHeight: '100dvh', background: C.bg, color: C.text, padding: '16px 14px 32px', fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
  wrap: { maxWidth: 440, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 14 },
  h1: { fontSize: 20, fontWeight: 700, margin: '4px 2px 2px' },
  card: { background: C.card, borderRadius: 18, padding: 18, boxShadow: '0 1px 3px rgba(0,0,0,.08)', display: 'flex', flexDirection: 'column', gap: 12 },
  head: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 },
  shop: { fontSize: 17, fontWeight: 700, lineHeight: 1.25 },
  who: { fontSize: 13, color: C.hint, marginTop: 2 },
  badge: { background: C.accent, color: C.accentText, borderRadius: 999, padding: '4px 10px', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' },
  label: { fontSize: 12, color: C.hint, textTransform: 'uppercase', letterSpacing: '.04em' },
  balance: { fontSize: 30, fontWeight: 800, lineHeight: 1.1 },
  chips: { display: 'flex', flexWrap: 'wrap', gap: 6 },
  chip: { border: `1px solid ${C.hint}`, color: C.text, borderRadius: 999, padding: '3px 10px', fontSize: 13, opacity: 0.9 },
  hintText: { fontSize: 13, color: C.hint, lineHeight: 1.4 },
  qrBox: { background: '#ffffff', borderRadius: 14, padding: 12, alignSelf: 'center', width: '100%', maxWidth: 260 },
  qr: { width: '100%', height: 'auto', display: 'block', imageRendering: 'pixelated' },
  cardNo: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 24, fontWeight: 700, letterSpacing: '.06em', textAlign: 'center', userSelect: 'all' },
  center: { textAlign: 'center', padding: '48px 12px', display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center' },
  btn: { background: C.accent, color: C.accentText, border: 0, borderRadius: 12, padding: '10px 18px', fontSize: 15, fontWeight: 600 },
};

export default function CardApp() {
  const d = useDict();
  const T = d.loyaltyCard;
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });

  const load = useCallback(async () => {
    setPhase({ kind: 'loading' });
    const initData = await getInitData();
    if (!initData) { setPhase({ kind: 'noTelegram' }); return; }
    try {
      const res = await fetch('/api/tg/card', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ initData }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.ok && Array.isArray(j.cards)) setPhase({ kind: 'ready', cards: j.cards });
      else if (res.status === 401) setPhase({ kind: 'noTelegram' });
      else setPhase({ kind: 'error', rate: res.status === 429 });
    } catch {
      setPhase({ kind: 'error' });
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <main style={S.page}>
      <div style={S.wrap}>
        <h1 style={S.h1}>{T.title}</h1>

        {phase.kind === 'loading' && <div style={S.center}><span style={S.hintText}>{T.loading}</span></div>}

        {phase.kind === 'noTelegram' && <div style={S.center}><span style={S.hintText}>{T.openInTelegram}</span></div>}

        {phase.kind === 'error' && (
          <div style={S.center}>
            <span style={S.hintText}>{phase.rate ? T.rateLimited : T.error}</span>
            <button type="button" style={S.btn} onClick={() => void load()}>{T.retry}</button>
          </div>
        )}

        {phase.kind === 'ready' && phase.cards.length === 0 && (
          <div style={{ ...S.card, ...S.center }}>
            <strong>{T.emptyTitle}</strong>
            <span style={S.hintText}>{T.emptyHint}</span>
          </div>
        )}

        {phase.kind === 'ready' && phase.cards.map((c) => (
          <section key={c.orgId} style={S.card}>
            <div style={S.head}>
              <div>
                <div style={S.shop}>{c.shopName}</div>
                {(c.customerName || c.phoneMasked) && (
                  <div style={S.who}>{[c.customerName, c.phoneMasked].filter(Boolean).join(' · ')}</div>
                )}
              </div>
              {c.tierPercent > 0 && <span style={S.badge}>{tr(T.tierDiscount, { v: c.tierPercent })}</span>}
            </div>

            <div>
              <div style={S.label}>{T.balance}</div>
              <div style={S.balance}>{fmtMoney(Math.max(0, c.balance))} <span style={{ fontSize: 16, fontWeight: 600 }}>{T.currency}</span></div>
            </div>

            {c.cashbackPercent > 0 && (
              <div style={S.chips}><span style={S.chip}>{tr(T.cashback, { v: c.cashbackPercent })}</span></div>
            )}

            {c.nextTier ? (
              <div style={S.hintText}>{tr(T.nextTier, { p: c.nextTier.percent, sum: fmtMoney(c.nextTier.amountLeft) })}</div>
            ) : c.tier ? (
              <div style={S.hintText}>{T.topTier}</div>
            ) : null}

            <div style={S.qrBox}>
              {/* eslint-disable-next-line @next/next/no-img-element -- server tomonida yaratilgan data URL */}
              <img src={c.qrDataUrl} alt={c.cardNo} style={S.qr} />
            </div>
            <div>
              <div style={{ ...S.label, textAlign: 'center' }}>{T.cardNo}</div>
              <div style={S.cardNo}>{c.cardNo}</div>
            </div>
            <div style={{ ...S.hintText, textAlign: 'center' }}>{T.showCashier}</div>
          </section>
        ))}
      </div>
    </main>
  );
}
