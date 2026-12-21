'use server';

import { revalidatePath } from 'next/cache';
import { Types } from 'mongoose';
import { z } from 'zod';
import { getTenantPermSession } from '@/lib/tenantSession';
import { featureDisabledError } from '@/lib/featureAction';
import { recordAudit } from '@/lib/audit';
import { recordCashFlow } from '@/lib/cashFlowEntry';
import { loadCashFlowLocks } from '@/lib/cashFlowLock';
import { ensureMoneyAccounts } from '@/lib/kassaBank';
import { TRANSFER_CATEGORY } from '@/lib/models/tenant/FinanceCategory';
import { formToObject, parseInput, zId, zMoney, zOneOf, zOptId, zReqText, zText } from '@/lib/validation';
import { fmtMoney } from '@/lib/format';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';

type State = { error?: string; success?: string } | null;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function revalidateMoney() {
  revalidatePath('/app/finance/kassa-bank');
  revalidatePath('/app/finance');
  revalidatePath('/app/finance/state');
  revalidatePath('/app/finance/kunlik');
  revalidatePath('/app/kassa');
  revalidatePath('/app/shifts');
}

/** Kassa / bank sessiyasi: egasi + «Kirim-Chiqim» va «Kassa / bank» modullari */
async function kbSession() {
  const s = await getTenantPermSession('kirimChiqim.manage');
  if (!s.features.kirimChiqim) return { denied: await featureDisabledError('kirimChiqim') } as const;
  if (!s.features.kassaBank) return { denied: await featureDisabledError('kassaBank') } as const;
  return { s } as const;
}

/**
 * Forma sanasi (YYYY-MM-DD) → yozuv vaqti: bugun — hozir; o'tgan kun — o'sha kunning hozirgi soati
 * (kun ichidagi tartib saqlansin). Kelajak — null.
 */
function entryTime(day: string): Date | null {
  const now = new Date();
  if (!day) return now;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds());
  if (Number.isNaN(at.getTime()) || at.getMonth() !== m - 1) return null;
  if (at.getTime() > now.getTime() + 60_000) return null;
  if (at.toDateString() === now.toDateString()) return now;
  return at;
}

