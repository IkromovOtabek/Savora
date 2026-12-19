'use client';

import { useEffect, useState } from 'react';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';
import { toast } from '@/lib/toast';
import {
  DEFAULT_BRIDGE_URL, DEFAULT_PRINTER_PORT, DEVICE_PRINTER_KEY, LABEL_PRINTER_KEY, MAX_COPIES, POS_AUTOPRINT_KEY, PRINTER_TRANSPORTS, SERIAL_BAUDS,
  effectivePrinterConfig, isBridgeUrl, isPrinterHost, type BranchPrinterDefaults, type PrinterTransport,
} from '@/lib/escpos/config';
import { DEFAULT_CODEPAGE } from '@/lib/escpos/codepage';
import { bridgeStatus, pairSerial, pairUsb, printErrorCode, sendToPrinter, transportSupport } from '@/lib/escpos/transport';
import { encodeBlocks, testPageBlocks } from '@/lib/escpos/receipt';
import { readReceiptWidth, useDevicePrinter } from './devicePrinter';

export const BRIDGE_DOWNLOAD = '/print-bridge/savora-print-bridge.mjs';

/**
 * Shu qurilmaning chek printeri: ulanish turi (brauzer / USB / COM-Bluetooth / tarmoq), juftlash, nusxa,
 * pul qutisi, kesish, kod sahifa, sotuvdan keyin avto-chop etish va sinov cheki. Sozlama — localStorage
 * (kassir o'zi ulaydi); bo'sh qiymat — filial sukuti (`branch`).
 */
