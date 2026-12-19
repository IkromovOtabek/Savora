'use server';

import { revalidatePath } from 'next/cache';
import { inventoryCtxFromSession } from '@/lib/inventoryCount/session';
import {
  applyCount, cancelCount, countLine, createCount, getCount, searchCountProducts, startCount,
  type CountLineInput, type CountLineView, type CountSummary, type CountView, type CreateCountInput, type ProductPick,
} from '@/lib/inventoryCount/ops';
import type { InvResult } from '@/lib/inventoryCount/context';
import { tr } from '@/lib/i18n/fmt';

/** Server action natijasi (client komponentlar uchun) */
export type InvAction<T> =
  | { ok: true; data: T; success?: string }
  | { ok: false; error: string; code: string; details?: Record<string, unknown> };

function out<T>(r: InvResult<T>, success?: string): InvAction<T> {
  if (r.ok) return { ok: true, data: r.data, ...(success ? { success } : {}) };
  return { ok: false, error: r.error, code: r.code, ...(r.details ? { details: r.details } : {}) };
}

/** Yaratish va darhol boshlash (qoldiq «surati» olinadi) */
export async function createInventoryCountAction(input: CreateCountInput): Promise<InvAction<{ id: string }>> {
  const ctx = await inventoryCtxFromSession();
  const c = await createCount(ctx, input);
  if (!c.ok) return out(c);
  const s = await startCount(ctx, c.data.count.id);
  revalidatePath('/app/inventory');
  // Boshlab bo'lmadi — qoralama qoladi, sahifasida qayta «Boshlash» mumkin
  if (!s.ok) return { ok: false, error: s.error, code: s.code, details: { id: c.data.count.id } };
  return { ok: true, data: { id: c.data.count.id }, success: tr(ctx.d.inventoryCount.new.started, { no: c.data.count.docNo, n: s.data.lines }) };
}

export async function startInventoryCountAction(id: string): Promise<InvAction<{ count: CountSummary; lines: number }>> {
  const ctx = await inventoryCtxFromSession();
  const r = await startCount(ctx, id);
  revalidatePath(`/app/inventory/counts/${id}`);
  return out(r);
}

export async function countInventoryLineAction(input: CountLineInput): Promise<InvAction<{ line: CountLineView; already: boolean }>> {
  const ctx = await inventoryCtxFromSession();
  return out(await countLine(ctx, input));
}

export async function refreshInventoryCountAction(id: string): Promise<InvAction<CountView>> {
  const ctx = await inventoryCtxFromSession();
  return out(await getCount(ctx, id));
}

export async function applyInventoryCountAction(id: string): Promise<InvAction<{ count: CountSummary; alreadyApplied: boolean }>> {
  const ctx = await inventoryCtxFromSession();
  const r = await applyCount(ctx, id);
  if (r.ok) {
    revalidatePath('/app/inventory');
    revalidatePath(`/app/inventory/counts/${id}`);
    revalidatePath('/app/products');
    revalidatePath('/app/write-off');
    revalidatePath('/app/pos');
    const k = ctx.d.inventoryCount.akt;
    return out(r, tr(r.data.alreadyApplied ? k.alreadyApplied : k.applied, { no: r.data.count.docNo }));
  }
  return out(r);
}

export async function cancelInventoryCountAction(id: string): Promise<InvAction<{ count: CountSummary }>> {
  const ctx = await inventoryCtxFromSession();
  const r = await cancelCount(ctx, id);
  if (r.ok) {
    revalidatePath('/app/inventory');
    revalidatePath(`/app/inventory/counts/${id}`);
    return out(r, tr(ctx.d.inventoryCount.count.cancelledMsg, { no: r.data.count.docNo }));
  }
  return out(r);
}

export async function searchInventoryProductsAction(countId: string, q: string): Promise<InvAction<{ items: ProductPick[] }>> {
  const ctx = await inventoryCtxFromSession();
  return out(await searchCountProducts(ctx, countId, q));
}
