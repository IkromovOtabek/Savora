'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Icon from '@/components/icons/Icon';
import CameraScanButton from '@/components/ui/CameraScanButton';
import {
  applyInventoryCountAction, cancelInventoryCountAction, countInventoryLineAction, refreshInventoryCountAction,
  searchInventoryProductsAction, startInventoryCountAction,
} from '@/app/actions/inventoryCount';
import type { CountLineView, CountView, ProductPick } from '@/lib/inventoryCount/ops';
import { aktTotals, netTotals, type AktTotals } from '@/lib/inventoryCount/calc';
import { fmtDateTime, fmtMoney } from '@/lib/format';
import { fmtQty } from '@/lib/qty';
import { qtyWithUnit, tr } from '@/lib/i18n/fmt';
import { toast } from '@/lib/toast';
import { useDict } from '@/lib/i18n/client';

type Filter = 'all' | 'uncounted' | 'counted' | 'diff';
type Candidate = { id: string; name: string; variantName: string | null; code: string | null; stock: number };

/** Ro'yxatda bir vaqtda ko'rsatiladigan qatorlar (minglab qatorda sahifa sekinlashmasin) — qolgani qidiruv bilan */
const MAX_ROWS = 300;

function newOpId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  const rnd = () => Math.random().toString(16).slice(2, 10).padEnd(8, '0');
  return `${Date.now().toString(16)}-${rnd()}-${rnd()}-${rnd()}`;
}

/** Tarmoq xatosida (server action otildi — javob kelmadi) qayta urinish; opId bir xil bo'lgani uchun xavfsiz */
async function withRetry<T>(fn: () => Promise<T>, retries: number): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= retries) throw e;
      await new Promise((res) => setTimeout(res, 800 * (i + 1)));
    }
  }
}

const signed = (n: number) => (n > 0 ? `+${fmtQty(n)}` : n < 0 ? `−${fmtQty(-n)}` : '0');
const signedMoney = (n: number) => (n > 0 ? `+${fmtMoney(n)}` : n < 0 ? `−${fmtMoney(-n)}` : '0');

