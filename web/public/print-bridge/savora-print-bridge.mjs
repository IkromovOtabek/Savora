#!/usr/bin/env node
/**
 * Savora Print Bridge — tarmoq (Wi-Fi/LAN) termal printeriga chek yuborish uchun kichik mahalliy ko'prik.
 *
 * Nega kerak: brauzer xavfsizlik sababli printerning TCP 9100 portiga to'g'ridan ulana olmaydi. Kassa kompyuterida
 * shu skript ishlab turadi: Savora sahifasi chek baytlarini (ESC/POS) http://127.0.0.1:17890/print ga yuboradi,
 * ko'prik ularni printer IP:9100 ga uzatadi.
 *
 * Ishga tushirish (Node.js 18+, qo'shimcha paketsiz):   node savora-print-bridge.mjs
 *   SAVORA_BRIDGE_PORT=17890              — tinglash porti (faqat 127.0.0.1)
 *   SAVORA_BRIDGE_ORIGINS=https://a.uz,…  — qo'shimcha ruxsat etilgan sayt manzillari (vergul bilan)
 *   SAVORA_BRIDGE_PRINTER_PORTS=9100-9109 — printer portlari
 *
 * Xavfsizlik:
 *   • faqat 127.0.0.1 da tinglaydi (tarmoqdan kirib bo'lmaydi);
 *   • so'rov faqat ruxsat etilgan saytdan (Origin tekshiruvi — CORS'dan oldin, server tomonida); Content-Type
 *     application/json shart (boshqa saytning «oddiy» formasi preflight'siz yubora olmaydi);
 *   • manzil faqat lokal tarmoq IPv4 (10.x, 172.16–31.x, 192.168.x, 169.254.x), port — printer portlari;
 *   • bitta chek ≤ 1 MB.
 */
import http from 'node:http';
import net from 'node:net';
import { pathToFileURL } from 'node:url';

export const VERSION = '1.0.0';
export const MAX_BYTES = 1024 * 1024;
const MAX_BODY = Math.ceil((MAX_BYTES * 4) / 3) + 4096;

const DEFAULT_ORIGINS = [
  'https://savora.uz',
  'https://*.savora.uz',
  'http://localhost:*',
  'http://127.0.0.1:*',
  'http://*.lvh.me:*',
  'http://lvh.me:*',
];

/** Lokal tarmoq IPv4 manzili */
export function isPrivateIPv4(host) {
  if (typeof host !== 'string' || !net.isIPv4(host)) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** «9100-9109,9200» → tekshiruvchi */
export function parsePorts(spec) {
  const ranges = String(spec || '9100-9109').split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
    const [x, y] = p.split('-').map((n) => Number(n));
    return [x, Number.isFinite(y) ? y : x];
  }).filter(([x, y]) => Number.isInteger(x) && Number.isInteger(y) && x >= 1 && y <= 65535 && x <= y);
  return (port) => Number.isInteger(port) && ranges.some(([x, y]) => port >= x && port <= y);
}

/** Origin ruxsat etilganmi: naqsh — sxema://xost[:port], xostda «*.» (har qanday subdomen), portda «*» */
export function originAllowed(origin, patterns = DEFAULT_ORIGINS) {
  if (typeof origin !== 'string' || !origin) return false;
  let u;
  try { u = new URL(origin); } catch { return false; }
  if (u.origin !== origin) return false;
  return patterns.some((pat) => {
    const m = /^(https?):\/\/([^/:]+)(?::(\*|\d+))?$/.exec(pat.trim());
    if (!m) return false;
    const [, scheme, host, port] = m;
    if (u.protocol !== `${scheme}:`) return false;
    const hostOk = host.startsWith('*.')
      ? u.hostname.endsWith(host.slice(1)) && u.hostname.length > host.length - 1
      : u.hostname === host;
    if (!hostOk) return false;
    if (port === '*') return true;
    const defPort = scheme === 'https' ? '443' : '80';
    return (u.port || defPort) === (port || defPort);
  });
}

