/**
 * Termal printer (ESC/POS): kod sahifa (o'zbek tutuq belgisi, CP866 kirill), ustunlarga joylash (58/80 mm),
 * QR/shtrix/rastr buyruqlari, dither, to'liq chek baytlari (snapshot) va qurilma sozlamasi.
 */
import { describe, expect, it } from 'vitest';
import { encodeCp866, normalizePrintText, textWidth } from '@/lib/escpos/codepage';
import { centerText, columnsFor, pairLines, wrapText } from '@/lib/escpos/layout';
import { RASTER_BAND, barcode128, code128bModules, cut, drawerKick, qrCode, rasterImage, size } from '@/lib/escpos/commands';
import { ditherToMono, fitSize, logoBox } from '@/lib/escpos/image';
import { blocksToText, encodeBlocks, receiptBlocks, receiptEscPos, testPageBlocks } from '@/lib/escpos/receipt';
import { cleanBranchDefaults, effectivePrinterConfig, isBridgeUrl, isPrinterHost, parseDeviceConfig, bytesToBase64 } from '@/lib/escpos/config';
import { buildReceiptView, type ReceiptSale } from '@/lib/receipt/view';
import { getDictionary } from '@/lib/i18n/dict';
import { DEFAULT_SHOP_SETTINGS } from '@/lib/shopSettings';

const hex = (a: ArrayLike<number>) => Array.from(a, (b) => b.toString(16).padStart(2, '0')).join(' ');
const includesSeq = (hay: ArrayLike<number>, needle: number[]) => {
  const h = Array.from(hay);
  for (let i = 0; i + needle.length <= h.length; i++) if (needle.every((b, k) => h[i + k] === b)) return i;
  return -1;
};

describe('codepage', () => {
  it("o'zbek tutuq belgilari → ASCII apostrof", () => {
    expect(normalizePrintText('Oʻzbekiston, gʻalla, maʼno, O‘g‘il, ta’lim, `x´')).toBe("O'zbekiston, g'alla, ma'no, O'g'il, ta'lim, 'x'");
  });
  it("bo'sh joy, tire, qo'shtirnoq, ko'paytirish", () => {
    expect(normalizePrintText('150\u00a0000 — «Osh» 2×3…\t')).toBe('150 000 - "Osh" 2x3... ');
  });
  it('CP866: rus kirill, Ў ў, №, ё; Қ Ғ Ҳ → К Г Х', () => {
    expect(encodeCp866(normalizePrintText('Привет'))).toEqual([0x8f, 0xe0, 0xa8, 0xa2, 0xa5, 0xe2]);
    expect(encodeCp866(normalizePrintText('Ўў№Ёё'))).toEqual([0xf6, 0xf7, 0xfc, 0xf0, 0xf1]);
    expect(normalizePrintText('Қўқон Ғалла Ҳа')).toBe('Кўкон Галла Ха');
    expect(encodeCp866('Яя')).toEqual([0x9f, 0xef]);
  });
  it("diakritika yechiladi, kodlanmaydigan — «?», boshqaruv belgilari yo'q", () => {
    expect(normalizePrintText('Café ñ 中\u0007\u200b')).toBe('Cafe n ?');
    expect(encodeCp866('?')).toEqual([0x3f]);
  });
  it('normallashtirilgan matnda belgi = bitta bayt', () => {
    const s = normalizePrintText('Oʻzbekiston Ўзбекистон 12\u00a0500 so‘m');
    expect(encodeCp866(s).length).toBe(textWidth(s));
  });
});

