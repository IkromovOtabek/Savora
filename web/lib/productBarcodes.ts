/**
 * Mahsulotning qo'shimcha shtrix-kodlari (`barcodes`) — asosiy `barcode` dan tashqari (bir tovar turli
 * zavod/qadoq kodlari bilan keladi). Sof funksiyalar (client formasi, import, server) + noyoblik tekshiruvi.
 *
 * Noyoblik (do'kon bo'yicha): kod BOSHQA tovarga tegishli bo'lmasin. Bir tovarning filiallardagi nusxalari
 * (alohida hujjatlar) kodni baham ko'radi — «bir xil tovar» qoidasi lib/production/stock.ts bilan bir xil:
 *   - o'sha hujjat; yoki
 *   - ikkalasida ham `itemCode` bor va teng (filialdan mustaqil barqaror kod); yoki
 *   - boshqa filialdagi hujjat va nomi bir xil (kirim/ko'chirish nusxasi — nomi shablondan).
 * Eski ma'lumotdagi takrorlar tahrirni to'smasin: tahrirda faqat YANGI qo'shilgan kodlar tekshiriladi.
 */
import type { Model, Types } from 'mongoose';
import type { IProduct } from './models/tenant/Product';

export const BARCODES_MAX = 20;
export const BARCODE_MAX_LEN = 64;

export type BarcodeListError = 'tooLong' | 'tooMany';

/** Bitta kod: bo'shliqlar olib tashlanadi (skaner ba'zan qo'shadi) */
export function normalizeBarcode(raw: unknown): string {
  return String(raw ?? '').replace(/\s/g, '');
}

/**
 * Ro'yxat: matn (qator / vergul / nuqta-vergul bilan) yoki massiv. Takrorlar va asosiy kod tashlanadi.
 * Bo'sh — []. Uzun kod yoki 20 tadan ko'p — xato.
 */
export function parseBarcodeList(
  raw: unknown,
  primary?: string | null,
): { ok: true; codes: string[] } | { ok: false; error: BarcodeListError } {
  const parts = Array.isArray(raw)
    ? raw.flatMap((x) => String(x ?? '').split(/[\n\r,;]+/))
    : raw == null ? [] : String(raw).split(/[\n\r,;]+/);
  const main = normalizeBarcode(primary);
  const out: string[] = [];
  for (const p of parts) {
    const c = normalizeBarcode(p);
    if (!c || c === main || out.includes(c)) continue;
    if (c.length > BARCODE_MAX_LEN) return { ok: false, error: 'tooLong' };
    out.push(c);
  }
  if (out.length > BARCODES_MAX) return { ok: false, error: 'tooMany' };
  return { ok: true, codes: out };
}

/** Mahsulotning barcha shtrix-kodlari (asosiysi birinchi) */
export function allBarcodesOf(p: { barcode?: string | null; barcodes?: readonly string[] | null }): string[] {
  const out: string[] = [];
  for (const c of [p.barcode, ...(p.barcodes ?? [])]) if (c && !out.includes(c)) out.push(c);
  return out;
}

/** Ikki ro'yxatni birlashtirish (import «to'ldirish»da faqat qo'shiladi, o'chirilmaydi) */
export function mergeBarcodes(existing: readonly string[] | null | undefined, add: readonly string[], primary?: string | null): string[] {
  const out = [...(existing ?? [])];
  for (const c of add) if (c && c !== primary && !out.includes(c)) out.push(c);
  return out.slice(0, BARCODES_MAX);
}

export interface BarcodeOwner {
  _id?: Types.ObjectId | string | null;
  name: string;
  itemCode?: string | null;
  branchId?: Types.ObjectId | string | null;
}

const nameKey = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** `other` — `self` bilan bir xil tovar (o'zi yoki filialdagi nusxasi) */
export function isSameItem(self: BarcodeOwner, other: BarcodeOwner): boolean {
  if (self._id && other._id && String(self._id) === String(other._id)) return true;
  if (self.itemCode && other.itemCode && self.itemCode === other.itemCode) return true;
  const otherBranch = self.branchId && other.branchId && String(self.branchId) !== String(other.branchId);
  return !!otherBranch && nameKey(self.name) === nameKey(other.name);
}

export interface BarcodeConflict { code: string; name: string; id: string }

/**
 * Kodlardan birortasi boshqa tovarda (asosiy yoki qo'shimcha kod sifatida) bormi. Topilsa — birinchisi.
 * O'chirilganlar (soft-delete) hisobga olinmaydi.
 */
export async function findBarcodeConflict(
  Product: Model<IProduct>,
  codes: readonly string[],
  self: BarcodeOwner,
): Promise<BarcodeConflict | null> {
  const list = [...new Set(codes.filter(Boolean))];
  if (!list.length) return null;
  const rows = await Product.find(
    { ...(self._id ? { _id: { $ne: self._id } } : {}), $or: [{ barcode: { $in: list } }, { barcodes: { $in: list } }] },
    { name: 1, itemCode: 1, branchId: 1, barcode: 1, barcodes: 1 },
  ).limit(50).lean();
  for (const r of rows) {
    if (isSameItem(self, r)) continue;
    const code = list.find((c) => r.barcode === c || (r.barcodes ?? []).includes(c));
    if (code) return { code, name: r.name, id: String(r._id) };
  }
  return null;
}

/** Tahrirda tekshiriladigan kodlar: avval mahsulotda bo'lmagan yangilari */
export function addedBarcodes(before: { barcode?: string | null; barcodes?: readonly string[] | null }, after: readonly string[]): string[] {
  const prev = new Set(allBarcodesOf(before));
  return after.filter((c) => !prev.has(c));
}
