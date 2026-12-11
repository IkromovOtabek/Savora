import Link from 'next/link';
import { getTenantSession } from '@/lib/tenantSession';
import { ensureFinanceCategories } from '@/lib/financeCategories';
import { loadKassaBank, type KbMove } from '@/lib/kassaBank';
import { fmtMoney } from '@/lib/format';
import { toDayKey } from '@/lib/period';
import Icon from '@/components/icons/Icon';
import KbPeriodBar from '@/components/tenant/kassaBank/KbPeriodBar';
import KbEntryForm from '@/components/tenant/kassaBank/KbEntryForm';
import KbJournal from '@/components/tenant/kassaBank/KbJournal';
import { getDict } from '@/lib/i18n/server';
import '@/components/tenant/styles/kassaBank.css';

export async function generateMetadata() {
  return { title: (await getDict()).sales.kb.meta };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const parseDay = (s?: string) => {
  if (!s || !DAY.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getMonth() === m - 1 ? dt : null;
};

/** Millionlarda, 1 xona kasr: 2 341 516 000 → "2 341,5" */
function mln(n: number): string {
  const v = Math.round(n / 100_000) / 10;
  const [i, f] = Math.abs(v).toFixed(1).split('.');
  return `${v < 0 ? '−' : ''}${fmtMoney(Number(i))},${f}`;
}

function MoveCell({ v }: { v?: KbMove }) {
  const inn = (v?.in ?? 0) + (v?.trIn ?? 0);
  const out = (v?.out ?? 0) + (v?.trOut ?? 0);
  return (
    <>
      <span className={inn ? 'kb-in' : 'kb-mut'}>+{mln(inn)}</span>
      <span className="kb-bal-sep">/</span>
      <span className={out ? 'kb-out' : 'kb-mut'}>−{mln(out)}</span>
    </>
  );
}

/**
 * Moliya → Kassa / bank: hisoblar qoldig'i (Naqd, Plastik, banklar), davr kirim/chiqimi, yangi yozuv va kassa jurnali.
 * Hisob-kitob — lib/kassaBank (Naqd — Naqd kassa bilan bitta formula).
 */
export default async function KassaBankPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const sp = await searchParams;
  const m = await getTenantSession();
  const { Branch, FinanceCategory, Supplier, GoodsReceipt, features } = m;
  const d = await getDict();
  const k = d.sales.kb;

  // Davr: standart — shu oy (1-sanadan bugungacha); 400 kundan uzun bo'lmaydi
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let from = parseDay(sp.from) ?? new Date(today.getFullYear(), today.getMonth(), 1);
  let to = parseDay(sp.to) ?? today;
  if (from > to) [from, to] = [to, from];
  if ((to.getTime() - from.getTime()) / 86_400_000 > 400) from = new Date(to.getTime() - 400 * 86_400_000);
  const end = new Date(to); end.setDate(end.getDate() + 1);

  await ensureFinanceCategories(FinanceCategory);
  const [view, cats, branches, suppliers, receipts] = await Promise.all([
    loadKassaBank(m, from, end, now),
    FinanceCategory.find({ active: true, system: { $ne: true } }).select('name type subs').sort({ name: 1 }).lean(),
    Branch.find({ active: true }).select('name').sort({ createdAt: 1 }).lean(),
    Supplier.find().select('name').sort({ name: 1 }).limit(500).lean(),
    features.purchasing
      ? GoodsReceipt.find({ status: 'posted' }).select('docNo supplierName total').sort({ createdAt: -1 }).limit(100).lean()
      : Promise.resolve([]),
  ]);

  // Jadvalda: faol hisoblar va qoldig'i qolgan nofaollar (pul «yo'qolib» ko'rinmasin); formada — faqat faollar
  const accounts = view.accounts.filter((a) => a.active || Math.round(view.balance.get(a.id) ?? 0) !== 0);
  const total = (pick: (id: string) => number) => accounts.reduce((s, a) => s + pick(a.id), 0);
  const sumMove = (map: Map<string, KbMove>) => {
    const t: KbMove = { in: 0, out: 0, trIn: 0, trOut: 0 };
    for (const a of accounts) {
      const v = map.get(a.id);
      if (!v) continue;
      t.in += v.in; t.out += v.out; t.trIn += v.trIn; t.trOut += v.trOut;
    }
    return t;
  };
  const per = sumMove(view.period);
  const net = per.in - per.out;
  const rangeText = `${toDayKey(from).split('-').reverse().join('/')} — ${toDayKey(to).split('-').reverse().join('/')}`;
  const branchNames = Object.fromEntries(branches.map((b) => [String(b._id), b.name]));

  return (
    <div className="kb-page">
      <div className="t-page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="t-page-title">{k.title}</h1>
        </div>
        <div className="kb-head-actions">
          <Link href="/app/finance/kassa-bank/oy-oxiri" className="kb-pill-btn"><Icon name="clock" size={15} /> {k.monthEndsBtn}</Link>
          <Link href="/app/finance/kassa-bank/hisoblar" className="kb-pill-btn"><Icon name="building" size={15} /> {k.accountsBtn}</Link>
        </div>
      </div>

      <KbPeriodBar from={toDayKey(from)} to={toDayKey(to)} basePath="/app/finance/kassa-bank" />

      <div className="kb-card kb-bal">
        <table>
          <thead>
            <tr>
              <th>{k.colAccount} <span className="kb-hint" title={k.accountHint}><Icon name="alert" size={13} /></span></th>
              {accounts.map((a) => <th key={a.id}>{a.name}</th>)}
              <th>{k.total}</th>
            </tr>
          </thead>
          <tbody>
            <tr className="kb-bal-main">
              <td>{k.rowBalance}</td>
              {accounts.map((a) => <td key={a.id} className="kb-num">{fmtMoney(view.balance.get(a.id) ?? 0)}</td>)}
              <td className="kb-num">{fmtMoney(total((id) => view.balance.get(id) ?? 0))}</td>
            </tr>
            <tr>
              <td>{k.rowToday}</td>
              {accounts.map((a) => <td key={a.id} className="kb-num"><MoveCell v={view.today.get(a.id)} /></td>)}
              <td className="kb-num kb-bal-total"><MoveCell v={sumMove(view.today)} /></td>
            </tr>
            <tr>
              <td>{k.rowMonth}</td>
              {accounts.map((a) => <td key={a.id} className="kb-num"><MoveCell v={view.month.get(a.id)} /></td>)}
              <td className="kb-num kb-bal-total"><MoveCell v={sumMove(view.month)} /></td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="kb-cards">
        <div className="kb-card kb-stat">
          <span className="kb-stat-ic"><Icon name="arrowLeft" size={15} /></span>
          <div className="kb-stat-l">{k.income}</div>
          <div className="kb-stat-v kb-num kb-in">{fmtMoney(per.in)} {d.common.sum}</div>
          <div className="kb-stat-s">{rangeText}</div>
        </div>
        <div className="kb-card kb-stat kb-stat--out">
          <span className="kb-stat-ic"><Icon name="arrowRight" size={15} /></span>
          <div className="kb-stat-l">{k.expense}</div>
          <div className="kb-stat-v kb-num kb-out">{fmtMoney(per.out)} {d.common.sum}</div>
          <div className="kb-stat-s">{rangeText}</div>
        </div>
        <div className={`kb-card kb-stat${net < 0 ? ' kb-stat--neg' : ''}`}>
          <span className="kb-stat-ic"><Icon name="wallet" size={15} /></span>
          <div className="kb-stat-l">{k.net}</div>
          <div className={`kb-stat-v kb-num ${net < 0 ? 'kb-out' : 'kb-in'}`}>{fmtMoney(net)} {d.common.sum}</div>
          <div className="kb-stat-s">{k.netSub}</div>
        </div>
      </div>

      <div className="kb-entry">
        <KbEntryForm
          accounts={view.accounts.filter((a) => a.active).map((a) => ({ id: a.id, name: a.name, system: a.system }))}
          categories={cats.map((c) => ({ name: c.name, type: c.type, subs: c.subs ?? [] }))}
          suppliers={suppliers.map((s) => s.name)}
          receipts={receipts.map((r) => ({ id: String(r._id), label: `${r.docNo}${r.supplierName ? ` · ${r.supplierName}` : ''} · ${fmtMoney(r.total)} ${d.common.sum}` }))}
          branches={branches.map((b) => ({ id: String(b._id), name: b.name }))}
          today={toDayKey(today)}
        />
        <section className="kb-card kb-cats">
          <h2 className="kb-h">{k.byCategory}</h2>
          {view.expenseByCategory.length === 0 ? (
            <p className="kb-mut">{k.byCategoryEmpty}</p>
          ) : (
            <ul>
              {view.expenseByCategory.map((c) => (
                <li key={c.name}><span>{c.name}</span><b className="kb-num">{fmtMoney(c.total)} {d.common.sum}</b></li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <KbJournal
        rows={view.rows}
        accounts={view.accounts.map((a) => ({ id: a.id, name: a.name, kind: a.kind }))}
        branchNames={branchNames}
        fileName={`kassa-bank_${toDayKey(from)}_${toDayKey(to)}`}
      />
    </div>
  );
}
