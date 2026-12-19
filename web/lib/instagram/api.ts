/**
 * Instagram API (Instagram Login bilan) — SDK'siz, `fetch`. Faqat shu fayl Meta bilan gaplashadi.
 *
 * Kerakli env: INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET, INSTAGRAM_WEBHOOK_VERIFY_TOKEN (lib/env.ts tekshiradi).
 * Ruxsatlar: instagram_business_basic, instagram_business_manage_messages, instagram_business_manage_comments.
 * Meta App Review'dan oldin faqat ilovaga qo'shilgan test akkauntlarida ishlaydi.
 */

const GRAPH = 'https://graph.instagram.com';
const VERSION = process.env.INSTAGRAM_GRAPH_VERSION || 'v23.0';
const TIMEOUT_MS = 15_000;

export const IG_SCOPES = [
  'instagram_business_basic',
  'instagram_business_manage_messages',
  'instagram_business_manage_comments',
] as const;

export function igConfigured(): boolean {
  return !!(process.env.INSTAGRAM_APP_ID && process.env.INSTAGRAM_APP_SECRET);
}

export function igRedirectUri(): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/$/, '');
  return `${base}/api/instagram/oauth`;
}

export function igAuthorizeUrl(state: string): string {
  const q = new URLSearchParams({
    client_id: process.env.INSTAGRAM_APP_ID || '',
    redirect_uri: igRedirectUri(),
    response_type: 'code',
    scope: IG_SCOPES.join(','),
    state,
  });
  return `https://www.instagram.com/oauth/authorize?${q}`;
}

export class IgApiError extends Error {
  constructor(message: string, readonly code?: number, readonly status?: number) {
    super(message);
  }
}

async function call<T>(url: string, init: RequestInit = {}): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal, cache: 'no-store' });
    const data = (await res.json().catch(() => null)) as (T & { error?: { message?: string; code?: number } }) | null;
    if (!res.ok || !data || data.error) {
      throw new IgApiError(data?.error?.message?.slice(0, 200) || `HTTP ${res.status}`, data?.error?.code, res.status);
    }
    return data;
  } catch (e) {
    if (e instanceof IgApiError) throw e;
    throw new IgApiError((e as { name?: string })?.name === 'AbortError' ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
  }
}

/** OAuth kodi → qisqa token → uzoq muddatli (60 kun) token */
export async function exchangeCode(code: string): Promise<{ token: string; expiresIn: number }> {
  const form = new URLSearchParams({
    client_id: process.env.INSTAGRAM_APP_ID || '',
    client_secret: process.env.INSTAGRAM_APP_SECRET || '',
    grant_type: 'authorization_code',
    redirect_uri: igRedirectUri(),
    // Instagram kod oxiriga «#_» qo'shadi
    code: code.replace(/#_$/, ''),
  });
  const short = await call<{ access_token: string }>('https://api.instagram.com/oauth/access_token', { method: 'POST', body: form });
  const q = new URLSearchParams({ grant_type: 'ig_exchange_token', client_secret: process.env.INSTAGRAM_APP_SECRET || '', access_token: short.access_token });
  const long = await call<{ access_token: string; expires_in: number }>(`${GRAPH}/access_token?${q}`);
  return { token: long.access_token, expiresIn: long.expires_in || 60 * 86400 };
}

/** Uzoq muddatli tokenni yangilash (token kamida 24 soatlik bo'lishi kerak) */
export async function refreshToken(token: string): Promise<{ token: string; expiresIn: number }> {
  const q = new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token });
  const r = await call<{ access_token: string; expires_in: number }>(`${GRAPH}/refresh_access_token?${q}`);
  return { token: r.access_token, expiresIn: r.expires_in || 60 * 86400 };
}

export interface IgProfile { igUserId: string; username: string; name?: string; pictureUrl?: string }

export async function fetchMe(token: string): Promise<IgProfile> {
  const q = new URLSearchParams({ fields: 'user_id,username,name,profile_picture_url', access_token: token });
  const me = await call<{ user_id?: string; id: string; username: string; name?: string; profile_picture_url?: string }>(`${GRAPH}/${VERSION}/me?${q}`);
  return { igUserId: String(me.user_id || me.id), username: me.username, name: me.name || undefined, pictureUrl: me.profile_picture_url || undefined };
}

/** Akkauntni ilova webhook'iga obuna qilish (Direct xabarlari va izohlar) */
export async function subscribeWebhooks(token: string): Promise<void> {
  const q = new URLSearchParams({ subscribed_fields: 'messages,comments', access_token: token });
  await call(`${GRAPH}/${VERSION}/me/subscribed_apps?${q}`, { method: 'POST' });
}

export async function unsubscribeWebhooks(token: string): Promise<void> {
  const q = new URLSearchParams({ access_token: token });
  await call(`${GRAPH}/${VERSION}/me/subscribed_apps?${q}`, { method: 'DELETE' });
}

function jsonPost(token: string, body: unknown): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) };
}

/** Direct xabar (mijoz oxirgi 24 soatda yozgan bo'lishi shart). Qaytadi — xabar id (mid) */
export async function sendText(token: string, igsid: string, text: string): Promise<string | undefined> {
  const r = await call<{ message_id?: string }>(`${GRAPH}/${VERSION}/me/messages`, jsonPost(token, { recipient: { id: igsid }, message: { text: text.slice(0, 1000) } }));
  return r.message_id;
}

/** Izohga «private reply» — izoh egasiga Direct'da bitta xabar (izohdan 7 kun ichida) */
export async function sendPrivateReply(token: string, commentId: string, text: string): Promise<string | undefined> {
  const r = await call<{ message_id?: string }>(`${GRAPH}/${VERSION}/me/messages`, jsonPost(token, { recipient: { comment_id: commentId }, message: { text: text.slice(0, 1000) } }));
  return r.message_id;
}

/** Izohga ochiq javob (post ostida) */
export async function replyToComment(token: string, commentId: string, text: string): Promise<void> {
  const q = new URLSearchParams({ message: text.slice(0, 300) });
  await call(`${GRAPH}/${VERSION}/${encodeURIComponent(commentId)}/replies?${q}`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
}

/** Mijoz profili (u yozgandan keyin ochiladi). Xatoda — bo'sh */
export async function fetchUserProfile(token: string, igsid: string): Promise<{ username?: string; name?: string; pictureUrl?: string }> {
  try {
    const q = new URLSearchParams({ fields: 'name,username,profile_pic' });
    const p = await call<{ name?: string; username?: string; profile_pic?: string }>(`${GRAPH}/${VERSION}/${encodeURIComponent(igsid)}?${q}`, { headers: { authorization: `Bearer ${token}` } });
    return { username: p.username, name: p.name, pictureUrl: p.profile_pic };
  } catch {
    return {};
  }
}

/** Post matni (izohga javobda AI qaysi tovar ekanini tushunishi uchun). Xatoda — bo'sh */
export async function fetchMediaCaption(token: string, mediaId: string): Promise<string> {
  try {
    const q = new URLSearchParams({ fields: 'caption' });
    const m = await call<{ caption?: string }>(`${GRAPH}/${VERSION}/${encodeURIComponent(mediaId)}?${q}`, { headers: { authorization: `Bearer ${token}` } });
    return (m.caption || '').slice(0, 500);
  } catch {
    return '';
  }
}
