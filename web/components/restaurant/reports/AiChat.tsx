'use client';

import { useState } from 'react';
import Icon from '@/components/icons/Icon';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';
import type { ChatStep } from '@/lib/ai/chat';

interface Turn { q: string; answer?: string; error?: string; steps?: ChatStep[] }

/**
 * AI tahlilchiga savol (POST /api/restaurant/ai-chat → lib/ai/chat.ts). Suhbat faqat shu sahifada (brauzerda) turadi:
 * har savol mustaqil, AI'ga oldingi javoblar yuborilmaydi. Javob ostida — «Qanday hisoblandi» (asboblar va davrlar).
 */
export default function AiChat() {
  const d = useDict();
  const t = d.restaurant.aiChat;
  const [q, setQ] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [used, setUsed] = useState<{ n: number; max: number } | null>(null);

  async function ask(question: string) {
    const text = question.trim();
    if (!text || busy) return;
    setBusy(true);
    setQ('');
    setTurns((list) => [...list, { q: text }]);
    let turn: Turn = { q: text };
    try {
      const res = await fetch('/api/restaurant/ai-chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: text }),
      });
      const data = (await res.json().catch(() => ({}))) as { answer?: string; steps?: ChatStep[]; error?: string; used?: number; limit?: number };
      if (typeof data.used === 'number' && typeof data.limit === 'number') setUsed({ n: data.used, max: data.limit });
      turn = res.ok && data.answer ? { q: text, answer: data.answer, steps: data.steps ?? [] } : { q: text, error: data.error || t.errors.failed };
    } catch {
      turn = { q: text, error: t.errors.failed };
    }
    setTurns((list) => [...list.slice(0, -1), turn]);
    setBusy(false);
  }

  return (
    <section className="fn-panel rr-ai" aria-labelledby="rr-ai-h">
      <div className="fn-panel-head rr-panel-head">
        <div>
          <h2 id="rr-ai-h"><Icon name="sparkles" size={18} /> {t.title}</h2>
          <p>{t.sub}</p>
        </div>
        {used && <small>{tr(t.used, { n: used.n, max: used.max })}</small>}
      </div>

      {turns.length > 0 && (
        <ol className="rr-ai-log" aria-live="polite">
          {turns.map((x, i) => (
            <li key={i}>
              <p className="rr-ai-q">{x.q}</p>
              {x.answer && <p className="rr-ai-a">{x.answer}</p>}
              {x.error && <p className="rr-ai-err" role="alert">{x.error}</p>}
              {!x.answer && !x.error && <p className="rr-ai-wait">{t.asking}</p>}
              {x.steps && x.steps.length > 0 && (
                <details className="rr-ai-how">
                  <summary>{t.how}</summary>
                  <ul>
                    {x.steps.map((s, j) => (
                      <li key={j}>{t.tools[s.tool]} · {s.from === s.to ? s.from : `${s.from} – ${s.to}`}</li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          ))}
        </ol>
      )}

      {turns.length === 0 && (
        <div className="rr-ai-ex">
          {t.examples.map((e) => (
            <button key={e} type="button" className="btn btn-tinted btn-sm" onClick={() => void ask(e)} disabled={busy}>{e}</button>
          ))}
        </div>
      )}

      <form className="rr-ai-form" onSubmit={(e) => { e.preventDefault(); void ask(q); }}>
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t.placeholder}
          maxLength={500}
          aria-label={t.title}
          disabled={busy}
        />
        <button type="submit" className="btn btn-primary" disabled={busy || !q.trim()} aria-busy={busy}>
          {busy ? t.asking : t.ask}
        </button>
      </form>
    </section>
  );
}
