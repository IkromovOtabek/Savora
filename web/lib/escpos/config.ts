/**
 * Chek printeri sozlamasi — ikki qatlam:
 *   • filial sukuti (DB, Branch.printer) — do'kon egasi «Sozlamalar → Printer» da belgilaydi (tarmoq printeri IP si,
 *     nusxa, pul qutisi);
 *   • shu qurilma (localStorage) — ulangan USB/Serial printer, ko'prik manzili, kod sahifa va ustidan yozilgan
 *     qiymatlar. Qurilmada bo'sh qiymat — filial sukuti.
 * Sof funksiyalar (DOM'siz): brauzer qismi — transport.ts.
 */
import { DEFAULT_CODEPAGE } from './codepage';

export const PRINTER_TRANSPORTS = ['browser', 'usb', 'serial', 'network'] as const;
export type PrinterTransport = (typeof PRINTER_TRANSPORTS)[number];

/** Mahalliy ko'prik (savora-print-bridge) sukut manzili */
export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:17890';
export const DEFAULT_PRINTER_PORT = 9100;
export const SERIAL_BAUDS = [9600, 19200, 38400, 57600, 115200] as const;
export const MAX_COPIES = 5;

/** Filial sukuti (DB) */
export interface BranchPrinterDefaults {
  transport?: PrinterTransport;
  host?: string;
  port?: number;
  copies?: number;
  drawerKick?: boolean;
}

/** Shu qurilma (localStorage) — hammasi ixtiyoriy */
export interface DevicePrinterConfig extends BranchPrinterDefaults {
  /** Ulangan USB printer (qayta ruxsatsiz topish uchun) */
  usb?: { vendorId: number; productId: number; serialNumber?: string; name?: string };
  /** Serial (COM / Bluetooth SPP) port */
  serial?: { usbVendorId?: number; usbProductId?: number; baudRate: number };
  bridgeUrl?: string;
  codepage?: number;
  cut?: boolean;
  /** Logoni termal printerga chiqarish (sekin printerlarda o'chirish mumkin) */
  printLogo?: boolean;
}

export interface EffectivePrinterConfig {
  transport: PrinterTransport;
  host: string;
  port: number;
  copies: number;
  drawerKick: boolean;
  usb: DevicePrinterConfig['usb'] | null;
  serial: DevicePrinterConfig['serial'] | null;
  bridgeUrl: string;
  codepage: number;
  cut: boolean;
  printLogo: boolean;
}

export const DEVICE_PRINTER_KEY = 'savora_printer_v1';
/** Yorliq (TSPL) printeri — alohida qurilma sozlamasi */
export const LABEL_PRINTER_KEY = 'savora_label_printer_v1';
/** Kassada sotuvdan keyin chekni o'zi chop etish (shu qurilma; PosDoneModal bilan umumiy kalit) */
export const POS_AUTOPRINT_KEY = 'savora_pos_autoprint';
/** Chek kengligi shu qurilmada (PrintReceiptButton bilan umumiy kalit): '58' | '80' */
export const RECEIPT_WIDTH_KEY = 'sl-receipt-width';

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** IPv4 (lokal tarmoq printeri) yoki oddiy host nomi */
export function isPrinterHost(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const s = v.trim();
  if (!s || s.length > 64) return false;
  const ip = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ip) return ip.slice(1).every((x) => Number(x) <= 255);
  return /^[a-z0-9](?:[a-z0-9-]{0,62})(?:\.[a-z0-9-]{1,63})*$/i.test(s);
}

/** Ko'prik manzili faqat shu kompyuter (localhost) — boshqa joyga chek baytlari yuborilmaydi */
export function isBridgeUrl(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && !u.pathname.replace(/\/+$/, '') && !u.search;
  } catch {
    return false;
  }
}

/** Filial sukuti — DB dan (noto'g'ri qiymatlar tashlanadi) */
export function cleanBranchDefaults(raw: unknown): BranchPrinterDefaults {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: BranchPrinterDefaults = {};
  if ((PRINTER_TRANSPORTS as readonly unknown[]).includes(r.transport)) out.transport = r.transport as PrinterTransport;
  if (isPrinterHost(r.host)) out.host = (r.host as string).trim();
  if (isInt(r.port, 1, 65535)) out.port = r.port;
  if (isInt(r.copies, 1, MAX_COPIES)) out.copies = r.copies;
  if (typeof r.drawerKick === 'boolean') out.drawerKick = r.drawerKick;
  return out;
}

/** Qurilma sozlamasi — localStorage JSON dan (buzilgan bo'lsa — bo'sh) */
export function parseDeviceConfig(json: string | null | undefined): DevicePrinterConfig {
  if (!json) return {};
  let r: Record<string, unknown>;
  try {
    const v = JSON.parse(json);
    if (!v || typeof v !== 'object') return {};
    r = v as Record<string, unknown>;
  } catch {
    return {};
  }
  const out: DevicePrinterConfig = cleanBranchDefaults(r);
  const usb = r.usb as Record<string, unknown> | undefined;
  if (usb && isInt(usb.vendorId, 0, 0xffff) && isInt(usb.productId, 0, 0xffff)) {
    out.usb = {
      vendorId: usb.vendorId,
      productId: usb.productId,
      ...(typeof usb.serialNumber === 'string' && usb.serialNumber ? { serialNumber: usb.serialNumber.slice(0, 64) } : {}),
      ...(typeof usb.name === 'string' && usb.name ? { name: usb.name.slice(0, 80) } : {}),
    };
  }
  const serial = r.serial as Record<string, unknown> | undefined;
  if (serial && (SERIAL_BAUDS as readonly unknown[]).includes(serial.baudRate)) {
    out.serial = {
      baudRate: serial.baudRate as number,
      ...(isInt(serial.usbVendorId, 0, 0xffff) ? { usbVendorId: serial.usbVendorId } : {}),
      ...(isInt(serial.usbProductId, 0, 0xffff) ? { usbProductId: serial.usbProductId } : {}),
    };
  }
  if (isBridgeUrl(r.bridgeUrl)) out.bridgeUrl = (r.bridgeUrl as string).replace(/\/+$/, '');
  if (isInt(r.codepage, 0, 255)) out.codepage = r.codepage;
  if (typeof r.cut === 'boolean') out.cut = r.cut;
  if (typeof r.printLogo === 'boolean') out.printLogo = r.printLogo;
  return out;
}

/** Yakuniy sozlama: qurilma → filial → sukut */
export function effectivePrinterConfig(device: DevicePrinterConfig, branch: BranchPrinterDefaults): EffectivePrinterConfig {
  const host = device.host ?? branch.host ?? '';
  // Transport tanlanmagan, lekin filialda tarmoq printeri bor — tarmoq orqali
  const transport = device.transport ?? branch.transport ?? (host ? 'network' : 'browser');
  return {
    transport,
    host,
    port: device.port ?? branch.port ?? DEFAULT_PRINTER_PORT,
    copies: device.copies ?? branch.copies ?? 1,
    drawerKick: device.drawerKick ?? branch.drawerKick ?? false,
    usb: device.usb ?? null,
    serial: device.serial ?? null,
    bridgeUrl: device.bridgeUrl ?? DEFAULT_BRIDGE_URL,
    codepage: device.codepage ?? DEFAULT_CODEPAGE,
    cut: device.cut ?? true,
    printLogo: device.printLogo ?? true,
  };
}

/** Bayt massivi → base64 (ko'prikka JSON ichida) */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(bin);
}
