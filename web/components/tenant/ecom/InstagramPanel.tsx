'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  instagramConnectUrlAction, instagramConvAiAction, instagramDisconnectAction, instagramFlagsAction,
  instagramInboxAction, instagramReplyAction,
} from '@/app/actions/instagram';
import { toast } from '@/lib/toast';
import { tr } from '@/lib/i18n/fmt';
import { useDict, useLocale } from '@/lib/i18n/client';
import type { ConversationView, MessageView } from '@/lib/instagram/inbox';

interface AccountView { username: string; name?: string; pictureUrl?: string; aiEnabled: boolean; commentReply: boolean; lastError?: string }
type Thread = { conv: ConversationView; messages: MessageView[] };

const POLL_MS = 4000;

/** Instagram Direct: ulash kartasi yoki sozlamalar + suhbatlar ro'yxati + yozishma */
export default function InstagramPanel({ configured, aiReady, account, initialList, initialConv, status }: {
  configured: boolean;
  aiReady: boolean;
  account: AccountView | null;
  initialList: ConversationView[];
  initialConv?: string;
  status?: 'connected' | 'denied' | 'failed';
}) {
  const d = useDict();
  const k = d.instagram;
  const router = useRouter();

  useEffect(() => {
    if (!status) return;
    toast(k.status[status], status === 'connected' ? 'success' : 'error');
    router.replace('/app/ecom/instagram');
  }, [status, k, router]);

  return (
    <div className="ig-page">
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{k.title}</h1>
          <p className="t-page-sub">{k.sub}</p>
        </div>
      </div>
      {account ? (
        <>
          <AccountBar account={account} aiReady={aiReady} />
          <Inbox initialList={initialList} initialConv={initialConv} aiEnabled={account.aiEnabled} />
        </>
      ) : (
        <ConnectCard configured={configured} />
      )}
    </div>
  );
}

function ConnectCard({ configured }: { configured: boolean }) {
  const k = useDict().instagram;
  const [pending, start] = useTransition();
  const connect = () => start(async () => {
    const r = await instagramConnectUrlAction();
    if (r.url) window.location.href = r.url;
    else if (r.error) toast(r.error, 'error');
  });
  return (
    <section className="ig-card ig-connect">
      <div className="ig-connect-logo" aria-hidden><InstagramGlyph /></div>
      <h2>{k.connectTitle}</h2>
      <p className="ig-muted">{k.connectText}</p>
      <ul className="ig-benefits">
        {k.benefits.map((b) => <li key={b}>{b}</li>)}
      </ul>
      {configured ? (
        <button type="button" className="btn btn-primary ig-connect-btn" onClick={connect} disabled={pending}>
          <InstagramGlyph /> {k.connectBtn}
        </button>
      ) : (
        <p className="ig-warn">{k.notConfigured}</p>
      )}
    </section>
  );
}

function AccountBar({ account, aiReady }: { account: AccountView; aiReady: boolean }) {
  const k = useDict().instagram;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [ai, setAi] = useState(account.aiEnabled);
  const [comments, setComments] = useState(account.commentReply);

  const flag = (f: { aiEnabled?: boolean; commentReply?: boolean }) => start(async () => {
    const r = await instagramFlagsAction(f);
    if (r?.error) {
      toast(r.error, 'error');
      if (f.aiEnabled !== undefined) setAi(!f.aiEnabled);
      if (f.commentReply !== undefined) setComments(!f.commentReply);
    } else router.refresh();
  });
  const disconnect = () => {
    if (!window.confirm(k.disconnectConfirm)) return;
    start(async () => {
      const r = await instagramDisconnectAction();
      if (r?.success) toast(r.success, 'success');
      router.refresh();
    });
  };

  return (
    <section className="ig-card ig-bar">
      <div className="ig-who">
        <Avatar src={account.pictureUrl} title={account.username} size={44} />
        <div className="ig-who-text">
          <b>@{account.username}</b>
          <span className="ig-muted">{tr(k.connected, { u: account.name || `@${account.username}` })}</span>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={disconnect} disabled={pending}>{k.disconnect}</button>
      </div>
      <div className="ig-toggles">
        <label className={`ig-toggle${ai ? ' is-on' : ''}`}>
          <span className="ig-toggle-text">
            <b>✨{'\u00a0'}{k.aiToggle}</b>
            <span>{aiReady ? (ai ? k.aiOn : k.aiOff) : k.aiNoKey}</span>
          </span>
          <input className="ad-switch" type="checkbox" role="switch" checked={ai} disabled={pending}
            onChange={(e) => { setAi(e.target.checked); flag({ aiEnabled: e.target.checked }); }} />
        </label>
        <label className={`ig-toggle${comments ? ' is-on' : ''}`}>
          <span className="ig-toggle-text">
            <b>💬{'\u00a0'}{k.commentToggle}</b>
            <span>{comments ? k.commentOn : k.commentOff}</span>
          </span>
          <input className="ad-switch" type="checkbox" role="switch" checked={comments} disabled={pending}
            onChange={(e) => { setComments(e.target.checked); flag({ commentReply: e.target.checked }); }} />
        </label>
      </div>
      <p className="ig-muted ig-hint">
        {k.catalogHint} <Link href="/app/ecom">{k.catalogLink}</Link> · {k.privacy}
      </p>
      {account.lastError && <p className="ig-warn">{tr(k.lastError, { e: account.lastError })}</p>}
    </section>
  );
}