export default function PrinterSetup({ branch, shopWidth, profile = 'receipt', testBytes }: {
  branch: BranchPrinterDefaults;
  shopWidth: 58 | 80;
  /** label — yorliq (TSPL) printeri: alohida sozlama, chekka xos maydonlar (kesish, quti, kod sahifa…) yo'q */
  profile?: 'receipt' | 'label';
  /** Sinov baytlari (yorliq profili — sinov yorlig'i TSPL) */
  testBytes?: () => Uint8Array;
}) {
  const d = useDict();
  const t = d.sales.printer;
  const isLabel = profile === 'label';
  const { device, ready, save } = useDevicePrinter(isLabel ? LABEL_PRINTER_KEY : DEVICE_PRINTER_KEY);
  const cfg = effectivePrinterConfig(device, branch);
  const [support, setSupport] = useState({ usb: false, serial: false });
  const [busy, setBusy] = useState(false);
  const [bridge, setBridge] = useState<'idle' | 'checking' | { version: string } | 'down'>('idle');
  const [auto, setAuto] = useState(false);
  const [host, setHost] = useState('');
  const [bridgeUrl, setBridgeUrl] = useState('');
  const [baud, setBaud] = useState(9600);

  useEffect(() => {
    setSupport(transportSupport());
    try { setAuto(window.localStorage.getItem(POS_AUTOPRINT_KEY) === '1'); } catch { /* yopiq */ }
  }, []);
  useEffect(() => {
    if (!ready) return;
    setHost(device.host ?? '');
    setBridgeUrl(device.bridgeUrl ?? '');
    if (device.serial) setBaud(device.serial.baudRate);
  }, [ready, device.host, device.bridgeUrl, device.serial]);

  const fail = (e: unknown) => {
    const code = printErrorCode(e);
    if (code !== 'cancelled') toast(t.errors[code], 'error');
  };

  function setTransport(tp: PrinterTransport) {
    save({ ...device, transport: tp });
  }

  async function connectUsb() {
    try {
      const usb = await pairUsb();
      save({ ...device, transport: 'usb', usb });
    } catch (e) { fail(e); }
  }

  async function connectSerial() {
    try {
      const serial = await pairSerial(baud);
      save({ ...device, transport: 'serial', serial });
    } catch (e) { fail(e); }
  }

  function commitHost() {
    const v = host.trim();
    if (v && !isPrinterHost(v)) { toast(t.badHost, 'error'); return; }
    save({ ...device, host: v || undefined });
  }

  function commitBridge() {
    const v = bridgeUrl.trim().replace(/\/+$/, '');
    if (v && !isBridgeUrl(v)) { toast(t.errors.bridgeOrigin, 'error'); return; }
    save({ ...device, bridgeUrl: v || undefined });
  }

  async function checkBridge() {
    setBridge('checking');
    const st = await bridgeStatus(cfg.bridgeUrl);
    setBridge(st ?? 'down');
  }

  function toggleAuto(v: boolean) {
    setAuto(v);
    try { window.localStorage.setItem(POS_AUTOPRINT_KEY, v ? '1' : '0'); } catch { /* yopiq */ }
  }

  async function testPrint() {
    setBusy(true);
    try {
      const width = readReceiptWidth(shopWidth);
      const bytes = testBytes ? testBytes() : encodeBlocks(
        testPageBlocks(width, { title: t.testTitle, latin: t.testLatin, cyrillic: t.testCyrillic, columns: t.testColumns, ok: t.testReady }),
        { width, codepage: cfg.codepage, cut: cfg.cut, drawer: cfg.drawerKick, copies: 1 },
      );
      await sendToPrinter(cfg, bytes);
      toast(t.testOk, 'success');
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  const branchLabel = branch.transport || branch.host
    ? tr(t.branchDefault, { value: `${t.transports[branch.transport ?? 'network']}${branch.host ? ` · ${branch.host}:${branch.port ?? DEFAULT_PRINTER_PORT}` : ''}` })
    : null;
  const disabled = (tp: PrinterTransport) => (tp === 'usb' && !support.usb) || (tp === 'serial' && !support.serial);

  return (
    <section className="ss-card ss-form pr-setup" aria-labelledby="pr-device-h">
      <div>
        <h2 className="ss-h" id="pr-device-h">{isLabel ? t.labelTitle : t.deviceTitle}</h2>
        <p className="ss-hint">{isLabel ? t.labelHint : t.deviceHint}</p>
        {branchLabel && <p className="ss-hint">{branchLabel}</p>}
      </div>

      <fieldset className="ss-field">
        <legend>{t.transport}</legend>
        <div className="pr-transports">
          {PRINTER_TRANSPORTS.map((tp) => (
            <label key={tp} className={`pr-tp${cfg.transport === tp ? ' is-on' : ''}${disabled(tp) ? ' is-off' : ''}`}>
              <input type="radio" name={`pr-transport-${profile}`} checked={cfg.transport === tp} disabled={disabled(tp)} onChange={() => setTransport(tp)} />
              <b>{t.transports[tp]}</b>
              <small>{disabled(tp) ? t.errors.unsupported : t.transportHints[tp]}</small>
            </label>
          ))}
        </div>
        {device.transport && branchLabel && (
          <button type="button" className="btn btn-sm btn-ghost pr-reset" onClick={() => save({ ...device, transport: undefined })}>{t.useBranch}</button>
        )}
      </fieldset>

      {cfg.transport === 'usb' && (
        <div className="pr-row">
          <span className={cfg.usb ? 'pr-ok' : 'pr-muted'}>{cfg.usb ? tr(t.paired, { name: cfg.usb.name || `${cfg.usb.vendorId.toString(16)}:${cfg.usb.productId.toString(16)}` }) : t.notPairedYet}</span>
          <button type="button" className="btn btn-sm btn-tinted" onClick={connectUsb}>{t.pairUsb}</button>
        </div>
      )}

      {cfg.transport === 'serial' && (
        <div className="pr-row">
          <label className="pr-inline">
            {t.baud}
            <select
              className="input"
              value={baud}
              onChange={(e) => {
                const b = Number(e.target.value);
                setBaud(b);
                // Tanlangan portning tezligi o'zgaradi; port hali tanlanmagan bo'lsa — faqat tanlovda ishlatiladi
                if (device.serial) save({ ...device, serial: { ...device.serial, baudRate: b } });
              }}
            >
              {SERIAL_BAUDS.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          </label>
          <span className={cfg.serial ? 'pr-ok' : 'pr-muted'}>{cfg.serial ? tr(t.pairedSerial, { baud: cfg.serial.baudRate }) : t.notPairedYet}</span>
          <button type="button" className="btn btn-sm btn-tinted" onClick={connectSerial}>{t.pairSerial}</button>
        </div>
      )}

      {cfg.transport === 'network' && (
        <div className="pr-net">
          <div className="pr-grid">
            <div className="auth-field">
              <label htmlFor="pr-host">{t.host}</label>
              <input id="pr-host" className="input" value={host} placeholder={branch.host || t.hostPh} onChange={(e) => setHost(e.target.value)} onBlur={commitHost} inputMode="decimal" autoComplete="off" />
            </div>
            <div className="auth-field">
              <label htmlFor="pr-port">{t.port}</label>
              <input
                id="pr-port" className="input" type="number" min={1} max={65535} value={device.port ?? ''} placeholder={String(branch.port ?? DEFAULT_PRINTER_PORT)}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  save({ ...device, port: e.target.value && Number.isInteger(n) && n >= 1 && n <= 65535 ? n : undefined });
                }}
              />
            </div>
          </div>
          <div className="auth-field">
            <label htmlFor="pr-bridge">{t.bridgeUrl}</label>
            <div className="pr-row">
              <input id="pr-bridge" className="input" value={bridgeUrl} placeholder={DEFAULT_BRIDGE_URL} onChange={(e) => setBridgeUrl(e.target.value)} onBlur={commitBridge} autoComplete="off" />
              <button type="button" className="btn btn-sm btn-ghost" onClick={checkBridge} disabled={bridge === 'checking'}>{t.bridgeCheck}</button>
            </div>
            {typeof bridge === 'object' && <small className="pr-ok" role="status">{tr(t.bridgeOk, { version: bridge.version })}</small>}
            {bridge === 'down' && <small className="pr-bad" role="status">{t.bridgeDown}</small>}
          </div>
          <p className="ss-hint">{t.bridgeHowTo} <a href={BRIDGE_DOWNLOAD} download>{t.bridgeDownload}</a></p>
        </div>
      )}

      {cfg.transport !== 'browser' && !isLabel && (
        <>
          <div className="pr-grid">
            <div className="auth-field">
              <label htmlFor="pr-copies">{t.copies}</label>
              <input
                id="pr-copies" className="input" type="number" min={1} max={MAX_COPIES} value={cfg.copies}
                onChange={(e) => {
                  const n = Math.round(Number(e.target.value));
                  if (n >= 1 && n <= MAX_COPIES) save({ ...device, copies: n });
                }}
              />
            </div>
            <div className="auth-field">
              <label htmlFor="pr-cp">{t.codepage}</label>
              <input
                id="pr-cp" className="input" type="number" min={0} max={255} value={device.codepage ?? ''} placeholder={String(DEFAULT_CODEPAGE)}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  save({ ...device, codepage: e.target.value && Number.isInteger(n) && n >= 0 && n <= 255 ? n : undefined });
                }}
                aria-describedby="pr-cp-h"
              />
            </div>
          </div>
          <small className="ss-hint" id="pr-cp-h">{t.codepageHint}</small>
          <label className="ss-check">
            <input type="checkbox" checked={cfg.drawerKick} onChange={(e) => save({ ...device, drawerKick: e.target.checked })} />
            <span>{t.drawerKick} <small className="pr-muted">— {t.drawerKickSub}</small></span>
          </label>
          <label className="ss-check">
            <input type="checkbox" checked={cfg.cut} onChange={(e) => save({ ...device, cut: e.target.checked })} />
            {t.cut}
          </label>
          <label className="ss-check">
            <input type="checkbox" checked={cfg.printLogo} onChange={(e) => save({ ...device, printLogo: e.target.checked })} />
            {t.printLogo}
          </label>
        </>
      )}

      {!isLabel && (
        <label className="ss-check">
          <input type="checkbox" checked={auto} onChange={(e) => toggleAuto(e.target.checked)} />
          {t.autoPrint}
        </label>
      )}

      {cfg.transport !== 'browser' && (
        <button type="button" className="btn btn-primary" onClick={testPrint} disabled={busy}>{busy ? t.printing : t.test}</button>
      )}
    </section>
  );
}
