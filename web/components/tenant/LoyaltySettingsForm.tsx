'use client';

import { useActionState, useState } from 'react';
import { saveLoyaltySettingsAction } from '@/app/actions/loyaltySettings';
import { LOYALTY_LIMITS, type LoyaltySettings } from '@/lib/loyalty/calc';
import { useDict } from '@/lib/i18n/client';
import { useToastOnState } from '@/lib/useToastOnState';
import { tr } from '@/lib/i18n/fmt';
import { toast } from '@/lib/toast';

type TierRow = { key: number; minSpend: string; percent: string };

/** Sozlamalar → «Sodiqlik»: keshbek, bonus bilan to'lash, muddat, jamg'arma chegirma darajalari */
export default function LoyaltySettingsForm({ initial, cardLink }: { initial: LoyaltySettings; cardLink: string | null }) {
  const k = useDict().loyalty.settings;
  const [state, action, pending] = useActionState(saveLoyaltySettingsAction, null);
  useToastOnState(state);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [redeem, setRedeem] = useState(initial.redeemEnabled);
  const [seq, setSeq] = useState(initial.tiers.length);
  const [tiers, setTiers] = useState<TierRow[]>(() =>
    initial.tiers.map((t, i) => ({ key: i, minSpend: String(t.minSpend), percent: String(t.percent) })));

  const setTier = (key: number, field: 'minSpend' | 'percent', v: string) =>
    setTiers((rows) => rows.map((r) => (r.key === key ? { ...r, [field]: v } : r)));
  const addTier = () => {
    if (tiers.length >= LOYALTY_LIMITS.maxTiers) return;
    setTiers((rows) => [...rows, { key: seq, minSpend: '', percent: '' }]);
    setSeq((n) => n + 1);
  };
  // Saqlashda server summa bo'yicha tartiblaydi; formada ham chiqib ketgach (blur) tartiblanadi
  const sortTiers = () =>
    setTiers((rows) => [...rows].sort((a, b) => (Number(a.minSpend) || 0) - (Number(b.minSpend) || 0)));
  const tiersJson = JSON.stringify(tiers.map((r) => ({ minSpend: r.minSpend.replace(/\s/g, ''), percent: r.percent.replace(',', '.') })));

  const copyLink = () => {
    if (!cardLink) return;
    navigator.clipboard?.writeText(cardLink).then(() => toast(k.copied), () => {});
  };

  return (
    <form action={action} className="ss-card ss-form ss-notify">
      <div>
        <h2 className="ss-h">{k.title}</h2>
        <p className="ss-hint">{k.sub}</p>
      </div>
      <input type="hidden" name="_flags" value="1" />
      <input type="hidden" name="tiers" value={tiersJson} />

      <label className="ss-toggle">
        <span><b>{k.enabled}</b>{!enabled && <small>{k.offHint}</small>}</span>
        <input type="checkbox" name="enabled" value="1" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
      </label>

      {enabled && cardLink && (
        <div className="ss-field">
          <b>{k.cardLink}</b>
          <div className="ss-rate">
            <span style={{ overflowWrap: 'anywhere', color: 'var(--ink-1)' }}>{cardLink}</span>
            <button type="button" className="btn btn-secondary" onClick={copyLink}>{k.copy}</button>
          </div>
          <small className="ss-hint">{k.cardLinkHint}</small>
        </div>
      )}

      <fieldset className="ss-fieldset" disabled={!enabled} style={enabled ? undefined : { opacity: 0.6 }}>
        <div className="ss-form">
          <div className="auth-field">
            <label htmlFor="ly-cashback">{k.cashbackPercent}</label>
            <input id="ly-cashback" name="cashbackPercent" type="number" inputMode="decimal" min={0} max={LOYALTY_LIMITS.maxCashback} step={0.1}
              defaultValue={initial.cashbackPercent} required />
            <small className="field-hint">{k.cashbackHint}</small>
          </div>
          <div className="auth-field">
            <label htmlFor="ly-min">{k.minPurchase}</label>
            <input id="ly-min" name="minPurchase" type="number" inputMode="numeric" min={0} step={1} defaultValue={initial.minPurchase} required />
            <small className="field-hint">{k.minPurchaseHint}</small>
          </div>
          <div className="auth-field">
            <label htmlFor="ly-exp">{k.expiryDays}</label>
            <input id="ly-exp" name="expiryDays" type="number" inputMode="numeric" min={0} max={LOYALTY_LIMITS.maxExpiryDays} step={1}
              defaultValue={initial.expiryDays} required />
            <small className="field-hint">{k.expiryHint}</small>
          </div>

          <label className="ss-toggle">
            <span><b>{k.redeemEnabled}</b><small>{k.redeemHint}</small></span>
            <input type="checkbox" name="redeemEnabled" value="1" checked={redeem} onChange={(e) => setRedeem(e.target.checked)} />
          </label>
          {!redeem && <input type="hidden" name="maxRedeemPercent" value={initial.maxRedeemPercent} />}
          {redeem && (
            <div className="auth-field">
              <label htmlFor="ly-redeem">{k.maxRedeemPercent}</label>
              <input id="ly-redeem" name="maxRedeemPercent" type="number" inputMode="numeric" min={1} max={LOYALTY_LIMITS.maxRedeem} step={1}
                defaultValue={initial.maxRedeemPercent} required />
            </div>
          )}

          <fieldset className="ss-field">
            <legend>{k.tiers}</legend>
            <small className="ss-hint">{k.tiersHint}</small>
            {tiers.length === 0 && <small className="ss-hint">{k.tiersEmpty}</small>}
            {tiers.map((r) => (
              <div key={r.key} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 110px auto', gap: 8, alignItems: 'end' }}>
                <div className="auth-field">
                  <label htmlFor={`ly-tmin-${r.key}`}>{k.tierMin}</label>
                  <input id={`ly-tmin-${r.key}`} type="number" inputMode="numeric" min={0} step={1} value={r.minSpend} required
                    onChange={(e) => setTier(r.key, 'minSpend', e.target.value)} onBlur={sortTiers} />
                </div>
                <div className="auth-field">
                  <label htmlFor={`ly-tpct-${r.key}`}>{k.tierPct}</label>
                  <input id={`ly-tpct-${r.key}`} type="number" inputMode="decimal" min={0.1} max={LOYALTY_LIMITS.maxTierPercent} step={0.1} value={r.percent} required
                    onChange={(e) => setTier(r.key, 'percent', e.target.value)} />
                </div>
                <button type="button" className="btn btn-secondary" onClick={() => setTiers((rows) => rows.filter((x) => x.key !== r.key))}>
                  {k.tierRemove}
                </button>
              </div>
            ))}
            {tiers.length < LOYALTY_LIMITS.maxTiers
              ? <button type="button" className="btn btn-secondary" style={{ justifySelf: 'start' }} onClick={addTier}>{k.tierAdd}</button>
              : <small className="ss-hint">{tr(k.tiersMax, { n: LOYALTY_LIMITS.maxTiers })}</small>}
          </fieldset>

          <label className="ss-toggle">
            <span><b>{k.tierStacks}</b><small>{k.tierStacksHint}</small></span>
            <input type="checkbox" name="tierStacksWithPromo" value="1" defaultChecked={initial.tierStacksWithPromo} />
          </label>
        </div>
      </fieldset>

      <p className="ss-hint">{k.accounting}</p>
      <p className="ss-hint">{k.offlineNote}</p>
      <button type="submit" className="btn btn-primary" disabled={pending}>{k.save}</button>
    </form>
  );
}