/** /print so'rovi tanasini tekshirish → { ok, host, port, data } yoki { ok: false, error, detail } */
export function parsePrintRequest(body, portOk = parsePorts()) {
  let j;
  try { j = JSON.parse(body); } catch { return { ok: false, error: 'json' }; }
  if (!j || typeof j !== 'object') return { ok: false, error: 'json' };
  const host = typeof j.host === 'string' ? j.host.trim() : '';
  if (!isPrivateIPv4(host)) return { ok: false, error: 'host', detail: 'lokal tarmoq IPv4 manzili kerak' };
  const port = j.port === undefined ? 9100 : j.port;
  if (!portOk(port)) return { ok: false, error: 'port', detail: `port ${port} ruxsat etilmagan` };
  if (typeof j.data !== 'string' || !j.data || !/^[A-Za-z0-9+/]+={0,2}$/.test(j.data)) return { ok: false, error: 'data' };
  const data = Buffer.from(j.data, 'base64');
  if (!data.length || data.length > MAX_BYTES) return { ok: false, error: 'data', detail: 'hajm' };
  return { ok: true, host, port, data };
}

/** Baytlarni printerga (TCP) yuborish */
export function sendRaw(host, port, data, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      sock.destroy();
      if (err) reject(err); else resolve();
    };
    sock.setTimeout(timeoutMs, () => finish(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    sock.once('error', finish);
    sock.once('connect', () => sock.end(data, () => finish()));
  });
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    // Chrome Private Network Access: ommaviy saytdan localhost'ga so'rov
    'Access-Control-Allow-Private-Network': 'true',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

export function createBridgeServer(opts = {}) {
  const patterns = [...DEFAULT_ORIGINS, ...(opts.origins ?? [])];
  const portOk = parsePorts(opts.printerPorts);
  const send = opts.sendRaw ?? sendRaw;
  return http.createServer((req, res) => {
    const origin = req.headers.origin;
    const allowed = originAllowed(origin, patterns);
    const json = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(allowed ? corsHeaders(origin) : {}) });
      res.end(JSON.stringify(obj));
    };
    const path = (req.url || '/').split('?')[0];

    if (req.method === 'OPTIONS') {
      if (!allowed) return json(403, { ok: false, error: 'origin' });
      res.writeHead(204, corsHeaders(origin));
      return res.end();
    }
    if (req.method === 'GET' && path === '/status') {
      // Origin'siz (curl, brauzer manzil satri) yoki ruxsat etilgan sayt — holat ochiq, maxfiy ma'lumot yo'q
      if (origin && !allowed) return json(403, { ok: false, error: 'origin' });
      return json(200, { ok: true, version: VERSION });
    }
    if (req.method === 'POST' && path === '/print') {
      if (!allowed) return json(403, { ok: false, error: 'origin' });
      if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return json(415, { ok: false, error: 'json' });
      let size = 0;
      const chunks = [];
      let aborted = false;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { aborted = true; json(413, { ok: false, error: 'data', detail: 'hajm' }); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', async () => {
        if (aborted) return;
        const p = parsePrintRequest(Buffer.concat(chunks).toString('utf8'), portOk);
        if (!p.ok) return json(400, p);
        try {
          await send(p.host, p.port, p.data);
          json(200, { ok: true, bytes: p.data.length });
        } catch (e) {
          const code = e && e.code;
          if (code === 'ETIMEDOUT') return json(504, { ok: false, error: 'timeout', detail: `${p.host}:${p.port}` });
          json(502, { ok: false, error: 'unreachable', detail: `${p.host}:${p.port} ${code || ''}`.trim() });
        }
      });
      return;
    }
    json(404, { ok: false, error: 'notFound' });
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.SAVORA_BRIDGE_PORT || 17890);
  const origins = String(process.env.SAVORA_BRIDGE_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const server = createBridgeServer({ origins, printerPorts: process.env.SAVORA_BRIDGE_PRINTER_PORTS });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Savora Print Bridge ${VERSION}: http://127.0.0.1:${port} (to'xtatish — Ctrl+C)`);
  });
}
