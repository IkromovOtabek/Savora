'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import Icon from '@/components/icons/Icon';
import { savePromoAction, searchPromoProductsAction, type PromoInput, type PromoProductHit } from '@/app/actions/promos';
import { PROMO_TYPES, type PromoType } from '@/lib/promos/engine';
import { fmtMoney } from '@/lib/format';
import { tr } from '@/lib/i18n/fmt';
import { toast } from '@/lib/toast';
import { useDict } from '@/lib/i18n/client';

interface Opt { id: string; name: string }
interface Cat extends Opt { parentId: string | null }

export interface PromoFormOptions {
  branches: Opt[];
  categories: Cat[];
  brands: string[];
  groups: Opt[];
}

/** Tanlangan tovar: bir xil tovarning filiallardagi nusxalari bitta tanlov */
export interface PickedProduct { key: string; name: string; copies: { id: string; branch: string | null }[] }
interface BundleRow { productId: string; name: string; branch: string | null; qty: string }

export interface PromoFormInitial {
  id: string;
  name: string;
  type: PromoType;
  active: boolean;
  value: string;
  valueKind: 'percent' | 'amount';
  n: string;
  m: string;
  bundle: BundleRow[];
  bundlePrice: string;
  threshold: string;
  products: PickedProduct[];
  categoryIds: string[];
  brands: string[];
  priority: string;
  allowBelowCost: boolean;
  code: string;
  maxUses: string;
  perCustomerLimit: string;
  minCheck: string;
  customerGroupIds: string[];
  start: string;
  end: string;
  weekdays: number[];
  timeFrom: string;
  timeTo: string;
  branchIds: string[];
  usedCount: number;
}

const EMPTY: Omit<PromoFormInitial, 'id'> = {
  name: '', type: 'percent', active: true, value: '', valueKind: 'percent', n: '2', m: '1', bundle: [], bundlePrice: '',
  threshold: '', products: [], categoryIds: [], brands: [], priority: '0', allowBelowCost: false, code: '', maxUses: '',
  perCustomerLimit: '', minCheck: '', customerGroupIds: [], start: '', end: '', weekdays: [], timeFrom: '', timeTo: '',
  branchIds: [], usedCount: 0,
};

const toggleIn = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
const hitKey = (h: PromoProductHit) => `${h.name.trim().toLowerCase()}|${(h.code ?? '').trim()}`;

