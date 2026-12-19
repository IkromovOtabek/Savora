import dns from 'dns';
import net from 'net';

/**
 * Webhook manzili SSRF himoyasi:
 *  - faqat https, login/parolsiz, ichki nomlar (localhost, *.local, *.internal …) taqiqlangan;
 *  - IP manzil (to'g'ridan-to'g'ri yoki DNS natijasi) xususiy/loopback/link-local/multicast/hujjat diapazonida bo'lsa — rad;
 *  - yuborishda DNS qayta tekshiriladi va ulanish shu tekshirilgan IP ga bog'lanadi (DNS rebinding'ga qarshi) —
 *    `safeLookup` https.request'ning `lookup` opsiyasi sifatida beriladi.
 */
const blocked = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['2001:db8::', 32], ['100::', 64],
] as const) blocked.addSubnet(addr, prefix, 'ipv6');

/** IPv6 ichiga joylangan IPv4 (::ffff:a.b.c.d, ::a.b.c.d, 64:ff9b::a.b.c.d) */
function embeddedV4(ip: string): string | null {
  const lower = ip.toLowerCase();
  const m = /^(?:::ffff:|::|64:ff9b::)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (m) return m[1];
  // ::ffff:7f00:1 shakli
  const h = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (h) {
    const a = parseInt(h[1], 16);
    const b = parseInt(h[2], 16);
    return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return null;
}

export function isPrivateIp(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) return blocked.check(ip, 'ipv4');
  if (kind === 6) {
    const v4 = embeddedV4(ip);
    if (v4) return blocked.check(v4, 'ipv4');
    return blocked.check(ip, 'ipv6');
  }
  return true; // IP emas — xavfsiz tomonga
}

const BAD_HOST_SUFFIX = ['.localhost', '.local', '.internal', '.lan', '.home', '.intranet', '.corp'];

export type UrlCheckError = 'invalidUrl' | 'httpsOnly' | 'credentials' | 'privateHost';

/** Sintaktik tekshiruv (DNS'siz) — IP literal ham shu yerda tekshiriladi */
export function checkWebhookUrl(raw: string): { ok: true; url: URL } | { ok: false; error: UrlCheckError } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, error: 'invalidUrl' };
  }
  if (url.protocol !== 'https:') return { ok: false, error: 'httpsOnly' };
  if (url.username || url.password) return { ok: false, error: 'credentials' };
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (!host || raw.length > 500) return { ok: false, error: 'invalidUrl' };
  if (host === 'localhost' || BAD_HOST_SUFFIX.some((s) => host.endsWith(s)) || (!host.includes('.') && !net.isIP(host))) {
    return { ok: false, error: 'privateHost' };
  }
  if (net.isIP(host) && isPrivateIp(host)) return { ok: false, error: 'privateHost' };
  return { ok: true, url };
}

type LookupAll = (host: string) => Promise<{ address: string; family: number }[]>;
const defaultLookupAll: LookupAll = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/** DNS bilan to'liq tekshiruv: barcha manzillar ochiq (public) bo'lishi kerak */
export async function resolvePublicAddresses(host: string, lookupAll: LookupAll = defaultLookupAll): Promise<{ address: string; family: number }[]> {
  const h = host.replace(/^\[|\]$/g, '');
  if (net.isIP(h)) {
    if (isPrivateIp(h)) throw Object.assign(new Error('private address'), { code: 'SSRF_BLOCKED' });
    return [{ address: h, family: net.isIP(h) }];
  }
  const list = await lookupAll(h);
  if (!list.length) throw Object.assign(new Error('no address'), { code: 'ENOTFOUND' });
  if (list.some((a) => isPrivateIp(a.address))) throw Object.assign(new Error('private address'), { code: 'SSRF_BLOCKED' });
  return list;
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

/** https.request `lookup` — tekshirilgan manzilga ulanadi (Node 20: autoSelectFamily `all: true` bilan chaqiradi) */
export function safeLookup(hostname: string, options: dns.LookupOptions | number | LookupCb, cb?: LookupCb): void {
  const callback = (typeof options === 'function' ? options : cb) as LookupCb;
  const opts = typeof options === 'object' && options ? options : {};
  resolvePublicAddresses(hostname)
    .then((list) => {
      if (opts.all) callback(null, list.map((a) => ({ address: a.address, family: a.family })));
      else callback(null, list[0].address, list[0].family);
    })
    .catch((e) => callback(e as NodeJS.ErrnoException, '', 4));
}
