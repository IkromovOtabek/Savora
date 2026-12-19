/** Mijoz rasmlari — klient va server uchun (DB importi yo'q) */

/** Mijozga eng ko'p rasm */
export const CUSTOMER_PHOTOS_MAX = 5;

/** Mijoz rasmlari: yangi ro'yxat yoki (eski yozuv) bitta rasm */
export function customerPhotos(c: { photoUrl?: string | null; photoUrls?: string[] | null }): string[] {
  return c.photoUrls?.length ? c.photoUrls : c.photoUrl ? [c.photoUrl] : [];
}

/** Formadan kelgan rasmlar: bo'sh va takroriylari olib tashlanadi, `max` tagacha; yaroqsiz bo'lsa null */
export function cleanCustomerPhotos(raw: unknown[], isOwn: (u: string) => boolean): string[] | null {
  const list = [...new Set(raw.map((v) => String(v ?? '').trim()).filter(Boolean))];
  if (list.length > CUSTOMER_PHOTOS_MAX) return null;
  if (list.some((u) => u.length > 500 || !isOwn(u))) return null;
  return list;
}
