/**
 * Restoran AI chat: egasi yoki menejer oddiy so'z bilan savol beradi («Kecha nega tushum past?»),
 * Claude javob uchun raqamni O'ZI o'ylab topmaydi — tayyor hisoblash asboblarini (tool use) chaqiradi,
 * asboblar esa restoran hisobotlari bilan bir xil funksiyalar (reports.ts, foodCost.ts) — joriy foydalanuvchi
 * huquqi va filiali bilan (filial xodimi faqat o'z filiali; tannarx — faqat `product.viewCost` bo'lsa).
 *
 * Maxfiylik: taom, xodim, stansiya va filial nomlari AI'ga yuborilishdan oldin yorliqqa almashtiriladi (x1, x2…),
 * jadval faqat serverda; javobdagi yorliqlar asl nomga qaytariladi. Savol matnining o'zi (foydalanuvchi yozgani)
 * o'zgarmaydi. Javob bilan «qanday hisoblandi» — chaqirilgan asboblar va davrlar qaytadi.
 *
 * Anthropic Messages API — SDK'siz, `fetch` (lib/ai/analyze.ts bilan bir xil sarlavhalar, model va server tomonidagi
 * `fallbacks`). Tool use sikli: stop_reason `tool_use` → asboblar → `tool_result` lar BITTA user xabarida → takror.
 * Assistent javobi (thinking bloklari bilan) o'zgartirilmasdan qaytariladi. Bir savolga ≤ MAX_STEPS so'rov.
 */
import type { RestaurantCtx } from '../restaurant/context';
import { parseReportRange, restaurantReport, type RestaurantReport } from '../restaurant/reports';
import { foodCostReport } from '../restaurant/foodCost';
import { aiConfigured, aiModel } from './analyze';