describe('layout', () => {
  it('58 mm — 32, 80 mm — 48 ustun', () => {
    expect(columnsFor(58)).toBe(32);
    expect(columnsFor(80)).toBe(48);
  });
  it("uzun o'zbekcha nom so'z bo'yicha bo'linadi", () => {
    const name = normalizePrintText("Oʻzbekiston paxta yogʻi 1 litr premium sifatli mahsulot (zavod qadoqlangan)");
    const lines = wrapText(name, 32);
    expect(lines).toEqual(["O'zbekiston paxta yog'i 1 litr", 'premium sifatli mahsulot (zavod', 'qadoqlangan)']);
    expect(lines.every((l) => textWidth(l) <= 32)).toBe(true);
    expect(lines.join(' ')).toBe(name);
  });
  it("qatordan uzun so'z (IMEI/markirovka) qattiq bo'linadi", () => {
    const lines = wrapText('Kod: 0104600266011725215Ab3cD4eF5gH6iJ7', 16);
    expect(lines).toEqual(['Kod:', '0104600266011725', '215Ab3cD4eF5gH6i', 'J7']);
  });
  it("ikki ustun: sig'sa bitta qator, summa hech qachon bo'linmaydi", () => {
    expect(pairLines('Naqd', "15 000 so'm", 32)).toEqual(["Naqd                 15 000 so'm"]);
    const long = pairLines('2 dona x 1 250 000 - 125 000 chegirma bilan', '2 375 000', 32);
    expect(long.every((l) => textWidth(l) === 32)).toBe(true);
    expect(long[long.length - 1].endsWith('2 375 000')).toBe(true);
    // Qiymatning o'zi qatordan uzun (chek raqamlari oralig'i) — o'ngga tekislanib bo'linadi
    expect(pairLines('Chek №', 'S-20261219-0001 - S-20261219-0002', 32)).toEqual([
      'Chek №                          ', '               S-20261219-0001 -', '                 S-20261219-0002',
    ]);
  });
  it('markazlash', () => {
    expect(centerText('ab', 6)).toBe('  ab  ');
  });
});

describe('commands', () => {
  it('QR: model 2, modul, xato M, saqlash uzunligi pL pH, chop etish', () => {
    const q = qrCode('S-1', 6);
    expect(hex(q.slice(0, 9))).toBe('1d 28 6b 04 00 31 41 32 00');
    expect(hex(q.slice(9, 17))).toBe('1d 28 6b 03 00 31 43 06');
    expect(hex(q.slice(17, 25))).toBe('1d 28 6b 03 00 31 45 31');
    // saqlash: len = 3 + 3 bayt ma'lumot
    expect(hex(q.slice(25, 33))).toBe('1d 28 6b 06 00 31 50 30');
    expect(q.slice(33, 36)).toEqual([0x53, 0x2d, 0x31]);
    expect(hex(q.slice(36))).toBe('1d 28 6b 03 00 31 51 30');
    // 300 baytli ma'lumot: pL pH
    const big = qrCode('A'.repeat(300));
    expect(big.slice(25, 30)).toEqual([0x1d, 0x28, 0x6b, (303) & 0xff, 303 >> 8]);
  });
  it("Code 128: kenglik qog'ozga sig'adigan eng katta, juda uzun — null", () => {
    expect(code128bModules(15)).toBe(200);
    const b58 = barcode128('S-20261219-0001', 384)!;
    // 15 belgi → 200 modul → 384/200 = 1 nuqta
    expect(hex(b58.slice(3, 6))).toBe('1d 77 01');
    const b80 = barcode128('S-0001', 576)!;
    expect(hex(b80.slice(3, 6))).toBe('1d 77 03');
    const tail = b80.slice(b80.indexOf(0x49) - 2);
    expect(hex(tail.slice(0, 5))).toBe('1d 6b 49 08 7b');
    expect(barcode128('X'.repeat(61), 576)).toBeNull();
    expect(barcode128('X'.repeat(40), 384)).toBeNull();
  });
  it("GS v 0 rastr sarlavhasi: qator baytlari, balandlik, 128 qatorlik bo'laklar", () => {
    const img = { width: 10, height: 3, data: Uint8Array.from([1, 2, 3, 4, 5, 6]) };
    expect(hex(rasterImage(img))).toBe('1d 76 30 00 02 00 03 00 01 02 03 04 05 06');
    const tall = { width: 16, height: 200, data: new Uint8Array(2 * 200).fill(0xff) };
    const r = rasterImage(tall);
    expect(hex(r.slice(0, 8))).toBe('1d 76 30 00 02 00 80 00');
    expect(hex(r.slice(8 + 2 * RASTER_BAND, 16 + 2 * RASTER_BAND))).toBe('1d 76 30 00 02 00 48 00');
    expect(r.length).toBe(16 + 2 * 200);
  });
  it("kesish, pul qutisi, o'lcham", () => {
    expect(hex(cut())).toBe('1d 56 42 00');
    expect(hex(drawerKick())).toBe('1b 70 00 19 fa');
    expect(hex(size(2, 2))).toBe('1d 21 11');
    expect(hex(size(1, 2))).toBe('1d 21 01');
  });
});

