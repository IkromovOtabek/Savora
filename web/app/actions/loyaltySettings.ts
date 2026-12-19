'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getTenantSession } from '@/lib/tenantSession';
import { getLoyaltySettings, saveShopSettingsPart } from '@/lib/shopSettings';
import { checkPermission } from '@/lib/permissionGuard';
import { recordAudit } from '@/lib/audit';
import { parseInput, zField } from '@/lib/validation';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import { LOYALTY_LIMITS, round1, type LoyaltySettings, type LoyaltyTier } from '@/lib/loyalty/calc';

type State = { error?: string; success?: string } | null;

/** Formadagi son: bo'sh joy va vergul (1 000,5) qabul qilinadi; bo'sh/yo'q — undefined */
const numOf = (v: unknown): number | undefined => {
  if (v === undefined || v === null) return undefined;
  const s = String(v).replace(/\s/g, '').replace(',', '.');
  if (!s) return undefined;
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
};
const isInt = (n: number) => Number.isInteger(n);
/** 0.1 aniqlik (float xatosiz) */
const isTenth = (n: number) => Math.abs(Math.round(n * 10) - n * 10) < 1e-6;

/** Ixtiyoriy son maydoni: yo'q — undefined (o'chiq dasturda joriy qiymat qoladi), noto'g'ri — xato */
const zOptNum = (message: string, ok: (n: number) => boolean) =>
  zField((v, ctx) => {
    const n = numOf(v);
    if (n === undefined) return undefined;
    if (!Number.isFinite(n) || !ok(n)) {
      ctx.addIssue({ code: 'custom', message });
      return z.NEVER;
    }
    return n;
  });

/** Formadagi belgi: '1' | 'on' | 'true' — ha; yo'q — undefined */
const zOptFlag = () => zField((v) => (v === undefined || v === null ? undefined : v === '1' || v === 'on' || v === 'true'));

/**
 * Sodiqlik sozlamalari (Sozlamalar → «Sodiqlik»). Huquq: loyalty.manage.
 * Dastur o'chirilsa qolgan qiymatlar saqlanib qoladi: o'chiq holatda formada yo'q maydon — joriy qiymat.
 * Yoqiq holatda hamma maydon talab qilinadi.
 */
