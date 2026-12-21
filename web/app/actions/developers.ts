'use server';

import { revalidatePath } from 'next/cache';
import { getTenantPermSession } from '@/lib/tenantSession';
import { getDict } from '@/lib/i18n/server';
import { createApiKey, revokeApiKey } from '@/lib/api/keys';
import { createWebhook, deleteWebhook, pingWebhook, rotateWebhookSecret, setWebhookActive } from '@/lib/webhooks/manage';
import { logError } from '@/lib/logger';

/**
 * Do'kon sozlamalari → API va webhooklar. Egasi yoki «Do'kon sozlamalari» huquqi berilgan login (getTenantPermSession, bo'lmasa /app/locked).
 * Mantiq lib/api/keys.ts va lib/webhooks/manage.ts da. Kalit va sir faqat shu javobda bir marta qaytadi.
 */
export type DevState = { error?: string; success?: string; secret?: string } | null;

const PATH = '/app/settings';

async function ctx() {
  const { user, org } = await getTenantPermSession('settings.manage');
  return { org: { _id: String(org._id), dbName: user.dbName! }, actor: { username: user.username, role: user.role, dbName: user.dbName! } };
}

export async function createApiKeyAction(_prev: DevState, formData: FormData): Promise<DevState> {
  const { org, actor } = await ctx();
  const k = (await getDict()).developers.keys;
  try {
    const r = await createApiKey(org, actor, {
      name: formData.get('name'), scopes: formData.getAll('scopes').map(String), ratePerMin: formData.get('ratePerMin'),
    });
    if (!r.ok) return { error: k.errors[r.error] };
    revalidatePath(PATH);
    return { success: k.created, secret: r.key };
  } catch (e) {
    logError('developers.createKey', e);
    return { error: k.errors.failed };
  }
}

export async function revokeApiKeyAction(_prev: DevState, formData: FormData): Promise<DevState> {
  const { org, actor } = await ctx();
  const k = (await getDict()).developers.keys;
  const ok = await revokeApiKey(org, actor, String(formData.get('id') ?? '')).catch(() => false);
  if (!ok) return { error: k.errors.notFound };
  revalidatePath(PATH);
  return { success: k.revokedOk };
}

export async function createWebhookAction(_prev: DevState, formData: FormData): Promise<DevState> {
  const { org, actor } = await ctx();
  const h = (await getDict()).developers.hooks;
  try {
    const r = await createWebhook(org, actor, { url: formData.get('url'), events: formData.getAll('events').map(String) });
    if (!r.ok) return { error: h.errors[r.error] };
    revalidatePath(PATH);
    return { success: h.created, secret: r.secret };
  } catch (e) {
    logError('developers.createWebhook', e);
    return { error: h.errors.failed };
  }
}

/** Qator amallari: op = enable | disable | ping | rotate | delete */
export async function webhookOpAction(_prev: DevState, formData: FormData): Promise<DevState> {
  const { org, actor } = await ctx();
  const h = (await getDict()).developers.hooks;
  const id = String(formData.get('id') ?? '');
  const op = String(formData.get('op') ?? '');
  try {
    if (op === 'enable' || op === 'disable') {
      if (!(await setWebhookActive(org, actor, id, op === 'enable'))) return { error: h.errors.notFound };
      revalidatePath(PATH);
      return { success: h.saved };
    }
    if (op === 'ping') {
      if (!(await pingWebhook(org, id))) return { error: h.errors.notFound };
      revalidatePath(PATH);
      return { success: h.pinged };
    }
    if (op === 'rotate') {
      const secret = await rotateWebhookSecret(org, actor, id);
      if (!secret) return { error: h.errors.notFound };
      return { success: h.rotated, secret };
    }
    if (op === 'delete') {
      if (!(await deleteWebhook(org, actor, id))) return { error: h.errors.notFound };
      revalidatePath(PATH);
      return { success: h.removed };
    }
    return { error: h.errors.failed };
  } catch (e) {
    logError('developers.webhookOp', e, { op });
    return { error: h.errors.failed };
  }
}
