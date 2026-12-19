import { Types } from 'mongoose';
import { normalizePhone } from './sms';
import { phoneTailPattern } from './daftarOps';
import { debtDueDate, phoneKey, type ParsedCustomerRow } from './customerImport';
import type { SessionUser } from './session';
import type { getTenantModels } from './tenantDb';

/**
 * Mijozlar va boshlang'ich qarzlar importi — bitta bo'lak (server action: app/actions/customerImport.ts).
 *
 * Mijoz telefon bo'yicha topiladi (oxirgi 9 raqam — eski yozuvlar erkin formatda); topilsa — o'zgartirilmaydi.
 * Bir raqam bir nechta mijozda (aniq moslik yo'q) — qator o'tkaziladi, qarz kimga tegishli ekani noaniq.
 *
 * BOSHLANG'ICH QARZ qanday yoziladi (pul hisobi to'g'ri qolishi uchun):
 *   - Sotuv (Sale) EMAS: sotuv tushum, foyda va kassa hisobotlariga kiradi — ko'chirilgan qarz esa o'sha dasturdagi
 *     eski sotuv, Savora'da tushum ham, kassa harakati ham emas.
 *   - Daftar yozuvi (LedgerEntry, «qarz berdim», `openingImport: true`) — kassasiz (CashFlow yaratilmaydi), mijozga
 *     `customerId` bilan bog'lanadi: mijoz kartochkasi, daftar va bosh sahifadagi daftar balansida ko'rinadi, muddat
 *     eslatmasi ishlaydi. Mijoz to'laganda daftar «qaytdi» — kassaga kiritish mumkin (DAFTAR_CASH_CATEGORY: sof
 *     foydaga kirmaydi — qarz qaytishi daromad emas).
 *   - Har mijozga bitta boshlang'ich qarz: o'chirilgani ham hisobga olinadi (withDeleted), qayta import
 *     o'chirilgan yoki to'langan qarzni qayta tiklamaydi.
 */

type Models = Pick<Awaited<ReturnType<typeof getTenantModels>>, 'Customer' | 'LedgerEntry'>;
type Actor = Pick<SessionUser, 'id' | 'username' | 'branchId'>;

export type CustomerRowStatus = 'created' | 'exists' | 'error';
export type CustomerRowReason = 'invalid' | 'phoneAmbiguous' | 'saveFailed';
export type DebtRowStatus = 'created' | 'exists' | 'disabled' | 'failed';

export interface CustomerImportResult {
  line: number;
  status: CustomerRowStatus;
  reason?: CustomerRowReason;
  /** Qatorda qarz bo'lsa — uning taqdiri */
  debt?: DebtRowStatus;
  /** Yozilgan (yoki sinovda yoziladigan) qarz summasi */
  debtAmount?: number;
}

export interface CustomerImportOptions {
  /** Hech narsa yozilmaydi — faqat natija */
  dryRun: boolean;
  /** Daftar moduli yoqiq va huquq bor — qarzlar yoziladi; aks holda `disabled` */
  debts: boolean;
  /** Fayldagi muddat bo'lmasa — bugundan necha kun */
  dueDays: number;
  /** Daftar yozuvi izohi (til bo'yicha) */
  debtNote: string;
  now?: Date;
}

/** Telefon kalitlari → bazadagi mijoz: aniq (kanonik) moslik ustun, aks holda yagona dum-moslik; ikki va undan ko'p — noaniq */
async function findCustomers(m: Models, rows: readonly ParsedCustomerRow[]) {
  const exact = [...new Set(rows.map((r) => r.phone))];
  const tails = [...new Set(rows.map((r) => r.phoneKey))].map((k) => phoneTailPattern(k)).filter((x): x is RegExp => !!x);
  const found = await m.Customer.find({ phone: { $in: [...exact, ...tails] } }, { _id: 1, phone: 1 }).sort({ _id: 1 }).lean();
  const byKey = new Map<string, { exact: Types.ObjectId[]; any: Types.ObjectId[] }>();
  const canonical = new Map(rows.map((r) => [r.phoneKey, r.phone]));
  for (const c of found) {
    const k = phoneKey(c.phone);
    if (!k || !canonical.has(k)) continue;
    const e = byKey.get(k) ?? { exact: [], any: [] };
    e.any.push(c._id as Types.ObjectId);
    if (c.phone === canonical.get(k)) e.exact.push(c._id as Types.ObjectId);
    byKey.set(k, e);
  }
  const out = new Map<string, Types.ObjectId | 'ambiguous'>();
  for (const [k, e] of byKey) {
    out.set(k, e.exact[0] ?? (e.any.length === 1 ? e.any[0] : 'ambiguous'));
  }
  return out;
}

export async function importCustomerRows(
  m: Models,
  user: Actor,
  rows: readonly ParsedCustomerRow[],
  opts: CustomerImportOptions,
): Promise<CustomerImportResult[]> {
  const now = opts.now ?? new Date();
  const known = await findCustomers(m, rows);

  // Allaqachon boshlang'ich qarzi bor mijozlar (o'chirilgani ham — qayta tiklanmasin)
  const ids = [...known.values()].filter((v): v is Types.ObjectId => v !== 'ambiguous');
  const withDebt = new Set<string>(
    ids.length
      ? (await m.LedgerEntry.find({ customerId: { $in: ids }, openingImport: true }, { customerId: 1 }).setOptions({ withDeleted: true }).lean())
          .map((e) => String(e.customerId))
      : [],
  );

  const results: CustomerImportResult[] = [];
  for (const row of rows) {
    const out: CustomerImportResult = { line: row.line, status: 'exists' };
    let id = known.get(row.phoneKey);
    if (id === 'ambiguous') {
      results.push({ line: row.line, status: 'error', reason: 'phoneAmbiguous' });
      continue;
    }
    if (!id) {
      try {
        if (opts.dryRun) id = new Types.ObjectId();
        else {
          const c = await m.Customer.create({ fullName: row.fullName, phone: row.phone, address: row.address, notes: row.notes });
          id = c._id as Types.ObjectId;
        }
        // Bo'lak ichidagi keyingi shu raqamli qator — shu mijozga
        known.set(row.phoneKey, id);
        out.status = 'created';
      } catch {
        results.push({ line: row.line, status: 'error', reason: 'saveFailed' });
        continue;
      }
    }

    if (row.debt) {
      if (!opts.debts) out.debt = 'disabled';
      else if (withDebt.has(String(id))) out.debt = 'exists';
      else {
        try {
          if (!opts.dryRun) {
            await m.LedgerEntry.create({
              type: 'given',
              personName: row.fullName,
              personPhone: normalizePhone(row.phone),
              amount: row.debt,
              dueDate: debtDueDate(row, opts.dueDays, now),
              note: opts.debtNote,
              status: 'open',
              paidAmount: 0,
              payments: [],
              customerId: id,
              branchId: user.branchId || undefined,
              createdBy: user.username,
              createdByUserId: user.id,
              openingImport: true,
            });
          }
          withDebt.add(String(id));
          out.debt = 'created';
          out.debtAmount = row.debt;
        } catch {
          out.debt = 'failed';
        }
      }
    }
    results.push(out);
  }
  return results;
}