describe('dither', () => {
  const rgba = (w: number, h: number, px: [number, number, number, number]) => {
    const a = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) a.set(px, i * 4);
    return a;
  };
  it("qora — 1, oq va shaffof — 0, 8 ga karrali bo'lmagan kenglikda ortiqcha bit 0", () => {
    expect(Array.from(ditherToMono(rgba(10, 2, [0, 0, 0, 255]), 10, 2).data)).toEqual([0xff, 0xc0, 0xff, 0xc0]);
    expect(Array.from(ditherToMono(rgba(8, 1, [255, 255, 255, 255]), 8, 1).data)).toEqual([0]);
    expect(Array.from(ditherToMono(rgba(8, 1, [0, 0, 0, 0]), 8, 1).data)).toEqual([0]);
  });
  it("50% kulrang — taxminan yarim nuqta qora (Floyd–Steinberg)", () => {
    const m = ditherToMono(rgba(32, 32, [128, 128, 128, 255]), 32, 32);
    let ones = 0;
    for (const b of m.data) for (let k = 0; k < 8; k++) ones += (b >> k) & 1;
    expect(ones / (32 * 32)).toBeGreaterThan(0.4);
    expect(ones / (32 * 32)).toBeLessThan(0.6);
  });
  it("logo o'lchami: nisbat saqlanadi, kattalashtirilmaydi", () => {
    expect(logoBox(576)).toEqual({ maxW: 288, maxH: 160 });
    expect(fitSize(1000, 500, 288, 160)).toEqual({ w: 288, h: 144 });
    expect(fitSize(100, 50, 288, 160)).toEqual({ w: 100, h: 50 });
  });
});

/* ── To'liq chek ── */
const d = getDictionary('uz');
const AT = new Date(2026, 11, 19, 14, 30);
const sales = [
  {
    saleNo: 'S-20261219-0001',
    productSnapshot: { name: "Oʻzbekiston paxta yogʻi 1 litr premium sifatli (zavod qadoqlangan)", imei: '', purchasePrice: 0, saleQuantity: 2 },
    paymentType: 'cash', totalAmount: 59000, paidAmount: 59000, remainingAmount: 0, discount: 1000, soldBy: 'ali', createdAt: AT,
    payments: [{ amount: 50000, method: 'cash' }, { amount: 9000, method: 'uzcard' }],
  },
  {
    saleNo: 'S-20261219-0002',
    productSnapshot: { name: 'Гречка «Мистраль» 900 г', imei: '', purchasePrice: 0, saleQuantity: 1, ikpu: '10901001001000000' },
    paymentType: 'cash', totalAmount: 21000, paidAmount: 21000, remainingAmount: 0, roundingAdjustment: -500, soldBy: 'ali', createdAt: AT,
    payments: [{ amount: 21000, method: 'cash' }],
  },
] as unknown as ReceiptSale[];
const view = buildReceiptView({
  sales, org: { name: 'Savora Market', phone: '+998 90 123 45 67' }, branch: { address: "Toshkent, Chilonzor 9-kvartal, 12-uy" },
  receipt: { ...DEFAULT_SHOP_SETTINGS.receipt, headerNote: 'Har kuni 08:00–22:00', footer: 'Xaridingiz uchun rahmat!', codeType: 'qr' }, d,
});

