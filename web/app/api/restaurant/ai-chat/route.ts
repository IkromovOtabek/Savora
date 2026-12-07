import { NextResponse } from 'next/server';
import { z } from 'zod';
import { readJsonInput } from '@/lib/validation';
import { restaurantCtxFromApi } from '@/lib/restaurant/session';
import { getTenantModels } from '@/lib/tenantDb';
import { consumeDailySlot } from '@/lib/ai/report';
import { dayKey } from '@/lib/ai/snapshot';
import { CHAT_DAILY_LIMIT, CHAT_QUESTION_MAX, askRestaurantAi } from '@/lib/ai/chat';
import { aiConfigured } from '@/lib/ai/analyze';
import { tashkentDayKey } from '@/lib/period';
import { logError } from '@/lib/logger';
import { noStore } from '../_shared';

// Tool use sikli — bir necha so'rov (har biri ≤ 45 s)
export const maxDuration = 120;

/**
 * Restoran AI chat (lib/ai/chat.ts): { question } → { answer, steps, used, limit }.
 * Modul `tables` + huquq `reports.view`; asboblar joriy foydalanuvchi huquqi va filiali bilan ishlaydi.
 * Kunlik limit — do'kon bo'yicha (Counter `aichat:<kun>`), faqat AI chaqirilganda sarflanadi.
 */
export async function POST(req: Request) {
  const ctx = await restaurantCtxFromApi();
  if (ctx instanceof NextResponse) return ctx;
  const t = ctx.d.restaurant.aiChat.errors;
  if (!ctx.features.tables) return NextResponse.json({ error: ctx.d.restaurant.errors.moduleOff, code: 'moduleOff' }, { status: 403 });
  if (!ctx.perms.has('reports.view')) return NextResponse.json({ error: ctx.d.restaurant.errors.noPermission, code: 'noPermission' }, { status: 403 });
  const schema = z.object({ question: z.string().trim().min(1, t.empty).max(CHAT_QUESTION_MAX, t.tooLong) });
  const b = await readJsonInput(req, schema, { badJson: t.empty, fallback: t.empty });
  if (!b.ok) return NextResponse.json({ error: b.error, code: 'badInput' }, { status: 400 });
  if (!aiConfigured()) return NextResponse.json({ error: t.noKey, code: 'noKey' }, { status: 503 });

  const { conn } = await getTenantModels(ctx.user.dbName!);
  const day = dayKey();
  if (!(await consumeDailySlot(conn, day, CHAT_DAILY_LIMIT, 'aichat'))) {
    return NextResponse.json({ error: t.limit, code: 'limit' }, { status: 429 });
  }
  const out = await askRestaurantAi(ctx, b.data.question, tashkentDayKey(new Date()));
  const used = ((await conn.collection('counters').findOne({ _id: `aichat:${day}` as never }))?.seq as number | undefined) ?? 0;
  if (!out.ok) {
    if (out.reason !== 'refusal') logError('restaurant ai chat', new Error(out.reason), { dbName: ctx.user.dbName });
    return NextResponse.json({ error: out.reason === 'refusal' ? t.refusal : t.failed, code: out.reason, used, limit: CHAT_DAILY_LIMIT }, { status: 502 });
  }
  return noStore(NextResponse.json({ answer: out.answer, steps: out.steps, used, limit: CHAT_DAILY_LIMIT }));
}
