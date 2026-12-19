'use server';

import { revalidatePath } from 'next/cache';
import { Types } from 'mongoose';
import { getTenantSession } from '@/lib/tenantSession';
import { checkPermission } from '@/lib/permissionGuard';
import { isBranchScoped } from '@/lib/branchScope';
import { recordAudit } from '@/lib/audit';
import { logError } from '@/lib/logger';
import { fmtMoney } from '@/lib/format';
import { getDict } from '@/lib/i18n/server';
import { isMonthKey } from '@/lib/reports/targets';

type State = { error?: string; success?: string } | null;

const MAX_AMOUNT = 1e14;

/** Formadagi summa: bo'sh joylarsiz musbat butun son */
function parseAmount(v: FormDataEntryValue | null): number | null {
  const s = String(v ?? '').replace(/[\s\u00a0]/g, '');
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 && n <= MAX_AMOUNT ? n : null;
}

/**
 * Oylik sotuv targetini saqlash (bir oy + doira uchun bitta — bo'lsa summasi yangilanadi).
 * Huquq: «Sotuv targetlari» (targets.manage). Filial login — faqat o'z filiali va o'z filiali sotuvchilari.
 */
export async function saveSalesTargetAction(_prev: State, formData: FormData): Promise<State> {
  const { user, Branch, User, SalesTarget } = await getTenantSession();
  { const denied = await checkPermission(user, 'targets.manage'); if (denied) return denied; }
  const t = (await getDict()).analytics.targets;

  const month = String(formData.get('month') ?? '');
  if (!isMonthKey(month)) return { error: t.badMonth };
  const amount = parseAmount(formData.get('amount'));
  if (amount == null) return { error: t.badAmount };

  const scoped = isBranchScoped(user) || user.role !== 'admin';
  let branchRaw = String(formData.get('branchId') ?? '');
  if (scoped) {
    if (!user.branchId) return { error: t.ownBranchOnly };
    if (branchRaw && branchRaw !== user.branchId) return { error: t.ownBranchOnly };
    branchRaw = user.branchId;
  }
  let branchId: Types.ObjectId | null = null;
  if (branchRaw) {
    if (!Types.ObjectId.isValid(branchRaw)) return { error: t.badBranch };
    const b = await Branch.findOne({ _id: branchRaw, active: true }).select('_id').lean();
    if (!b) return { error: t.badBranch };
    branchId = new Types.ObjectId(branchRaw);
  }

  const sellerRaw = String(formData.get('seller') ?? '').trim().toLowerCase();
  let seller: string | null = null;
  if (sellerRaw) {
    const u = await User.findOne({ username: sellerRaw }).select('username branchId').lean();
    if (!u) return { error: t.badSeller };
    if (scoped && String(u.branchId ?? '') !== user.branchId) return { error: t.ownBranchOnly };
    seller = u.username;
  }

  try {
    await SalesTarget.findOneAndUpdate(
      { month, branchId, seller },
      { $set: { amount, updatedBy: user.username }, $setOnInsert: { createdBy: user.username } },
      { upsert: true, runValidators: true },
    );
    await recordAudit(user, {
      action: 'salesTarget.set', entity: 'branch', entityId: branchId ? String(branchId) : undefined,
      summary: `Sotuv targeti ${month}${seller ? ` (${seller})` : ''}: ${fmtMoney(amount)} so'm`,
    });
  } catch (err) {
    logError('saveSalesTargetAction failed', err, { user: user.username, dbName: user.dbName });
    return { error: t.failed };
  }
  revalidatePath('/app/reports/targets');
  revalidatePath('/app');
  return { success: t.saved };
}

export async function deleteSalesTargetAction(_prev: State, formData: FormData): Promise<State> {
  const { user, SalesTarget } = await getTenantSession();
  { const denied = await checkPermission(user, 'targets.manage'); if (denied) return denied; }
  const t = (await getDict()).analytics.targets;
  const id = String(formData.get('id') ?? '');
  if (!Types.ObjectId.isValid(id)) return { error: t.notFound };
  const doc = await SalesTarget.findById(id).lean();
  if (!doc) return { error: t.notFound };
  if (user.role !== 'admin' && String(doc.branchId ?? '') !== (user.branchId ?? '-')) return { error: t.ownBranchOnly };
  try {
    await SalesTarget.deleteOne({ _id: doc._id });
    await recordAudit(user, {
      action: 'salesTarget.delete', entity: 'branch', entityId: doc.branchId ? String(doc.branchId) : undefined,
      summary: `Sotuv targeti o'chirildi: ${doc.month}${doc.seller ? ` (${doc.seller})` : ''}, ${fmtMoney(doc.amount)} so'm`,
    });
  } catch (err) {
    logError('deleteSalesTargetAction failed', err, { user: user.username, dbName: user.dbName });
    return { error: t.failed };
  }
  revalidatePath('/app/reports/targets');
  revalidatePath('/app');
  return { success: t.removed };
}
