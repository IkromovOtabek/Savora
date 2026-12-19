'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getTenantSession } from '@/lib/tenantSession';
import { checkPermission, userCan } from '@/lib/permissionGuard';
import { recordAudit } from '@/lib/audit';
import { fmtMoney } from '@/lib/format';
import { getDict } from '@/lib/i18n/server';
import {
  CUSTOMER_BATCH_SIZE,
  DEBT_DUE_DAYS_MAX,
  markPhoneDuplicates,
  parseCustomerRow,
  type RawCustomerRow,
} from '@/lib/customerImport';
import { importCustomerRows, type CustomerImportResult } from '@/lib/customerImportOps';

export type CustomerImportBatchResult = { ok: true; results: CustomerImportResult[] } | { ok: false; error: string };

const cellSchema = z.union([z.string().max(2000), z.number().finite()]);
const inputSchema = z.object({
  dryRun: z.boolean().optional(),
  dueDays: z.number().int().min(1).max(DEBT_DUE_DAYS_MAX),
  rows: z.array(z.object({
    line: z.number().int().min(1).max(1_000_000),
    values: z.record(z.string().max(32), cellSchema),
  })).min(1).max(CUSTOMER_BATCH_SIZE),
});

/**
 * Mijozlar (va boshlang'ich qarzlar) importining bitta bo'lagi. Qatorlar serverda qayta tekshiriladi.
 * Qarz — daftar yozuvi (kassasiz), faqat «Daftar» moduli yoqiq va huquq bo'lsa (lib/customerImportOps.ts izohi).
 */
export async function importCustomersBatchAction(input: { rows: RawCustomerRow[]; dueDays: number; dryRun?: boolean }): Promise<CustomerImportBatchResult> {
  const { user, features, Customer, LedgerEntry } = await getTenantSession();
  { const denied = await checkPermission(user, 'customers.manage'); if (denied) return { ok: false, error: denied.error ?? '' }; }
  const d = await getDict();
  const t = d.importer.customers;

  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: d.importer.msg.batchInvalid };
  const { rows, dueDays } = parsed.data;
  const dryRun = !!parsed.data.dryRun;
  const debts = !!features.daftar && (await userCan(user, 'daftar.manage'));

  const checked = markPhoneDuplicates(rows.map((r) => parseCustomerRow(r as RawCustomerRow)));
  const valid = checked.flatMap((c) => (c.ok ? [c.row] : []));
  const done = valid.length
    ? await importCustomerRows({ Customer, LedgerEntry }, user, valid, { dryRun, debts, dueDays, debtNote: t.debtNote })
    : [];
  const byLine = new Map(done.map((r) => [r.line, r]));
  const results: CustomerImportResult[] = checked.map((c) => (c.ok ? byLine.get(c.row.line)! : { line: c.line, status: 'error', reason: 'invalid' }));

  if (dryRun) return { ok: true, results };

  const created = results.filter((r) => r.status === 'created').length;
  const debtRows = results.filter((r) => r.debt === 'created');
  const debtSum = debtRows.reduce((s, r) => s + (r.debtAmount ?? 0), 0);
  if (created || debtRows.length) {
    await recordAudit(user, {
      action: 'customer.import',
      entity: 'customer',
      summary: `Excel import: ${created} ta yangi mijoz, ${debtRows.length} ta boshlang'ich qarz (${fmtMoney(debtSum)} so'm)`,
      meta: { created, debts: debtRows.length, debtSum, lines: [rows[0].line, rows[rows.length - 1].line] },
    });
    revalidatePath('/app/customers');
    if (debtRows.length) revalidatePath('/app/daftar');
  }
  return { ok: true, results };
}
