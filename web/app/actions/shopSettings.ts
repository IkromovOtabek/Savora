'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getTenantAdminSession } from '@/lib/tenantSession';
import { getShopSettings, saveShopSettingsPart } from '@/lib/shopSettings';
import { getUsdRate } from '@/lib/currency';
import { recordAudit } from '@/lib/audit';
import { formToObject, parseInput, zText } from '@/lib/validation';
import { getDict } from '@/lib/i18n/server';
import { markingModeOf } from '@/lib/marking';
import { isRoundingStep } from '@/lib/sales/saleRules';

type State = { error?: string; success?: string } | null;

/** Chek sozlamalari — faqat do'kon egasi */
export async function saveReceiptSettingsAction(_prev: State, formData: FormData): Promise<State> {
  const { user, ShopSettings } = await getTenantAdminSession();
  const k = (await getDict()).shell.shopSettings;

  const parsed = parseInput(z.object({
    headerNote: zText(120),
    footer: zText(160),
    workHours: zText(40),
    receiptPhone: zText(60),
    paperWidth: z.enum(['58', '80']),
  }), formToObject(formData), k.failed);
  if (!parsed.ok) return { error: parsed.error };
  const { headerNote, footer, workHours, receiptPhone, paperWidth } = parsed.data;

  try {
    await saveShopSettingsPart(ShopSettings, 'receipt', {
      headerNote: headerNote || undefined,
      footer: footer || undefined,
      workHours: workHours || undefined,
      phone: receiptPhone.trim() || undefined,
      paperWidth: paperWidth === '58' ? 58 : 80,
      showSeller: formData.get('showSeller') === '1',
      showCustomer: formData.get('showCustomer') === '1',
    }, user.username);
  } catch {
    return { error: k.failed };
  }
  await recordAudit(user, { action: 'settings.receipt', entity: 'branch', summary: `Chek sozlamalari o'zgartirildi (${paperWidth} mm)` });
  revalidatePath('/app/settings');
  return { success: k.saved };
}

/** Valyuta: kurs manbai (CBU / qo'lda) va qo'lda kiritilgan kurs */
export async function saveCurrencySettingsAction(_prev: State, formData: FormData): Promise<State> {
  const { user, ShopSettings } = await getTenantAdminSession();
  const k = (await getDict()).shell.shopSettings;
  const mode = formData.get('rateMode') === 'manual' ? 'manual' : 'cbu';
  const rawRate = String(formData.get('manualRate') ?? '').replace(/\s/g, '').replace(',', '.');
  const manualRate = rawRate ? Number(rawRate) : undefined;
  if (manualRate !== undefined && (!Number.isFinite(manualRate) || manualRate < 1000 || manualRate > 100000)) return { error: k.badRate };
  if (mode === 'manual' && !manualRate) return { error: k.badRate };

  try {
    await saveShopSettingsPart(ShopSettings, 'currency', { rateMode: mode, manualRate }, user.username);
  } catch {
    return { error: k.failed };
  }
  await recordAudit(user, {
    action: 'settings.currency', entity: 'branch',
    summary: mode === 'manual' ? `Dollar kursi qo'lda: ${manualRate} so'm` : 'Dollar kursi: Markaziy bank',
  });
  revalidatePath('/app/settings');
  return { success: k.saved };
}

/** CBU kursini hozir qayta so'rash */
export async function refreshCbuRateAction(): Promise<State> {
  const { ShopSettings } = await getTenantAdminSession();
  const k = (await getDict()).shell.shopSettings;
  const info = await getUsdRate(ShopSettings, { force: true });
  revalidatePath('/app/settings');
  return info.cbuRate ? { success: k.refreshed } : { error: k.cbuNone };
}

