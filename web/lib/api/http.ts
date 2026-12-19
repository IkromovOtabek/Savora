import { NextResponse } from 'next/server';
import { Types } from 'mongoose';
import type { z } from 'zod';

/**
 * REST API v1 javob formati (docs/API_V1.md):
 *   muvaffaqiyat — `{ data, nextCursor? }` (ro'yxat) yoki `{ data }`
 *   xato        — `{ error: { code, message, details? } }` + mos HTTP holat
 */
export type ApiErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'insufficient_scope'
  | 'org_suspended'
  | 'org_expired'
  | 'rate_limited'
  | 'invalid_request'
  | 'not_found'
  | 'unprocessable'
  | 'internal';

const STATUS: Record<ApiErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  insufficient_scope: 403,
  org_suspended: 403,
  org_expired: 402,
  rate_limited: 429,
  invalid_request: 400,
  not_found: 404,
  unprocessable: 422,
  internal: 500,
};

export class ApiError extends Error {
  constructor(public code: ApiErrorCode, message: string, public details?: unknown) {
    super(message);
  }
}

export function apiError(code: ApiErrorCode, message: string, details?: unknown, headers?: Record<string, string>): NextResponse {
  const res = NextResponse.json({ error: { code, message, ...(details !== undefined ? { details } : {}) } }, { status: STATUS[code] });
  res.headers.set('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers ?? {})) res.headers.set(k, v);
  return res;
}

export function apiOk(body: unknown, status = 200, headers?: Record<string, string>): NextResponse {
  const res = NextResponse.json(body, { status });
  res.headers.set('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers ?? {})) res.headers.set(k, v);
  return res;
}

/** zod xatolari → `details` (maydon yo'li + xabar) */
export function zodDetails(err: z.ZodError): { path: string; message: string }[] {
  return err.issues.slice(0, 20).map((i) => ({ path: i.path.join('.') || '(root)', message: i.message }));
}

/** URL query → zod sxemasi; xato bo'lsa ApiError */
export function parseQuery<S extends z.ZodType>(schema: S, url: URL): z.output<S> {
  const obj: Record<string, string> = {};
  for (const [k, v] of url.searchParams) if (!(k in obj)) obj[k] = v;
  const r = schema.safeParse(obj);
  if (!r.success) throw new ApiError('invalid_request', "So'rov parametrlari noto'g'ri", zodDetails(r.error));
  return r.data;
}

export async function parseBody<S extends z.ZodType>(schema: S, req: Request): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ApiError('invalid_request', "So'rov tanasi yaroqli JSON emas");
  }
  const r = schema.safeParse(body);
  if (!r.success) throw new ApiError('invalid_request', "So'rov tanasi noto'g'ri", zodDetails(r.error));
  return r.data;
}

// ── Kursor (sahifalash) ─────────────────────────────────────────────────────
// Tartib: (vaqt, _id) o'sish bo'yicha — yangi yozuvlar qo'shilsa ham sahifalar siljimaydi.
// Kursor — base64url(«<ms>.<id>»): mijoz uchun shaffof, o'zgartirilsa — invalid_request.

export function encodeCursor(at: Date, id: Types.ObjectId | string): string {
  return Buffer.from(`${new Date(at).getTime()}.${String(id)}`).toString('base64url');
}

export function decodeCursor(cursor: string): { at: Date; id: Types.ObjectId } {
  const raw = Buffer.from(cursor, 'base64url').toString('utf8');
  const m = /^(\d{1,15})\.([a-f0-9]{24})$/.exec(raw);
  if (!m) throw new ApiError('invalid_request', "cursor noto'g'ri");
  return { at: new Date(Number(m[1])), id: new Types.ObjectId(m[2]) };
}

/** Kursordan keyingi yozuvlar sharti (field — sana maydoni) */
export function afterCursor(field: string, cursor?: string): Record<string, unknown> {
  if (!cursor) return {};
  const c = decodeCursor(cursor);
  return { $or: [{ [field]: { $gt: c.at } }, { [field]: c.at, _id: { $gt: c.id } }] };
}

/** limit+1 yozuvdan sahifa va keyingi kursor */
export function page<T extends { _id: Types.ObjectId }>(rows: T[], limit: number, at: (row: T) => Date): { rows: T[]; nextCursor: string | null } {
  if (rows.length <= limit) return { rows, nextCursor: null };
  const out = rows.slice(0, limit);
  const last = out[out.length - 1];
  return { rows: out, nextCursor: encodeCursor(at(last), last._id) };
}
