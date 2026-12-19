'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  DEVICE_PRINTER_KEY, RECEIPT_WIDTH_KEY, effectivePrinterConfig, parseDeviceConfig,
  type BranchPrinterDefaults, type DevicePrinterConfig, type EffectivePrinterConfig,
} from '@/lib/escpos/config';
import type { ReceiptView } from '@/lib/receipt/view';
import { receiptEscPos } from '@/lib/escpos/receipt';
import { loadLogoBitmap } from '@/lib/escpos/logo';
import { sendToPrinter } from '@/lib/escpos/transport';

const EVENT = 'savora:printer';

export function readDevicePrinter(key: string = DEVICE_PRINTER_KEY): DevicePrinterConfig {
  try {
    return parseDeviceConfig(window.localStorage.getItem(key));
  } catch {
    return {};
  }
}

/** Shu qurilmadagi chek kengligi (PrintReceiptButton tanlovi), bo'lmasa — do'kon sozlamasi */
export function readReceiptWidth(fallback: 58 | 80): 58 | 80 {
  try {
    const v = window.localStorage.getItem(RECEIPT_WIDTH_KEY);
    if (v === '58' || v === '80') return Number(v) as 58 | 80;
  } catch { /* yopiq */ }
  return fallback;
}

/** Qurilma printer sozlamasi (localStorage; `key` — chek yoki yorliq printeri) — boshqa oynada o'zgarsa ham yangilanadi */
export function useDevicePrinter(key: string = DEVICE_PRINTER_KEY): { device: DevicePrinterConfig; ready: boolean; save: (next: DevicePrinterConfig) => void } {
  const [device, setDevice] = useState<DevicePrinterConfig>({});
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const load = () => setDevice(readDevicePrinter(key));
    load();
    setReady(true);
    const onStorage = (e: StorageEvent) => { if (e.key === key) load(); };
    window.addEventListener('storage', onStorage);
    window.addEventListener(EVENT, load);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(EVENT, load);
    };
  }, [key]);
  const save = useCallback((next: DevicePrinterConfig) => {
    // Bo'sh qiymatlar saqlanmaydi (filial sukuti ishlaydi)
    const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined && v !== '')) as DevicePrinterConfig;
    try { window.localStorage.setItem(key, JSON.stringify(clean)); } catch { /* yopiq */ }
    setDevice(parseDeviceConfig(JSON.stringify(clean)));
    window.dispatchEvent(new Event(EVENT));
  }, [key]);
  return { device, ready, save };
}

export function useEffectivePrinter(branch: BranchPrinterDefaults | null | undefined, key: string = DEVICE_PRINTER_KEY): { cfg: EffectivePrinterConfig; ready: boolean } {
  const { device, ready } = useDevicePrinter(key);
  return { cfg: effectivePrinterConfig(device, branch ?? {}), ready };
}

/**
 * Chekni termal printerga: logo (yoqilgan bo'lsa) yuklanadi, baytlar yasaladi, yuboriladi. Pul qutisi — faqat
 * naqd to'lov bo'lgan chekda. Xato — PrintError (chaqiruvchi xabar ko'rsatadi).
 */
export async function printReceiptDirect(view: ReceiptView, cfg: EffectivePrinterConfig, width: 58 | 80): Promise<void> {
  const logo = cfg.printLogo && view.header.logoUrl ? await loadLogoBitmap(view.header.logoUrl, width) : null;
  const bytes = receiptEscPos(view, {
    width,
    logo,
    codepage: cfg.codepage,
    cut: cfg.cut,
    copies: cfg.copies,
    drawer: cfg.drawerKick && view.sums.cash > 0,
  });
  await sendToPrinter(cfg, bytes);
}