function Inbox({ initialList, initialConv, aiEnabled }: { initialList: ConversationView[]; initialConv?: string; aiEnabled: boolean }) {
  const k = useDict().instagram;
  const [list, setList] = useState(initialList);
  const [selected, setSelected] = useState<string | undefined>(initialConv);
  const [thread, setThread] = useState<Thread | null>(null);
  const selRef = useRef(selected);
  selRef.current = selected;

  const load = useCallback(async (id = selRef.current) => {
    const r = await instagramInboxAction(id);
    setList(r.list);
    // Javob kelguncha boshqa suhbat tanlangan bo'lsa — eski javobni qo'ymaymiz
    if (id === selRef.current) setThread(r.thread);
  }, []);

  useEffect(() => {
    if (selected) void load(selected);
    else setThread(null);
  }, [selected, load]);

  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  return (
    <section className={`ig-inbox${selected ? ' has-thread' : ''}`}>
      <div className="ig-card ig-list">
        <div className="ig-list-head">{k.list}</div>
        {list.length === 0 ? (
          <p className="ig-muted ig-empty">{k.empty}</p>
        ) : (
          <ul>
            {list.map((c) => (
              <li key={c.id}>
                <button type="button" className={`ig-row${c.id === selected ? ' is-active' : ''}`} onClick={() => setSelected(c.id)}>
                  <Avatar src={c.pictureUrl} title={c.title} size={40} />
                  <span className="ig-row-main">
                    <span className="ig-row-top">
                      <b>{c.title}</b>
                      <Ago iso={c.lastMessageAt} />
                    </span>
                    <span className="ig-row-text">{c.lastText}</span>
                  </span>
                  {c.aiPausedReason === 'handoff' && <span className="ig-dot ig-dot--warn" aria-label={k.pausedHandoff} />}
                  {c.unread > 0 && <span className="ig-badge">{c.unread}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="ig-card ig-thread">
        {thread ? (
          <ThreadView thread={thread} aiEnabled={aiEnabled} onBack={() => setSelected(undefined)} onChanged={() => load()} />
        ) : (
          <p className="ig-muted ig-empty ig-pick">{k.pick}</p>
        )}
      </div>
    </section>
  );
}

function ThreadView({ thread, aiEnabled, onBack, onChanged }: { thread: Thread; aiEnabled: boolean; onBack: () => void; onChanged: () => Promise<void> }) {
  const k = useDict().instagram;
  const locale = useLocale();
  const { conv, messages } = thread;
  const [text, setText] = useState('');
  const [pending, start] = useTransition();
  const boxRef = useRef<HTMLDivElement>(null);
  const lastId = messages[messages.length - 1]?.id;

  // Faqat xabarlar qutisi pastga suriladi (sahifa o'zi sakramasin)
  useEffect(() => {
    const el = boxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastId, conv.id]);

  const send = () => {
    const body = text.trim();
    if (!body) return;
    start(async () => {
      const r = await instagramReplyAction(conv.id, body);
      if (r?.error) toast(r.error, 'error');
      else {
        setText('');
        await onChanged();
      }
    });
  };
  const toggleAi = (on: boolean) => start(async () => {
    const r = await instagramConvAiAction(conv.id, on);
    if (r?.error) toast(r.error, 'error');
    await onChanged();
  });

  const time = (iso: string) => new Date(iso).toLocaleString(locale === 'ru' ? 'ru-RU' : 'uz-UZ', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  return (
    <>
      <header className="ig-thread-head">
        <button type="button" className="ig-back" onClick={onBack} aria-label="←">‹</button>
        <Avatar src={conv.pictureUrl} title={conv.title} size={36} />
        <div className="ig-thread-who">
          <b>{conv.title}</b>
          {conv.username && conv.title !== `@${conv.username}` && <span className="ig-muted">@{conv.username}</span>}
        </div>
        {aiEnabled && (
          conv.aiPaused
            ? <button type="button" className="btn btn-primary btn-sm" onClick={() => toggleAi(true)} disabled={pending}>✨{'\u00a0'}{k.resumeAi}</button>
            : <button type="button" className="btn btn-ghost btn-sm" onClick={() => toggleAi(false)} disabled={pending}>{k.pauseAi}</button>
        )}
      </header>
      {aiEnabled && conv.aiPaused && (
        <div className={`ig-note${conv.aiPausedReason === 'handoff' ? ' ig-note--warn' : ''}`}>
          {conv.aiPausedReason === 'handoff' ? k.pausedHandoff : k.pausedStaff}
        </div>
      )}
      {conv.orderNos.length > 0 && (
        <div className="ig-note ig-note--ok">
          🛍{'\u00a0'}{tr(k.orders, { list: conv.orderNos.join(', ') })} · <Link href="/app/ecom/orders">{k.openOrders}</Link>
        </div>
      )}
      <div className="ig-messages" ref={boxRef}>
        {messages.map((m) => (
          <div key={m.id} className={`ig-msg ig-msg--${m.by}`}>
            {m.by !== 'customer' && <span className="ig-msg-by">{m.by === 'ai' ? `✨\u00a0${k.by.ai}` : m.staff || k.by[m.by]}</span>}
            {m.fromComment && <span className="ig-msg-by">💬{'\u00a0'}{k.fromComment}</span>}
            <div className="ig-bubble">
              {m.attachments.map((a, i) => (
                a.type === 'image' && a.url
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img key={i} src={a.url} alt="" className="ig-att-img" />
                  : <span key={i} className="ig-att">{k.attachment[a.type as keyof typeof k.attachment] ?? k.attachment.file}</span>
              ))}
              {m.text && <span className="ig-text">{m.text}</span>}
            </div>
            <time className="ig-msg-time">{time(m.at)}</time>
          </div>
        ))}
      </div>
      {conv.canReply ? (
        <form className="ig-compose" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <textarea
            value={text} onChange={(e) => setText(e.target.value)} placeholder={k.replyPh} rows={1} maxLength={1000}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
          />
          <button type="submit" className="btn btn-primary" disabled={pending || !text.trim()}>{k.send}</button>
        </form>
      ) : (
        <p className="ig-note ig-note--muted">{k.windowClosed}</p>
      )}
    </>
  );
}

function Ago({ iso }: { iso: string }) {
  const a = useDict().instagram.ago;
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  const label = s < 60 ? a.now : s < 3600 ? tr(a.min, { n: Math.floor(s / 60) }) : s < 86400 ? tr(a.hour, { n: Math.floor(s / 3600) }) : tr(a.day, { n: Math.floor(s / 86400) });
  return <span className="ig-ago">{label}</span>;
}

function Avatar({ src, title, size }: { src?: string; title: string; size: number }) {
  const [broken, setBroken] = useState(false);
  const letter = title.replace(/^[@#]/, '').charAt(0).toUpperCase() || '?';
  return src && !broken
    // eslint-disable-next-line @next/next/no-img-element
    ? <img className="ig-avatar" src={src} alt="" width={size} height={size} onError={() => setBroken(true)} />
    : <span className="ig-avatar ig-avatar--letter" style={{ width: size, height: size, fontSize: size * 0.42 }}>{letter}</span>;
}

function InstagramGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}