/** Yangi kirim / chiqim / perekit (Kassa / bank formasi) */
export async function createKbEntryAction(_prev: State, formData: FormData): Promise<State> {
  const r = await kbSession();
  if ('denied' in r) return r.denied ?? null;
  const { user, CashFlow, Branch, FinanceCategory, CashShift, Sale, MoneyAccount, Supplier, GoodsReceipt } = r.s;
  const d = await getDict();
  const k = d.sales.kb.form;
  const m = d.sales.actions;

  const parsed = parseInput(z.object({
    mode: zOneOf(['income', 'expense', 'transfer'] as const, m.badType),
    date: zText(10),
    accountId: zId(k.badAccount),
    toAccountId: zOptId(k.badAccount),
    amount: zMoney(m.badAmount, { min: 1 }),
    category: zText(60),
    subCategory: zText(60),
    supplier: zText(120),
    goodsReceiptId: zOptId(d.common.invalidInput),
    counterparty: zText(120),
    note: zText(300, d.common.tooLong),
    branchId: zOptId(d.sales.fin.branch),
  }), formToObject(formData), m.badAmount);
  if (!parsed.ok) return { error: parsed.error };
  const p = parsed.data;

  const at = entryTime(p.date);
  if (!at) return { error: k.badDate };

  await ensureMoneyAccounts(MoneyAccount);
  const acc = await MoneyAccount.findOne({ _id: p.accountId, active: true }).lean();
  if (!acc) return { error: k.badAccount };
  const isCash = acc.system === 'cash';

  // Filial faqat Naqd uchun (naqd kassa filial bo'yicha); boshqa hisobda — e'tiborsiz
  let branchId: string | undefined;
  if (isCash && p.branchId) {
    if (!(await Branch.exists({ _id: p.branchId, active: true }))) return { error: d.sales.fin.branch };
    branchId = p.branchId;
  }

  /* ── Perekit: ikki yozuv (chiqim + kirim) bitta transferId bilan ── */
  if (p.mode === 'transfer') {
    if (!p.toAccountId) return { error: k.badAccount };
    if (p.toAccountId === p.accountId) return { error: k.sameAccount };
    const to = await MoneyAccount.findOne({ _id: p.toAccountId, active: true }).lean();
    if (!to) return { error: k.badAccount };
    const transferId = new Types.ObjectId();
    const description = p.note || `${acc.name} → ${to.name}`;
    const base = { amount: p.amount, description, recordedBy: user.username, category: TRANSFER_CATEGORY, transferId, createdAt: at };
    try {
      const [out] = await CashFlow.create([
        { ...base, type: 'expense', ...(isCash ? (branchId ? { branchId } : {}) : { accountId: acc._id }) },
        { ...base, type: 'income', ...(to.system === 'cash' ? (branchId ? { branchId } : {}) : { accountId: to._id }) },
      ]);
      await recordAudit(user, {
        action: 'finance.transfer',
        entity: 'finance',
        entityId: String(out._id),
        summary: `Perekit: ${acc.name} → ${to.name} · ${fmtMoney(p.amount)} so'm${p.note ? ` — ${p.note}` : ''}`,
        meta: { from: acc.name, to: to.name, amount: p.amount, transferId: String(transferId) },
      });
    } catch {
      return { error: m.saveFailed };
    }
    revalidateMoney();
    return { success: tr(k.saved, { sum: fmtMoney(p.amount) }) };
  }

  /* ── Kirim / chiqim ── */
  const type = p.mode;
  const cat = p.category ? await FinanceCategory.findOne({ name: p.category, type, active: true, system: { $ne: true } }).lean() : null;
  if (!cat) return { error: d.sales.fin.badCategory };
  const subs = cat.subs ?? [];
  if (p.subCategory && !subs.includes(p.subCategory)) return { error: k.badSub };
  if (subs.length && !p.subCategory) return { error: k.subRequired };

  // Yetkazib beruvchi — nomi bo'yicha (ro'yxatdan tanlangan); topilmasa — matn kontragent sifatida qoladi
  let supplierId: string | undefined;
  let counterparty = p.counterparty;
  if (type === 'expense' && p.supplier) {
    const sup = await Supplier.findOne({ name: new RegExp(`^${escapeRe(p.supplier)}$`, 'i') }).select('name').lean();
    if (sup) supplierId = String(sup._id);
    counterparty = sup?.name ?? p.supplier;
  }
  let goodsReceiptId: string | undefined;
  if (type === 'expense' && p.goodsReceiptId) {
    if (!(await GoodsReceipt.exists({ _id: p.goodsReceiptId }))) return { error: d.common.invalidInput };
    goodsReceiptId = p.goodsReceiptId;
  }
  const extra = { subCategory: p.subCategory || undefined, counterparty: counterparty || undefined, supplierId, goodsReceiptId };

  if (isCash) {
    // Naqd — umumiy yo'l (smena, filial, audit; lib/cashFlowEntry)
    const res = await recordCashFlow({ CashFlow, Branch, FinanceCategory, CashShift, Sale }, user, {
      type, amount: p.amount, category: cat.name, description: p.note, branchId, source: 'kassaBank', at, extra,
    });
    if (!res.ok) {
      if (res.error.code === 'opTooMuch') return { error: tr(d.sales.shifts.opTooMuch, { v: fmtMoney(res.error.current) }) };
      if (res.error.code === 'badCategory') return { error: d.sales.fin.badCategory };
      return { error: m.saveFailed };
    }
  } else {
    try {
      const entry = await CashFlow.create({
        type, amount: p.amount, description: p.note || cat.name, recordedBy: user.username,
        category: cat.name, accountId: acc._id, createdAt: at,
        ...Object.fromEntries(Object.entries(extra).filter(([, v]) => !!v)),
      });
      await recordAudit(user, {
        action: type === 'income' ? 'finance.income' : 'finance.expense',
        entity: 'finance',
        entityId: String(entry._id),
        summary: `${type === 'income' ? 'Kirim' : 'Chiqim'} (${cat.name}${p.subCategory ? ` / ${p.subCategory}` : ''}): ${fmtMoney(p.amount)} so'm · ${acc.name}${counterparty ? ` · ${counterparty}` : ''}${p.note ? ` — ${p.note}` : ''} [kassaBank]`,
        meta: { type, amount: p.amount, category: cat.name, accountId: String(acc._id), source: 'kassaBank' },
      });
    } catch {
      return { error: m.saveFailed };
    }
  }
  revalidateMoney();
  return { success: tr(k.saved, { sum: fmtMoney(p.amount) }) };
}