/** Bir do'kon uchun kuniga savollar (Counter `aichat:<kun>`) */
export const CHAT_DAILY_LIMIT = 40;
export const CHAT_QUESTION_MAX = 500;
const MAX_STEPS = 6;
const TIMEOUT_MS = 45_000;
const API_URL = 'https://api.anthropic.com/v1/messages';
export const FALLBACK_MODELS = new Set(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-opus-5', 'claude-fable-5-1', 'claude-fable-5-2']);

/* ───────────────────────────── yorliqlar (maxfiylik) ───────────────────────────── */

/** Nom → yorliq (x1, x2…) va teskarisi; jadval faqat shu so'rov davomida serverda */
export class Anonymizer {
  private toLabel = new Map<string, string>();
  private toName = new Map<string, string>();
  mask(name: string | null | undefined): string {
    const v = (name ?? '').trim();
    if (!v) return '';
    let l = this.toLabel.get(v);
    if (!l) {
      l = `x${this.toLabel.size + 1}`;
      this.toLabel.set(v, l);
      this.toName.set(l, v);
    }
    return l;
  }
  /** Javobdagi yorliqlarni asl nomga qaytaradi (noma'lum yorliq — o'zgarmaydi) */
  unmask(text: string): string {
    return text.replace(/\bx(\d{1,4})\b/g, (m) => this.toName.get(m) ?? m);
  }
}

/* ───────────────────────────── asboblar ───────────────────────────── */

const PERIOD = {
  type: 'object',
  properties: {
    period: { type: 'string', enum: ['today', 'yesterday', 'week', 'month', 'range'], description: "today — bugun, yesterday — kecha, week — oxirgi 7 kun, month — oxirgi 30 kun, range — from/to oralig'i" },
    from: { type: ['string', 'null'], description: 'range uchun boshlanish kuni, YYYY-MM-DD (aks holda null)' },
    to: { type: ['string', 'null'], description: 'range uchun oxirgi kun (kiradi), YYYY-MM-DD (aks holda null)' },
  },
  required: ['period', 'from', 'to'],
  additionalProperties: false,
} as const;

export const CHAT_TOOLS = [
  {
    name: 'restaurant_sales',
    description: "Davrdagi savdo: tushum, yopilgan buyurtmalar, o'rtacha chek, mehmonlar, kanallar (zal/saboy/QR) ulushi, eng ko'p sotilgan taomlar, soatlik yuklama va ofitsantlar bo'yicha tushum. Ikki davrni solishtirish uchun ikki marta chaqiring.",
    input_schema: PERIOD,
    strict: true,
  },
  {
    name: 'kitchen_speed',
    description: "Oshxona tezligi: taom yuborilgandan tayyor bo'lguncha va tayyordan stolga yetguncha vaqt (o'rtacha, mediana, 90%), stansiyalar va eng sekin taomlar.",
    input_schema: PERIOD,
    strict: true,
  },
  {
    name: 'voids',
    description: "Oshxonaga yuborilgandan keyin bekor qilingan taomlar: soni, summasi, pishgandan keyingi yo'qotish, kim bekor qilgani va sabablari.",
    input_schema: PERIOD,
    strict: true,
  },
  {
    name: 'food_cost',
    description: "Tannarx (food cost): sotilgan porsiyalar × texkarta bo'yicha tannarx ÷ tushum — jami, kategoriyalar va taomlar (zarariga yoki 40% dan yuqori). Tannarx joriy kelish narxlarida.",
    input_schema: PERIOD,
    strict: true,
  },
] as const;

type ToolName = (typeof CHAT_TOOLS)[number]['name'];
interface PeriodInput { period: string; from: string | null; to: string | null }

export interface ChatStep { tool: ToolName; period: string; from: string; to: string; ok: boolean }

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function rangeOf(input: PeriodInput) {
  const p = input.period === 'range' && DAY_RE.test(input.from ?? '') && DAY_RE.test(input.to ?? '')
    ? { from: input.from, to: input.to }
    : { p: ['today', 'yesterday', 'week', 'month'].includes(input.period) ? input.period : 'today' };
  return parseReportRange(p);
}

const mins = (ms: number | null | undefined) => (ms == null ? null : Math.round(ms / 6000) / 10);

/** Hisobot → AI uchun ixcham JSON (nomlar yorliqda) */
function salesJson(r: RestaurantReport, a: Anonymizer) {
  const s = r.sales;
  return {
    totals: { revenue: s.totals.revenue, orders: s.totals.orders, avgCheck: s.totals.avgCheck, guests: s.totals.guests, serviceCharge: s.totals.serviceCharge },
    channels: s.byChannel.map((c) => ({ type: c.type, orders: c.orders, revenue: c.revenue, sharePct: c.share })),
    topDishes: s.topDishes.slice(0, 10).map((x) => ({ dish: a.mask(x.name), qty: x.qty, revenue: x.revenue })),
    busyHours: s.hourly.filter((h) => h.orders > 0).map((h) => ({ hour: h.hour, orders: h.orders, revenue: h.revenue })),
    waiters: s.byWaiter.slice(0, 15).map((w) => ({ waiter: a.mask(w.name) || '(ofitsantsiz: kassa/QR)', orders: w.orders, revenue: w.revenue, avgCheck: w.avgCheck })),
    truncated: s.truncated,
  };
}

function kitchenJson(r: RestaurantReport, a: Anonymizer) {
  const k = r.kitchen;
  const st = (x: { count: number; avgMs: number | null; medianMs: number | null; p90Ms: number | null }) => ({ count: x.count, avgMin: mins(x.avgMs), medianMin: mins(x.medianMs), p90Min: mins(x.p90Ms) });
  return {
    prep: st(k.prep),
    delivery: st(k.delivery),
    byStation: k.byStation.map((s) => ({ station: a.mask(s.name) || '(stansiyasiz)', kind: s.kind, ...st(s.prep) })),
    slowestDishes: k.dishes.slice(0, 10).map((x) => ({ dish: a.mask(x.name), ...st(x.prep) })),
  };
}

function voidsJson(r: RestaurantReport, a: Anonymizer) {
  const v = r.voids;
  return {
    totals: v.totals,
    byStaff: v.byStaff.slice(0, 10).map((x) => ({ staff: a.mask(x.name), count: x.count, amount: x.amount, lossCount: x.lossCount, lossAmount: x.lossAmount })),
    // Sabab — xodim yozgan erkin matn; ism bo'lishi mumkinligi uchun yuborilmaydi, faqat bosqich va taom
    recent: v.rows.slice(0, 20).map((x) => ({ dish: a.mask(x.name), qty: x.qty, amount: x.amount, stage: x.stage, hasReason: !!x.reason })),
  };
}

/** Bitta asbob: natija (JSON matn) — xato bo'lsa ham matn (is_error) */
export async function runChatTool(ctx: RestaurantCtx, name: string, raw: unknown, a: Anonymizer): Promise<{ content: string; isError: boolean; step: ChatStep | null }> {
  const input = (raw ?? {}) as PeriodInput;
  if (!CHAT_TOOLS.some((t) => t.name === name) || typeof input.period !== 'string') {
    return { content: 'Noma\'lum asbob yoki noto\'g\'ri kirish.', isError: true, step: null };
  }
  const range = rangeOf(input);
  const step: ChatStep = { tool: name as ToolName, period: range.period, from: range.fromDay, to: range.toDay, ok: false };
  const meta = { period: range.period, from: range.fromDay, to: range.toDay };
  if (name === 'food_cost') {
    const r = await foodCostReport(ctx, { from: range.from, to: range.to });
    if (!r.ok) return { content: r.error, isError: true, step };
    step.ok = true;
    const f = r.data;
    return {
      content: JSON.stringify({ ...meta, foodCostPct: f.pct, revenue: f.revenue, cost: f.cost, unknownRecipeDishes: f.unknownCount, unknownRevenue: f.unknownRevenue,
        byCategory: f.byCategory.map((c) => ({ category: c.name ? a.mask(c.name) : '(kategoriyasiz)', revenue: c.revenue, cost: c.cost, pct: c.pct })),
        dishes: f.rows.slice(0, 25).map((x) => ({ dish: a.mask(x.name), qty: x.qty, revenue: x.revenue, unitCost: x.unitCost, pct: x.pct, flag: x.flag })) }),
      isError: false, step,
    };
  }
  const r = await restaurantReport(ctx, { from: range.from, to: range.to });
  if (!r.ok) return { content: r.error, isError: true, step };
  step.ok = true;
  const body = name === 'restaurant_sales' ? salesJson(r.data, a) : name === 'kitchen_speed' ? kitchenJson(r.data, a) : voidsJson(r.data, a);
  return { content: JSON.stringify({ ...meta, ...body }), isError: false, step };
}

/* ───────────────────────────── sikl ───────────────────────────── */

export function chatSystemPrompt(today: string, canCost: boolean): string {
  return `Siz restoran/kafe egasi va menejeri uchun tahlilchisiz. Bugun: ${today} (Toshkent vaqti).
Raqamlarni faqat asboblar natijasidan oling — hech qachon taxmin qilmang yoki o'ylab topmang. Kerakli ma'lumot asboblarda bo'lmasa, shuni ochiq ayting.
Savol davri aniq bo'lmasa — «bugun» deb oling va javobda qaysi davr ekanini yozing. Solishtirish kerak bo'lsa — asbobni ikki davr bilan chaqiring.
Nomlar (taom, xodim, stansiya, kategoriya) x1, x2 kabi yorliqlarda keladi — javobda ham aynan shu yorliqlarni yozing, ularni o'zgartirmang va tushuntirmang.
Summalar so'mda. Javob qisqa: 2–6 gap yoki qisqa ro'yxat, kerak bo'lsa bitta amaliy tavsiya. Javob tili — savol tili (o'zbek yoki rus).${canCost ? '' : '\nfood_cost asbobi bu foydalanuvchiga yopiq — tannarx so\'ralsa, huquq yo\'qligini ayting.'}`;
}

export type Block = { type: string; [k: string]: unknown };
export interface ApiResponse { model?: string; stop_reason?: string; content?: Block[]; error?: { type?: string; message?: string } }

export type ChatFailReason = 'no_key' | 'refusal' | 'max_tokens' | 'timeout' | 'network' | 'too_many_steps' | `http_${string}`;
export type ChatOutcome =
  | { ok: true; answer: string; steps: ChatStep[]; model: string }
  | { ok: false; reason: ChatFailReason };

/** Anthropic Messages API chaqiruvi (lib/instagram/aiSeller.ts ham ishlatadi) */
export async function callApi(body: Record<string, unknown>, key: string, withFallback: boolean): Promise<ApiResponse | { failed: string }> {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  if (withFallback) headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(API_URL, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal, cache: 'no-store' });
    const data = (await res.json().catch(() => null)) as ApiResponse | null;
    if (!res.ok || !data) return { failed: `http_${res.status}${data?.error?.type ? `:${data.error.type}` : ''}` };
    return data;
  } catch (e) {
    return { failed: (e as { name?: string })?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export async function askRestaurantAi(ctx: RestaurantCtx, question: string, today: string): Promise<ChatOutcome> {
  const key = (process.env.ANTHROPIC_API_KEY || '').trim();
  if (!aiConfigured() || !key) return { ok: false, reason: 'no_key' };
  const model = aiModel();
  const withFallback = FALLBACK_MODELS.has(model);
  const canCost = ctx.perms.has('product.viewCost');
  const tools = CHAT_TOOLS.filter((t) => canCost || t.name !== 'food_cost');
  const a = new Anonymizer();
  const steps: ChatStep[] = [];
  const messages: { role: 'user' | 'assistant'; content: string | Block[] }[] = [{ role: 'user', content: question }];

  for (let i = 0; i < MAX_STEPS; i++) {
    const out = await callApi({
      model,
      max_tokens: 4000,
      system: chatSystemPrompt(today, canCost),
      tools,
      // Chat — tez javob: past effort (asboblar raqamni hisoblaydi, model faqat tushuntiradi)
      ...(model.startsWith('claude-haiku') ? {} : { output_config: { effort: 'low' } }),
      messages,
      ...(withFallback ? { fallbacks: 'default' } : {}),
    }, key, withFallback);
    if ('failed' in out) return { ok: false, reason: out.failed as ChatFailReason };
    const content = out.content ?? [];
    if (out.stop_reason === 'refusal') return { ok: false, reason: 'refusal' };
    if (out.stop_reason === 'max_tokens') return { ok: false, reason: 'max_tokens' };
    if (out.stop_reason === 'tool_use') {
      // Assistent javobi (thinking bloklari bilan) o'zgarmasdan tarixga
      messages.push({ role: 'assistant', content });
      const uses = content.filter((b) => b.type === 'tool_use') as (Block & { id: string; name: string; input: unknown })[];
      const results = await Promise.all(uses.map(async (u) => {
        const r = await runChatTool(ctx, u.name, u.input, a).catch(() => ({ content: 'Hisoblashda xato.', isError: true, step: null }));
        if (r.step) steps.push(r.step);
        return { type: 'tool_result', tool_use_id: u.id, content: r.content, ...(r.isError ? { is_error: true } : {}) };
      }));
      // Barcha natijalar — bitta user xabarida
      messages.push({ role: 'user', content: results });
      continue;
    }
    const text = content.filter((b) => b.type === 'text').map((b) => String(b.text ?? '')).join('').trim();
    return { ok: true, answer: a.unmask(text), steps, model: out.model || model };
  }
  return { ok: false, reason: 'too_many_steps' };
}
