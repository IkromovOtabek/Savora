'use server';

/**
 * Mijoz guruhlari/teglari (CRUD, biriktirish, ommaviy biriktirish) va mijoz kartochkasidagi bonus amallari
 * (karta raqami, qo'lda tuzatish). Huquqlar: `loyalty.manage` — guruh/teg; `loyalty.adjust` — bonus tuzatish
 * (sabab majburiy, auditga yoziladi). Bonus hisobi qoidalari — lib/loyalty/ops.ts.
 */
import { revalidatePath } from 'next/cache';
import { Types } from 'mongoose';
import { getTenantSession } from '@/lib/tenantSession';
import { recordAudit } from '@/lib/audit';
import { checkPermission, userCan } from '@/lib/permissionGuard';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import { isDupKey } from '@/lib/dbError';
import { fmtMoney } from '@/lib/format';
import { adjustBonus, ensureCardNo } from '@/lib/loyalty/ops';
import { round1 } from '@/lib/loyalty/calc';
import { SEGMENT_KINDS, type SegmentKind } from '@/lib/models/tenant/CustomerSegment';
import { readSegmentForm, SEGMENT_COLLATION, segmentUpdate } from '@/app/app/customers/segments/segmentRefs';

type State = { error?: string; success?: string; at?: number } | null;

const COLOR_RE = /^#[0-9a-f]{6}$/i;
const isId = (v: string) => /^[a-f0-9]{24}$/i.test(v) && Types.ObjectId.isValid(v);
const str = (v: FormDataEntryValue | null) => (typeof v === 'string' ? v.trim() : '');

/** Bir martada ommaviy biriktirish chegarasi */
const BULK_MAX = 200;

function revalidateCustomers(customerId?: string) {
  revalidatePath('/app/customers');
  revalidatePath('/app/customers/segments');
  if (customerId) revalidatePath(`/app/customers/${customerId}`);
}

/** Guruh yoki teg yaratish / tahrirlash (`id` bo'lsa — tahrir) */
export async function saveSegmentAction(_prev: State, formData: FormData): Promise<State> {
  const { user, CustomerSegment } = await getTenantSession();
  const d = await getDict();
  const t = d.customerCrm.segments;
  const denied = await checkPermission(user, 'loyalty.manage');
  if (denied) return denied;

  const id = str(formData.get('id'));
  const kind = str(formData.get('kind')) as SegmentKind;
  const name = str(formData.get('name')).replace(/\s+/g, ' ');
  const color = str(formData.get('color'));
  const cashbackRaw = str(formData.get('cashbackPercent')).replace(',', '.');
  const noTierDiscount = formData.get('noTierDiscount') === 'on';

  if (!SEGMENT_KINDS.includes(kind)) return { error: d.common.invalidInput };
  if (id && !isId(id)) return { error: t.errNotFound };
  if (!name || name.length > 60) return { error: t.errName };
  if (color && !COLOR_RE.test(color)) return { error: t.errColor };
  let cashback: number | undefined;
  if (kind === 'group' && cashbackRaw !== '') {
    const n = Number(cashbackRaw);
    if (!Number.isFinite(n) || n < 0 || n > 50) return { error: t.errCashback };
    cashback = round1(n);
  }

  const taken = await CustomerSegment.findOne({ kind, name, ...(id ? { _id: { $ne: id } } : {}) }).collation(SEGMENT_COLLATION).lean();
  const takenErr = { error: tr(t.errNameTaken, { kind: kind === 'group' ? t.kindGroup : t.kindTag }) };
  if (taken) return takenErr;

  const $set: Record<string, unknown> = { name, ...(color ? { color: color.toLowerCase() } : {}) };
  const $unset: Record<string, 1> = color ? {} : { color: 1 };
  if (kind === 'group') {
    if (cashback !== undefined) $set.cashbackPercent = cashback;
    else $unset.cashbackPercent = 1;
    if (noTierDiscount) $set.noTierDiscount = true;
    else $unset.noTierDiscount = 1;
  }

  try {
    if (id) {
      const before = await CustomerSegment.findOne({ _id: id, kind }).lean();
      if (!before) return { error: t.errNotFound };
      await CustomerSegment.updateOne({ _id: id, kind }, { $set, ...(Object.keys($unset).length ? { $unset } : {}) });
      await recordAudit(user, {
        action: 'customer.segment.update',
        entity: 'customer',
        entityId: id,
        summary: `${kind === 'group' ? 'Guruh' : 'Teg'} tahrirlandi: ${before.name}${before.name !== name ? ` → ${name}` : ''}`,
        meta: {
          kind,
          before: { name: before.name, color: before.color, cashbackPercent: before.cashbackPercent, noTierDiscount: before.noTierDiscount },
          after: { name, color: color || undefined, cashbackPercent: cashback, noTierDiscount: kind === 'group' ? noTierDiscount : undefined },
        },
      });
      revalidateCustomers();
      return { success: t.saved, at: Date.now() };
    }
    const doc = await CustomerSegment.create({ kind, createdBy: user.username, ...$set });
    await recordAudit(user, {
      action: 'customer.segment.create',
      entity: 'customer',
      entityId: String(doc._id),
      summary: `${kind === 'group' ? 'Guruh' : 'Teg'} qo'shildi: ${name}`,
      meta: { kind, cashbackPercent: cashback, noTierDiscount: kind === 'group' ? noTierDiscount : undefined },
    });
    revalidateCustomers();
    return { success: t.created, at: Date.now() };
  } catch (err) {
    if (isDupKey(err)) return takenErr;
    throw err;
  }
}

