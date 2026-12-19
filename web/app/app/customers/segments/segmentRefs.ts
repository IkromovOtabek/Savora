/**
 * Mijozga biriktiriladigan guruh/teg id'larini tekshirish (server). Faqat bazada bor va turi to'g'ri
 * (guruh — kind 'group', teg — kind 'tag') segmentlar qabul qilinadi; bittasi topilmasa — null.
 * app/actions/customers.ts (yangi mijoz) va app/actions/customerSegments.ts (biriktirish) ishlatadi.
 */
import { Types, type Model } from 'mongoose';
import type { ICustomerSegment } from '@/lib/models/tenant/CustomerSegment';

const isId = (v: string) => /^[a-f0-9]{24}$/i.test(v) && Types.ObjectId.isValid(v);

export const MAX_TAGS_PER_CUSTOMER = 30;

/** FormData: `groupId` (bo'sh — guruhsiz), `tagIds` (bir nechta) */
export function readSegmentForm(fd: FormData): { groupId: string; tagIds: string[] } | null {
  const groupId = String(fd.get('groupId') ?? '').trim();
  const tagIds = [...new Set(fd.getAll('tagIds').map((v) => String(v).trim()).filter(Boolean))];
  if (groupId && !isId(groupId)) return null;
  if (tagIds.some((t) => !isId(t)) || tagIds.length > MAX_TAGS_PER_CUSTOMER) return null;
  return { groupId, tagIds };
}

/** Bazada tekshiradi → Mongo yangilash ($set/$unset) yoki null (noto'g'ri segment) */
export async function segmentUpdate(
  CustomerSegment: Model<ICustomerSegment>,
  input: { groupId: string; tagIds: string[] },
): Promise<{ $set?: Record<string, unknown>; $unset?: Record<string, 1> } | null> {
  const $set: Record<string, unknown> = {};
  const $unset: Record<string, 1> = {};
  if (input.groupId) {
    if (!(await CustomerSegment.exists({ _id: input.groupId, kind: 'group' }))) return null;
    $set.groupId = new Types.ObjectId(input.groupId);
  } else {
    $unset.groupId = 1;
  }
  if (input.tagIds.length) {
    const found = await CustomerSegment.countDocuments({ _id: { $in: input.tagIds }, kind: 'tag' });
    if (found !== input.tagIds.length) return null;
    $set.tagIds = input.tagIds.map((t) => new Types.ObjectId(t));
  } else {
    $unset.tagIds = 1;
  }
  // Bo'sh operator yuborilmaydi (eski MongoDB «'$set' is empty» xatosi)
  return { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) };
}

/**
 * Nom solishtirish/tartiblash: katta-kichik harf farqsiz. MongoDB 'uz' lokalini qo'llamaydi
 * («Field 'locale' is invalid») — 'en' (ICU root qoidalari lotin va kirillda ham ishlaydi).
 */
export const SEGMENT_COLLATION = { locale: 'en', strength: 2 } as const;
