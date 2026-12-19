'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import Icon from '@/components/icons/Icon';
import BackLink from '@/components/ui/BackLink';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';
import { fmtMoney } from '@/lib/format';
import { readSpreadsheet, XlsxReadError, type Cell, type SheetData } from '@/lib/xlsxRead';
import {
  CUSTOMER_BATCH_SIZE,
  CUSTOMER_FIELDS,
  CUSTOMER_IMPORT_MAX_ROWS,
  DEBT_DUE_DAYS_MAX,
  DEFAULT_DEBT_DUE_DAYS,
  autoMapCustomerColumns,
  buildCustomerRows,
  debtSummary,
  detectCustomerHeaderRow,
  markPhoneDuplicates,
  parseCustomerRow,
  type CustomerColumnTarget,
  type CustomerField,
  type CustomerIssue,
} from '@/lib/customerImport';
import { importCustomersBatchAction } from '@/app/actions/customerImport';
import type { CustomerImportResult } from '@/lib/customerImportOps';

const MAX_FILE_MB = 15;
const PREVIEW_ROWS = 100;

type Stage = 'file' | 'map' | 'importing' | 'done';

function colLetter(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function cellText(c: Cell | undefined): string {
  if (c === null || c === undefined) return '';
  return typeof c === 'number' ? String(c) : c;
}

/** Natija plitkalari: yangi, bazada bor, yozilgan qarzlar, xatolar */
function tally(results: readonly CustomerImportResult[]) {
  return {
    created: results.filter((r) => r.status === 'created').length,
    exists: results.filter((r) => r.status === 'exists').length,
    debts: results.filter((r) => r.debt === 'created').length,
    failed: results.filter((r) => r.status === 'error').length,
    debtSum: results.reduce((s, r) => s + (r.debt === 'created' ? r.debtAmount ?? 0 : 0), 0),
  };
}

export default function CustomerImportWizard({ debtsAllowed }: { debtsAllowed: boolean }) {
  const d = useDict();
  const im = d.importer;
  const t = im.customers;

  const [stage, setStage] = useState<Stage>('file');
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [fileName, setFileName] = useState('');
  const [sheets, setSheets] = useState<SheetData[]>([]);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<CustomerColumnTarget[]>([]);
  const [dueDays, setDueDays] = useState(DEFAULT_DEBT_DUE_DAYS);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<CustomerImportResult[]>([]);
  const [dry, setDry] = useState<CustomerImportResult[] | null>(null);
  const [dryBusy, setDryBusy] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (stage !== 'importing') window.scrollTo({ top: 0 });
  }, [stage]);

  const rows = sheets[sheetIdx]?.rows ?? [];
  const colCount = useMemo(() => {
    let n = 0;
    for (let i = headerRow; i < Math.min(rows.length, headerRow + 300); i++) n = Math.max(n, rows[i]?.length ?? 0);
    return n;
  }, [rows, headerRow]);
  const headers = useMemo(() => Array.from({ length: colCount }, (_, i) => rows[headerRow]?.[i] ?? null), [rows, headerRow, colCount]);

  function remap(sheetRows: Cell[][], hr: number) {
    let n = 0;
    for (let i = hr; i < Math.min(sheetRows.length, hr + 300); i++) n = Math.max(n, sheetRows[i]?.length ?? 0);
    setMapping(autoMapCustomerColumns(Array.from({ length: n }, (_, i) => sheetRows[hr]?.[i] ?? null)));
  }

  async function openFile(file: File) {
    setReadError(null);
    if (file.size > MAX_FILE_MB * 1024 * 1024) { setReadError(tr(im.fileTooBig, { mb: MAX_FILE_MB })); return; }
    setReading(true);
    try {
      const all = await readSpreadsheet(await file.arrayBuffer(), file.name, { maxRows: CUSTOMER_IMPORT_MAX_ROWS + 20 });
      const idx = Math.max(0, all.findIndex((s) => s.rows.length >= 2));
      const hr = detectCustomerHeaderRow(all[idx].rows);
      const dataRows = all[idx].rows.length - hr - 1;
      if (dataRows > CUSTOMER_IMPORT_MAX_ROWS) {
        setReadError(tr(im.tooManyRows, { n: dataRows, max: CUSTOMER_IMPORT_MAX_ROWS }));
        return;
      }
      setFileName(file.name);
      setSheets(all);
      setSheetIdx(idx);
      setHeaderRow(hr);
      remap(all[idx].rows, hr);
      setStage('map');
    } catch (err) {
      setReadError(err instanceof XlsxReadError ? im.readErrors[err.code] : im.readErrors.corrupt);
    } finally {
      setReading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  function setTarget(col: number, value: string) {
    setMapping((prev) => {
      const next = [...prev];
      if (value === 'skip') next[col] = { type: 'skip' };
      else {
        const field = value as CustomerField;
        next.forEach((m, i) => { if (i !== col && m.type === 'field' && m.field === field) next[i] = { type: 'skip' }; });
        next[col] = { type: 'field', field };
      }
      return next;
    });
  }

  const raw = useMemo(() => (stage !== 'file' ? buildCustomerRows(rows, headerRow, mapping) : []), [stage, rows, headerRow, mapping]);
  // Fayl ichidagi takror telefon — butun fayl bo'yicha (server bo'lakni ko'radi xolos)
  const checked = useMemo(() => {
    const res = markPhoneDuplicates(raw.map((r) => parseCustomerRow(r)));
    return raw.map((r, i) => ({ raw: r, res: res[i] }));
  }, [raw]);
  const validRows = useMemo(() => checked.filter((c) => c.res.ok).map((c) => c.raw), [checked]);
  const invalidCount = checked.length - validRows.length;
  const debts = useMemo(() => debtSummary(checked.flatMap((c) => (c.res.ok ? [c.res.row] : []))), [checked]);
  useEffect(() => { setDry(null); }, [validRows, dueDays]);

  const mapped = new Set(mapping.flatMap((m) => (m.type === 'field' ? [m.field] : [])));
  const blocker = !mapped.has('name') || !mapped.has('phone') ? t.nameMissing : null;

  function issueText(i: CustomerIssue): string {
    return tr(t.errors[i.code], { field: i.field ? t.fields[i.field] : '' });
  }

  async function sendAll(dryRun: boolean): Promise<CustomerImportResult[]> {
    const acc: CustomerImportResult[] = [];
    setStopError(null);
    setProgress({ done: 0, total: validRows.length });
    for (let i = 0; i < validRows.length; i += CUSTOMER_BATCH_SIZE) {
      try {
        const res = await importCustomersBatchAction({ rows: validRows.slice(i, i + CUSTOMER_BATCH_SIZE), dueDays, dryRun });
        if (!res.ok) { setStopError(res.error); break; }
        acc.push(...res.results);
        setProgress({ done: acc.length, total: validRows.length });
      } catch {
        setStopError(tr(im.resStopped, { done: acc.length }));
        break;
      }
    }
    return acc;
  }

  async function runDryRun() {
    setDryBusy(true);
    setDry(await sendAll(true));
    setDryBusy(false);
  }

  async function runImport() {
    setStage('importing');
    const acc = await sendAll(false);
    const invalid: CustomerImportResult[] = checked.filter((c) => !c.res.ok).map((c) => ({ line: c.raw.line, status: 'error', reason: 'invalid' }));
    setResults([...acc, ...invalid].sort((a, b) => a.line - b.line));
    setStage('done');
  }

  function reset() {
    setStage('file');
    setSheets([]);
    setMapping([]);
    setResults([]);
    setDry(null);
    setStopError(null);
    setReadError(null);
  }

  const stepIdx = stage === 'file' ? 0 : stage === 'done' ? 2 : 1;
  const invalidByLine = new Map(checked.filter((c) => !c.res.ok).map((c) => [c.raw.line, c.res.ok ? [] : c.res.issues]));
  const reasonText = (r: CustomerImportResult) =>
    r.reason === 'invalid' && invalidByLine.get(r.line)?.length
      ? invalidByLine.get(r.line)!.map(issueText).join(' · ')
      : r.reason ? t.reasons[r.reason] : r.debt && r.debt !== 'created' ? t.debtReasons[r.debt] : '';

  // ─────────────── 3. Natija ───────────────
  if (stage === 'done') {
    const n = tally(results);
    const problems = results.filter((r) => r.status === 'error' || (r.debt && r.debt !== 'created'));
    return (
      <div className="im-page">
        <Head stepIdx={stepIdx} />
        <section className="st-group im-done" aria-live="polite">
          <span className={`im-done-ic${n.created + n.debts > 0 ? '' : ' im-done-ic--warn'}`} aria-hidden="true">
            <Icon name={n.created + n.debts > 0 ? 'check' : 'alert'} size={28} />
          </span>
          <h2>{im.resultTitle}</h2>
          <p className="im-done-lead">{n.created > 0 ? tr(t.resLead, { n: n.created }) : t.resNone}</p>
          {n.debts > 0 && <p className="im-done-lead">{tr(t.resDebtSum, { sum: fmtMoney(n.debtSum) })}</p>}
          {stopError && <div className="auth-alert auth-alert--error">{stopError}</div>}
          <Tiles labels={t.resTiles} n={n} />
          <div className="im-done-actions">
            <Link href="/app/customers" className="btn btn-primary">{t.goToCustomers}</Link>
            {n.debts > 0 && <Link href="/app/daftar" className="btn btn-tinted">{t.goToDaftar}</Link>}
            <button type="button" className="btn btn-tinted" onClick={reset}>{im.again}</button>
          </div>
        </section>
        {problems.length > 0 && (
          <>
            <div className="st-ghead im-ghead"><span>{im.problemsTitle}</span></div>
            <section className="st-group im-table-wrap">
              <div className="im-scroll">
                <table className="im-table">
                  <thead><tr><th>{im.line}</th><th>{im.status}</th></tr></thead>
                  <tbody>
                    {problems.slice(0, 300).map((r) => (
                      <tr key={r.line}>
                        <td className="im-line">{r.line}</td>
                        <td className={r.status === 'error' ? 'im-bad' : 'im-muted'}>{reasonText(r)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </div>
    );
  }

  // ─────────────── 1. Fayl ───────────────
  if (stage === 'file') {
    return (
      <div className="im-page">
        <Head stepIdx={stepIdx} />
        {readError && <div className="auth-alert auth-alert--error st-alert" role="alert">{readError}</div>}
        <label className={`im-drop${reading ? ' im-drop--busy' : ''}`}>
          <input
            ref={fileRef}
            type="file"
            className="sr-only"
            accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            disabled={reading}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void openFile(f); }}
          />
          <span className="im-drop-ic" aria-hidden="true"><Icon name="download" size={28} /></span>
          <b>{reading ? im.reading : im.dropTitle}</b>
          <small>{tr(im.dropHint, { max: fmtMoney(CUSTOMER_IMPORT_MAX_ROWS) })}</small>
          <span className="btn btn-primary im-drop-btn">{im.choose}</span>
        </label>
        <Link href="/app/migrate" className="st-group im-tpl im-migrate">
          <span className="ux-clay ux-clay--gold im-tpl-ic" aria-hidden="true"><Icon name="repeat" size={18} /></span>
          <div className="im-tpl-txt">
            <b>{im.migrate.bannerTitle}</b>
            <small>{im.migrate.bannerHint}</small>
          </div>
        </Link>
      </div>
    );
  }

  // ─────────────── 2. Tekshirish ───────────────
  const busy = stage === 'importing' || dryBusy;
  const previewItems = (onlyErrors ? checked.filter((c) => !c.res.ok) : checked).slice(0, PREVIEW_ROWS);
  const canImport = !busy && !blocker && validRows.length > 0;
  const samples = (col: number) => {
    const out: string[] = [];
    for (let r = headerRow + 1; r < rows.length && out.length < 3; r++) {
      const v = cellText(rows[r]?.[col]).trim();
      if (v) out.push(v);
    }
    return out;
  };

  return (
    <div className="im-page">
      <Head stepIdx={stepIdx} />

      <div className="st-group im-file">
        <span className="ux-clay ux-clay--green im-file-ic" aria-hidden="true"><Icon name="users" size={18} /></span>
        <div className="im-file-main">
          <b>{fileName}</b>
          <small>{tr(im.fileRows, { n: fmtMoney(Math.max(0, rows.length - headerRow - 1)) })}</small>
        </div>
        {sheets.length > 1 && (
          <select
            className="im-file-sheet"
            value={sheetIdx}
            onChange={(e) => {
              const i = Number(e.target.value);
              const hr = detectCustomerHeaderRow(sheets[i].rows);
              setSheetIdx(i); setHeaderRow(hr); remap(sheets[i].rows, hr);
            }}
            disabled={busy}
            aria-label={im.sheet}
          >
            {sheets.map((s, i) => <option key={i} value={i}>{s.name}</option>)}
          </select>
        )}
        <button type="button" className="btn btn-tinted btn-sm" onClick={reset} disabled={busy}>{im.changeFile}</button>
      </div>

      <section className="im-sum" aria-label={im.previewTitle}>
        <div className="im-sum-item im-sum-item--ok">
          <span className="ux-clay ux-clay--green" aria-hidden="true"><Icon name="check" size={16} /></span>
          <div><b>{fmtMoney(validRows.length)}</b><span>{im.statReady}<small> · {im.statReadyHint}</small></span></div>
        </div>
        <div className={`im-sum-item${invalidCount ? ' im-sum-item--bad' : ''}`}>
          <span className={`ux-clay ${invalidCount ? 'ux-clay--red' : 'ux-clay--gray'}`} aria-hidden="true"><Icon name="alert" size={16} /></span>
          <div><b>{fmtMoney(invalidCount)}</b><span>{im.statErrors}<small> · {im.statErrorsHint}</small></span></div>
        </div>
        {mapped.has('debt') && (
          <div className={`im-sum-item${debts.count ? ' im-sum-item--warn' : ''}`}>
            <span className={`ux-clay ${debts.count ? 'ux-clay--gold' : 'ux-clay--gray'}`} aria-hidden="true"><Icon name="wallet" size={16} /></span>
            <div><b>{fmtMoney(debts.count)}</b><span>{t.statDebts}<small> · {tr(t.statDebtSum, { sum: fmtMoney(debts.total) })}</small></span></div>
          </div>
        )}
      </section>

      {blocker ? (
        <div className="auth-alert auth-alert--error im-alert" role="alert"><Icon name="alert" size={16} /><span>{blocker}</span></div>
      ) : mapped.has('debt') && !debtsAllowed ? (
        <div className="auth-alert auth-alert--warn im-alert" role="status"><Icon name="alert" size={16} /><span>{t.debtsOff}</span></div>
      ) : null}

      <div className="st-ghead im-ghead">
        <span>{im.columnsTitle}</span>
        <span className="im-ghead-aside">{tr(im.columnsCount, { n: mapping.filter((m) => m.type !== 'skip').length, total: headers.length })}</span>
      </div>
      <section className="st-group im-map">
        <p className="im-hint">{im.columnsHint}</p>
        <ul className="im-cols">
          {headers.map((h, col) => {
            const m = mapping[col];
            const v = !m || m.type === 'skip' ? 'skip' : m.field;
            const s = samples(col);
            const title = cellText(h).trim() || tr(im.noHeader, { col: colLetter(col) });
            return (
              <li key={col} className={`im-col im-col--${v === 'skip' ? 'skip' : 'field'}`}>
                <div className="im-col-head">
                  <span className="im-col-letter" aria-hidden="true">{colLetter(col)}</span>
                  <b title={title}>{title}</b>
                </div>
                <small className="im-col-sample" title={s.join(' · ')}>{s.join(' · ') || '—'}</small>
                <select value={v} onChange={(e) => setTarget(col, e.target.value)} disabled={busy} aria-label={`${im.colTarget}: ${title}`}>
                  <option value="skip">{im.skip}</option>
                  {CUSTOMER_FIELDS.map((f) => <option key={f} value={f}>{t.fields[f]}</option>)}
                </select>
              </li>
            );
          })}
        </ul>
      </section>

      {mapped.has('debt') && debtsAllowed && (
        <div className="st-group im-file">
          <div className="im-file-main">
            <b>{t.dueDaysTitle}</b>
            <small>{t.dueDaysHint}</small>
          </div>
          <input
            type="number"
            min={1}
            max={DEBT_DUE_DAYS_MAX}
            value={dueDays}
            onChange={(e) => setDueDays(Math.min(DEBT_DUE_DAYS_MAX, Math.max(1, Math.round(Number(e.target.value) || DEFAULT_DEBT_DUE_DAYS))))}
            disabled={busy}
            aria-label={t.dueDaysTitle}
            style={{ width: 90 }}
          />
          <small>{t.dueDaysUnit}</small>
        </div>
      )}

      <div className="st-ghead im-ghead">
        <span>{im.previewTitle}</span>
        {invalidCount > 0 && (
          <div className="st-seg im-seg im-seg--sm" role="radiogroup" aria-label={im.previewTitle}>
            <label><input type="radio" name="ci-view" checked={!onlyErrors} onChange={() => setOnlyErrors(false)} /><span>{im.viewAll}</span></label>
            <label><input type="radio" name="ci-view" checked={onlyErrors} onChange={() => setOnlyErrors(true)} /><span>{tr(im.viewErrors, { n: invalidCount })}</span></label>
          </div>
        )}
      </div>
      <section className="st-group im-table-wrap">
        {checked.length === 0 ? (
          <p className="im-empty">{blocker ?? im.noRows}</p>
        ) : (
          <>
            <div className="im-scroll">
              <table className="im-table">
                <thead>
                  <tr>
                    <th>{im.line}</th>
                    <th>{t.fields.name}</th>
                    <th>{t.fields.phone}</th>
                    <th className="r">{t.fields.debt}</th>
                    <th>{im.status}</th>
                  </tr>
                </thead>
                <tbody>
                  {previewItems.map(({ raw: r, res }) => {
                    const row = res.ok ? res.row : null;
                    return (
                      <tr key={r.line} className={res.ok ? undefined : 'im-tr-bad'}>
                        <td className="im-line">{r.line}</td>
                        <td className="im-name">{row?.fullName ?? (res.ok ? '' : res.name) ?? cellText(r.values.name as Cell)}</td>
                        <td className="im-code">{row?.phone ?? cellText(r.values.phone as Cell)}</td>
                        <td className="r">{row ? (row.debt ? fmtMoney(row.debt) : '—') : cellText(r.values.debt as Cell)}</td>
                        <td>
                          {res.ok
                            ? <span className="im-ok"><Icon name="check" size={14} /> {im.ok}</span>
                            : <span className="im-bad">{res.issues.map(issueText).join(' · ')}</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {(onlyErrors ? invalidCount : checked.length) > PREVIEW_ROWS && <p className="im-foot">{tr(im.previewLimit, { n: PREVIEW_ROWS })}</p>}
          </>
        )}
      </section>

      {dry && (
        <section className="st-group im-dry" aria-live="polite">
          <h3>{im.dryTitle}</h3>
          {stopError && <div className="auth-alert auth-alert--error">{stopError}</div>}
          <Tiles labels={t.dryTiles} n={{ ...tally(dry), failed: tally(dry).failed + invalidCount }} />
          {tally(dry).debts > 0 && <small>{tr(t.resDebtSum, { sum: fmtMoney(tally(dry).debtSum) })}</small>}
        </section>
      )}

      <div className="im-bar">
        {busy ? (
          <div className="im-progress" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
            <span style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
          </div>
        ) : (
          <div className="im-bar-txt">
            <b>{im.statReady}: {fmtMoney(validRows.length)}</b>
            {invalidCount > 0 && <small>{tr(im.viewErrors, { n: invalidCount })} · {im.statErrorsHint}</small>}
          </div>
        )}
        <button type="button" className="btn btn-tinted im-bar-btn" onClick={runDryRun} disabled={!canImport} title={im.dryRunHint}>
          {dryBusy ? tr(im.dryRunning, { done: progress.done, total: progress.total }) : im.dryRun}
        </button>
        <button type="button" className="btn btn-primary im-bar-btn" onClick={runImport} disabled={!canImport}>
          {stage === 'importing' ? tr(im.importing, { done: progress.done, total: progress.total }) : tr(t.start, { n: fmtMoney(validRows.length) })}
        </button>
      </div>
    </div>
  );
}

function Tiles({ labels, n }: { labels: Record<'created' | 'exists' | 'debts' | 'failed', string>; n: Record<'created' | 'exists' | 'debts' | 'failed', number> }) {
  return (
    <ul className="im-tiles">
      {(['created', 'exists', 'debts', 'failed'] as const).map((k) => (
        <li key={k} className={k === 'failed' && n[k] ? 'im-tile im-tile--bad' : (k === 'created' || k === 'debts') && n[k] ? 'im-tile im-tile--ok' : 'im-tile'}>
          <b>{fmtMoney(n[k])}</b>
          <span>{labels[k]}</span>
        </li>
      ))}
    </ul>
  );
}

function Head({ stepIdx }: { stepIdx: number }) {
  const d = useDict();
  const im = d.importer;
  const t = im.customers;
  const steps = [im.steps.file, im.steps.check, im.steps.done];
  return (
    <>
      <div className="st-form-head im-head">
        <BackLink href="/app/customers" className="btn btn-plain btn-sm st-form-back">{t.back}</BackLink>
        <div>
          <h1>{t.title}</h1>
          <p>{t.hint}</p>
        </div>
      </div>
      <ol className="im-steps">
        {steps.map((s, i) => {
          const done = i < stepIdx || stepIdx === 2;
          return (
            <li key={s} aria-current={i === stepIdx ? 'step' : undefined} className={done ? 'im-step--done' : undefined}>
              <span className="im-step-n" aria-hidden="true">{done ? <Icon name="check" size={12} /> : i + 1}</span>
              <span className="im-step-l">{s}</span>
            </li>
          );
        })}
      </ol>
    </>
  );
}
