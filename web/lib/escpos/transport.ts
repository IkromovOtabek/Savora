/**
 * Termal printerga baytlarni yuborish (faqat brauzer): WebUSB, Web Serial, tarmoq printeri (mahalliy ko'prik
 * orqali — brauzer TCP 9100 ga to'g'ridan ulana olmaydi). Chop etishlar ketma-ket (bitta USB interfeysni ikki
 * chop etish bir vaqtda egallamasin). Xatolar — PrintError (kod → o'zbekcha/ruscha matn lug'atda).
 *
 * WebUSB/Web Serial — Chrome/Edge (kompyuter, Android Chrome — faqat WebUSB), HTTPS sahifada. Ruxsat bir marta
 * (tugma bosib) beriladi; keyin `getDevices()/getPorts()` qurilmani so'rovsiz topadi — avto-chop etish shunga tayanadi.
 */
import { bytesToBase64, type DevicePrinterConfig, type EffectivePrinterConfig } from './config';

export type PrintErrorCode =
  | 'unsupported'
  | 'notPaired'
  | 'notFound'
  | 'denied'
  | 'busy'
  | 'cancelled'
  | 'noHost'
  | 'bridgeDown'
  | 'bridgeOrigin'
  | 'unreachable'
  | 'timeout'
  | 'failed';

export class PrintError extends Error {
  constructor(public code: PrintErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'PrintError';
  }
}

