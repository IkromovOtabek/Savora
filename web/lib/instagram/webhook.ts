import { getTenantModels } from '../tenantDb';
import { hitRateLimit } from '../rateLimit';
import { logError } from '../logger';
import { aiConfigured } from '../ai/analyze';
import type { InstagramAccountDoc } from '../models/master/InstagramAccount';
import { accountToken, getAccountByIgId, noteAccountError } from './account';
import { fetchMediaCaption, replyToComment, sendPrivateReply } from './api';
import { isPriceQuestion, type IgEvent } from './events';
import { recordEcho, recordInbound, recordOutbound } from './inbox';
import { replyWithAi, runSeller } from './aiSeller';

/**
 * Webhook hodisalarini qayta ishlash (route javobni darhol qaytaradi, bu — fonda: next/server `after`).
 */

const PUBLIC_COMMENT_REPLY = "Direct'ga yozdik 📩";
const COMMENT_FALLBACK = "Assalomu alaykum! 😊 Izohingiz uchun rahmat. Qaysi mahsulot qiziqtirdi? Shu yerda yozing — narxi va bor-yo'qligini darhol aytamiz.";

export async function handleEvents(events: IgEvent[]): Promise<void> {
  const accounts = new Map<string, InstagramAccountDoc | null>();
  for (const ev of events) {
    try {
      if (!accounts.has(ev.account)) accounts.set(ev.account, await getAccountByIgId(ev.account));
      const acc = accounts.get(ev.account);
      if (!acc) continue;
      if (ev.kind === 'message') {
        const r = await recordInbound(acc, { igsid: ev.igsid, mid: ev.mid, text: ev.text, attachments: ev.attachments, at: ev.at });
        if (r && acc.aiEnabled && !r.conv.aiPaused) await replyWithAi(acc, r.conv._id, r.message._id);
      } else if (ev.kind === 'echo') {
        await recordEcho(acc, ev);
      } else if (ev.kind === 'comment') {
        await handleComment(acc, ev);
      }
    } catch (e) {
      logError('instagram.webhookEvent', e, { kind: ev.kind });
    }
  }
}

/** Izohdagi «narxi?» → izoh egasiga Direct'da bitta javob (AI yoqilgan bo'lsa — katalogdan aniq narx) + ochiq javob */
async function handleComment(acc: InstagramAccountDoc, ev: Extract<IgEvent, { kind: 'comment' }>): Promise<void> {
  if (!acc.commentReply || !isPriceQuestion(ev.text)) return;
  // Bitta izohga bitta javob (webhook qayta kelsa ham); bitta odamga soatiga ko'pi bilan 3 ta
  const rl = await hitRateLimit(`igc-user:${acc.igUserId}:${ev.fromId}`, 3, 60 * 60_000);
  if (!rl.ok) return;
  const r = await recordInbound(acc, {
    igsid: ev.fromId, mid: `comment:${ev.commentId}`, text: ev.text, at: new Date(), fromComment: true, username: ev.fromUsername,
  });
  if (!r) return;
  const token = await accountToken(acc);
  if (!token) return;

  let text = COMMENT_FALLBACK;
  if (acc.aiEnabled && aiConfigured()) {
    const caption = ev.mediaId ? await fetchMediaCaption(token, ev.mediaId) : '';
    const out = await runSeller(acc, r.conv, [{ role: 'user', content: ev.text }], { allowOrder: false, fromComment: true, caption });
    if (out.ok) text = out.text;
  }
  try {
    const mid = await sendPrivateReply(token, ev.commentId, text);
    await recordOutbound(acc.dbName, r.conv._id, { mid, by: 'ai', text });
    await replyToComment(token, ev.commentId, PUBLIC_COMMENT_REPLY).catch(() => {});
    const { IgConversation } = await getTenantModels(acc.dbName);
    await IgConversation.updateOne({ _id: r.conv._id }, { $set: { unread: 0 } });
    void noteAccountError(acc._id, null);
  } catch (e) {
    logError('instagram.commentReply', e, { org: acc.orgSlug });
    void noteAccountError(acc._id, (e as Error).message);
  }
}
