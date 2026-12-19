// BILLZ'dan ko'chish UI: render smoke — mahsulot va mijoz import ustalari (fayl bosqichi) xatosiz chiziladi.
import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh() {}, push() {} }),
  usePathname: () => '/app/products/import',
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/app/actions/productImport', () => ({ importProductsBatchAction: async () => ({ ok: true, results: [] }) }));
vi.mock('@/app/actions/customerImport', () => ({ importCustomersBatchAction: async () => ({ ok: true, results: [] }) }));
vi.mock('@/components/tenant/labels/LabelPrint', () => ({ default: () => null }));

import ProductImportWizard from '@/components/tenant/ProductImportWizard';
import CustomerImportWizard from '@/components/tenant/CustomerImportWizard';

describe('ko\'chish ustalari', () => {
  it('mahsulot importi: ko\'chish yo\'riqnomasi havolasi bor', () => {
    const html = renderToStaticMarkup(createElement(ProductImportWizard, {
      ctx: { phoneShop: false, businessType: 'clothing' }, isAdmin: true, extraNames: [], branches: ['Asosiy ombor', 'Chilonzor'],
    }));
    expect(html).toContain('href="/app/migrate"');
    expect(html).toContain('type="file"');
  });

  it('mijozlar importi: fayl bosqichi', () => {
    const html = renderToStaticMarkup(createElement(CustomerImportWizard, { debtsAllowed: true }));
    expect(html).toContain('href="/app/customers"');
    expect(html).toContain('type="file"');
  });
});
