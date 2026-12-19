'use server';

import { revalidatePath } from 'next/cache';
import { getTenantAdminSession } from '@/lib/tenantSession';
import { recordAudit } from '@/lib/audit';
import { getDict } from '@/lib/i18n/server';
import { igAuthorizeUrl, igConfigured } from '@/lib/instagram/api';
import { signOAuthState } from '@/lib/instagram/crypto';
import { disconnectAccount, getOrgAccount, setAccountFlags } from '@/lib/instagram/account';
import { conversationThread, listConversations, sendStaffReply, setConversationAi, type ConversationView, type MessageView } from '@/lib/instagram/inbox';

/**
 * Instagram Direct — do'kon egasi amallari (faqat admin). Mantiq lib/instagram/* da.
 */

type State = { error?: string; success?: string } | null;
const SECRET = () => process.env.SESSION_SECRET || 'dev-only-session-secret-change-in-prod-32ch';

/** OAuth havolasi (15 daqiqa amal qiladi) */
export async function instagramConnectUrlAction(): Promise<{ url?: string; error?: string }> {
  const { org } = await getTenantAdminSession();
  if (!igConfigured()) return { error: (await getDict()).instagram.notConfigured };
  return { url: igAuthorizeUrl(signOAuthState(String(org._id), SECRET())) };
}

export async function instagramDisconnectAction(): Promise<State> {
  const { user, org } = await getTenantAdminSession();
  const k = (await getDict()).instagram;
  await disconnectAccount(String(org._id));
  await recordAudit(user, { action: 'settings.instagram', entity: 'branch', summary: 'Instagram uzildi' });
  revalidatePath('/app/ecom/instagram');
  return { success: k.disconnected };
}

export async function instagramFlagsAction(flags: { aiEnabled?: boolean; commentReply?: boolean }): Promise<State> {
  const { user, org } = await getTenantAdminSession();
  const k = (await getDict()).instagram;
  const ok = await setAccountFlags(String(org._id), {
    aiEnabled: typeof flags.aiEnabled === 'boolean' ? flags.aiEnabled : undefined,
    commentReply: typeof flags.commentReply === 'boolean' ? flags.commentReply : undefined,
  });
  if (!ok) return { error: k.failed };
  const what = typeof flags.aiEnabled === 'boolean'
    ? `AI sotuvchi ${flags.aiEnabled ? 'yoqildi' : "o'chirildi"}`
    : `Izohga javob ${flags.commentReply ? 'yoqildi' : "o'chirildi"}`;
  await recordAudit(user, { action: 'settings.instagram', entity: 'branch', summary: `Instagram: ${what}` });
  revalidatePath('/app/ecom/instagram');
  return { success: k.saved };
}

/** Suhbatlar ro'yxati (+ tanlangan suhbat xabarlari) — sahifa har necha soniyada so'raydi */
export async function instagramInboxAction(convId?: string): Promise<{ list: ConversationView[]; thread: { conv: ConversationView; messages: MessageView[] } | null }> {
  const { org } = await getTenantAdminSession();
  const dbName = org.dbName;
  const thread = convId ? await conversationThread(dbName, convId) : null;
  const list = await listConversations(dbName);
  return { list, thread };
}

export async function instagramReplyAction(convId: string, text: string): Promise<State> {
  const { user, org } = await getTenantAdminSession();
  const k = (await getDict()).instagram;
  const acc = await getOrgAccount(String(org._id));
  if (!acc) return { error: k.sendErr.token };
  const r = await sendStaffReply(acc, String(convId ?? ''), String(text ?? ''), user.username);
  return r.ok ? { success: '' } : { error: k.sendErr[r.error] };
}

export async function instagramConvAiAction(convId: string, on: boolean): Promise<State> {
  const { org } = await getTenantAdminSession();
  const k = (await getDict()).instagram;
  const ok = await setConversationAi(org.dbName, String(convId ?? ''), on === true);
  return ok ? { success: k.saved } : { error: k.failed };
}