export default function CountScreen({ initial, canCount, canApply, username }: { initial: CountView; canCount: boolean; canApply: boolean; username: string }) {
  const d = useDict();
  const k = d.inventoryCount;
  const units = d.stock.fields.units;
  const router = useRouter();
  const [view, setView] = useState<CountView>(initial);
  const [lines, setLines] = useState<CountLineView[]>(initial.lines);
  const [mode, setMode] = useState<'count' | 'akt'>(initial.status === 'counting' ? 'count' : 'akt');
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [code, setCode] = useState('');
  const [last, setLast] = useState<{ text: string; tone: 'ok' | 'warn' | 'err' } | null>(null);
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [camOpen, setCamOpen] = useState(false);
  const [continuous, setContinuous] = useState(true);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [onlyDiff, setOnlyDiff] = useState(true);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<ProductPick[]>([]);
  const [pending, start] = useTransition();
  const scanRef = useRef<HTMLInputElement>(null);
  // Skanerlar ketma-ket yuboriladi (USB skaner tez-tez Enter bosadi) — tartib va hisob buzilmaydi
  const queue = useRef<Promise<void>>(Promise.resolve());

  const open = view.status === 'counting' && !view.applying;
  const editable = open && canCount;

  useEffect(() => { setView(initial); setLines(initial.lines); }, [initial]);

  const upsertLine = useCallback((line: CountLineView) => {
    setLines((prev) => {
      const i = prev.findIndex((l) => l.id === line.id);
      if (i === -1) return [...prev, line].sort((a, b) => a.name.localeCompare(b.name));
      const next = prev.slice();
      next[i] = line;
      return next;
    });
  }, []);

  const send = useCallback((input: { code?: string; productId?: string; mode: 'add' | 'set'; qty?: number | null }) => {
    // «add» — har bosish/skanerga bitta opId: javob kelmay qayta urinilsa server takrorni qo'shmaydi
    const opId = input.mode === 'add' ? newOpId() : undefined;
    queue.current = queue.current.then(async () => {
      const r = await withRetry(() => countInventoryLineAction({ countId: view.id, ...input, opId }), opId ? 2 : 0);
      if (r.ok) {
        upsertLine(r.data.line);
        const l = r.data.line;
        const name = l.variantName ? `${l.name} · ${l.variantName}` : l.name;
        setLast(r.data.already
          ? { text: tr(k.count.already, { name }), tone: 'warn' }
          : { text: tr(k.count.added, { name, qty: l.countedQty === null ? k.count.notCounted : qtyWithUnit(l.countedQty, l.unit, units) }), tone: 'ok' });
        setEdits((e) => { const n = { ...e }; delete n[l.id]; return n; });
      } else if (r.code === 'ambiguous' && Array.isArray(r.details?.candidates)) {
        setCandidates(r.details.candidates as Candidate[]);
      } else {
        setLast({ text: r.error, tone: 'err' });
        toast(r.error, 'error');
        if (r.code === 'locked' || r.code === 'badState') router.refresh();
      }
    }).catch(() => { setLast({ text: k.errors.failed, tone: 'err' }); });
  }, [view.id, upsertLine, k, units, router]);

  function onScanSubmit(e: React.FormEvent) {
    e.preventDefault();
    const c = code.trim();
    if (!c) return;
    setCode('');
    send({ code: c, mode: 'add' });
    scanRef.current?.focus();
  }

  const onCamera = useCallback((c: string) => {
    send({ code: c, mode: 'add' });
    if (continuous) window.setTimeout(() => setCamOpen(true), 700);
  }, [send, continuous]);

  function saveEdit(l: CountLineView) {
    const raw = edits[l.id];
    if (raw === undefined) return;
    const t = raw.trim().replace(',', '.');
    if (t === '') { send({ productId: l.productId, mode: 'set', qty: null }); return; }
    const n = Number(t);
    if (!Number.isFinite(n) || n < 0) { toast(tr(k.errors.badQty, { name: l.name }), 'error'); return; }
    send({ productId: l.productId, mode: 'set', qty: n });
  }

  // Qo'lda qo'shish (shtrix-kodsiz tovar): nom/kod bo'yicha qidiruv
  useEffect(() => {
    if (!editable) return;
    const s = search.trim();
    if (s.length < 2) { setFound([]); return; }
    const t = window.setTimeout(async () => {
      const r = await searchInventoryProductsAction(view.id, s);
      if (r.ok) setFound(r.data.items);
    }, 250);
    return () => window.clearTimeout(t);
  }, [search, editable, view.id]);

  function refresh(then?: () => void) {
    start(async () => {
      const r = await refreshInventoryCountAction(view.id);
      if (r.ok) { setView(r.data); setLines(r.data.lines); then?.(); } else toast(r.error, 'error');
    });
  }

  function doStart() {
    start(async () => {
      const r = await startInventoryCountAction(view.id);
      if (r.ok) { refresh(() => setMode('count')); } else toast(r.error, 'error');
    });
  }

  function doApply() {
    if (!window.confirm(k.akt.applyConfirm)) return;
    start(async () => {
      // Navbatdagi skanerlar tugashini kutamiz — oxirgi sanoq aktga tushsin
      await queue.current;
      const r = await applyInventoryCountAction(view.id);
      if (r.ok) { toast(r.success ?? '', 'success'); refresh(() => setMode('akt')); router.refresh(); } else { toast(r.error, 'error'); refresh(); }
    });
  }

  function doCancel() {
    if (!window.confirm(tr(k.count.cancelConfirm, { no: view.docNo }))) return;
    start(async () => {
      const r = await cancelInventoryCountAction(view.id);
      if (r.ok) { toast(r.success ?? '', 'success'); refresh(); router.refresh(); } else toast(r.error, 'error');
    });
  }

  const akt: AktTotals = useMemo(() => (
    view.status === 'completed'
      ? view.akt
      : aktTotals(lines.map((l) => ({ diff: l.diff, costPrice: l.costPrice ?? 0, salePrice: l.salePrice, counted: l.countedQty !== null })))
  ), [view.status, view.akt, lines]);
  const net = netTotals(akt);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return lines.filter((l) => {
      if (s && !(l.name.toLowerCase().includes(s) || (l.code ?? '').toLowerCase().includes(s) || (l.barcode ?? '').toLowerCase().includes(s) || (l.variantName ?? '').toLowerCase().includes(s))) return false;
      if (filter === 'counted') return l.countedQty !== null;
      if (filter === 'uncounted') return l.countedQty === null;
      if (filter === 'diff') return !!l.diff;
      return true;
    });
  }, [lines, q, filter]);
  const aktLines = useMemo(() => (onlyDiff ? lines.filter((l) => !!l.diff || l.clamped) : lines), [lines, onlyDiff]);
  const pct = akt.lines ? Math.round((akt.counted / akt.lines) * 100) : 0;
  const isFull = view.type === 'full';

  const statusLine = (
    <p className="t-page-sub">
      {view.branchName} · {k.types[view.type]} · <span className={`badge-status ic-st ic-st--${view.status}`}>{view.applying ? k.applyingBadge : k.status[view.status]}</span>
      {view.categoryNames.length ? ` · ${view.categoryNames.join(', ')}` : ''}
      {view.note ? ` · ${view.note}` : ''}
    </p>
  );

  return (
    <div className="ic-screen">
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{view.docNo}</h1>
          {statusLine}
        </div>
        <div className="t-page-actions no-print">
          {view.status === 'counting' && (
            <nav className="t-period-seg" aria-label={k.akt.title}>
              <button type="button" aria-current={mode === 'count' ? 'page' : undefined} onClick={() => setMode('count')}>{k.count.toCount}</button>
              <button type="button" aria-current={mode === 'akt' ? 'page' : undefined} onClick={() => refresh(() => setMode('akt'))}>{k.count.toAkt}</button>
            </nav>
          )}
          {(view.status === 'counting' || view.status === 'draft') && (canApply || (canCount && view.createdBy === username)) && (
            <button type="button" className="btn btn-ghost" onClick={doCancel} disabled={pending || view.applying}>{k.count.cancel}</button>
          )}
        </div>
      </div>

      {view.status === 'draft' && (
        <div className="ux-empty">
          <b>{k.count.draftHint}</b>
          {canCount && <button type="button" className="btn btn-primary" onClick={doStart} disabled={pending}>{k.count.start}</button>}
        </div>
      )}

      {view.status === 'counting' && mode === 'count' && (
        <>
          <div className="ic-progress" aria-label={tr(k.akt.countedOf, { counted: akt.counted, lines: akt.lines })}>
            <div className="ic-progress-bar"><span style={{ width: `${pct}%` }} /></div>
            <span>{tr(k.akt.countedOf, { counted: akt.counted, lines: akt.lines })}</span>
          </div>

          {editable ? (
            <div className="ic-scan-row">
              <form className="ic-scan" onSubmit={onScanSubmit}>
                <Icon name="barcode" size={20} />
                <input
                  ref={scanRef}
                  autoFocus
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder={k.count.scanPh}
                  aria-label={k.count.scanLabel}
                  autoComplete="off"
                  enterKeyHint="done"
                />
                <CameraScanButton variant="inline" onScan={onCamera} open={camOpen} onOpenChange={setCamOpen} />
                <button type="submit" className="btn btn-primary btn-sm">{k.count.scanBtn}</button>
              </form>
              <label className="ic-check ic-cont">
                <input type="checkbox" checked={continuous} onChange={(e) => setContinuous(e.target.checked)} />
                <span>{k.count.camera}: {k.count.continuous}</span>
              </label>
              <p className="ic-hint">{k.count.scanHint}</p>
              {last && <p className={`ic-last ic-last--${last.tone}`} role="status">{last.text}</p>}

              <div className="ic-add">
                <input className="input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={k.count.addPh} aria-label={k.count.addProduct} />
                {found.length > 0 && (
                  <ul className="ic-found">
                    {found.map((p) => (
                      <li key={p.id}>
                        <button type="button" onClick={() => { send({ productId: p.id, mode: 'add' }); setSearch(''); setFound([]); }}>
                          <span><b>{p.name}</b>{p.variantName ? <small> · {p.variantName}</small> : null}<small className="ic-sub">{p.code ?? ''}</small></span>
                          <span className="ic-sub">{tr(k.count.pickStock, { n: qtyWithUnit(p.stock, p.trackQuantity ? p.unit : 'dona', units) })}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : (
            <p className="ic-hint">{view.applying ? k.errors.locked : k.count.noPerm}</p>
          )}

          <div className="ic-toolbar">
            <input className="input ic-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder={k.count.searchPh} aria-label={k.count.searchPh} />
            <div className="ic-chips" role="radiogroup" aria-label={k.count.searchPh}>
              {(['all', 'uncounted', 'counted', 'diff'] as const).map((f) => (
                <button key={f} type="button" role="radio" aria-checked={filter === f} className={`chip${filter === f ? ' chip--active' : ''}`} onClick={() => setFilter(f)}>{k.count.filters[f]}</button>
              ))}
            </div>
          </div>

          {lines.length === 0 ? (
            <div className="sa-empty"><span>{k.count.empty}</span></div>
          ) : shown.length === 0 ? (
            <div className="sa-empty sa-empty--sm"><span>{k.count.emptyFilter}</span></div>
          ) : (
            <div className="table-wrap ic-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{k.count.colProduct}</th>
                    <th className="num">{k.count.colBook}</th>
                    <th className="num">{k.count.colCounted}</th>
                    <th className="num">{k.count.colDiff}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.slice(0, MAX_ROWS).map((l) => {
                    const book = l.countedQty !== null ? (l.bookQty ?? 0) : l.liveQty;
                    const val = edits[l.id] ?? (l.countedQty === null ? '' : String(l.countedQty));
                    return (
                      <tr key={l.id} className={l.countedQty === null ? 'ic-row--todo' : undefined}>
                        <td>
                          <b>{l.name}</b>{l.variantName ? <span className="ic-var"> · {l.variantName}</span> : null}
                          <small className="ic-sub"><code className="st-mono">{l.code ?? '—'}</code>{l.countedBy ? ` · ${tr(k.count.by, { by: l.countedBy })}` : ''}</small>
                          {l.moved && <small className="ic-moved" title={k.count.moved}>{k.count.moved}</small>}
                        </td>
                        <td className="num">{qtyWithUnit(book, l.trackQuantity ? l.unit : 'dona', units)}</td>
                        <td className="num">
                          {editable ? (
                            <span className="ic-qty">
                              <input
                                className="sa-num sa-num--qty"
                                inputMode="decimal"
                                value={val}
                                placeholder={k.count.notCounted}
                                aria-label={`${k.count.colCounted}: ${l.name}`}
                                onChange={(e) => setEdits((s) => ({ ...s, [l.id]: e.target.value.replace(/[^\d.,]/g, '') }))}
                                onBlur={() => saveEdit(l)}
                                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveEdit(l); } }}
                              />
                              {l.trackQuantity && <button type="button" className="btn btn-ghost btn-sm" onClick={() => send({ productId: l.productId, mode: 'add' })} aria-label={`${k.count.plusOne} ${l.name}`}>{k.count.plusOne}</button>}
                            </span>
                          ) : (l.countedQty === null ? k.count.notCounted : fmtQty(l.countedQty))}
                        </td>
                        <td className={`num ${(l.diff ?? 0) < 0 ? 'ic-neg' : (l.diff ?? 0) > 0 ? 'ic-pos' : 'ic-muted'}`}>
                          {l.diff === null ? '—' : signed(l.diff)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {shown.length > MAX_ROWS && <p className="ic-hint ic-pad">{tr(k.count.shown, { n: MAX_ROWS, total: shown.length })}</p>}
            </div>
          )}
        </>
      )}

      {(mode === 'akt' || view.status === 'completed' || view.status === 'cancelled') && view.status !== 'draft' && (
        <section className="ic-akt" aria-label={k.akt.title}>
          <div className="ic-print-head">
            <h2>{k.akt.title} — {view.docNo}</h2>
            <p>{view.branchName} · {k.types[view.type]} · {view.startedAt ? fmtDateTime(view.startedAt) : ''}{view.completedAt ? ` — ${fmtDateTime(view.completedAt)}` : ''}</p>
          </div>

          <div className="ic-cards">
            <div className="ic-card ic-card--neg">
              <span>{k.akt.shortage}</span>
              <b>{fmtQty(akt.shortageQty)}</b>
              {view.canViewCost && <small>{k.akt.atCost}: {fmtMoney(akt.shortageCost)} {d.common.sum}</small>}
              <small>{k.akt.atSale}: {fmtMoney(akt.shortageSale)} {d.common.sum}</small>
            </div>
            <div className="ic-card ic-card--pos">
              <span>{k.akt.surplus}</span>
              <b>{fmtQty(akt.surplusQty)}</b>
              {view.canViewCost && <small>{k.akt.atCost}: {fmtMoney(akt.surplusCost)} {d.common.sum}</small>}
              <small>{k.akt.atSale}: {fmtMoney(akt.surplusSale)} {d.common.sum}</small>
            </div>
            <div className="ic-card">
              <span>{k.akt.net}</span>
              <b className={net.sale < 0 ? 'ic-neg' : net.sale > 0 ? 'ic-pos' : undefined}>{signedMoney(net.sale)} <small>{d.common.sum}</small></b>
              {view.canViewCost && <small>{k.akt.atCost}: {signedMoney(net.cost)} {d.common.sum}</small>}
              <small>{tr(k.akt.countedOf, { counted: akt.counted, lines: akt.lines })}</small>
            </div>
          </div>

          <p className="ic-hint">{isFull ? k.akt.fullNote : k.akt.partialNote} {k.akt.ruleNote}</p>
          {(view.writeOffNo || view.surplusNo) && (
            <p className="ic-hint">{k.akt.docs}: {[view.writeOffNo, view.surplusNo].filter(Boolean).join(', ')}</p>
          )}

          <div className="ic-toolbar no-print">
            <label className="ic-check">
              <input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} />
              <span>{k.akt.onlyDiff}</span>
            </label>
            <span className="ic-spacer" />
            <a className="btn btn-ghost btn-sm btn-with-icon" href={`/api/export/inventory/${view.id}`}><Icon name="download" size={16} />{k.akt.export}</a>
            <button type="button" className="btn btn-ghost btn-sm btn-with-icon" onClick={() => window.print()}><Icon name="clipboard" size={16} />{k.akt.print}</button>
            {view.status === 'counting' && canApply && (
              <button type="button" className="btn btn-primary btn-sm" onClick={doApply} disabled={pending || view.applying}>{k.akt.apply}</button>
            )}
          </div>

          {aktLines.length === 0 ? (
            <div className="sa-empty sa-empty--sm"><span>{k.akt.noDiff}</span></div>
          ) : (
            <div className="table-wrap ic-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{k.count.colProduct}</th>
                    <th className="num">{k.count.colBook}</th>
                    <th className="num">{k.count.colCounted}</th>
                    <th className="num">{k.count.colDiff}</th>
                    {view.canViewCost && <th className="num">{k.akt.atCost}</th>}
                    <th className="num">{k.akt.atSale}</th>
                  </tr>
                </thead>
                <tbody>
                  {aktLines.slice(0, onlyDiff ? undefined : MAX_ROWS * 10).map((l) => {
                    const book = l.countedQty !== null ? (l.bookQty ?? 0) : l.liveQty;
                    const counted = l.countedQty ?? (isFull && view.status !== 'cancelled' ? 0 : null);
                    return (
                      <tr key={l.id}>
                        <td>
                          <b>{l.name}</b>{l.variantName ? <span className="ic-var"> · {l.variantName}</span> : null}
                          <small className="ic-sub"><code className="st-mono">{l.code ?? '—'}</code></small>
                          {l.clamped && <small className="ic-moved">{k.akt.clamped}</small>}
                        </td>
                        <td className="num">{qtyWithUnit(book, l.trackQuantity ? l.unit : 'dona', units)}</td>
                        <td className="num">{counted === null ? k.count.notCounted : fmtQty(counted)}</td>
                        <td className={`num ${(l.diff ?? 0) < 0 ? 'ic-neg' : (l.diff ?? 0) > 0 ? 'ic-pos' : 'ic-muted'}`}>{l.diff === null ? '—' : signed(l.diff)}</td>
                        {view.canViewCost && <td className="num">{l.diffCost ? signedMoney(l.diffCost) : '0'}</td>}
                        <td className="num">{l.diffSale ? signedMoney(l.diffSale) : '0'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="ic-signs">
            <span>{k.akt.signCounted}: ____________________</span>
            <span>{k.akt.signApproved}: ____________________ {view.completedBy ?? ''}</span>
          </div>
        </section>
      )}

      {candidates && (
        <div className="scan-overlay" role="dialog" aria-modal="true" aria-label={k.count.pickTitle} onClick={() => setCandidates(null)}>
          <div className="scan-modal ic-pick" onClick={(e) => e.stopPropagation()}>
            <div className="scan-modal-head">
              <span>{k.count.pickTitle}</span>
              <button type="button" className="scan-close" onClick={() => setCandidates(null)} aria-label={d.common.close}><Icon name="close" size={20} /></button>
            </div>
            <ul className="ic-found ic-found--static">
              {candidates.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => { setCandidates(null); send({ productId: c.id, mode: 'add' }); }}>
                    <span><b>{c.name}</b>{c.variantName ? <small> · {c.variantName}</small> : null}<small className="ic-sub">{c.code ?? ''}</small></span>
                    <span className="ic-sub">{tr(k.count.pickStock, { n: fmtQty(c.stock) })}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