/** Guruh/tegni o'chirish — mijozlardan ham olib tashlanadi */
export async function deleteSegmentAction(_prev: State, formData: FormData): Promise<State> {
  const { user, CustomerSegment, Customer } = await getTenantSession();
  const d = await getDict();
  const t = d.customerCrm.segments;
  const denied = await checkPermission(user, 'loyalty.manage');
  if (denied) return denied;
  const id = str(formData.get('id'));
  if (!isId(id)) return { error: t.errNotFound };

  const seg = await CustomerSegment.findOneAndDelete({ _id: id }).lean();
  if (!seg) return { error: t.errNotFound };
  const oid = new Types.ObjectId(id);
  const r = seg.kind === 'group'
    ? await Customer.updateMany({ groupId: oid }, { $unset: { groupId: 1 } })
    : await Customer.updateMany({ tagIds: oid }, { $pull: { tagIds: oid } });
  await recordAudit(user, {
    action: 'customer.segment.delete',
    entity: 'customer',
    entityId: id,
    summary: `${seg.kind === 'group' ? 'Guruh' : 'Teg'} o'chirildi: ${seg.name} (${r.modifiedCount} mijozdan olib tashlandi)`,
    meta: { kind: seg.kind, name: seg.name, customers: r.modifiedCount },
  });
  revalidateCustomers();
  return { success: t.deleted, at: Date.now() };
}

/** Bitta mijozga guruh (bitta) va teglar (bir nechta) — to'liq almashtiriladi */
export async function assignSegmentsAction(_prev: State, formData: FormData): Promise<State> {
  const { user, CustomerSegment, Customer } = await getTenantSession();
  const d = await getDict();
  const t = d.customerCrm.assign;
  const denied = await checkPermission(user, 'loyalty.manage');
  if (denied) return denied;
  const customerId = str(formData.get('customerId'));
  if (!isId(customerId)) return { error: t.errNotFound };
  const input = readSegmentForm(formData);
  if (!input) return { error: t.errBadSegment };

  const before = await Customer.findById(customerId, { fullName: 1, groupId: 1, tagIds: 1 }).lean();
  if (!before) return { error: t.errNotFound };
  const update = await segmentUpdate(CustomerSegment, input);
  if (!update) return { error: t.errBadSegment };
  await Customer.updateOne({ _id: customerId }, update);
  await recordAudit(user, {
    action: 'customer.segments',
    entity: 'customer',
    entityId: customerId,
    summary: `Mijoz guruh/teglari o'zgardi: ${before.fullName}`,
    meta: {
      before: { groupId: before.groupId ? String(before.groupId) : undefined, tagIds: (before.tagIds ?? []).map(String) },
      after: { groupId: input.groupId || undefined, tagIds: input.tagIds },
    },
  });
  revalidateCustomers(customerId);
  return { success: t.saved, at: Date.now() };
}

const BULK_OPS = ['setGroup', 'clearGroup', 'addTag', 'removeTag'] as const;
type BulkOp = (typeof BULK_OPS)[number];

