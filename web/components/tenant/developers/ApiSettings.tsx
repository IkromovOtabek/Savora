'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';
import {
  createApiKeyAction, createWebhookAction, revokeApiKeyAction, webhookOpAction, type DevState,
} from '@/app/actions/developers';
import { useToastOnState } from '@/lib/useToastOnState';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';
import { fmtDateTime } from '@/lib/format';
import { API_SCOPES, DEFAULT_RATE_PER_MIN, MAX_RATE_PER_MIN, WEBHOOK_EVENTS } from '@/lib/api/scopes';
import type { ApiKeyView } from '@/lib/api/keys';
import type { WebhookView } from '@/lib/webhooks/manage';

/** Do'kon sozlamalari → API va webhooklar: kalitlar (bir marta ko'rsatiladi), webhook manzillari va yetkazish jurnali */
export default function ApiSettings({ keys, hooks }: { keys: ApiKeyView[]; hooks: WebhookView[] }) {
  const d = useDict().developers;
  return (
    <div className="dev-wrap">
      <div className="ss-card">
        <h2 className="ss-h">{d.title}</h2>
        <p className="ss-hint">{d.hint}</p>
        <p className="ss-hint"><Link href="/developers" target="_blank">{d.docs} →</Link></p>
      </div>
      <KeysCard keys={keys} />
      <HooksCard hooks={hooks} />
    </div>
  );
}

function SecretBox({ value }: { value: string }) {
  const d = useDict().developers.keys;
  const [copied, setCopied] = useState(false);
  return (
    <div className="dev-secret" role="status">
      <code>{value}</code>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() => { void navigator.clipboard?.writeText(value).then(() => setCopied(true)); }}
      >
        {copied ? d.copied : d.copy}
      </button>
    </div>
  );
}

