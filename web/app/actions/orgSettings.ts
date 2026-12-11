'use server';

import { revalidatePath } from 'next/cache';
import { requireSuperAdmin } from '@/lib/auth';
import { updateOrganization, type OrgStatus } from '@/lib/orgUpdate';
import { parsePlanTier } from '@/lib/plans';
import { parseBusinessType, parseIndustryProfile } from '@/lib/businessTypes';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import { getMasterModels } from '@/lib/masterDb';
import { addMonthsClamped } from '@/lib/dates';

type State = { error?: string; success?: string } | null;

function parseStatus(v: string): OrgStatus {
  if (v === 'active' || v === 'suspended' || v === 'expired') return v;
  return 'active';
}

function parseIntField(v: string, fallback: number): number {
  // PriceInput "499 000" ko'rinishida yuboradi — bo'shliqsiz Number() NaN berib, narx 0 bo'lib saqlanardi
  const n = Number(v.replace(/\s/g, ''));
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function parsePlanFields(formData: FormData) {
  const planTier = parsePlanTier(String(formData.get('planTier') || 'pro'));
  return {
    planTier,
    maxFilial: parseIntField(String(formData.get('maxFilial') || ''), 1),
    maxUsers: parseIntField(String(formData.get('maxUsers') || ''), 3),
    monthlyPayment: parseIntField(String(formData.get('monthlyPayment') || ''), 0),
    agreementNote: String(formData.get('agreementNote') || '').trim(),
  };
}

export async function updateOrganizationAction(_prev: State, formData: FormData): Promise<State> {
  await requireSuperAdmin();
  const d = await getDict();
  const t = d.shell.actions;

  const orgId = String(formData.get('orgId') || '');
  if (!orgId) return { error: t.orgIdMissing };

  const name = String(formData.get('name') || '');
  const ownerName = String(formData.get('ownerName') || '');
  const phone = String(formData.get('phone') || '');
  const status = parseStatus(String(formData.get('status') || 'active'));
  const businessType = parseBusinessType(String(formData.get('businessType') || 'general'));
  const expiresRaw = String(formData.get('expiresAt') || '');
  const plan = parsePlanFields(formData);

  let expiresAt: Date;
  try {
    expiresAt = new Date(expiresRaw);
    if (Number.isNaN(expiresAt.getTime())) throw new Error();
  } catch {
    return { error: t.expiryInvalid };
  }

  try {
    await updateOrganization(orgId, {
      name,
      ownerName,
      phone,
      status,
      expiresAt,
      businessType,
      // Forma maydonni yubormasa — o'zgarmaydi (boshqa turga o'tsa updateOrganization baribir tozalaydi)
      ...(formData.has('industryProfile') ? { industryProfile: parseIndustryProfile(formData.get('industryProfile'), businessType) } : {}),
      planTier: plan.planTier,
      maxFilial: plan.maxFilial,
      maxUsers: plan.maxUsers,
      monthlyPayment: plan.monthlyPayment,
      ...(plan.planTier === 'custom' ? { agreementNote: plan.agreementNote } : {}),
    });
    revalidatePath('/super');
    revalidatePath(`/super/organizations/${orgId}`);
    return { success: t.changesSaved };
  } catch (err) {
    return { error: err instanceof Error ? err.message : d.common.errorGeneric };
  }
}

/** Uzaytirish oylari — tez tanlash (1–24 oralig'ida qo'lda ham kiritsa bo'ladi) */
const EXTEND_MAX_MONTHS = 24;

/**
 * Super Admin — bitta tugma: obunani N oyga uzaytirish + tarifni tanlash.
 * Muddat hozirgi yoki mavjud tugash sanasidan (qaysi kechroq) uzayadi, holat «faol», sinov belgisi olinadi —
 * shunda Super Admin va do'kon ichida tarif bir xil ko'rinadi (ilgari qo'lda sana qo'yilganda
 * holat «expired» yoki sinov belgisi eskicha qolib ketardi).
 */
export async function extendSubscriptionAction(_prev: State, formData: FormData): Promise<State> {
  await requireSuperAdmin();
  const d = await getDict();
  const t = d.shell.actions;
  const x = d.superPanel.extend;

  const orgId = String(formData.get('orgId') || '');
  if (!orgId) return { error: t.orgIdMissing };
  const months = Math.floor(Number(formData.get('months')));
  if (!Number.isFinite(months) || months < 1 || months > EXTEND_MAX_MONTHS) return { error: x.monthsInvalid };
  const planTier = parsePlanTier(String(formData.get('planTier') || ''));
  if (planTier === 'custom') return { error: x.customViaForm };

  try {
    const { Organization } = await getMasterModels();
    const org = await Organization.findById(orgId).select('expiresAt name').lean();
    if (!org) return { error: d.shell.actions.orgIdMissing };
    const base = org.expiresAt && new Date(org.expiresAt).getTime() > Date.now() ? new Date(org.expiresAt) : new Date();
    const expiresAt = addMonthsClamped(base, months);

    // Tarif almashsa — limit/narx/modullar yangi tarif standartiga o'tadi (updateOrganization)
    await updateOrganization(orgId, { planTier, expiresAt, status: 'active' });
    await Organization.updateOne({ _id: orgId }, { $set: { 'plan.isTrial': false } });

    revalidatePath('/super');
    revalidatePath(`/super/organizations/${orgId}`);
    return { success: tr(x.done, { months, date: expiresAt.toLocaleDateString('uz-UZ') }) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : d.common.errorGeneric };
  }
}