/** Ro'yxatdan tanlangan mijozlarga ommaviy: guruhga qo'shish/chiqarish, teg qo'shish/olib tashlash */
export async function bulkSegmentAction(_prev: State, formData: FormData): Promise<State> {
  const { user, CustomerSegment, Customer } = await getTenantSession();
  const d = await getDict();
  const t = d.customerCrm.list;
  const denied = await checkPermission(user, 'loyalty.manage');
  if (denied) return denied;

  const ids = [...new Set(formData.getAll('customerIds').map((v) => String(v).trim()))];
  if (ids.length === 0) return { error: t.errNoneSelected };
  if (ids.length > BULK_MAX) return { error: tr(t.errTooMany, { n: BULK_MAX }) };
  if (ids.some((x) => !isId(x))) return { error: d.common.invalidInput };
  const op = str(formData.get('op')) as BulkOp;
  if (!BULK_OPS.includes(op)) return { error: d.common.invalidInput };
  const segmentId = str(formData.get('segmentId'));

  let update: Record<string, unknown>;
  let segName = '';
  if (op === 'clearGroup') {
    update = { $unset: { groupId: 1 } };
  } else {
    if (!isId(segmentId)) return { error: t.errPick };
    const kind = op === 'setGroup' ? 'group' : 'tag';
    const seg = await CustomerSegment.findOne({ _id: segmentId, kind }, { name: 1 }).lean();
    if (!seg) return { error: d.customerCrm.assign.errBadSegment };
    segName = seg.name;
    const oid = seg._id;
    update = op === 'setGroup' ? { $set: { groupId: oid } } : op === 'addTag' ? { $addToSet: { tagIds: oid } } : { $pull: { tagIds: oid } };
  }
  const r = await Customer.updateMany({ _id: { $in: ids.map((x) => new Types.ObjectId(x)) } }, update);
  await recordAudit(user, {
    action: 'customer.segments.bulk',
    entity: 'customer',
    summary: `Ommaviy: ${op}${segName ? ` «${segName}»` : ''} — ${r.modifiedCount} mijoz`,
    meta: { op, segmentId: segmentId || undefined, customerIds: ids, modified: r.modifiedCount },
  });
  revalidateCustomers();
  return { success: tr(t.bulkDone, { n: r.modifiedCount }), at: Date.now() };
}

/** Sodiqlik kartasi raqami (bo'lmasa yaratiladi) */
export async function ensureCardNoAction(_prev: State, formData: FormData): Promise<State> {
  const { user, Customer } = await getTenantSession();
  const d = await getDict();
  const t = d.customerCrm.loyalty;
  if (!(await userCan(user, 'customers.manage')) && !(await userCan(user, 'loyalty.manage'))) {
    const denied = await checkPermission(user, 'loyalty.manage');
    if (denied) return denied;
  }
  const customerId = str(formData.get('customerId'));
  if (!isId(customerId)) return { error: t.errNotFound };
  const had = await Customer.findById(customerId, { cardNo: 1, fullName: 1 }).lean();
  if (!had) return { error: t.errNotFound };
  const no = await ensureCardNo({ Customer }, customerId);
  if (!no) return { error: t.errCard };
  if (!had.cardNo) {
    await recordAudit(user, { action: 'customer.card', entity: 'customer', entityId: customerId, summary: `Sodiqlik kartasi: ${had.fullName} — ${no}` });
  }
  revalidateCustomers(customerId);
  return { success: tr(t.cardCreated, { no }), at: Date.now() };
}

/** "−5 000", "+5000", "5000" → butun son; noto'g'ri — null */
function parseSignedAmount(raw: string): number | null {
  const s = raw.replace(/[\s\u00a0]/g, '').replace(/[\u2212\u2013]/g, '-');
  if (!/^[+-]?\d{1,13}$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

/** Bonusni qo'lda tuzatish (`loyalty.adjust`) — sabab majburiy, auditga */
export async function adjustBonusAction(_prev: State, formData: FormData): Promise<State> {
  const { user, Customer, LoyaltyEntry, ShopSettings } = await getTenantSession();
  const d = await getDict();
  const t = d.customerCrm.loyalty;
  const denied = await checkPermission(user, 'loyalty.adjust');
  if (denied) return denied;

  const customerId = str(formData.get('customerId'));
  if (!isId(customerId)) return { error: t.errNotFound };
  const amount = parseSignedAmount(str(formData.get('amount')));
  if (amount === null) return { error: t.errAmount };
  if (amount === 0) return { error: t.errZero };
  const note = str(formData.get('note')).replace(/\s+/g, ' ');
  if (note.length < 3 || note.length > 300) return { error: t.errReason };

  const c = await Customer.findById(customerId, { fullName: 1, bonusBalance: 1 }).lean();
  if (!c) return { error: t.errNotFound };
  const r = await adjustBonus({ Customer, LoyaltyEntry, ShopSettings }, { customerId, amount, note, by: user.username });
  if (!r.ok) return { error: r.error === 'tooMuch' ? t.errTooMuch : r.error === 'zero' ? t.errZero : t.errNotFound };

  await recordAudit(user, {
    action: 'loyalty.adjust',
    entity: 'customer',
    entityId: customerId,
    summary: `Bonus qo'lda tuzatildi: ${c.fullName} ${amount > 0 ? '+' : '−'}${fmtMoney(Math.abs(amount))} (sabab: ${note})`,
    meta: { amount, note, before: Math.round(c.bonusBalance ?? 0), after: r.balance },
  });
  revalidateCustomers(customerId);
  return { success: tr(t.adjustDone, { sum: fmtMoney(r.balance) }), at: Date.now() };
}
