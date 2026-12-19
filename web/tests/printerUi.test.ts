// Chek shabloni va printer sozlamasi — render smoke (SSR): forma maydonlari, jonli ko'rinish, printer tugmalari.
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@/app/actions/shopSettings', () => {
  const f = async () => null;
  return {
    saveReceiptSettingsAction: f, saveCurrencySettingsAction: f, refreshCbuRateAction: f, saveNotifySettingsAction: f,
    saveMarkingSettingsAction: f, saveSaleRulesAction: f, saveBranchPrinterAction: f,
  };
});

import { ReceiptSettingsForm } from '@/components/tenant/ShopSettingsForms';
import PrinterSetup from '@/components/tenant/printer/PrinterSetup';
import BranchPrinterForm from '@/components/tenant/printer/BranchPrinterForm';
import PrintReceiptButton from '@/components/tenant/PrintReceiptButton';
import { DEFAULT_SHOP_SETTINGS } from '@/lib/shopSettings';
import { buildReceiptView, type ReceiptSale } from '@/lib/receipt/view';
import { getDictionary } from '@/lib/i18n/dict';

const d = getDictionary('uz');
const esc = (v: string) => v.replace(/'/g, '&#x27;');

describe('ReceiptSettingsForm', () => {
  it("shablon maydonlari va jonli chek (ko'rinish-modelidan)", () => {
    const html = renderToStaticMarkup(createElement(ReceiptSettingsForm, {
      initial: { ...DEFAULT_SHOP_SETTINGS.receipt, codeType: 'qr' },
      shop: { name: "Test do'kon", phone: '+998 90 000 00 00' },
      branch: { address: 'Chilonzor 9' },
    }));
    for (const name of ['showLogo', 'showAddress', 'showPhone', 'showSeller', 'showCustomer', 'codeType', 'fontSize', 'logoUrl', 'paperWidth']) {
      expect(html).toContain(`name="${name}"`);
    }
    expect(html).toContain('sl-receipt-paper');
    expect(html).toContain('Chilonzor 9');
    expect(html).toContain('sl-rc-qr');
    // Namuna: 140 000 + 25 000 = 165 000
    expect(html.replace(/\u00a0/g, ' ')).toContain(esc("165 000 so'm"));
  });
});

describe('PrinterSetup / BranchPrinterForm', () => {
  it("ulanish turlari va filial sukuti", () => {
    const html = renderToStaticMarkup(createElement(PrinterSetup, { branch: { host: '192.168.1.50' }, shopWidth: 80 }));
    for (const tp of Object.values(d.sales.printer.transports)) expect(html).toContain(esc(tp));
    expect(html).toContain('192.168.1.50');
    const label = renderToStaticMarkup(createElement(PrinterSetup, { branch: {}, shopWidth: 80, profile: 'label' }));
    expect(label).toContain(esc(d.sales.printer.labelTitle));
    expect(label).not.toContain(esc(d.sales.printer.autoPrint));
  });
  it('filiallar formasi', () => {
    const html = renderToStaticMarkup(createElement(BranchPrinterForm, { branches: [{ id: 'a'.repeat(24), name: 'Markaziy', printer: { transport: 'network', host: '10.0.0.7', copies: 2 } }] }));
    expect(html).toContain('Markaziy');
    expect(html).toContain('10.0.0.7');
    expect(html).toContain('value="network" selected=""');
  });
});

describe('PrintReceiptButton', () => {
  it("ko'rinish-modeli bilan — printer sozlamasi tugmasi; SSR da brauzer rejimi", () => {
    const view = buildReceiptView({
      sales: [{ saleNo: 'S-1', productSnapshot: { name: 'Non', imei: '', purchasePrice: 0, saleQuantity: 1 }, paymentType: 'cash', totalAmount: 4000, paidAmount: 4000, remainingAmount: 0, soldBy: 'k', createdAt: new Date(2026, 11, 1), payments: [{ amount: 4000 }] } as unknown as ReceiptSale],
      org: { name: 'S' }, receipt: DEFAULT_SHOP_SETTINGS.receipt, d,
    });
    const html = renderToStaticMarkup(createElement(PrintReceiptButton, { defaultWidth: 58, view, branchPrinter: {} }));
    expect(html).toContain(`aria-label="${d.sales.printer.setup}"`);
    expect(html).toContain(d.common.print);
    const plain = renderToStaticMarkup(createElement(PrintReceiptButton, { defaultWidth: 80 }));
    expect(plain).not.toContain(d.sales.printer.setup);
  });
});
