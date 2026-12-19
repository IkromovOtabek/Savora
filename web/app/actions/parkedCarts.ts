'use server';

import { Types } from 'mongoose';
import { z } from 'zod';
import { getTenantSession } from '@/lib/tenantSession';
import { checkPermission } from '@/lib/permissionGuard';
import { getI18n } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import { parseInput, zId, zMoney, zOneOf, zQty, zText } from '@/lib/validation';
import { PARKED_CART_MAX, PARKED_CART_MAX_LINES, type IParkedCart } from '@/lib/models/tenant/ParkedCart';
import type { SessionUser } from '@/lib/session';

/**
 * Kassa: «Kechiktirish» — savatcha serverda saqlanadi (kassir + filial bo'yicha), keyin tiklanadi.
 * Ombor band qilinmaydi va ayirilmaydi; tiklangandan keyin sotuv odatdagidek (yadroda) tekshiriladi.
 * Tiklash — atomik `findOneAndDelete`: ikki oynada bir vaqtda ochilsa, faqat bittasiga tushadi.
 */
export interface ParkedCartView {
  id: string;
  at: string;
  lines: { productId: string; qty: number; price?: number }[];
  wholesale: boolean;
  discountKind: 'percent' | 'amount';
  discountValue: number;
  customerName?: string;
  customerPhone?: string;
  note?: string;
  seller?: string;
  total: number;
}

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

/** Kassirning o'z kechiktirilganlari: login + filial (egasi — filialsiz) */
function ownerScope(user: Pick<SessionUser, 'username' | 'branchId'>) {
  return { owner: user.username, branchId: user.branchId && Types.ObjectId.isValid(user.branchId) ? new Types.ObjectId(user.branchId) : null };
}

type ParkedDoc = IParkedCart & { _id: Types.ObjectId };

function toView(c: ParkedDoc): ParkedCartView {
  return {
    id: String(c._id),
    at: (c.createdAt ?? new Date()).toISOString(),
    lines: c.lines.map((l) => ({ productId: String(l.productId), qty: l.qty, ...(l.price ? { price: l.price } : {}) })),
    wholesale: !!c.wholesale,
    discountKind: c.discountKind === 'amount' ? 'amount' : 'percent',
    discountValue: c.discountValue ?? 0,
    customerName: c.customerName || undefined,
    customerPhone: c.customerPhone || undefined,
    note: c.note || undefined,
    seller: c.seller || undefined,
    total: c.total ?? 0,
  };
}

async function session() {
  const s = await getTenantSession();
  const denied = await checkPermission(s.user, 'sale.create');
  return { ...s, denied };
}

/** Ro'yxat (yangisi birinchi) */
export async function listParkedCartsAction(): Promise<Result<ParkedCartView[]>> {
  const { user, ParkedCart, denied } = await session();
  if (denied) return { ok: false, error: denied.error ?? '' };
  const rows = await ParkedCart.find(ownerScope(user)).sort({ createdAt: -1 }).limit(PARKED_CART_MAX).lean<ParkedDoc[]>();
  return { ok: true, data: rows.map(toView) };
}

export interface ParkCartInput {
  lines: { productId: string; qty: number; price?: number }[];
  wholesale: boolean;
  discountKind: 'percent' | 'amount';
  discountValue: number;
  customerName?: string;
  customerPhone?: string;
  note?: string;
  seller?: string;
  total: number;
}

/** Joriy savatchani kechiktirish */
export async function parkCartAction(input: ParkCartInput): Promise<Result<ParkedCartView>> {
  const { user, ParkedCart, denied } = await session();
  if (denied) return { ok: false, error: denied.error ?? '' };
  const t = (await getI18n()).d.sales.rules;
  const parsed = parseInput(z.object({
    lines: z.array(z.object({
      productId: zId(t.parkFailed),
      qty: zQty(t.parkFailed),
      price: zMoney(t.parkFailed, { optional: true }),
    })).min(1, t.parkFailed).max(PARKED_CART_MAX_LINES, t.parkFailed),
    wholesale: z.boolean(),
    discountKind: zOneOf(['percent', 'amount'] as const, t.parkFailed),
    discountValue: zMoney(t.parkFailed, { optional: true }),
    customerName: zText(100),
    customerPhone: zText(30),
    note: zText(300),
    seller: zText(60),
    total: zMoney(t.parkFailed, { optional: true }),
  }), input, t.parkFailed);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const v = parsed.data;

  const scope = ownerScope(user);
  if ((await ParkedCart.countDocuments(scope)) >= PARKED_CART_MAX) return { ok: false, error: tr(t.parkLimit, { n: PARKED_CART_MAX }) };
  try {
    const doc = await ParkedCart.create({
      ...scope,
      lines: v.lines.map((l) => ({ productId: new Types.ObjectId(l.productId), qty: l.qty, ...(l.price > 0 ? { price: l.price } : {}) })),
      wholesale: v.wholesale,
      discountKind: v.discountKind,
      discountValue: v.discountValue || 0,
      customerName: v.customerName || undefined,
      customerPhone: v.customerPhone || undefined,
      note: v.note || undefined,
      seller: v.seller || undefined,
      total: v.total || 0,
    });
    return { ok: true, data: toView(doc.toObject() as ParkedDoc) };
  } catch {
    return { ok: false, error: t.parkFailed };
  }
}

/** Tiklash: savatcha qaytariladi va ro'yxatdan o'chadi (atomik — ikki marta ochilmaydi) */
export async function restoreParkedCartAction(id: string): Promise<Result<ParkedCartView>> {
  const { user, ParkedCart, denied } = await session();
  if (denied) return { ok: false, error: denied.error ?? '' };
  const t = (await getI18n()).d.sales.rules;
  if (!Types.ObjectId.isValid(id)) return { ok: false, error: t.parkedGone };
  const doc = await ParkedCart.findOneAndDelete({ _id: id, ...ownerScope(user) }).lean<ParkedDoc>();
  if (!doc) return { ok: false, error: t.parkedGone };
  return { ok: true, data: toView(doc) };
}

/** O'chirish (tiklamasdan) */
export async function deleteParkedCartAction(id: string): Promise<Result<null>> {
  const { user, ParkedCart, denied } = await session();
  if (denied) return { ok: false, error: denied.error ?? '' };
  if (!Types.ObjectId.isValid(id)) return { ok: true, data: null };
  await ParkedCart.deleteOne({ _id: id, ...ownerScope(user) });
  return { ok: true, data: null };
}
