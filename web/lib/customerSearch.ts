import type { getTenantModels } from './tenantDb';
import { isPhoneQuery, nameWords, wordPattern } from './saleCustomer';
import { saleSearchFilter } from './saleSearch';

/**
 * Mijozlar ro'yxati qidiruvi: mijozga tegishli har qanday ma'lumot bo'yicha —
 * ism, telefon (istalgan qismi, formatsiz), manzil, izoh, hamda uning xaridlari
 * (mahsulot nomi, IMEI, sotuv raqami). Bo'sh satr — null.
 */

type Models = Pick<Awaited<ReturnType<typeof getTenantModels>>, 'Customer' | 'Sale'>;

const QUERY_MAX = 60;
/** Xaridlari bo'yicha topilgan mijozlar chegarasi (so'rov og'irlashmasin) */
const SALE_HITS_MAX = 500;

const CUSTOMER_TEXT_FIELDS = ['fullName', 'address', 'notes', 'phone'] as const;

export async function customerSearchFilter(m: Models, raw: unknown): Promise<Record<string, unknown> | null> {
  const q = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ').slice(0, QUERY_MAX) : '';
  if (!q) return null;

  const own: Record<string, unknown> = isPhoneQuery(q)
    ? { phone: { $regex: q.replace(/\D/g, '').slice(-9).split('').join('\\D*') } }
    : {
        $and: nameWords(q).map((w) => {
          const re = { $regex: wordPattern(w), $options: 'i' };
          return { $or: CUSTOMER_TEXT_FIELDS.map((f) => ({ [f]: re })) };
        }),
      };

  // Xaridlari orqali: «iphone 15», IMEI yoki sotuv raqami yozilsa — o'sha mahsulotni olgan mijozlar
  const saleFilter = saleSearchFilter(q);
  const ids = saleFilter
    ? (await m.Sale.find({ ...saleFilter, customerId: { $exists: true, $ne: null } }, { customerId: 1 })
        .sort({ createdAt: -1 })
        .limit(SALE_HITS_MAX)
        .lean()).map((s) => s.customerId)
    : [];

  return ids.length ? { $or: [own, { _id: { $in: ids } }] } : own;
}