export async function saveLoyaltySettingsAction(_prev: State, formData: FormData): Promise<State> {
  const { user, ShopSettings } = await getTenantSession();
  const denied = await checkPermission(user, 'loyalty.manage');
  if (denied) return denied;
  const k = (await getDict()).loyalty.settings;
  const L = LOYALTY_LIMITS;

  const tierSchema = z.object({
    minSpend: zOptNum(k.tierMinBad, (n) => isInt(n) && n >= 0 && n <= 1e12),
    percent: zOptNum(tr(k.tierPctRange, { max: L.maxTierPercent }), (n) => n >= 0.1 && n <= L.maxTierPercent && isTenth(n)),
  });
  const schema = z.object({
    enabled: zOptFlag(),
    redeemEnabled: zOptFlag(),
    tierStacksWithPromo: zOptFlag(),
    cashbackPercent: zOptNum(tr(k.cashbackRange, { max: L.maxCashback }), (n) => n >= 0 && n <= L.maxCashback && isTenth(n)),
    minPurchase: zOptNum(k.minPurchaseBad, (n) => isInt(n) && n >= 0 && n <= 1e12),
    expiryDays: zOptNum(tr(k.expiryRange, { max: L.maxExpiryDays }), (n) => isInt(n) && n >= 0 && n <= L.maxExpiryDays),
    maxRedeemPercent: zOptNum(tr(k.redeemRange, { max: L.maxRedeem }), (n) => isInt(n) && n >= 1 && n <= L.maxRedeem),
    tiers: z.array(tierSchema).max(L.maxTiers, tr(k.tiersMax, { n: L.maxTiers })).optional(),
  });

  // Darajalar formada JSON (`tiers`) bo'lib keladi
  const raw: Record<string, unknown> = {};
  for (const key of ['enabled', 'redeemEnabled', 'tierStacksWithPromo', 'cashbackPercent', 'minPurchase', 'expiryDays', 'maxRedeemPercent'] as const) {
    const v = formData.get(key);
    if (v !== null) raw[key] = String(v);
  }
  // Belgilash katakchasi o'chiq bo'lsa brauzer uni yubormaydi — forma `_flags=1` bilan «belgilar yuborildi» deydi.
  // O'chiq dasturda forma maydonlari yuborilmaydi (disabled) — u holda qolgan belgilar joriy qiymatda qoladi.
  if (formData.get('_flags') === '1') {
    if (raw.enabled === undefined) raw.enabled = '0';
    if (raw.enabled !== '0') for (const key of ['redeemEnabled', 'tierStacksWithPromo'] as const) if (raw[key] === undefined) raw[key] = '0';
  }
  const tiersRaw = formData.get('tiers');
  if (tiersRaw !== null) {
    try {
      const arr = JSON.parse(String(tiersRaw));
      if (!Array.isArray(arr)) return { error: k.badValue };
      raw.tiers = arr.map((t) => ({ minSpend: t?.minSpend ?? '', percent: t?.percent ?? '' }));
    } catch {
      return { error: k.badValue };
    }
  }

  const parsed = parseInput(schema, raw, k.badValue);
  if (!parsed.ok) return { error: parsed.error };
  const p = parsed.data;

  let tiers: LoyaltyTier[] | undefined;
  if (p.tiers) {
    if (p.tiers.some((t) => t.minSpend === undefined || t.percent === undefined)) return { error: k.badValue };
    tiers = p.tiers.map((t) => ({ minSpend: t.minSpend!, percent: round1(t.percent!) })).sort((a, b) => a.minSpend - b.minSpend);
    if (new Set(tiers.map((t) => t.minSpend)).size !== tiers.length) return { error: k.tierDup };
  }

  const before = await getLoyaltySettings(ShopSettings);
  const enabled = p.enabled === true;
  // Yoqiq dastur — hamma son maydoni majburiy (o'chiqda yo'q maydon joriy qiymatda qoladi)
  // (bonus to'lov o'chiq bo'lsa uning foizi ixtiyoriy)
  const required = [p.cashbackPercent, p.minPurchase, p.expiryDays, ...(p.redeemEnabled === false ? [] : [p.maxRedeemPercent])];
  if (enabled && required.some((v) => v === undefined)) return { error: k.badValue };

  const after: LoyaltySettings = {
    enabled,
    cashbackPercent: p.cashbackPercent !== undefined ? round1(p.cashbackPercent) : before.cashbackPercent,
    minPurchase: p.minPurchase ?? before.minPurchase,
    expiryDays: p.expiryDays ?? before.expiryDays,
    maxRedeemPercent: p.maxRedeemPercent ?? before.maxRedeemPercent,
    redeemEnabled: p.redeemEnabled ?? before.redeemEnabled,
    tiers: tiers ?? before.tiers,
    tierStacksWithPromo: p.tierStacksWithPromo ?? before.tierStacksWithPromo,
  };

  try {
    await saveShopSettingsPart(ShopSettings, 'loyalty', after, user.username);
  } catch {
    return { error: (await getDict()).shell.shopSettings.failed };
  }
  await recordAudit(user, {
    action: 'settings.loyalty', entity: 'branch',
    summary: `Sodiqlik: ${loyaltySummary(before)} → ${loyaltySummary(after)}`,
    meta: { before, after },
  });
  revalidatePath('/app/settings');
  revalidatePath('/app/pos');
  return { success: k.saved };
}

/** Amallar tarixi uchun qisqa ko'rinish */
function loyaltySummary(s: LoyaltySettings): string {
  if (!s.enabled) return "o'chiq";
  const parts = [`keshbek ${s.cashbackPercent}%`];
  if (s.minPurchase) parts.push(`chek ≥ ${s.minPurchase}`);
  parts.push(s.expiryDays ? `muddat ${s.expiryDays} kun` : 'muddatsiz');
  parts.push(s.redeemEnabled ? `bonus to'lov ≤ ${s.maxRedeemPercent}%` : "bonus to'lov o'chiq");
  if (s.tiers.length) parts.push(`darajalar: ${s.tiers.map((t) => `${t.minSpend}→${t.percent}%`).join(', ')}`);
  if (s.tierStacksWithPromo) parts.push('aksiyaga qo\'shiladi');
  return parts.join(', ');
}