/** Yozuvni bekor qilish (soft-delete + sabab). Perekit — ikkala tomoni. Tizim yozuvlari — yo'q */
export async function cancelKbEntryAction(_prev: State, formData: FormData): Promise<State> {
  const r = await kbSession();
  if ('denied' in r) return r.denied ?? null;
  const { user, CashFlow, CashShift, PieceworkEntry } = r.s;
  const d = await getDict();
  const parsed = parseInput(z.object({
    entryId: zId(d.common.invalidInput),
    reason: zReqText(300, d.sales.kb.cancelReason, d.common.tooLong),
  }), formToObject(formData), d.common.invalidInput);
  if (!parsed.ok) return { error: parsed.error };

  const target = await CashFlow.findById(parsed.data.entryId).lean();
  if (!target) return { error: d.common.invalidInput };
  const group = target.transferId ? await CashFlow.find({ transferId: target.transferId }).lean() : [target];
  const locks = await loadCashFlowLocks({ CashShift, PieceworkEntry }, group);
  if (locks.size) return { error: d.sales.fin.lock[[...locks.values()][0]] };

  const now = new Date();
  await CashFlow.updateMany(
    { _id: { $in: group.map((g) => g._id) }, deletedAt: null },
    { $set: { deletedAt: now, deletedBy: user.username, cancelReason: parsed.data.reason } },
  );
  await recordAudit(user, {
    action: 'finance.delete',
    entity: 'finance',
    entityId: String(target._id),
    summary: `${target.transferId ? 'Perekit' : target.type === 'income' ? 'Kirim' : 'Chiqim'} bekor qilindi: ${fmtMoney(target.amount)} so'm — ${target.description}. Sabab: ${parsed.data.reason}`,
    meta: { amount: target.amount, reason: parsed.data.reason, entries: group.length },
  });
  revalidateMoney();
  return { success: d.sales.kb.cancelled };
}

/* ───────────── Sub manba ───────────── */

export async function addFinanceSubAction(rawCategory: string, rawType: string, rawName: string): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  const r = await kbSession();
  if ('denied' in r) return { ok: false, error: r.denied?.error ?? '' };
  const { FinanceCategory } = r.s;
  const d = await getDict();
  const name = String(rawName ?? '').trim().slice(0, 60);
  if (!name) return { ok: false, error: d.sales.kb.form.newName };
  const type = rawType === 'income' ? 'income' : 'expense';
  const cat = await FinanceCategory.findOne({ name: String(rawCategory ?? ''), type, active: true, system: { $ne: true } }).lean();
  if (!cat) return { ok: false, error: d.sales.fin.badCategory };
  const existing = (cat.subs ?? []).find((s) => s.toLowerCase() === name.toLowerCase());
  if (existing) return { ok: true, name: existing };
  await FinanceCategory.updateOne({ _id: cat._id }, { $addToSet: { subs: name } });
  revalidatePath('/app/finance/kassa-bank');
  return { ok: true, name };
}

