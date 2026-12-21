/**
 * Chek sahifalari uchun server qismi: sotuv filiali (manzil, telefon, printer sukuti) va chek logosi.
 * Logo: chek uchun alohida rasm → do'kon logosi (Sozlamalar → Profil) → restoran brendi logosi.
 * Chekda chiqishi-chiqmasligi — receipt.showLogo (lib/receipt/view → receiptTemplate).
 */
import type { Model, Types } from 'mongoose';
import type { IBranch } from '@/lib/models/tenant/Branch';
import type { ShopSettings } from '@/lib/shopSettings';
import { resolvePublicFileUrl } from '@/lib/fileUrl';
import { cleanBranchDefaults, type BranchPrinterDefaults } from '@/lib/escpos/config';

export interface ReceiptPageContext {
  branch: { address?: string; phone?: string } | null;
  branchPrinter: BranchPrinterDefaults;
  logoUrl: string | null;
}

export function receiptLogoUrl(settings: ShopSettings): string | null {
  const raw = settings.receipt.logoUrl || settings.profile?.logoUrl || settings.restaurant?.brand?.logoUrl;
  return raw ? resolvePublicFileUrl(raw) : null;
}

export async function receiptPageContext(Branch: Model<IBranch>, settings: ShopSettings, branchId?: Types.ObjectId | string | null): Promise<ReceiptPageContext> {
  const b = branchId ? await Branch.findById(branchId).select('address phone printer').lean() : null;
  return {
    branch: b ? { address: b.address || undefined, phone: b.phone || undefined } : null,
    branchPrinter: cleanBranchDefaults(b?.printer),
    logoUrl: receiptLogoUrl(settings),
  };
}
