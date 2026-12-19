/**
 * Savora Print Bridge (public/print-bridge): Origin tekshiruvi, faqat lokal tarmoq IPv4, printer portlari,
 * JSON majburiy (preflight'siz «oddiy» so'rov o'tmaydi), baytlar printerga aynan uzatiladi.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { createBridgeServer, isPrivateIPv4, originAllowed, parsePorts, parsePrintRequest, sendRaw } from '../public/print-bridge/savora-print-bridge.mjs';

describe('bridge: tekshiruvlar', () => {
  it('lokal tarmoq IPv4', () => {
    for (const ok of ['192.168.1.100', '10.0.0.5', '172.16.0.1', '172.31.255.255', '169.254.1.1']) expect(isPrivateIPv4(ok)).toBe(true);
    for (const bad of ['8.8.8.8', '172.32.0.1', '127.0.0.1', '0.0.0.0', 'printer.local', '192.168.1', '::1', '']) expect(isPrivateIPv4(bad)).toBe(false);
  });
  it('Origin naqshlari', () => {
    expect(originAllowed('https://savora.uz')).toBe(true);
    expect(originAllowed('https://dokon.savora.uz')).toBe(true);
    expect(originAllowed('http://localhost:3110')).toBe(true);
    expect(originAllowed('https://evilsavora.uz')).toBe(false);
    expect(originAllowed('https://savora.uz.evil.com')).toBe(false);
    expect(originAllowed('http://savora.uz')).toBe(false);
    expect(originAllowed('null')).toBe(false);
    expect(originAllowed(undefined)).toBe(false);
    expect(originAllowed('https://my.shop.uz', ['https://my.shop.uz'])).toBe(true);
  });
  it('portlar', () => {
    const ok = parsePorts('9100-9102,9200');
    expect([9100, 9102, 9200].map(ok)).toEqual([true, true, true]);
    expect([9103, 80, 22].map(ok)).toEqual([false, false, false]);
  });
  it("so'rov tanasi", () => {
    expect(parsePrintRequest('{"host":"8.8.8.8","data":"AA=="}')).toMatchObject({ ok: false, error: 'host' });
    expect(parsePrintRequest('{"host":"192.168.1.5","port":22,"data":"AA=="}')).toMatchObject({ ok: false, error: 'port' });
    expect(parsePrintRequest('{"host":"192.168.1.5","data":"!!"}')).toMatchObject({ ok: false, error: 'data' });
    expect(parsePrintRequest('nope')).toMatchObject({ ok: false, error: 'json' });
    const r = parsePrintRequest('{"host":"192.168.1.5","data":"G0A="}');
    expect(r.ok).toBe(true);
    expect(r.port).toBe(9100);
    expect([...(r.data ?? [])]).toEqual([0x1b, 0x40]);
  });
});

describe('bridge: HTTP', () => {
  const sent: { host: string; port: number; data: Buffer }[] = [];
  let server: http.Server;
  let port = 0;
  beforeAll(async () => {
    server = createBridgeServer({ sendRaw: async (host: string, p: number, data: Buffer) => { sent.push({ host, port: p, data }); } });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  function req(method: string, path: string, headers: Record<string, string>, body?: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
    return new Promise((resolve, reject) => {
      const rq = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
        let b = '';
        res.on('data', (c) => { b += c; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
      });
      rq.on('error', reject);
      if (body) rq.write(body);
      rq.end();
    });
  }
  const body = JSON.stringify({ host: '192.168.1.77', port: 9100, data: Buffer.from([0x1b, 0x40, 0x41, 0x0a]).toString('base64') });

  it('preflight: ruxsat etilgan sayt — CORS + Private Network', async () => {
    const r = await req('OPTIONS', '/print', { Origin: 'https://savora.uz', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Private-Network': 'true' });
    expect(r.status).toBe(204);
    expect(r.headers['access-control-allow-origin']).toBe('https://savora.uz');
    expect(r.headers['access-control-allow-private-network']).toBe('true');
    const bad = await req('OPTIONS', '/print', { Origin: 'https://evil.example' });
    expect(bad.status).toBe(403);
  });

  it('status', async () => {
    const r = await req('GET', '/status', {});
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({ ok: true });
  });

  it("chop etish: baytlar aynan printerga; begona sayt, Origin'siz, text/plain — rad", async () => {
    const ok = await req('POST', '/print', { Origin: 'https://dokon.savora.uz', 'Content-Type': 'application/json' }, body);
    expect(ok.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].host).toBe('192.168.1.77');
    expect([...sent[0].data]).toEqual([0x1b, 0x40, 0x41, 0x0a]);

    expect((await req('POST', '/print', { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body)).status).toBe(403);
    expect((await req('POST', '/print', { 'Content-Type': 'application/json' }, body)).status).toBe(403);
    expect((await req('POST', '/print', { Origin: 'https://savora.uz', 'Content-Type': 'text/plain' }, body)).status).toBe(415);
    const pub = await req('POST', '/print', { Origin: 'https://savora.uz', 'Content-Type': 'application/json' }, JSON.stringify({ host: '1.2.3.4', data: 'AA==' }));
    expect(pub.status).toBe(400);
    expect(sent).toHaveLength(1);
  });
});

describe('bridge: TCP', () => {
  it('sendRaw baytlarni TCP serverga yetkazadi; yopiq port — xato', async () => {
    const got: Buffer[] = [];
    const srv = net.createServer((s) => { s.on('data', (c) => got.push(c)); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const p = (srv.address() as AddressInfo).port;
    await sendRaw('127.0.0.1', p, Buffer.from('hello'));
    await new Promise((r) => setTimeout(r, 30));
    expect(Buffer.concat(got).toString()).toBe('hello');
    await new Promise<void>((r) => srv.close(() => r()));
    await expect(sendRaw('127.0.0.1', p, Buffer.from('x'), 1000)).rejects.toBeTruthy();
  });
});