export async function removeFinanceSubAction(rawCategory: string, rawType: string, rawName: string): Promise<{ ok: boolean; message?: string }> {
  const r = await kbSession();
  if ('denied' in r) return { ok: false, message: r.denied?.error };
  const { FinanceCategory } = r.s;
  const type = rawType === 'income' ? 'income' : 'expense';
  // Yozuvlardagi sub manba matni o'zgarmaydi — faqat ro'yxatdan olinadi
  await FinanceCategory.updateOne({ name: String(rawCategory ?? ''), type }, { $pull: { subs: String(rawName ?? '') } });
  revalidatePath('/app/finance/kassa-bank');
  return { ok: true };
}

/* ───────────── Hisoblar ───────────── */

export async function addMoneyAccountAction(_prev: State, formData: FormData): Promise<State> {
  const r = await kbSession();
  if ('denied' in r) return r.denied ?? null;
  const { user, MoneyAccount } = r.s;
  const d = await getDict();
  const a = d.sales.kb.accounts;
  const parsed = parseInput(z.object({
    name: zReqText(60, a.name, d.common.tooLong),
    openingBalance: zMoney(d.sales.actions.badAmount, { optional: true }),
  }), formToObject(formData), d.common.invalidInput);
  if (!parsed.ok) return { error: parsed.error };
  const { name, openingBalance } = parsed.data;
  if (await MoneyAccount.exists({ name: new RegExp(`^${escapeRe(name)}$`, 'i') })) return { error: a.exists };
  try {
    const count = await MoneyAccount.countDocuments();
    const acc = await MoneyAccount.create({ name, kind: 'bank', openingBalance, active: true, order: 10 + count });
    await recordAudit(user, {
      action: 'finance.account', entity: 'finance', entityId: String(acc._id),
      summary: `Hisob qo'shildi: ${name} · boshlang'ich qoldiq ${fmtMoney(openingBalance)} so'm`,
      meta: { name, openingBalance },
    });
  } catch (e) {
    if ((e as { code?: number }).code === 11000) return { error: a.exists };
    return { error: d.sales.actions.saveFailed };
  }
  revalidatePath('/app/finance/kassa-bank');
  revalidatePath('/app/finance/kassa-bank/hisoblar');
  return { success: tr(a.added, { name }) };
}

export async function updateMoneyAccountAction(_prev: State, formData: FormData): Promise<State> {
  const r = await kbSession();
  if ('denied' in r) return r.denied ?? null;
  const { user, MoneyAccount } = r.s;
  const d = await getDict();
  const a = d.sales.kb.accounts;
  const parsed = parseInput(z.object({
    accountId: zId(d.common.invalidInput),
    name: zReqText(60, a.name, d.common.tooLong),
    openingBalance: zMoney(d.sales.actions.badAmount, { optional: true }),
    active: zText(5),
  }), formToObject(formData), d.common.invalidInput);
  if (!parsed.ok) return { error: parsed.error };
  const { accountId, name, openingBalance } = parsed.data;
  const acc = await MoneyAccount.findById(accountId).lean();
  if (!acc) return { error: d.common.invalidInput };
  if (await MoneyAccount.exists({ _id: { $ne: acc._id }, name: new RegExp(`^${escapeRe(name)}$`, 'i') })) return { error: a.exists };
  // Naqd — tizim hisobi: nomi o'zgaradi, boshlang'ich qoldiq yo'q, o'chirilmaydi
  const active = acc.system === 'cash' ? true : parsed.data.active !== '0';
  await MoneyAccount.updateOne({ _id: acc._id }, { $set: { name, active, openingBalance: acc.system === 'cash' ? 0 : openingBalance } });
  await recordAudit(user, {
    action: 'finance.account', entity: 'finance', entityId: String(acc._id),
    summary: `Hisob o'zgartirildi: ${acc.name} → ${name} · qoldiq ${fmtMoney(openingBalance)} · ${active ? 'faol' : 'nofaol'}`,
    meta: { name, openingBalance, active },
  });
  revalidatePath('/app/finance/kassa-bank');
  revalidatePath('/app/finance/kassa-bank/hisoblar');
  return { success: a.updated };
}
