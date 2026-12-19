import { NextResponse } from 'next/server';
import { getApiTenantContext } from '@/lib/auth';
import { getTenantModels } from '@/lib/tenantDb';
import { isFeatureEnabled, isImeiEnabled } from '@/lib/features';
import { loadUserPermissions } from '@/lib/permissionGuard';
import { branchFilter } from '@/lib/branchScope';
import { csvCell } from '@/lib/security';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import { allBarcodesOf } from '@/lib/productBarcodes';

const MAX_ROWS = 20000;

export async function GET() {
  // To'liq tekshiruv: sessiya + tokenVersion/faol user + do'kon holati (sessiya do'koni)
  const ctx = await getApiTenantContext();
  const dict = await getDict();
  const x = dict.stock.export;
  if (!ctx) return NextResponse.json({ error: x.authRequired }, { status: 401 });
  const { user, org } = ctx;
  if (!isFeatureEnabled(org, 'export')) {
    return NextResponse.json({ error: x.moduleOff }, { status: 403 });
  }
  const perms = await loadUserPermissions(user);
  if (!perms.has('export.data')) return NextResponse.json({ error: x.noPermission }, { status: 403 });
  // Ombor ro'yxati — «Omborni ko'rish» ham kerak (o'chiq «Ombor» modulida bu huquq yo'q)
  if (!perms.has('products.view')) {
    return NextResponse.json({ error: tr(dict.catalog.permissionDeniedNamed, { label: dict.catalog.permissions['products.view'].label }) }, { status: 403 });
  }

  const { Product } = await getTenantModels(user.dbName!);
  // Filial login faqat o'z filiali mahsulotlarini yuklab oladi
  const cursor = Product.find(branchFilter(user)).sort({ createdAt: -1 }).limit(MAX_ROWS).lean().cursor();

  // Ustun sarlavhalari — tilga qarab (d.stock.export.productsHeader)
  // Kod ustuni: telefon do'konda «IMEI», boshqa yo'nalishlarda «Kod»
  const header = x.productsHeader.map((h, i) => (i === 0 && !isImeiEnabled(org) ? dict.stock.detail.code : h)).join(',');
  const canViewCost = perms.has('product.viewCost');
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode('﻿' + header));
      try {
        for await (const p of cursor) {
          // Oxirgi ustun — barcha shtrix-kodlar (asosiysi birinchi, «;» bilan)
          // MXIK va markirovka belgisi (1). Excel MXIK'ni songa aylantirib boshidagi nollarni tashlasa ham,
          // importda 17 xonaga qayta to'ldiriladi (lib/productImport.ts)
          const row = [p.imei, p.name, p.color ?? '', p.status, canViewCost ? p.purchasePrice : '', p.salePrice, p.notes ?? '', p.ikpu ?? '', p.marked ? '1' : '', allBarcodesOf(p).join(';')]
            .map(csvCell).join(',');
          controller.enqueue(encoder.encode('\n' + row));
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel() {
      await cursor.close();
    },
  });

  return new NextResponse(stream, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="ombor.csv"',
      'Cache-Control': 'no-store',
    },
  });
}