/* ── WebUSB / Web Serial: lib.dom da yo'q, kerakli qismi ── */
interface UsbEndpoint { endpointNumber: number; direction: 'in' | 'out'; type: 'bulk' | 'interrupt' | 'isochronous' }
interface UsbAlternate { alternateSetting: number; interfaceClass: number; endpoints: UsbEndpoint[] }
interface UsbInterface { interfaceNumber: number; alternates: UsbAlternate[]; claimed: boolean }
interface UsbConfiguration { configurationValue: number; interfaces: UsbInterface[] }
interface UsbDevice {
  vendorId: number; productId: number; serialNumber?: string; productName?: string; manufacturerName?: string;
  opened: boolean; configuration: UsbConfiguration | null; configurations: UsbConfiguration[];
  open(): Promise<void>; close(): Promise<void>; selectConfiguration(v: number): Promise<void>;
  claimInterface(n: number): Promise<void>; releaseInterface(n: number): Promise<void>;
  selectAlternateInterface(n: number, a: number): Promise<void>;
  transferOut(ep: number, data: BufferSource): Promise<{ status: string; bytesWritten: number }>;
}
interface Usb { requestDevice(o: { filters: object[] }): Promise<UsbDevice>; getDevices(): Promise<UsbDevice[]> }
interface SerialPortInfo { usbVendorId?: number; usbProductId?: number }
interface SerialPortLike {
  getInfo(): SerialPortInfo;
  open(o: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  writable: WritableStream<Uint8Array> | null;
}
interface Serial { requestPort(o?: object): Promise<SerialPortLike>; getPorts(): Promise<SerialPortLike[]> }

const nav = () => (typeof navigator === 'undefined' ? null : (navigator as unknown as { usb?: Usb; serial?: Serial }));

export function transportSupport(): { usb: boolean; serial: boolean } {
  const n = nav();
  return { usb: !!n?.usb, serial: !!n?.serial };
}

const errName = (e: unknown) => (e && typeof e === 'object' && 'name' in e ? String((e as { name: unknown }).name) : '');
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/* ── USB ── */

/** Printer tanlash oynasi (foydalanuvchi bosganda). Bekor qilinsa — PrintError('cancelled') */
export async function pairUsb(): Promise<NonNullable<DevicePrinterConfig['usb']>> {
  const usb = nav()?.usb;
  if (!usb) throw new PrintError('unsupported');
  try {
    const dev = await usb.requestDevice({ filters: [] });
    return {
      vendorId: dev.vendorId,
      productId: dev.productId,
      ...(dev.serialNumber ? { serialNumber: dev.serialNumber } : {}),
      name: [dev.manufacturerName, dev.productName].filter(Boolean).join(' ').slice(0, 80) || undefined,
    };
  } catch (e) {
    if (errName(e) === 'NotFoundError') throw new PrintError('cancelled');
    if (errName(e) === 'SecurityError') throw new PrintError('denied', errMsg(e));
    throw new PrintError('failed', errMsg(e));
  }
}

/** Bulk OUT nuqtasi bor interfeys (printer klassi 7 ustun) */
function findOut(cfg: UsbConfiguration): { iface: number; alt: number; ep: number } | null {
  let best: { iface: number; alt: number; ep: number; score: number } | null = null;
  for (const i of cfg.interfaces) {
    for (const a of i.alternates) {
      const ep = a.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
      if (!ep) continue;
      const score = a.interfaceClass === 7 ? 2 : 1;
      if (!best || score > best.score) best = { iface: i.interfaceNumber, alt: a.alternateSetting, ep: ep.endpointNumber, score };
    }
  }
  return best && { iface: best.iface, alt: best.alt, ep: best.ep };
}

async function sendUsb(want: EffectivePrinterConfig['usb'], bytes: Uint8Array): Promise<void> {
  const usb = nav()?.usb;
  if (!usb) throw new PrintError('unsupported');
  if (!want) throw new PrintError('notPaired');
  const list = await usb.getDevices();
  const dev = list.find((d) => d.vendorId === want.vendorId && d.productId === want.productId && (!want.serialNumber || d.serialNumber === want.serialNumber))
    ?? list.find((d) => d.vendorId === want.vendorId && d.productId === want.productId);
  if (!dev) throw new PrintError('notFound');
  let claimed: number | null = null;
  try {
    if (!dev.opened) await dev.open();
    if (!dev.configuration) await dev.selectConfiguration(dev.configurations[0]?.configurationValue ?? 1);
    const out = dev.configuration && findOut(dev.configuration);
    if (!out) throw new PrintError('failed', 'bulk OUT yo\'q');
    try {
      await dev.claimInterface(out.iface);
    } catch (e) {
      // Windows: printerni tizim drayveri egallagan (WinUSB kerak) yoki boshqa oyna chop etmoqda
      throw new PrintError('busy', errMsg(e));
    }
    claimed = out.iface;
    if (out.alt) await dev.selectAlternateInterface(out.iface, out.alt).catch(() => {});
    const CHUNK = 4096;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const r = await dev.transferOut(out.ep, bytes.slice(i, i + CHUNK));
      if (r.status !== 'ok') throw new PrintError('failed', `USB ${r.status}`);
    }
  } catch (e) {
    if (e instanceof PrintError) throw e;
    if (errName(e) === 'SecurityError') throw new PrintError('denied', errMsg(e));
    throw new PrintError('failed', errMsg(e));
  } finally {
    if (claimed !== null) await dev.releaseInterface(claimed).catch(() => {});
    await dev.close().catch(() => {});
  }
}

/* ── Serial (COM, USB-serial, Bluetooth SPP) ── */

export async function pairSerial(baudRate: number): Promise<NonNullable<DevicePrinterConfig['serial']>> {
  const serial = nav()?.serial;
  if (!serial) throw new PrintError('unsupported');
  try {
    const port = await serial.requestPort();
    const info = port.getInfo();
    return { baudRate, ...(info.usbVendorId !== undefined ? { usbVendorId: info.usbVendorId } : {}), ...(info.usbProductId !== undefined ? { usbProductId: info.usbProductId } : {}) };
  } catch (e) {
    if (errName(e) === 'NotFoundError') throw new PrintError('cancelled');
    if (errName(e) === 'SecurityError') throw new PrintError('denied', errMsg(e));
    throw new PrintError('failed', errMsg(e));
  }
}