function KeysCard({ keys }: { keys: ApiKeyView[] }) {
  const d = useDict().developers;
  const k = d.keys;
  const [state, action, pending] = useActionState(createApiKeyAction, null);
  useToastOnState(state);
  return (
    <section className="ss-card ss-form">
      <div>
        <h2 className="ss-h">{k.title}</h2>
        <p className="ss-hint">{k.hint}</p>
      </div>
      {state?.secret && <SecretBox value={state.secret} />}
      <form action={action} className="ss-form">
        <div className="auth-field">
          <label htmlFor="dev-key-name">{k.name}</label>
          <input id="dev-key-name" name="name" maxLength={60} placeholder={k.namePh} required />
        </div>
        <fieldset className="ss-field">
          <legend>{k.scopesLabel}</legend>
          <div className="dev-checks">
            {API_SCOPES.map((s) => (
              <label key={s} className="ss-check">
                <input type="checkbox" name="scopes" value={s} defaultChecked={s === 'products:read' || s === 'stock:read'} />
                <span>{d.scopes[s]} <code className="dev-code">{s}</code></span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="auth-field" style={{ maxWidth: 240 }}>
          <label htmlFor="dev-key-rate">{k.rate}</label>
          <input id="dev-key-rate" name="ratePerMin" type="number" min={1} max={MAX_RATE_PER_MIN} defaultValue={DEFAULT_RATE_PER_MIN} />
        </div>
        <button type="submit" className="btn btn-primary" disabled={pending}>{k.create}</button>
      </form>

      {keys.length === 0 ? (
        <p className="ss-hint">{k.empty}</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>{k.colName}</th><th>{k.colKey}</th><th>{k.colScopes}</th><th>{k.colUsed}</th><th>{k.colStatus}</th><th /></tr>
            </thead>
            <tbody>
              {keys.map((key) => (
                <tr key={key.id} className={key.revokedAt ? 'dev-off' : undefined}>
                  <td>{key.name}</td>
                  <td><code className="dev-code">sav_{key.prefix}_…</code></td>
                  <td className="dev-scopes">{key.scopes.map((s) => <code key={s} className="dev-code">{s}</code>)}</td>
                  <td>{key.lastUsedAt ? fmtDateTime(key.lastUsedAt) : k.never}</td>
                  <td>{key.revokedAt ? k.revoked : k.active}</td>
                  <td>{!key.revokedAt && <RevokeButton id={key.id} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function RevokeButton({ id }: { id: string }) {
  const k = useDict().developers.keys;
  const [state, action, pending] = useActionState(revokeApiKeyAction, null);
  useToastOnState(state);
  return (
    <form action={action} onSubmit={(e) => { if (!confirm(k.revokeConfirm)) e.preventDefault(); }}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" className="btn btn-ghost btn-sm" disabled={pending}>{k.revoke}</button>
    </form>
  );
}

function HooksCard({ hooks }: { hooks: WebhookView[] }) {
  const d = useDict().developers;
  const h = d.hooks;
  const [state, action, pending] = useActionState(createWebhookAction, null);
  useToastOnState(state);
  return (
    <section className="ss-card ss-form">
      <div>
        <h2 className="ss-h">{h.title}</h2>
        <p className="ss-hint">{h.hint}</p>
      </div>
      {state?.secret && <SecretBox value={state.secret} />}
      <form action={action} className="ss-form">
        <div className="auth-field">
          <label htmlFor="dev-hook-url">{h.url}</label>
          <input id="dev-hook-url" name="url" type="url" inputMode="url" maxLength={500} placeholder={h.urlPh} required />
        </div>
        <fieldset className="ss-field">
          <legend>{h.eventsLabel}</legend>
          <div className="dev-checks">
            {WEBHOOK_EVENTS.map((e) => (
              <label key={e} className="ss-check">
                <input type="checkbox" name="events" value={e} defaultChecked={e === 'sale.created' || e === 'order.created'} />
                <span>{d.events[e]} <code className="dev-code">{e}</code></span>
              </label>
            ))}
          </div>
        </fieldset>
        <button type="submit" className="btn btn-primary" disabled={pending}>{h.create}</button>
      </form>

      {hooks.length === 0 ? <p className="ss-hint">{h.empty}</p> : hooks.map((w) => <HookRow key={w.id} hook={w} />)}
    </section>
  );
}

function HookRow({ hook }: { hook: WebhookView }) {
  const d = useDict().developers;
  const h = d.hooks;
  const [state, action, pending] = useActionState<DevState, FormData>(webhookOpAction, null);
  useToastOnState(state);
  const confirmOp = (e: React.FormEvent<HTMLFormElement>) => {
    const op = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
    const msg = op === 'delete' ? h.removeConfirm : op === 'rotate' ? h.rotateConfirm : null;
    if (msg && !confirm(msg)) e.preventDefault();
  };
  const status = hook.active ? h.active : hook.failureCount > 0 && hook.disabledAt ? h.autoDisabled : h.disabled;
  return (
    <div className={`dev-hook${hook.active ? '' : ' dev-off'}`}>
      <div className="dev-hook-head">
        <div>
          <b className="dev-url">{hook.url}</b>
          <small className="ss-muted">
            {status} · {hook.events.map((e) => d.events[e]).join(', ')} · {h.secret}: …{hook.secretHint}
          </small>
        </div>
        <form action={action} onSubmit={confirmOp} className="dev-actions">
          <input type="hidden" name="id" value={hook.id} />
          <button type="submit" name="op" value="ping" className="btn btn-ghost btn-sm" disabled={pending}>{h.ping}</button>
          <button type="submit" name="op" value={hook.active ? 'disable' : 'enable'} className="btn btn-ghost btn-sm" disabled={pending}>
            {hook.active ? h.disable : h.enable}
          </button>
          <button type="submit" name="op" value="rotate" className="btn btn-ghost btn-sm" disabled={pending}>{h.rotate}</button>
          <button type="submit" name="op" value="delete" className="btn btn-ghost btn-sm" disabled={pending}>{h.remove}</button>
        </form>
      </div>
      {state?.secret && <SecretBox value={state.secret} />}
      <details>
        <summary>{h.deliveries} ({hook.deliveries.length})</summary>
        {hook.deliveries.length === 0 ? (
          <p className="ss-hint">{h.noDeliveries}</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>{h.colTime}</th><th>{h.colEvent}</th><th>{h.colStatus}</th><th>{h.colAttempts}</th><th>{h.colResult}</th></tr>
              </thead>
              <tbody>
                {hook.deliveries.map((x) => (
                  <tr key={x.id}>
                    <td>{fmtDateTime(x.createdAt)}</td>
                    <td><code className="dev-code">{x.event}</code></td>
                    <td>
                      {h.statuses[x.status] ?? x.status}
                      {x.nextAttemptAt && <small className="ss-muted"> · {tr(h.nextTry, { t: fmtDateTime(x.nextAttemptAt) })}</small>}
                    </td>
                    <td>{x.attempts}</td>
                    <td>{x.lastStatusCode ? `HTTP ${x.lastStatusCode}` : ''}{x.lastError ? ` ${x.lastError}` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </div>
  );
}