/** Tovar qidiruvi (server action, 250 ms kechikish bilan) */
function useProductSearch() {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<PromoProductHit[] | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setHits(null); return; }
    const my = ++seq.current;
    const t = setTimeout(async () => {
      const r = await searchPromoProductsAction(term);
      if (my !== seq.current) return;
      setHits(r.ok ? r.data : []);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  return { q, setQ, hits, clear: () => { setQ(''); setHits(null); } };
}

/** Aksiya yaratish/tahrirlash formasi */
export default function PromoForm({ options, initial }: { options: PromoFormOptions; initial?: PromoFormInitial }) {
  const k = useDict().promos;
  const f = k.form;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [v, setV] = useState<Omit<PromoFormInitial, 'id'>>(() => (initial ? { ...initial } : { ...EMPTY }));
  const set = <K extends keyof typeof v>(key: K, val: (typeof v)[K]) => setV((p) => ({ ...p, [key]: val }));

  const targets = useProductSearch();
  const bundleSearch = useProductSearch();
  const lineType = v.type === 'percent' || v.type === 'amount' || v.type === 'nm';

  // Ichma-ich turkumlar: ota turkum ostida chekinish bilan
  const tree = useMemo(() => {
    const kids = new Map<string | null, Cat[]>();
    for (const c of options.categories) {
      const p = c.parentId && options.categories.some((x) => x.id === c.parentId) ? c.parentId : null;
      kids.set(p, [...(kids.get(p) ?? []), c]);
    }
    const out: { c: Cat; depth: number }[] = [];
    const walk = (p: string | null, depth: number) => {
      for (const c of kids.get(p) ?? []) { out.push({ c, depth }); if (depth < 6) walk(c.id, depth + 1); }
    };
    walk(null, 0);
    return out;
  }, [options.categories]);

  // Bazadagi, lekin brendlar ro'yxatida yo'q brendlar ham ko'rinsin (olib tashlash uchun)
  const brandList = useMemo(() => [...new Set([...options.brands, ...v.brands])], [options.brands, v.brands]);

  function addTarget(h: PromoProductHit) {
    const key = hitKey(h);
    setV((p) => (p.products.some((x) => x.key === key) ? p : { ...p, products: [...p.products, { key, name: h.name, copies: h.copies }] }));
    targets.clear();
  }

  function addBundle(h: PromoProductHit, copy: { id: string; branch: string | null }) {
    setV((p) => (p.bundle.some((x) => x.productId === copy.id)
      ? p
      : { ...p, bundle: [...p.bundle, { productId: copy.id, name: h.name, branch: copy.branch, qty: '1' }] }));
    bundleSearch.clear();
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    const input: PromoInput = {
      name: v.name,
      type: v.type,
      active: v.active,
      value: v.value,
      valueKind: v.type === 'check' ? v.valueKind : null,
      n: v.n,
      m: v.m,
      bundle: v.bundle.map((b) => ({ productId: b.productId, qty: b.qty })),
      bundlePrice: v.bundlePrice,
      threshold: v.threshold,
      productIds: lineType ? v.products.flatMap((p) => p.copies.map((c) => c.id)) : [],
      categoryIds: lineType ? v.categoryIds : [],
      brands: lineType ? v.brands : [],
      priority: v.priority,
      allowBelowCost: v.allowBelowCost,
      code: v.code,
      maxUses: v.maxUses,
      perCustomerLimit: v.perCustomerLimit,
      minCheck: v.minCheck,
      customerGroupIds: v.customerGroupIds,
      start: v.start,
      end: v.end,
      weekdays: v.weekdays,
      timeFrom: v.timeFrom,
      timeTo: v.timeTo,
      branchIds: v.branchIds,
    };
    start(async () => {
      const r = await savePromoAction(input, initial?.id ?? null);
      if (!r.ok) { toast(r.error, 'error'); return; }
      if (r.success) toast(r.success, 'success');
      router.push('/app/promos');
      router.refresh();
    });
  }

  const num = (key: 'value' | 'n' | 'm' | 'bundlePrice' | 'threshold' | 'priority' | 'maxUses' | 'perCustomerLimit' | 'minCheck', label: string, opts: { hint?: string; negative?: boolean; required?: boolean } = {}) => (
    <label className="pr-field">
      <span>{label}</span>
      <input
        className="input"
        inputMode="numeric"
        value={v[key]}
        maxLength={16}
        required={opts.required}
        onChange={(e) => set(key, e.target.value.replace(opts.negative ? /[^\d\s-]/g : /[^\d\s]/g, ''))}
      />
      {opts.hint && <small className="pr-hint">{opts.hint}</small>}
    </label>
  );

  return (
    <form className="pr-form" onSubmit={submit}>
      {/* ── asosiy */}
      <fieldset className="pr-sec" disabled={pending}>
        <legend>{f.secMain}</legend>
        <label className="pr-field">
          <span>{f.name}</span>
          <input className="input" value={v.name} maxLength={120} required placeholder={f.namePh} onChange={(e) => set('name', e.target.value)} />
        </label>
        <div className="pr-field">
          <span>{f.type}</span>
          <div className="pr-types" role="radiogroup" aria-label={f.type}>
            {PROMO_TYPES.map((t) => (
              <button key={t} type="button" role="radio" aria-checked={v.type === t} className={`pr-type${v.type === t ? ' is-on' : ''}`} onClick={() => set('type', t)}>
                <b>{k.types[t]}</b>
                <small>{k.typeHints[t]}</small>
              </button>
            ))}
          </div>
        </div>
        <div className="pr-row">
          {num('priority', f.priority, { hint: f.priorityHint, negative: true })}
          <label className="pr-check">
            <input type="checkbox" checked={v.active} onChange={(e) => set('active', e.target.checked)} />
            {f.active}
          </label>
        </div>
      </fieldset>

      {/* ── qiymat */}
      <fieldset className="pr-sec" disabled={pending}>
        <legend>{f.secValue}</legend>
        {v.type === 'percent' && num('value', f.percentValue, { required: true })}
        {v.type === 'amount' && num('value', f.amountValue, { required: true })}
        {v.type === 'nm' && (
          <>
            <div className="pr-row">
              {num('n', f.nmN, { required: true })}
              {num('m', f.nmM, { required: true })}
            </div>
            <p className="pr-hint">{f.nmHint}</p>
          </>
        )}
        {v.type === 'bundle' && (
          <>
            <div className="pr-field">
              <span>{f.bundleItems}</span>
              <div className="pr-bundle">
                {v.bundle.map((b, i) => (
                  <div key={b.productId} className="pr-bundle-row">
                    <span title={b.name}>{b.name}{b.branch ? <small className="pr-sub">{b.branch}</small> : null}</span>
                    <input
                      className="input"
                      inputMode="numeric"
                      aria-label={f.bundleQty}
                      value={b.qty}
                      maxLength={4}
                      onChange={(e) => set('bundle', v.bundle.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(/\D/g, '') } : x)))}
                    />
                    <button type="button" className="btn btn-plain btn-sm" aria-label={f.removeItem} title={f.removeItem} onClick={() => set('bundle', v.bundle.filter((_, j) => j !== i))}>
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                ))}
              </div>
              <div className="pr-pick">
                <input className="input" value={bundleSearch.q} placeholder={`${f.bundleAdd}: ${f.productSearchPh}`} onChange={(e) => bundleSearch.setQ(e.target.value)} />
                {bundleSearch.hits && (
                  <ul className="pr-hits">
                    {bundleSearch.hits.length === 0 && <li className="pr-hint">{f.productNoHits}</li>}
                    {bundleSearch.hits.flatMap((h) => h.copies.map((c) => (
                      <li key={c.id}>
                        <button type="button" onClick={() => addBundle(h, c)}>
                          <span>{h.name}{c.branch ? <small className="pr-sub">{c.branch}</small> : null}</span>
                          <small>{fmtMoney(h.price)}</small>
                        </button>
                      </li>
                    )))}
                  </ul>
                )}
              </div>
              <small className="pr-hint">{f.bundleHint}</small>
            </div>
            {num('bundlePrice', f.bundlePrice, { required: true })}
          </>
        )}
        {v.type === 'check' && (
          <>
            <div className="pr-field">
              <span>{f.checkKind}</span>
              <div className="pr-seg" role="radiogroup" aria-label={f.checkKind}>
                {(['percent', 'amount'] as const).map((kind) => (
                  <button key={kind} type="button" role="radio" aria-checked={v.valueKind === kind} className={`pr-day${v.valueKind === kind ? ' is-on' : ''}`} onClick={() => set('valueKind', kind)}>
                    {kind === 'percent' ? f.kindPercent : f.kindAmount}
                  </button>
                ))}
              </div>
            </div>
            <div className="pr-row">
              {num('value', v.valueKind === 'percent' ? f.checkValuePercent : f.checkValueAmount, { required: true })}
              {num('threshold', f.threshold, { required: true })}
            </div>
          </>
        )}
      </fieldset>

      {/* ── nishon tovarlar */}
      {lineType && (
        <fieldset className="pr-sec" disabled={pending}>
          <legend>{f.secTargets}</legend>
          <p className="pr-hint">{f.targetsHint}</p>
          <div className="pr-field">
            <span>{f.products}</span>
            {v.products.length > 0 && (
              <div className="pr-chips">
                {v.products.map((p) => (
                  <span key={p.key} className="pr-chip">
                    {p.name}
                    {p.copies.length > 1 && <small>{tr(f.productBranches, { n: p.copies.length })}</small>}
                    <button type="button" aria-label={f.removeItem} onClick={() => set('products', v.products.filter((x) => x.key !== p.key))}>
                      <Icon name="close" size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="pr-pick">
              <input className="input" value={targets.q} placeholder={f.productSearchPh} onChange={(e) => targets.setQ(e.target.value)} />
              {targets.hits && (
                <ul className="pr-hits">
                  {targets.hits.length === 0 && <li className="pr-hint">{f.productNoHits}</li>}
                  {targets.hits.map((h) => (
                    <li key={hitKey(h)}>
                      <button type="button" onClick={() => addTarget(h)}>
                        <span>{h.name}{h.code ? <small className="pr-sub">{h.code}</small> : null}</span>
                        <small>{fmtMoney(h.price)}{h.copies.length > 1 ? ` · ${tr(f.productBranches, { n: h.copies.length })}` : ''}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          <div className="pr-field">
            <span>{f.categories}</span>
            {tree.length === 0 ? <p className="pr-hint">{f.noCategories}</p> : (
              <ul className="pr-checks">
                {tree.map(({ c, depth }) => (
                  <li key={c.id} style={{ paddingLeft: depth * 18 }}>
                    <label className="pr-check">
                      <input type="checkbox" checked={v.categoryIds.includes(c.id)} onChange={() => set('categoryIds', toggleIn(v.categoryIds, c.id))} />
                      {c.name}
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="pr-field">
            <span>{f.brands}</span>
            {brandList.length === 0 ? <p className="pr-hint">{f.noBrands}</p> : (
              <ul className="pr-checks">
                {brandList.map((b) => (
                  <li key={b}>
                    <label className="pr-check">
                      <input type="checkbox" checked={v.brands.includes(b)} onChange={() => set('brands', toggleIn(v.brands, b))} />
                      {b}
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </fieldset>
      )}

      {/* ── jadval */}
      <fieldset className="pr-sec" disabled={pending}>
        <legend>{f.secSchedule}</legend>
        <div className="pr-row">
          <label className="pr-field">
            <span>{f.start}</span>
            <input className="input" type="date" value={v.start} onChange={(e) => set('start', e.target.value)} />
          </label>
          <label className="pr-field">
            <span>{f.end}</span>
            <input className="input" type="date" value={v.end} min={v.start || undefined} onChange={(e) => set('end', e.target.value)} />
          </label>
        </div>
        <div className="pr-field">
          <span>{f.weekdays}</span>
          <div className="pr-days">
            {k.weekdaysShort.map((label, i) => {
              const day = i + 1;
              const on = v.weekdays.includes(day);
              return (
                <button key={day} type="button" aria-pressed={on} className={`pr-day${on ? ' is-on' : ''}`} onClick={() => set('weekdays', toggleIn(v.weekdays, day).sort((a, b) => a - b))}>
                  {label}
                </button>
              );
            })}
          </div>
          <small className="pr-hint">{f.weekdaysHint}</small>
        </div>
        <div className="pr-row">
          <label className="pr-field">
            <span>{f.timeFrom}</span>
            <input className="input" type="time" value={v.timeFrom} onChange={(e) => set('timeFrom', e.target.value)} />
          </label>
          <label className="pr-field">
            <span>{f.timeTo}</span>
            <input className="input" type="time" value={v.timeTo} onChange={(e) => set('timeTo', e.target.value)} />
          </label>
        </div>
        <p className="pr-hint">{f.timeHint}</p>
      </fieldset>

      {/* ── cheklovlar */}
      <fieldset className="pr-sec" disabled={pending}>
        <legend>{f.secLimits}</legend>
        {options.branches.length > 1 && (
          <div className="pr-field">
            <span>{f.branches}</span>
            <ul className="pr-checks">
              {options.branches.map((b) => (
                <li key={b.id}>
                  <label className="pr-check">
                    <input type="checkbox" checked={v.branchIds.includes(b.id)} onChange={() => set('branchIds', toggleIn(v.branchIds, b.id))} />
                    {b.name}
                  </label>
                </li>
              ))}
            </ul>
            <small className="pr-hint">{f.branchesHint}</small>
          </div>
        )}
        <div className="pr-field">
          <span>{f.groups}</span>
          {options.groups.length === 0 ? <p className="pr-hint">{f.noGroups}</p> : (
            <ul className="pr-checks">
              {options.groups.map((g) => (
                <li key={g.id}>
                  <label className="pr-check">
                    <input type="checkbox" checked={v.customerGroupIds.includes(g.id)} onChange={() => set('customerGroupIds', toggleIn(v.customerGroupIds, g.id))} />
                    {g.name}
                  </label>
                </li>
              ))}
            </ul>
          )}
          <small className="pr-hint">{f.groupsHint}</small>
        </div>
        {num('minCheck', f.minCheck)}
        <label className="pr-field">
          <span>{f.code}</span>
          <input
            className="input pr-code"
            value={v.code}
            maxLength={40}
            placeholder={f.codePh}
            autoCapitalize="characters"
            spellCheck={false}
            onChange={(e) => set('code', e.target.value.toUpperCase().replace(/\s/g, ''))}
          />
          <small className="pr-hint">{f.codeHint}</small>
        </label>
        <div className="pr-row">
          {num('maxUses', f.maxUses, { hint: f.maxUsesHint })}
          {num('perCustomerLimit', f.perCustomer, { hint: f.perCustomerHint })}
        </div>
        <label className="pr-check">
          <input type="checkbox" checked={v.allowBelowCost} onChange={(e) => set('allowBelowCost', e.target.checked)} />
          {f.allowBelowCost}
        </label>
        {initial && initial.usedCount > 0 && <p className="pr-hint">{tr(f.usedInfo, { n: initial.usedCount })}</p>}
      </fieldset>

      <div className="pr-foot">
        <button type="submit" className="btn btn-primary" disabled={pending}>{initial ? f.save : f.create}</button>
        <Link href="/app/promos" className="btn btn-plain">{f.cancel}</Link>
      </div>
    </form>
  );
}
