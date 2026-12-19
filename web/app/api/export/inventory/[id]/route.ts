import { NextResponse } from 'next/server';
import { inventoryCtxFromApi, errorResponse } from '@/lib/inventoryCount/session';
import { getCount } from '@/lib/inventoryCount/ops';
import { netTotals } from '@/lib/inventoryCount/calc';
import { buildXlsx, type XCell } from '@/lib/xlsxWrite';
import { fmtDateTime } from '@/lib/format';

/**
 * Inventarizatsiya farq akti — Excel (.xlsx). Sahifa bilan bir xil kirish: «Inventarni ko'rish» + filial doirasi;
 * kelish narxi ustunlari — faqat «Kelish narxini ko'rish» huquqi bilan.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await inventoryCtxFromApi();
  if (ctx instanceof NextResponse) return ctx;
  const { id } = await params;
  const r = await getCount(ctx, id);
  if (!r.ok) return errorResponse(r);
  const v = r.data;
  const k = ctx.d.inventoryCount;
  const units = ctx.d.stock.fields.units;
  const show = v.canViewCost;
  const full = v.type === 'full';

  const header = k.export.header.filter((_, i) => show || (i !== 7 && i !== 8));
  const rows: XCell[][] = [
    [`${k.akt.title} ${v.docNo}`],
    [`${v.branchName} · ${k.types[v.type]} · ${k.status[v.status]}`],
    [`${v.startedAt ? fmtDateTime(v.startedAt) : ''}${v.completedAt ? ` — ${fmtDateTime(v.completedAt)}` : ''}`],
    [],
    header,
    ...v.lines.map((l) => {
      const book = l.countedQty !== null ? (l.bookQty ?? 0) : l.liveQty;
      const counted = l.countedQty ?? (full && v.status !== 'cancelled' ? 0 : null);
      const cells: XCell[] = [
        l.name, l.variantName ?? '', l.code ?? '', (l.unit && units[l.unit as keyof typeof units]) || units.dona,
        book, counted, l.diff,
        ...(show ? [l.costPrice, l.diffCost] : []),
        l.salePrice, l.diffSale,
      ];
      return cells;
    }),
    [],
  ];
  const t = v.akt;
  const net = netTotals(t);
  const pad = (n: number) => Array.from({ length: n }, () => null as XCell);
  const totalRow = (label: string, qty: number, cost: number, sale: number): XCell[] =>
    [label, ...pad(5), qty, ...(show ? [null, cost] : []), null, sale];
  rows.push(totalRow(k.export.totalShortage, -t.shortageQty, -t.shortageCost, -t.shortageSale));
  rows.push(totalRow(k.export.totalSurplus, t.surplusQty, t.surplusCost, t.surplusSale));
  rows.push(totalRow(k.export.net, t.surplusQty - t.shortageQty, net.cost, net.sale));

  const bytes = buildXlsx([{
    name: k.export.sheet.slice(0, 31),
    rows,
    widths: [34, 18, 18, 8, 11, 11, 11, ...(show ? [14, 16] : []), 14, 16],
    boldRows: [0, 4, rows.length - 3, rows.length - 2, rows.length - 1],
  }]);
  return new NextResponse(bytes as unknown as BodyInit, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="inventarizatsiya_${v.docNo}.xlsx"`,
      'Cache-Control': 'no-store',
    },
  });
}