describe('receipt ESC/POS', () => {
  for (const width of [58, 80] as const) {
    it(`${width} mm: matn ko'rinishi (snapshot) va har qator ustunga sig'adi`, () => {
      const blocks = receiptBlocks(view, { width });
      const cols = columnsFor(width);
      for (const b of blocks) {
        if (b.t !== 'text') continue;
        const max = b.w === 2 ? cols / 2 : cols;
        for (const l of b.lines) expect(textWidth(l)).toBeLessThanOrEqual(max);
      }
      const txt = blocksToText(blocks, width);
      expect(txt).toMatchSnapshot();
      // Raqamlar ko'rinish-modelidan
      expect(view.total.amount).toBe(80000);
      expect(txt).toContain("81 500 so'm");
      expect(txt).toContain('59 000');
      expect(txt).toContain("71 000 so'm");
      expect(txt).toContain("- 1 000 so'm");
      expect(txt).toContain("- 500 so'm");
    });
    it(`${width} mm: baytlar (snapshot) — boshlanish, kod sahifa, QR, kesish`, () => {
      const bytes = receiptEscPos(view, { width });
      expect(hex(bytes.slice(0, 7))).toBe('1b 40 1c 2e 1b 74 11');
      expect(includesSeq(bytes, [0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00])).toBeGreaterThan(0);
      expect(hex(bytes.slice(-4))).toBe('1d 56 42 00');
      expect(includesSeq(bytes, drawerKick())).toBe(-1);
      expect(hex(bytes)).toMatchSnapshot();
    });
  }

  it("kirill CP866 baytlarda, o'zbekcha tutuq ASCII", () => {
    const bytes = receiptEscPos(view, { width: 80 });
    expect(includesSeq(bytes, encodeCp866('Гречка'))).toBeGreaterThan(0);
    expect(includesSeq(bytes, Array.from(new TextEncoder().encode("O'zbekiston")))).toBeGreaterThan(0);
  });

  it("pul qutisi faqat birinchi nusxada, nusxalar soni, kesishsiz — surish", () => {
    const one = receiptEscPos(view, { width: 58 });
    const two = receiptEscPos(view, { width: 58, copies: 2, drawer: true });
    expect(two.length).toBe(2 * one.length + drawerKick().length);
    const first = includesSeq(two, drawerKick());
    expect(first).toBe(7);
    expect(includesSeq(two.slice(first + 1), drawerKick())).toBe(-1);
    const noCut = receiptEscPos(view, { width: 58, cut: false });
    expect(hex(noCut.slice(-3))).toBe('1b 64 04');
    expect(includesSeq(noCut, cut())).toBe(-1);
    // Boshqa kod sahifa
    expect(hex(receiptEscPos(view, { width: 58, codepage: 7 }).slice(4, 7))).toBe('1b 74 07');
  });

  it("logo — rastr rasm (faqat shablonda yoqilgan bo'lsa)", () => {
    const logo = { width: 16, height: 2, data: new Uint8Array(4).fill(0xff) };
    const without = receiptEscPos(view, { width: 80, logo });
    expect(includesSeq(without, [0x1d, 0x76, 0x30, 0x00])).toBe(-1);
    const withLogo = buildReceiptView({ sales, org: { name: 'S' }, receipt: { ...DEFAULT_SHOP_SETTINGS.receipt, showLogo: true }, d, logoUrl: '/x.png' });
    const bytes = receiptEscPos(withLogo, { width: 80, logo });
    expect(includesSeq(bytes, [0x1b, 0x61, 0x01, 0x1d, 0x76, 0x30, 0x00, 0x02, 0x00, 0x02, 0x00, 0xff])).toBeGreaterThan(0);
  });

  it("yirik shrift — qatorlar ikki karra balandlikda, shtrix-kod rejimi", () => {
    const big = buildReceiptView({ sales, org: { name: 'S' }, receipt: { ...DEFAULT_SHOP_SETTINGS.receipt, fontSize: 'large', codeType: 'barcode' }, d });
    const bytes = receiptEscPos(big, { width: 80 });
    expect(includesSeq(bytes, [0x1d, 0x21, 0x01])).toBeGreaterThan(0);
    expect(includesSeq(bytes, [0x1d, 0x6b, 0x49])).toBeGreaterThan(0);
  });

  it('sinov cheki 58 mm', () => {
    const t = d.sales.printer;
    const blocks = testPageBlocks(58, { title: t.testTitle, latin: t.testLatin, cyrillic: t.testCyrillic, columns: t.testColumns, ok: t.testReady });
    const txt = blocksToText(blocks, 58);
    expect(txt).toContain("O'zbekiston");
    expect(txt).toContain('12345678901234567890123456789012');
    expect(encodeBlocks(blocks, { width: 58 }).length).toBeGreaterThan(100);
  });
});