/** Bildirishnomalar (Telegram va mobil ilova push): qaysi xabarlar yuborilsin */
export async function saveNotifySettingsAction(_prev: State, formData: FormData): Promise<State> {
  const { user, ShopSettings, features } = await getTenantAdminSession();
  const k = (await getDict()).shell.shopSettings;
  const current = (await getShopSettings(ShopSettings)).notify;
  const value = {
    shiftDiff: formData.get('shiftDiff') === '1',
    dailySummary: formData.get('dailySummary') === '1',
    newSale: formData.get('newSale') === '1',
    // Restoran tugmalari faqat `tables` moduli yoqiq bo'lsa ko'rinadi — aks holda saqlangan qiymat o'zgarmaydi
    restaurantDigest: features.tables ? formData.get('restaurantDigest') === '1' : current.restaurantDigest,
    restaurantAlerts: features.tables ? formData.get('restaurantAlerts') === '1' : current.restaurantAlerts,
  };
  try {
    await saveShopSettingsPart(ShopSettings, 'notify', value, user.username);
  } catch {
    return { error: k.failed };
  }
  const onOff = (v: boolean) => (v ? 'yoqildi' : "o'chirildi");
  await recordAudit(user, {
    action: 'settings.notify', entity: 'branch',
    summary: `Bildirishnomalar: smena farqi ${onOff(value.shiftDiff)}, kunlik yakun ${onOff(value.dailySummary)}, yangi sotuv ${onOff(value.newSale)}`
      + (features.tables ? `, restoran hisoboti ${onOff(value.restaurantDigest)}, restoran signallari ${onOff(value.restaurantAlerts)}` : ''),
  });
  revalidatePath('/app/settings');
  return { success: k.saved };
}

/** Markirovka: kassada kod skanerlash — ogohlantirish (warn) yoki majburiy (require). Faqat do'kon egasi */
export async function saveMarkingSettingsAction(_prev: State, formData: FormData): Promise<State> {
  const { user, ShopSettings } = await getTenantAdminSession();
  const t = (await getDict()).sales.marking;
  const markingMode = markingModeOf(formData.get('markingMode'));
  try {
    await saveShopSettingsPart(ShopSettings, 'stock', { markingMode }, user.username);
  } catch {
    return { error: t.failed };
  }
  await recordAudit(user, {
    action: 'settings.marking', entity: 'branch',
    summary: `Markirovka: ${markingMode === 'require' ? 'majburiy' : 'ogohlantirish'}`,
  });
  revalidatePath('/app/settings');
  revalidatePath('/app/pos');
  return { success: t.saved };
}

/**
 * Sotuv qoidalari (lib/sales/saleRules): chek jamini yaxlitlash, narxni o'zgartirish, tannarxdan arzon sotish
 * taqiqi, minus qoldiq. Faqat do'kon egasi. Sotuv yadrosi har sotuvda shu qiymatni o'qiydi.
 */
export async function saveSaleRulesAction(_prev: State, formData: FormData): Promise<State> {
  const { user, ShopSettings } = await getTenantAdminSession();
  const t = (await getDict()).sales.rules;
  const step = Number(formData.get('roundingStep') ?? 0);
  if (!isRoundingStep(step)) return { error: t.failed };
  const value = {
    roundingStep: step,
    roundingMode: formData.get('roundingMode') === 'nearest' ? 'nearest' : 'down',
    allowPriceChange: formData.get('allowPriceChange') === '1',
    forbidBelowCost: formData.get('forbidBelowCost') === '1',
    allowNegativeStock: formData.get('allowNegativeStock') === '1',
  };
  try {
    await saveShopSettingsPart(ShopSettings, 'sale', value, user.username);
  } catch {
    return { error: t.failed };
  }
  const onOff = (v: boolean) => (v ? 'yoqiq' : "o'chiq");
  await recordAudit(user, {
    action: 'settings.saleRules', entity: 'branch',
    summary: `Sotuv qoidalari: yaxlitlash ${step ? `${step} so'm (${value.roundingMode === 'nearest' ? 'eng yaqiniga' : 'pastga'})` : "yo'q"}, `
      + `narxni o'zgartirish ${onOff(value.allowPriceChange)}, tannarxdan arzon taqiq ${onOff(value.forbidBelowCost)}, minus qoldiq ${onOff(value.allowNegativeStock)}`,
  });
  revalidatePath('/app/settings');
  revalidatePath('/app/pos');
  return { success: t.saved };
}