async function sendSerial(want: EffectivePrinterConfig['serial'], bytes: Uint8Array): Promise<void> {
  const serial = nav()?.serial;
  if (!serial) throw new PrintError('unsupported');
  if (!want) throw new PrintError('notPaired');
  const ports = await serial.getPorts();
  const port = want.usbVendorId !== undefined
    ? ports.find((p) => p.getInfo().usbVendorId === want.usbVendorId && p.getInfo().usbProductId === want.usbProductId)
    : ports.length === 1 ? ports[0] : ports.find((p) => p.getInfo().usbVendorId === undefined);
  if (!port) throw new PrintError('notFound');
  try {
    await port.open({ baudRate: want.baudRate });
  } catch (e) {
    // Boshqa dastur (yoki boshqa oyna) portni ochib turibdi
    throw new PrintError(errName(e) === 'InvalidStateError' ? 'busy' : 'failed', errMsg(e));
  }
  try {
    const w = port.writable?.getWriter();
    if (!w) throw new PrintError('failed', 'writable yo\'q');
    try {
      await w.write(bytes);
    } finally {
      w.releaseLock();
    }
  } catch (e) {
    if (e instanceof PrintError) throw e;
    throw new PrintError('failed', errMsg(e));
  } finally {
    await port.close().catch(() => {});
  }
}

/* ── Tarmoq printeri: mahalliy ko'prik (public/print-bridge) ── */

async function bridgeFetch(url: string, init: RequestInit, ms: number): Promise<Response> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctl.signal, cache: 'no-store' });
  } catch (e) {
    throw new PrintError(errName(e) === 'AbortError' ? 'timeout' : 'bridgeDown', errMsg(e));
  } finally {
    clearTimeout(t);
  }
}

/** Ko'prik ishlayaptimi (versiyasi) — null: javob yo'q */
export async function bridgeStatus(bridgeUrl: string): Promise<{ version: string } | null> {
  try {
    const r = await bridgeFetch(`${bridgeUrl}/status`, { method: 'GET' }, 2500);
    if (!r.ok) return null;
    const j = (await r.json().catch(() => null)) as { ok?: boolean; version?: string } | null;
    return j?.ok ? { version: String(j.version ?? '') } : null;
  } catch {
    return null;
  }
}

async function sendNetwork(cfg: EffectivePrinterConfig, bytes: Uint8Array): Promise<void> {
  if (!cfg.host) throw new PrintError('noHost');
  const r = await bridgeFetch(`${cfg.bridgeUrl}/print`, {
    method: 'POST',
    // application/json — oddiy (preflight'siz) so'rov emas: ko'prik Origin'ni tekshirib ulgurmasdan hech narsa qilmaydi
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host: cfg.host, port: cfg.port, data: bytesToBase64(bytes) }),
  }, 15000);
  if (r.ok) return;
  const j = (await r.json().catch(() => null)) as { error?: string; detail?: string } | null;
  const code = j?.error;
  if (code === 'origin') throw new PrintError('bridgeOrigin');
  if (code === 'host' || code === 'port') throw new PrintError('noHost', j?.detail);
  if (code === 'unreachable') throw new PrintError('unreachable', j?.detail);
  if (code === 'timeout') throw new PrintError('timeout', j?.detail);
  throw new PrintError('failed', j?.detail ?? `HTTP ${r.status}`);
}

let chain: Promise<unknown> = Promise.resolve();

/** Baytlarni sozlangan printerga (ketma-ket navbat bilan). `browser` — bu yerda emas (window.print) */
export function sendToPrinter(cfg: EffectivePrinterConfig, bytes: Uint8Array): Promise<void> {
  const job = chain.then(() => {
    if (cfg.transport === 'usb') return sendUsb(cfg.usb, bytes);
    if (cfg.transport === 'serial') return sendSerial(cfg.serial, bytes);
    if (cfg.transport === 'network') return sendNetwork(cfg, bytes);
    throw new PrintError('unsupported', cfg.transport);
  });
  chain = job.catch(() => {});
  return job;
}

/** Xato kodi (lug'at kaliti) */
export function printErrorCode(e: unknown): PrintErrorCode {
  return e instanceof PrintError ? e.code : 'failed';
}
