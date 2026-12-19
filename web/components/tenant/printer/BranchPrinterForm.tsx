'use client';

import { useState, useTransition } from 'react';
import { useDict } from '@/lib/i18n/client';
import { toast } from '@/lib/toast';
import { saveBranchPrinterAction } from '@/app/actions/shopSettings';
import { DEFAULT_PRINTER_PORT, MAX_COPIES, PRINTER_TRANSPORTS, isPrinterHost, type BranchPrinterDefaults, type PrinterTransport } from '@/lib/escpos/config';

export interface BranchPrinterRow { id: string; name: string; printer: BranchPrinterDefaults }

/** Filiallar bo'yicha chek printeri sukuti (do'kon egasi): ulanish, tarmoq printeri IP:port, nusxa, pul qutisi */
export default function BranchPrinterForm({ branches }: { branches: BranchPrinterRow[] }) {
  const t = useDict().sales.printer;
  return (
    <section className="ss-card ss-form pr-branches" aria-labelledby="pr-br-h">
      <div>
        <h2 className="ss-h" id="pr-br-h">{t.branchesTitle}</h2>
        <p className="ss-hint">{t.branchesHint}</p>
      </div>
      {branches.length === 0 && <p className="pr-muted">{t.noBranches}</p>}
      {branches.map((b) => <BranchRow key={b.id} row={b} />)}
    </section>
  );
}

function BranchRow({ row }: { row: BranchPrinterRow }) {
  const t = useDict().sales.printer;
  const [transport, setTransport] = useState<PrinterTransport | ''>(row.printer.transport ?? '');
  const [host, setHost] = useState(row.printer.host ?? '');
  const [port, setPort] = useState(row.printer.port ? String(row.printer.port) : '');
  const [copies, setCopies] = useState(String(row.printer.copies ?? 1));
  const [drawer, setDrawer] = useState(!!row.printer.drawerKick);
  const [pending, start] = useTransition();
  const id = `pr-b-${row.id}`;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const h = host.trim();
    if (h && !isPrinterHost(h)) { toast(t.badHost, 'error'); return; }
    const p = port.trim() ? Number(port) : undefined;
    if (p !== undefined && (!Number.isInteger(p) || p < 1 || p > 65535)) { toast(t.badPort, 'error'); return; }
    start(async () => {
      const res = await saveBranchPrinterAction({
        branchId: row.id,
        transport: transport || undefined,
        host: h || undefined,
        port: p,
        copies: Math.min(MAX_COPIES, Math.max(1, Math.round(Number(copies) || 1))),
        drawerKick: drawer,
      });
      if (res?.success) toast(res.success, 'success');
      else if (res?.error) toast(res.error, 'error');
    });
  }

  return (
    <form className="pr-branch" onSubmit={submit} aria-label={row.name}>
      <b>{row.name}</b>
      <div className="auth-field">
        <label htmlFor={`${id}-tp`}>{t.transport}</label>
        <select id={`${id}-tp`} className="input" value={transport} onChange={(e) => setTransport(e.target.value as PrinterTransport | '')}>
          <option value="">{t.transports.browser}</option>
          {PRINTER_TRANSPORTS.filter((x) => x !== 'browser').map((x) => <option key={x} value={x}>{t.transports[x]}</option>)}
        </select>
      </div>
      <div className="auth-field">
        <label htmlFor={`${id}-host`}>{t.host}</label>
        <input id={`${id}-host`} className="input" value={host} onChange={(e) => setHost(e.target.value)} placeholder={t.hostPh} inputMode="decimal" autoComplete="off" />
      </div>
      <div className="auth-field">
        <label htmlFor={`${id}-port`}>{t.port}</label>
        <input id={`${id}-port`} className="input" type="number" min={1} max={65535} value={port} onChange={(e) => setPort(e.target.value)} placeholder={String(DEFAULT_PRINTER_PORT)} />
      </div>
      <div className="auth-field">
        <label htmlFor={`${id}-copies`}>{t.copies}</label>
        <input id={`${id}-copies`} className="input" type="number" min={1} max={MAX_COPIES} value={copies} onChange={(e) => setCopies(e.target.value)} />
      </div>
      <label className="ss-check">
        <input type="checkbox" checked={drawer} onChange={(e) => setDrawer(e.target.checked)} />
        {t.drawerKick}
      </label>
      <button type="submit" className="btn btn-sm btn-primary" disabled={pending}>{t.save}</button>
    </form>
  );
}
