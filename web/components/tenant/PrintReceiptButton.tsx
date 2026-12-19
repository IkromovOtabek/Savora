'use client';

import { useEffect, useRef, useState } from 'react';
import Icon from '@/components/icons/Icon';
import { useDict } from '@/lib/i18n/client';
import { toast } from '@/lib/toast';
import { RECEIPT_WIDTH_KEY, type BranchPrinterDefaults } from '@/lib/escpos/config';
import { printErrorCode } from '@/lib/escpos/transport';
import type { ReceiptView } from '@/lib/receipt/view';
import { printReceiptDirect, useEffectivePrinter } from './printer/devicePrinter';
import PrinterSetup from './printer/PrinterSetup';
import './styles/printer.css';

type Width = 58 | 80;

/**
 * Chop etish + termal rulon kengligi (58/80 mm) tanlovi.
 * Standart kenglik — do'kon sozlamasidan; shu qurilmada boshqasi tanlansa, brauzerda eslab qolinadi.
 * `view` berilsa va shu qurilmada termal printer ulangan bo'lsa (USB / COM / tarmoq) — chek ESC/POS bilan
 * to'g'ridan printerga (dialogsiz, kesilmaydi); aks holda brauzer chop etish oynasi.
 * autoPrint — sahifa ochilishi bilan chop etish (kassadan "Chek" bosilganda, yashirin iframe ham). To'g'ridan
 * chop etish xato bersa — brauzer oynasi ochiladi (chek yo'qolmaydi).
 */
export default function PrintReceiptButton({ defaultWidth = 80, autoPrint = false, view, branchPrinter }: {
  defaultWidth?: Width;
  autoPrint?: boolean;
  view?: ReceiptView;
  branchPrinter?: BranchPrinterDefaults | null;
}) {
  const [width, setWidth] = useState<Width>(defaultWidth);
  const [widthReady, setWidthReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState(false);
  const d = useDict();
  const t = d.sales.printer;
  const { cfg, ready } = useEffectivePrinter(branchPrinter);
  const direct = !!view && cfg.transport !== 'browser';
  const autoDone = useRef(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(RECEIPT_WIDTH_KEY);
      if (saved === '58' || saved === '80') setWidth(Number(saved) as Width);
    } catch { /* localStorage yopiq bo'lishi mumkin */ }
    setWidthReady(true);
  }, []);

  async function printDirect(w: Width, fallback: boolean): Promise<void> {
    if (!view) return;
    setBusy(true);
    try {
      await printReceiptDirect(view, cfg, w);
      toast(t.printed, 'success');
    } catch (e) {
      toast(t.errors[printErrorCode(e)], 'error');
      if (fallback) window.print();
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!autoPrint || autoDone.current || !ready || !widthReady) return;
    autoDone.current = true;
    if (direct) { void printDirect(width, true); return; }
    // Uslub (kenglik) qo'llanib ulgursin (bir marta — ref; bekor qilinmaydi)
    window.setTimeout(() => window.print(), 400);
  }, [autoPrint, ready, widthReady, direct]);

  function pick(w: Width) {
    setWidth(w);
    try { window.localStorage.setItem(RECEIPT_WIDTH_KEY, String(w)); } catch { /* e'tiborsiz */ }
  }

  return (
    <div className="sl-receipt-tools">
      {/* Ekrandagi kenglik va chop etish sahifa o'lchami (globals'dagi 80mm ni ustidan yozadi) */}
      <style>{`.sl-receipt-wrap{--sl-rw:${width}mm}@media print{@page{size:${width}mm auto;margin:${width === 58 ? 2 : 4}mm}}`}</style>
      <div className="sl-seg" role="group" aria-label={d.sales.receipt.widthAria}>
        {([58, 80] as Width[]).map((w) => (
          <button
            key={w}
            type="button"
            className={`sl-seg-btn${width === w ? ' is-on' : ''}`}
            aria-pressed={width === w}
            onClick={() => pick(w)}
          >
            {w} mm
          </button>
        ))}
      </div>
      {view && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSetup(true)} aria-label={t.setup} title={t.setup}>
          <Icon name="settings" size={16} />
        </button>
      )}
      {direct && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => window.print()} title={t.viaBrowser}>
          {t.transports.browser}
        </button>
      )}
      <button
        type="button"
        className="btn btn-primary btn-with-icon"
        onClick={() => (direct ? void printDirect(width, false) : window.print())}
        disabled={busy}
      >
        <Icon name="clipboard" size={16} />
        {busy ? t.printing : d.common.print}
      </button>

      {setup && (
        <div className="u-modal-overlay" onClick={() => setSetup(false)}>
          <div className="u-modal u-modal--wide pr-modal" role="dialog" aria-modal="true" aria-label={t.setup} onClick={(e) => e.stopPropagation()}>
            <div className="pr-modal-head">
              <h3>{t.setup}</h3>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSetup(false)}>{t.close}</button>
            </div>
            <PrinterSetup branch={branchPrinter ?? {}} shopWidth={defaultWidth} />
          </div>
        </div>
      )}
    </div>
  );
}
