import { NextResponse } from 'next/server';
import { z } from 'zod';
import { readJsonInput } from '@/lib/validation';
import { inventoryCtxFromMobile, toResponse } from '@/lib/inventoryCount/session';
import { countLine, OP_ID_RE } from '@/lib/inventoryCount/ops';
import { QTY_MAX } from '@/lib/qty';

const bodySchema = z.object({
  productId: z.string().regex(/^[a-f0-9]{24}$/i).optional(),
  code: z.string().trim().min(1).max(200).optional(),
  mode: z.enum(['add', 'set']),
  qty: z.number().finite().min(0).max(QTY_MAX).nullable().optional(),
  /** «add» takrorlanishidan himoya: mijoz UUID'si, qayta yuborishda o'sha qiymat */
  opId: z.string().regex(OP_ID_RE).optional(),
}).refine((b) => !!b.productId !== !!b.code, { message: 'productId yoki code' });

/**
 * Sanash (mobil): POST { code | productId, mode: 'add' | 'set', qty? }.
 *   add — skaner: +1 (yoki +qty); IMEI tovar — 1 (qayta skanerlash idempotent, `already: true`);
 *         `opId` (UUID) bilan — javob kelmay qayta yuborilsa ikki marta qo'shilmaydi (`already: true`);
 *   set — aniq miqdor, `qty: null` — «sanalmagan» holatiga qaytarish.
 * Xato `ambiguous` (409) — `details.candidates[]` dan tanlab, `productId` bilan qayta yuboring.
 * Javob: { line, already }.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await inventoryCtxFromMobile(req);
  if (ctx instanceof NextResponse) return ctx;
  const { id } = await params;
  const bad = ctx.d.inventoryCount.errors.badInput;
  const b = await readJsonInput(req, bodySchema, { badJson: bad, fallback: bad });
  if (!b.ok) return NextResponse.json({ error: b.error, code: 'badInput' }, { status: 400 });
  return toResponse(await countLine(ctx, { countId: id, ...b.data }));
}
