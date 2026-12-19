/**
 * Chek ko'rinish-modeli (lib/receipt/view): summalar sotuv yozuvlariga AYNAN teng — chegirma, yaxlitlash,
 * bo'lib to'lash, qisman qaytarish, qarz, nasiya. Brauzer cheki (ReceiptPaper) shu obyektni chizadi.
 */
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReceiptPaper from '@/components/tenant/ReceiptPaper';
import { buildReceiptView, receiptTemplate, type ReceiptSale, type ReceiptView } from '@/lib/receipt/view';
import { getDictionary } from '@/lib/i18n/dict';
import { DEFAULT_SHOP_SETTINGS } from '@/lib/shopSettings';

const d = getDictionary('uz');
const AT = new Date(2026, 11, 19, 14, 30);
const R = DEFAULT_SHOP_SETTINGS.receipt;

function sale(p: Partial<ReceiptSale> & { name?: string; qty?: number; unit?: string }): ReceiptSale {
  const { name = 'Mahsulot', qty = 1, unit, ...rest } = p;
  return {
    saleNo: 'S-0001',
    productSnapshot: { name, imei: '', purchasePrice: 0, saleQuantity: qty, ...(unit ? { unit } : {}) },
    paymentType: 'cash',
    totalAmount: 0,
    paidAmount: 0,
    remainingAmount: 0,
    soldBy: 'kassir',
    createdAt: AT,
    payments: [],
    ...rest,
  } as unknown as ReceiptSale;
}

const view = (sales: ReceiptSale[], extra: Partial<Parameters<typeof buildReceiptView>[0]> = {}) =>
  buildReceiptView({ sales, org: { name: "Do'kon", phone: '+998 90 000 00 00' }, receipt: R, d, ...extra });

const row = (v: ReceiptView, key: string) => [...v.meta, ...v.summary, ...v.payments].find((r) => r.key === key);

/** Asosiy tengliklar — har chekda */
function invariants(v: ReceiptView, sales: ReceiptSale[]) {
  const s = v.sums;
  expect(s.total).toBe(sales.reduce((a, x) => a + x.totalAmount, 0));
  expect(s.paid).toBe(sales.reduce((a, x) => a + x.paidAmount, 0));
  expect(s.remaining).toBe(sales.reduce((a, x) => a + x.remainingAmount, 0));
  expect(s.subtotal - s.discount + s.rounding - s.returned).toBe(s.total);
  // Qatorlar yig'indisi + yaxlitlash − qaytarilgan = jami
  expect(v.items.reduce((a, i) => a + i.sum, 0) + s.rounding - s.returned).toBe(s.total);
  expect(v.total.amount).toBe(s.total);
  // Summa qatorlari (to'lov usullari − mijozga qaytarilgan) = to'langan
  const pays = v.payments.filter((r) => r.key.startsWith('pay:') || r.key === 'refund').reduce((a, r) => a + (r.amount ?? 0), 0);
  if (pays !== 0) expect(pays).toBe(s.paid);
}

