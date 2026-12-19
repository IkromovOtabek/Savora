import { Types } from 'mongoose';
import { getTenantModels } from '../tenantDb';
import { logError } from '../logger';
import type { InstagramAccountDoc } from '../models/master/InstagramAccount';
import type { IgConversationDoc } from '../models/tenant/IgConversation';
import type { IgMessageAuthor, IgMessageDoc } from '../models/tenant/IgMessage';
import { accountToken, noteAccountError } from './account';
import { fetchUserProfile, sendText } from './api';
import { canReply } from './events';

/**
 * Instagram Direct: xabarlarni saqlash, ro'yxat, xodim javobi. AI javobi — lib/instagram/aiSeller.ts.
 */

const preview = (text: string, attachments: { type: string }[] = []) =>
  (text || (attachments[0] ? `[${attachments[0].type}]` : '')).replace(/\s+/g, ' ').slice(0, 300);

/** Kiruvchi xabar. Takror (shu mid allaqachon bor) — null */
export async function recordInbound(
  acc: InstagramAccountDoc,
  m: { igsid: string; mid?: string; text: string; attachments?: { type: string; url?: string }[]; at: Date; fromComment?: boolean; username?: string },
): Promise<{ conv: IgConversationDoc; message: IgMessageDoc } | null> {
  const { IgConversation, IgMessage } = await getTenantModels(acc.dbName);
  if (m.mid && (await IgMessage.exists({ mid: m.mid }))) return null;
  let conv = await IgConversation.findOne({ igsid: m.igsid }).lean<IgConversationDoc>();
  if (!conv) {
    const token = await accountToken(acc);
    const p = token && !m.fromComment ? await fetchUserProfile(token, m.igsid) : {};
    try {
      conv = (await IgConversation.create({
        igsid: m.igsid, username: p.username || m.username, name: p.name, pictureUrl: p.pictureUrl,
        lastText: '', lastMessageAt: m.at, orderNos: [],
      })).toObject() as IgConversationDoc;
    } catch (e) {
      if ((e as { code?: number })?.code !== 11000) throw e;
      conv = await IgConversation.findOne({ igsid: m.igsid }).lean<IgConversationDoc>();
      if (!conv) return null;
    }
  }
  let message: IgMessageDoc;
  try {
    message = (await IgMessage.create({
      conversationId: conv._id, mid: m.mid, by: 'customer', text: m.text, attachments: m.attachments ?? [], at: m.at,
      ...(m.fromComment ? { fromComment: true } : {}),
    })).toObject() as IgMessageDoc;
  } catch (e) {
    if ((e as { code?: number })?.code === 11000) return null;
    throw e;
  }
  const updated = await IgConversation.findByIdAndUpdate(conv._id, {
    $set: {
      lastText: preview(m.text, m.attachments), lastMessageAt: m.at,
      // Izohdan kelgan xabar 24 soat oynasini ochmaydi (Direct'da mijoz hali yozmagan)
      ...(m.fromComment ? {} : { lastInboundAt: m.at }),
      ...(m.username && !conv.username ? { username: m.username } : {}),
    },
    $inc: { unread: 1 },
  }, { new: true }).lean<IgConversationDoc>();
  return { conv: updated ?? conv, message };
}

/** Chiquvchi xabarni yozish (yuborilgandan keyin) */
export async function recordOutbound(
  dbName: string, convId: Types.ObjectId | string,
  m: { mid?: string; by: Exclude<IgMessageAuthor, 'customer'>; text: string; staff?: string; at?: Date },
): Promise<void> {
  const { IgConversation, IgMessage } = await getTenantModels(dbName);
  const at = m.at ?? new Date();
  try {
    await IgMessage.create({ conversationId: convId, mid: m.mid, by: m.by, text: m.text, attachments: [], staff: m.staff, at });
  } catch (e) {
    // Echo yozuvi bizdan oldin tushgan — xabar allaqachon bor (muallifini to'g'rilaymiz)
    if ((e as { code?: number })?.code === 11000 && m.mid) {
      await IgMessage.updateOne({ mid: m.mid }, { $set: { by: m.by, staff: m.staff } });
    } else throw e;
  }
  await IgConversation.updateOne({ _id: convId }, { $set: { lastText: preview(m.text), lastMessageAt: at } });
}

/**
 * Echo: do'kon nomidan ketgan xabar. O'zimiz yuborganini allaqachon yozganmiz (mid bor) — o'tkazamiz.
 * Yangi bo'lsa — egasi Instagram ilovasidan o'zi yozgan: saqlaymiz va shu suhbatda AI to'xtaydi.
 */
export async function recordEcho(acc: InstagramAccountDoc, e: { igsid: string; mid: string; text: string; at: Date }): Promise<void> {
  const { IgConversation, IgMessage } = await getTenantModels(acc.dbName);
  // Bizning yuborish javobimiz (mid) echo'dan keyin kelishi mumkin — biroz kutamiz
  await new Promise((r) => setTimeout(r, 1500));
  if (await IgMessage.exists({ mid: e.mid })) return;
  const conv = await IgConversation.findOne({ igsid: e.igsid }).select('_id').lean();
  if (!conv) return;
  try {
    await IgMessage.create({ conversationId: conv._id, mid: e.mid, by: 'app', text: e.text, attachments: [], at: e.at });
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) return;
    throw err;
  }
  await IgConversation.updateOne({ _id: conv._id }, { $set: { lastText: preview(e.text), lastMessageAt: e.at, aiPaused: true, aiPausedReason: 'staff' } });
}

