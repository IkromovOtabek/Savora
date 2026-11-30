import type { Model } from 'mongoose';
import type { IBranch } from '@/lib/models/tenant/Branch';

/**
 * Biznes egasi (admin) ombori — `isMain: true` filial.
 * Admin qo'shgan mahsulotlar shu yerda turadi (filial tanlash shart emas),
 * keyin "Filialga berish" orqali filiallarga o'tkaziladi.
 * Yo'q bo'lsa avtomatik yaratadi (eski do'konlar uchun ham ishlaydi).
 */
export async function ensureMainBranchId(Branch: Model<IBranch>, name = 'Asosiy ombor'): Promise<string> {
  const existing = await Branch.findOne({ isMain: true }).lean();
  if (existing) return String(existing._id);

  // Asosiy ombor doimo ALOHIDA yaratiladi — mavjud filiallar (login bilan) o'zgarmaydi
  const created = await Branch.create({ name, active: true, isMain: true });
  return String(created._id);
}

/**
 * «Filialga berish» tanlovi — barcha faol filiallar, asosiy ombor (admin) BIRINCHI.
 * Filialdan admin omboriga qaytarish ham shu orqali. `mainLabel` — «{name} (asosiy)» shabloni;
 * nomida «asosiy» allaqachon bo'lsa takrorlanmaydi.
 */
export function transferTargets(
  branches: { _id: unknown; name: string; isMain?: boolean }[],
  mainLabel: (name: string) => string
): { id: string; name: string }[] {
  const mainWord = mainLabel('').replace(/[()\s]/g, '').toLowerCase();
  return [...branches]
    .sort((a, b) => Number(!!b.isMain) - Number(!!a.isMain))
    .map((b) => ({
      id: String(b._id),
      name: b.isMain && !b.name.toLowerCase().includes(mainWord) ? mainLabel(b.name) : b.name,
    }));
}