describe('buildReceiptView', () => {
  it('qator narxi tushirilgan (listTotal) + yaxlitlash: yaxlitlash chegirma hisoblanmaydi', () => {
    // Asl narx 2 × 30 000 = 60 000, berilgan 55 000; chek jami pastga 500 yaxlitlangan → 54 500
    const sales = [
      sale({ name: 'Choy', qty: 2, totalAmount: 54_500, listTotal: 60_000, roundingAdjustment: -500, paidAmount: 54_500, payments: [{ amount: 54_500, method: 'cash' }] as never }),
      // Faqat yaxlitlash (+300) — asl narx yozilmagan, chegirma 0
      sale({ saleNo: 'S-0002', name: 'Non', qty: 1, totalAmount: 4_300, roundingAdjustment: 300, paidAmount: 4_300, payments: [{ amount: 4_300, method: 'cash' }] as never }),
    ];
    const v = view(sales);
    invariants(v, sales);
    expect(v.sums.discount).toBe(5_000);
    expect(v.sums.rounding).toBe(-200);
    expect(v.sums.subtotal).toBe(64_000);
    expect(v.items.map((i) => i.sum)).toEqual([55_000, 4_000]);
    expect(v.items[0].detail.replace(/\u00a0/g, ' ')).toBe('2 dona × 30 000 − 5 000 (8.3%)');
    expect(v.items[1].detail.replace(/\u00a0/g, ' ')).toBe('1 dona × 4 000');
  });

  it('chekdagi telefon: sozlamadagi — filial va do\'kon telefonidan ustun', () => {
    const sales = [sale({ totalAmount: 1000, paidAmount: 1000 })];
    const v = view(sales, { receipt: { ...R, phone: '+998 71 200 00 00' }, branch: { phone: '+998 90 111 11 11' } });
    expect(v.header.lines).toContain('Tel: +998 71 200 00 00');
  });

  it('oddiy naqd sotuv', () => {
    const sales = [sale({ name: 'Non', qty: 2, totalAmount: 8000, paidAmount: 8000, payments: [{ amount: 8000, method: 'cash' }] as never })];
    const v = view(sales);
    invariants(v, sales);
    expect(v.items[0]).toMatchObject({ name: 'Non', sum: 8000 });
    expect(v.items[0].detail.replace(/\u00a0/g, ' ')).toBe('2 dona × 4 000');
    expect(v.total.value.replace(/\u00a0/g, ' ')).toBe("8 000 so'm");
    expect(row(v, 'pay:cash')?.amount).toBe(8000);
    expect(row(v, 'subtotal')).toBeUndefined();
    expect(row(v, 'paid')).toBeUndefined();
    expect(v.sums.cash).toBe(8000);
  });

  it("chegirma va yaxlitlash (kassa: bir nechta qator)", () => {
    // 3 qator: 2×15 000 − 1 000 chegirma; 1×7 450 (yaxlitlash −450 shu qatorda); 0.5 kg × 24 000
    const sales = [
      sale({ saleNo: 'S-1', qty: 2, totalAmount: 29000, paidAmount: 29000, discount: 1000, payments: [{ amount: 29000, method: 'cash' }] as never }),
      sale({ saleNo: 'S-2', qty: 1, totalAmount: 7000, paidAmount: 7000, roundingAdjustment: -450, payments: [{ amount: 7000, method: 'cash' }] as never }),
      sale({ saleNo: 'S-3', qty: 0.5, unit: 'kg', totalAmount: 12000, paidAmount: 12000, payments: [{ amount: 12000, method: 'cash' }] as never }),
    ];
    const v = view(sales);
    invariants(v, sales);
    expect(v.sums).toMatchObject({ total: 48000, discount: 1000, rounding: -450, subtotal: 49450, returned: 0 });
    expect(v.items.map((i) => i.sum)).toEqual([29000, 7450, 12000]);
    expect(v.items[0].detail.replace(/\u00a0/g, ' ')).toBe('2 dona × 15 000 − 1 000 (3.3%)');
    expect(v.items[1].detail.replace(/\u00a0/g, ' ')).toBe('1 dona × 7 450');
    expect(v.items[2].detail.replace(/\u00a0/g, ' ')).toBe('0,5 kg × 24 000');
    expect(row(v, 'rounding')?.value.replace(/\u00a0/g, ' ')).toBe("− 450 so'm");
    expect(row(v, 'discount')?.amount).toBe(-1000);
    // Kasr birlik aralash — qatorlar soni
    expect(row(v, 'count')?.value).toBe('3 ta');
    expect(row(v, 'no')?.value).toBe('S-1 – S-3');
  });

  it("yaxlitlash yuqoriga (+) ham to'g'ri belgi bilan", () => {
    const sales = [sale({ totalAmount: 10000, paidAmount: 10000, roundingAdjustment: 300, payments: [{ amount: 10000, method: 'cash' }] as never })];
    const v = view(sales);
    invariants(v, sales);
    expect(row(v, 'rounding')?.value.startsWith('+')).toBe(true);
    expect(v.items[0].sum).toBe(9700);
  });

  it("bo'lib to'lash: naqd + karta + Click, tartib PAY_METHODS bo'yicha", () => {
    const sales = [
      sale({ saleNo: 'S-1', totalAmount: 60000, paidAmount: 60000, payments: [{ amount: 20000, method: 'uzcard' }, { amount: 40000, method: 'cash' }] as never }),
      sale({ saleNo: 'S-2', totalAmount: 40000, paidAmount: 40000, payments: [{ amount: 15000, method: 'click' }, { amount: 25000 }] as never }),
    ];
    const v = view(sales);
    invariants(v, sales);
    expect(v.payments.filter((r) => r.key.startsWith('pay:')).map((r) => [r.key, r.amount])).toEqual([
      ['pay:cash', 65000], ['pay:uzcard', 20000], ['pay:click', 15000],
    ]);
    expect(v.sums.cash).toBe(65000);
    expect(v.sums.tendered).toBe(100000);
  });

  it("qisman qaytarish: qatorlar asl xarid, qaytarish alohida, to'lov − qaytarilgan = to'langan", () => {
    // Asl: 3 × 10 000 = 30 000 naqd; 1 dona qaytdi → 20 000, mijozga 10 000 naqd qaytarildi
    const sales = [sale({
      qty: 2, totalAmount: 20000, paidAmount: 20000,
      payments: [{ amount: 30000, method: 'cash' }] as never,
      returns: [{ qty: 1, amount: 10000, debtReduced: 0, refundAmount: 10000, returnedAt: AT, by: 'k' }] as never,
    })];
    const v = view(sales);
    invariants(v, sales);
    expect(v.items[0].sum).toBe(30000);
    expect(v.items[0].detail.replace(/\u00a0/g, ' ')).toBe('3 dona × 10 000');
    expect(v.sums).toMatchObject({ subtotal: 30000, returned: 10000, total: 20000, refunded: 10000, paid: 20000 });
    expect(row(v, 'return')?.amount).toBe(-10000);
    expect(row(v, 'refund')?.amount).toBe(-10000);
    expect(row(v, 'paid')?.amount).toBe(20000);
    expect(row(v, 'count')?.value).toBe('3 dona');
  });

  it('qarzga qisman qaytarish: avval qarz kamayadi (pul qaytmaydi)', () => {
    // Asl: 2 × 50 000 = 100 000, 30 000 to'langan, 70 000 qarz; 1 dona qaytdi → qarz 20 000
    const sales = [sale({
      paymentType: 'debt', qty: 1, totalAmount: 50000, paidAmount: 30000, remainingAmount: 20000,
      payments: [{ amount: 30000, method: 'humo' }] as never,
      returns: [{ qty: 1, amount: 50000, debtReduced: 50000, refundAmount: 0, returnedAt: AT, by: 'k' }] as never,
    })];
    const v = view(sales);
    invariants(v, sales);
    expect(row(v, 'refund')).toBeUndefined();
    expect(row(v, 'remaining')).toMatchObject({ amount: 20000, label: d.sales.receipt.debtLine, tone: 'rem' });
    expect(row(v, 'type')?.value).toBe(d.sales.paymentTypesFull.debt);
    expect(v.sums.paid + v.sums.remaining).toBe(v.sums.total);
  });

  it("narx tuzatish qaytarishi (kind: 'price') miqdorni o'zgartirmaydi", () => {
    const sales = [sale({
      qty: 1, totalAmount: 90000, paidAmount: 90000,
      payments: [{ amount: 100000, method: 'cash' }] as never,
      returns: [{ kind: 'price', qty: 0, amount: 10000, debtReduced: 0, refundAmount: 10000, returnedAt: AT, by: 'k' }] as never,
    })];
    const v = view(sales);
    invariants(v, sales);
    expect(v.items[0].detail.replace(/\u00a0/g, ' ')).toBe('1 dona × 100 000');
  });

  it("nasiya: oylik va keyingi to'lov", () => {
    const sales = [sale({
      paymentType: 'installment', totalAmount: 1200000, paidAmount: 200000, remainingAmount: 1000000,
      installmentMonths: 5, downPayment: 200000,
      payments: [{ amount: 200000, method: 'cash', note: "Boshlang'ich to'lov" }] as never,
    } as never)];
    const v = view(sales);
    invariants(v, sales);
    expect(row(v, 'nasiya')?.value.replace(/\u00a0/g, ' ')).toBe('5 oy × 200 000');
    expect(row(v, 'nextDue')).toBeDefined();
    expect(row(v, 'paid')?.amount).toBe(200000);
    expect(row(v, 'remaining')?.amount).toBe(1000000);
  });

  it("shablon: sotuvchi/mijoz/telefon/manzil o'chirilishi, ochiq havolada mijoz telefoni yo'q", () => {
    const sales = [sale({ totalAmount: 1000, paidAmount: 1000, customerSnapshot: { fullName: 'Aziz', phone: '+998901112233' } as never, payments: [{ amount: 1000 }] as never })];
    const on = view(sales, { branch: { address: 'Chilonzor 9', phone: '+998 71 200 00 00' } });
    expect(on.header.lines).toEqual(['Chilonzor 9', 'Tel: +998 71 200 00 00']);
    expect(row(on, 'customer')?.value).toBe('Aziz');
    expect(row(on, 'phone')?.value).toBe('+998901112233');
    const pub = view(sales, { publicView: true });
    expect(row(pub, 'phone')).toBeUndefined();
    const off = view(sales, {
      branch: { address: 'Chilonzor 9' },
      receipt: { ...R, showSeller: false, showCustomer: false, showAddress: false, showPhone: false, codeType: 'qr', showLogo: true },
      logoUrl: '/api/uploads/x/logo.png',
    });
    expect(off.header.lines).toEqual([]);
    expect(row(off, 'seller')).toBeUndefined();
    expect(row(off, 'customer')).toBeUndefined();
    expect(off.footer.codeType).toBe('qr');
    expect(off.header.logoUrl).toBe('/api/uploads/x/logo.png');
    // Logo yoqilmagan — URL berilsa ham chiqmaydi
    expect(view(sales, { logoUrl: '/api/uploads/x/logo.png' }).header.logoUrl).toBeNull();
  });

  it("receiptTemplate: eski hujjat — sukut, noto'g'ri qiymat — sukut", () => {
    expect(receiptTemplate({ paperWidth: 80, showSeller: true, showCustomer: true })).toEqual({
      showLogo: false, showAddress: true, showPhone: true, showSeller: true, showCustomer: true, codeType: 'none', fontSize: 'normal',
    });
    expect(receiptTemplate({ codeType: 'xyz' as never, fontSize: 'huge' as never }).codeType).toBe('none');
  });
});

