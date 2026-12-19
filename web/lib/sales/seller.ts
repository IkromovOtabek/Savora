/**
 * Sotuvchini tanlash (kassa): pulni kassir oladi (`Sale.soldBy`), sotuvni boshqa xodim qilgan bo'lsa — `Sale.seller`.
 * Sotuvchilar hisoboti `seller ?? soldBy` bo'yicha guruhlaydi (lib/sales/seller → SELLER_EXPR).
 *
 * Kim tanlanadi: do'konning faol loginlari; filial xodimi (kassir) — faqat o'z filiali xodimlari va do'kon egasi(lar)i.
 */
import type { Model } from 'mongoose';
import type { IUser } from '../models/tenant/User';
import type { SessionUser } from '../session';
import { isBranchScoped } from '../branchScope';
import { displayNameOf } from '../staffNames';

export interface SellerOption { login: string; name: string }

const MAX_SELLERS = 500;

function sellerFilter(user: Pick<SessionUser, 'role' | 'branchId'>): Record<string, unknown> {
  return isBranchScoped(user)
    ? { active: true, $or: [{ branchId: user.branchId }, { role: 'admin' }] }
    : { active: true };
}

/** Kassada tanlanadigan sotuvchilar (ism bo'yicha) */
export async function listSellers(User: Model<IUser>, user: Pick<SessionUser, 'role' | 'branchId'>): Promise<SellerOption[]> {
  const rows = await User.find(sellerFilter(user)).select('username fullName').limit(MAX_SELLERS).lean();
  return rows
    .map((u) => ({ login: u.username, name: displayNameOf(u) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Kiritilgan sotuvchi logini: bo'sh yoki kassirning o'zi — undefined (sotuv kassirniki);
 * ruxsat etilgan faol xodim — login; aks holda null (xato).
 */
export async function resolveSeller(
  User: Model<IUser>,
  user: Pick<SessionUser, 'role' | 'branchId' | 'username'>,
  login: string | null | undefined,
): Promise<string | undefined | null> {
  const l = (login ?? '').trim().toLowerCase();
  if (!l || l === user.username) return undefined;
  const ok = await User.exists({ username: l, ...sellerFilter(user) });
  return ok ? l : null;
}

/** Hisobotlarda sotuvchi: tanlangan sotuvchi, bo'lmasa kassir (Mongo aggregate ifodasi) */
export const SELLER_EXPR = { $ifNull: ['$seller', { $ifNull: ['$soldBy', '—'] }] };