describe('printer config', () => {
  it("qurilma sozlamasi: buzilgan JSON — bo'sh, noto'g'ri maydonlar tashlanadi", () => {
    expect(parseDeviceConfig('{bad')).toEqual({});
    expect(parseDeviceConfig(null)).toEqual({});
    expect(parseDeviceConfig(JSON.stringify({
      transport: 'usb', usb: { vendorId: 0x0416, productId: 0x5011, name: 'Xprinter' }, copies: 9, host: 'a b', bridgeUrl: 'https://evil.example',
      serial: { baudRate: 1234 }, codepage: 17, cut: false,
    }))).toEqual({ transport: 'usb', usb: { vendorId: 0x0416, productId: 0x5011, name: 'Xprinter' }, codepage: 17, cut: false });
  });
  it('yakuniy sozlama: qurilma → filial → sukut; filialda IP bo\'lsa — tarmoq', () => {
    const e = effectivePrinterConfig({}, cleanBranchDefaults({ host: '192.168.1.50', copies: 2, drawerKick: true }));
    expect(e).toMatchObject({ transport: 'network', host: '192.168.1.50', port: 9100, copies: 2, drawerKick: true, codepage: 17, cut: true, bridgeUrl: 'http://127.0.0.1:17890' });
    const own = effectivePrinterConfig({ transport: 'usb', copies: 1 }, { host: '192.168.1.50', copies: 2 });
    expect(own).toMatchObject({ transport: 'usb', copies: 1 });
    expect(effectivePrinterConfig({}, {}).transport).toBe('browser');
  });
  it("manzillar: printer IP, ko'prik faqat localhost", () => {
    expect(isPrinterHost('192.168.1.100')).toBe(true);
    expect(isPrinterHost('256.1.1.1')).toBe(false);
    expect(isPrinterHost('printer.local')).toBe(true);
    expect(isPrinterHost('a b')).toBe(false);
    expect(isBridgeUrl('http://127.0.0.1:17890')).toBe(true);
    expect(isBridgeUrl('http://localhost:9000/')).toBe(true);
    expect(isBridgeUrl('http://192.168.1.5:17890')).toBe(false);
    expect(isBridgeUrl('https://127.0.0.1:17890')).toBe(false);
    expect(isBridgeUrl('http://127.0.0.1:17890/print')).toBe(false);
  });
  it('base64', () => {
    expect(bytesToBase64(Uint8Array.from([0x1b, 0x40, 0xff]))).toBe(Buffer.from([0x1b, 0x40, 0xff]).toString('base64'));
    const big = new Uint8Array(100000).map((_, i) => i & 0xff);
    expect(bytesToBase64(big)).toBe(Buffer.from(big).toString('base64'));
  });
});