describe('ReceiptPaper = view', () => {
  it("HTML chekdagi har qator ko'rinish-modelidan", () => {
    const sales = [
      sale({ saleNo: 'S-1', name: "Oʻzbekiston paxta yogʻi", qty: 2, totalAmount: 59000, paidAmount: 59000, discount: 1000, payments: [{ amount: 50000, method: 'cash' }, { amount: 9000, method: 'payme' }] as never }),
    ];
    const v = view(sales);
    const html = renderToStaticMarkup(createElement(ReceiptPaper, { view: v })).replace(/&#x27;/g, "'");
    for (const r of [...v.meta, ...v.summary, ...v.payments]) {
      expect(html).toContain(r.label);
      expect(html).toContain(r.value);
    }
    expect(html).toContain(v.total.value);
    expect(html).toContain(v.items[0].detail);
    // Eski API (sotuvlardan) — aynan shu natija
    const legacy = renderToStaticMarkup(createElement(ReceiptPaper, { sales, org: { name: "Do'kon", phone: '+998 90 000 00 00' }, receipt: R, d })).replace(/&#x27;/g, "'");
    expect(legacy).toBe(html);
  });

  it('QR va shtrix-kod SVG', () => {
    const sales = [sale({ totalAmount: 1000, paidAmount: 1000, payments: [{ amount: 1000 }] as never })];
    const qr = renderToStaticMarkup(createElement(ReceiptPaper, { view: view(sales, { receipt: { ...R, codeType: 'qr' } }) }));
    expect(qr).toContain('class="sl-rc-qr"');
    const bc = renderToStaticMarkup(createElement(ReceiptPaper, { view: view(sales, { receipt: { ...R, codeType: 'barcode' } }) }));
    expect(bc).toContain('class="sl-rc-bars"');
  });
});