export type SendError = 'window' | 'notFound' | 'empty' | 'token' | 'failed';

/** Xodim javobi Savora'dan. Yuborilgach shu suhbatda AI to'xtaydi (odam gaplashyapti) */
export async function sendStaffReply(acc: InstagramAccountDoc, convId: string, text: string, staff: string): Promise<{ ok: true } | { ok: false; error: SendError }> {
  const body = text.trim().slice(0, 1000);
  if (!body) return { ok: false, error: 'empty' };
  if (!Types.ObjectId.isValid(convId)) return { ok: false, error: 'notFound' };
  const { IgConversation } = await getTenantModels(acc.dbName);
  const conv = await IgConversation.findById(convId).lean<IgConversationDoc>();
  if (!conv) return { ok: false, error: 'notFound' };
  if (!canReply(conv.lastInboundAt)) return { ok: false, error: 'window' };
  const token = await accountToken(acc);
  if (!token) return { ok: false, error: 'token' };
  try {
    const mid = await sendText(token, conv.igsid, body);
    await recordOutbound(acc.dbName, conv._id, { mid, by: 'staff', text: body, staff });
    await IgConversation.updateOne({ _id: conv._id }, { $set: { aiPaused: true, aiPausedReason: 'staff', unread: 0 } });
    void noteAccountError(acc._id, null);
    return { ok: true };
  } catch (e) {
    logError('instagram.staffReply', e, { org: acc.orgSlug });
    void noteAccountError(acc._id, (e as Error).message);
    return { ok: false, error: 'failed' };
  }
}

export async function setConversationAi(dbName: string, convId: string, on: boolean): Promise<boolean> {
  if (!Types.ObjectId.isValid(convId)) return false;
  const { IgConversation } = await getTenantModels(dbName);
  const r = await IgConversation.updateOne({ _id: convId }, on
    ? { $set: { aiPaused: false }, $unset: { aiPausedReason: '' } }
    : { $set: { aiPaused: true, aiPausedReason: 'staff' } });
  return r.matchedCount > 0;
}

/* ───────────────────────────── ko'rinish ───────────────────────────── */

export interface ConversationView {
  id: string;
  title: string;
  username?: string;
  pictureUrl?: string;
  lastText: string;
  lastMessageAt: string;
  unread: number;
  aiPaused: boolean;
  aiPausedReason?: 'staff' | 'handoff';
  canReply: boolean;
  orderNos: string[];
  phone?: string;
}

export interface MessageView { id: string; by: IgMessageAuthor; text: string; attachments: { type: string; url?: string }[]; staff?: string; fromComment?: boolean; at: string }

function convView(c: IgConversationDoc, now: number): ConversationView {
  return {
    id: String(c._id), title: c.name || (c.username ? `@${c.username}` : `#${c.igsid.slice(-6)}`), username: c.username,
    pictureUrl: c.pictureUrl, lastText: c.lastText, lastMessageAt: new Date(c.lastMessageAt).toISOString(), unread: c.unread,
    aiPaused: c.aiPaused, aiPausedReason: c.aiPausedReason, canReply: canReply(c.lastInboundAt, now), orderNos: c.orderNos ?? [], phone: c.phone,
  };
}

export async function listConversations(dbName: string, limit = 60): Promise<ConversationView[]> {
  const { IgConversation } = await getTenantModels(dbName);
  const rows = await IgConversation.find({}).sort({ lastMessageAt: -1 }).limit(limit).lean<IgConversationDoc[]>();
  const now = Date.now();
  return rows.map((c) => convView(c, now));
}

/** Suhbat xabarlari (oxirgi N, eskidan yangiga) va o'qildi belgisi */
export async function conversationThread(dbName: string, convId: string, limit = 100): Promise<{ conv: ConversationView; messages: MessageView[] } | null> {
  if (!Types.ObjectId.isValid(convId)) return null;
  const { IgConversation, IgMessage } = await getTenantModels(dbName);
  const conv = await IgConversation.findByIdAndUpdate(convId, { $set: { unread: 0 } }, { new: true }).lean<IgConversationDoc>();
  if (!conv) return null;
  const msgs = await IgMessage.find({ conversationId: conv._id }).sort({ at: -1, _id: -1 }).limit(limit).lean<IgMessageDoc[]>();
  return {
    conv: convView(conv, Date.now()),
    messages: msgs.reverse().map((m) => ({
      id: String(m._id), by: m.by, text: m.text, attachments: m.attachments ?? [], staff: m.staff, fromComment: m.fromComment || undefined,
      at: new Date(m.at).toISOString(),
    })),
  };
}

export async function unreadTotal(dbName: string): Promise<number> {
  try {
    const { IgConversation } = await getTenantModels(dbName);
    const r = await IgConversation.aggregate<{ n: number }>([{ $match: { unread: { $gt: 0 } } }, { $group: { _id: null, n: { $sum: '$unread' } } }]);
    return r[0]?.n ?? 0;
  } catch {
    return 0;
  }
}
