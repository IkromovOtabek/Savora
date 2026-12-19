import { Types } from 'mongoose';
import { getMasterModels } from '../masterDb';
import { logError } from '../logger';
import type { InstagramAccountDoc } from '../models/master/InstagramAccount';
import { decryptToken, encryptToken } from './crypto';
import { exchangeCode, fetchMe, refreshToken, subscribeWebhooks, unsubscribeWebhooks } from './api';

/**
 * Do'kon ↔ Instagram ulanishi: ulash (OAuth kodi bilan), uzish, token olish (kerak bo'lsa yangilab).
 */

const DAY = 86_400_000;
/** Token muddati shuncha kundan kam qolsa — foydalanilganda yangilanadi */
const REFRESH_BEFORE_DAYS = 20;

export interface OrgRef { id: string; dbName: string; slug: string; name: string }

export async function getOrgAccount(orgId: string): Promise<InstagramAccountDoc | null> {
  const { InstagramAccount } = await getMasterModels();
  return InstagramAccount.findOne({ orgId: new Types.ObjectId(orgId) }).lean<InstagramAccountDoc>();
}

export async function getAccountByIgId(igUserId: string): Promise<InstagramAccountDoc | null> {
  const { InstagramAccount } = await getMasterModels();
  return InstagramAccount.findOne({ igUserId: String(igUserId) }).lean<InstagramAccountDoc>();
}

export async function connectAccount(org: OrgRef, code: string, by: string): Promise<{ ok: true; username: string } | { ok: false; error: string }> {
  try {
    const { token, expiresIn } = await exchangeCode(code);
    const me = await fetchMe(token);
    await subscribeWebhooks(token);
    const { InstagramAccount } = await getMasterModels();
    // Bu Instagram boshqa do'konga ulangan bo'lsa — ko'chadi (oxirgi ulash g'olib); do'konning eski akkaunti almashadi
    await InstagramAccount.deleteMany({ $or: [{ igUserId: me.igUserId }, { orgId: new Types.ObjectId(org.id) }] });
    const now = new Date();
    await InstagramAccount.create({
      igUserId: me.igUserId, username: me.username, name: me.name, pictureUrl: me.pictureUrl,
      orgId: new Types.ObjectId(org.id), dbName: org.dbName, orgSlug: org.slug, orgName: org.name,
      tokenEnc: encryptToken(token), tokenExpiresAt: new Date(now.getTime() + expiresIn * 1000), tokenRefreshedAt: now,
      aiEnabled: false, commentReply: false, connectedBy: by,
    });
    return { ok: true, username: me.username };
  } catch (e) {
    logError('instagram.connect', e, { org: org.slug });
    return { ok: false, error: (e as Error)?.message || 'failed' };
  }
}

export async function disconnectAccount(orgId: string): Promise<void> {
  const acc = await getOrgAccount(orgId);
  if (!acc) return;
  const token = decryptToken(acc.tokenEnc);
  if (token) await unsubscribeWebhooks(token).catch(() => {});
  const { InstagramAccount } = await getMasterModels();
  await InstagramAccount.deleteOne({ _id: acc._id });
}

export async function setAccountFlags(orgId: string, flags: { aiEnabled?: boolean; commentReply?: boolean }): Promise<boolean> {
  const { InstagramAccount } = await getMasterModels();
  const set: Record<string, boolean> = {};
  if (typeof flags.aiEnabled === 'boolean') set.aiEnabled = flags.aiEnabled;
  if (typeof flags.commentReply === 'boolean') set.commentReply = flags.commentReply;
  const r = await InstagramAccount.updateOne({ orgId: new Types.ObjectId(orgId) }, { $set: set });
  return r.matchedCount > 0;
}

/** Ishlatishga tayyor token: muddati yaqin bo'lsa yangilaydi (xato — eski token bilan davom) */
export async function accountToken(acc: InstagramAccountDoc): Promise<string | null> {
  const token = decryptToken(acc.tokenEnc);
  if (!token) return null;
  const now = Date.now();
  const left = new Date(acc.tokenExpiresAt).getTime() - now;
  const age = now - new Date(acc.tokenRefreshedAt).getTime();
  if (left < REFRESH_BEFORE_DAYS * DAY && age > DAY) {
    try {
      const r = await refreshToken(token);
      const { InstagramAccount } = await getMasterModels();
      await InstagramAccount.updateOne({ _id: acc._id }, {
        $set: { tokenEnc: encryptToken(r.token), tokenExpiresAt: new Date(now + r.expiresIn * 1000), tokenRefreshedAt: new Date(now) },
      });
      return r.token;
    } catch (e) {
      logError('instagram.refreshToken', e, { org: acc.orgSlug });
    }
  }
  return token;
}

export async function noteAccountError(accId: Types.ObjectId, message: string | null): Promise<void> {
  const { InstagramAccount } = await getMasterModels();
  await InstagramAccount.updateOne({ _id: accId }, message ? { $set: { lastError: message.slice(0, 300) } } : { $unset: { lastError: '' } }).catch(() => {});
}
