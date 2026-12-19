/**
 * Instagram webhook tanasini oddiy hodisalarga ajratish va kichik qoidalar (sof funksiyalar — tests/instagram.test.ts).
 */

export type IgEvent =
  | { kind: 'message'; account: string; igsid: string; mid: string; text: string; attachments: { type: string; url?: string }[]; at: Date }
  /** Do'kon tomonidan yuborilgan xabar nusxasi (o'zimiz yoki egasi Instagram ilovasidan yozgan) */
  | { kind: 'echo'; account: string; igsid: string; mid: string; text: string; at: Date }
  | { kind: 'comment'; account: string; commentId: string; mediaId?: string; fromId: string; fromUsername?: string; text: string };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

export function parseWebhook(body: unknown): IgEvent[] {
  const b = obj(body);
  if (b.object !== 'instagram' || !Array.isArray(b.entry)) return [];
  const out: IgEvent[] = [];
  for (const rawEntry of b.entry.slice(0, 50)) {
    const entry = obj(rawEntry);
    const account = str(entry.id);
    if (!account) continue;
    for (const rawM of Array.isArray(entry.messaging) ? entry.messaging : []) {
      const m = obj(rawM);
      const msg = obj(m.message);
      const mid = str(msg.mid);
      if (!mid || msg.is_deleted) continue;
      const at = new Date(Number(m.timestamp) || Date.now());
      const text = str(msg.text).slice(0, 4000);
      if (msg.is_echo) {
        const igsid = str(obj(m.recipient).id);
        if (igsid && igsid !== account) out.push({ kind: 'echo', account, igsid, mid, text, at });
        continue;
      }
      const igsid = str(obj(m.sender).id);
      if (!igsid || igsid === account) continue;
      const attachments = (Array.isArray(msg.attachments) ? msg.attachments : []).slice(0, 10).map((a) => {
        const x = obj(a);
        const url = str(obj(x.payload).url);
        return { type: str(x.type) || 'file', ...(url ? { url } : {}) };
      });
      if (!text && attachments.length === 0) continue;
      out.push({ kind: 'message', account, igsid, mid, text, attachments, at });
    }
    for (const rawC of Array.isArray(entry.changes) ? entry.changes : []) {
      const c = obj(rawC);
      if (c.field !== 'comments') continue;
      const v = obj(c.value);
      const from = obj(v.from);
      const commentId = str(v.id);
      const fromId = str(from.id);
      // Do'konning o'z izohi (javobimiz) — e'tiborsiz
      if (!commentId || !fromId || fromId === account) continue;
      out.push({
        kind: 'comment', account, commentId, fromId, text: str(v.text).slice(0, 1000),
        mediaId: str(obj(v.media).id) || undefined, fromUsername: str(from.username) || undefined,
      });
    }
  }
  return out;
}

/** Meta 24 soat qoidasi: mijoz oxirgi yozganidan 24 soat ichida erkin javob mumkin */
export const REPLY_WINDOW_MS = 24 * 60 * 60_000;

export function canReply(lastInboundAt: Date | string | null | undefined, now = Date.now()): boolean {
  if (!lastInboundAt) return false;
  return now - new Date(lastInboundAt).getTime() < REPLY_WINDOW_MS;
}

/** Izoh narx/bor-yo'qlik so'rovimi (uz lotin/kirill, ru, en) */
export function isPriceQuestion(text: string): boolean {
  const t = text.toLowerCase();
  return /narx|нарх|qancha|канча|қанча|цен|сколько|почём|почем|price|how much|\bskolko\b|bormi|борми|есть ли|в наличии|razmer|размер/.test(t)
    || /^\s*(\+|➕|💰|\?+)\s*$/.test(t);
}
