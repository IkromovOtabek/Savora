/**
 * Mijoz guruh/teglari va bonusni qo'lda tuzatish — haqiqiy MongoDB bilan:
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27019 npx vitest run tests/customerSegments.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Types } from 'mongoose';
import { getDictionary } from '@/lib/i18n/dict';

const URI = process.env.MONGO_TEST_URI;
const RUN = Math.random().toString(36).slice(2, 8);
const dbName = `custseg_t_${RUN}`;
const dict = getDictionary('uz');

const ctl = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  models: null as any,
  user: { id: new Types.ObjectId().toString(), username: 'egasi', role: 'admin', dbName, organizationId: new Types.ObjectId().toString(), tokenVersion: 0 } as Record<string, unknown>,
  denied: new Set<string>(),
};
const ALL_FEATURES = new Proxy({}, { get: () => true });

vi.mock('@/lib/tenantSession', () => ({
  getTenantSession: async () => ({ user: ctl.user, org: { name: 'Test', slug: 'test' }, features: ALL_FEATURES, ...ctl.models }),
}));
vi.mock('@/lib/i18n/server', () => ({
  getI18n: async () => ({ locale: 'uz', d: dict }),
  getDict: async () => dict,
  getLocale: async () => 'uz',
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => { throw Object.assign(new Error('NEXT_REDIRECT'), { url }); },
  notFound: () => { throw new Error('NOT_FOUND'); },
}));
vi.mock('@/lib/permissionGuard', async (orig) => {
  const real = await orig<typeof import('@/lib/permissionGuard')>();
  const { permissionDeniedError } = await import('@/lib/permissions');
  return {
    ...real,
    checkPermission: async (_u: unknown, key: string) => (ctl.denied.has(key) ? permissionDeniedError(key as never) : null),
    userCan: async (_u: unknown, key: string) => !ctl.denied.has(key),
  };
});
vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }));

function fd(o: Record<string, string | string[]>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) for (const x of Array.isArray(v) ? v : [v]) f.append(k, x);
  return f;
}

describe.skipIf(!URI)('mijoz guruh/teglari va bonus tuzatish', () => {
  let actions: typeof import('@/app/actions/customerSegments');
  let audit: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    process.env.MONGO_URI = URI;
    ctl.models = await (await import('@/lib/tenantDb')).getTenantModels(dbName);
    // Model indeksidagi collation lokali MongoDB'da qo'llanmasa (masalan 'uz') — indeks qurilmaydi; noyoblikni
    // action'dagi oldindan tekshiruv baribir ushlaydi (shu test buni ham tekshiradi)
    await ctl.models.CustomerSegment.init().catch((e: Error) => console.warn('CustomerSegment index:', e.message));
    await ctl.models.Customer.init();
    await ctl.models.LoyaltyEntry.init();
    actions = await import('@/app/actions/customerSegments');
    audit = (await import('@/lib/audit')).recordAudit as unknown as ReturnType<typeof vi.fn>;
  }, 30_000);

  afterAll(async () => {
    if (!ctl.models) return;
    await ctl.models.conn.dropDatabase().catch(() => {});
  });

  beforeEach(() => {
    ctl.denied = new Set();
    audit.mockClear();
  });

  let n = 0;
  const customer = (over: Record<string, unknown> = {}) => {
    n += 1;
    return ctl.models.Customer.create({ fullName: `Mijoz ${n}`, phone: `+99890000${String(n).padStart(4, '0')}`, ...over });
  };
  const seg = (kind: 'group' | 'tag', name: string) => ctl.models.CustomerSegment.findOne({ kind, name }).lean();

  it('guruh yaratish, tahrirlash va nom noyobligi (katta-kichik harf farqsiz)', async () => {
    const r = await actions.saveSegmentAction(null, fd({ kind: 'group', name: 'VIP', color: '#FF0000', cashbackPercent: '5,5', noTierDiscount: 'on' }));
    expect(r?.error).toBeUndefined();
    const g = await seg('group', 'VIP');
    expect(g).toMatchObject({ kind: 'group', name: 'VIP', color: '#ff0000', cashbackPercent: 5.5, noTierDiscount: true, createdBy: 'egasi' });
    expect(audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'customer.segment.create' }));

    const dup = await actions.saveSegmentAction(null, fd({ kind: 'group', name: 'vip', color: '#000000' }));
    expect(dup?.error).toBeTruthy();
    // Teg bilan bir xil nom — ruxsat (tur boshqa)
    expect((await actions.saveSegmentAction(null, fd({ kind: 'tag', name: 'VIP', color: '#000000' })))?.error).toBeUndefined();

    // Tahrir: keshbek bo'sh → do'kon stavkasi (unset), noTier o'chiriladi
    const u = await actions.saveSegmentAction(null, fd({ id: String(g._id), kind: 'group', name: 'VIP mijozlar', color: '#00ff00', cashbackPercent: '' }));
    expect(u?.error).toBeUndefined();
    const g2 = await ctl.models.CustomerSegment.findById(g._id).lean();
    expect(g2.name).toBe('VIP mijozlar');
    expect(g2.cashbackPercent).toBeUndefined();
    expect(g2.noTierDiscount).toBeUndefined();

    // Boshqa guruh nomiga o'zgartirish — rad
    await actions.saveSegmentAction(null, fd({ kind: 'group', name: 'Ulgurji', color: '#000000' }));
    const clash = await actions.saveSegmentAction(null, fd({ id: String(g._id), kind: 'group', name: 'ULGURJI', color: '#000000' }));
    expect(clash?.error).toBeTruthy();
  });

  it("noto'g'ri qiymatlar rad etiladi", async () => {
    expect((await actions.saveSegmentAction(null, fd({ kind: 'group', name: '', color: '#000000' })))?.error).toBe(dict.customerCrm.segments.errName);
    expect((await actions.saveSegmentAction(null, fd({ kind: 'group', name: 'X1', cashbackPercent: '51' })))?.error).toBe(dict.customerCrm.segments.errCashback);
    expect((await actions.saveSegmentAction(null, fd({ kind: 'group', name: 'X2', color: 'red' })))?.error).toBe(dict.customerCrm.segments.errColor);
    expect((await actions.saveSegmentAction(null, fd({ kind: 'boshqa', name: 'X3' })))?.error).toBeTruthy();
  });

  it('biriktirish, ommaviy amal va o\'chirish mijozlardan olib tashlaydi', async () => {
    await actions.saveSegmentAction(null, fd({ kind: 'group', name: 'Xodimlar', color: '#000000' }));
    await actions.saveSegmentAction(null, fd({ kind: 'tag', name: 'Instagram', color: '#000000' }));
    await actions.saveSegmentAction(null, fd({ kind: 'tag', name: 'Qayta keldi', color: '#000000' }));
    const g = await seg('group', 'Xodimlar');
    const t1 = await seg('tag', 'Instagram');
    const t2 = await seg('tag', 'Qayta keldi');
    const a = await customer();
    const b = await customer();

    const r = await actions.assignSegmentsAction(null, fd({ customerId: String(a._id), groupId: String(g._id), tagIds: [String(t1._id), String(t2._id)] }));
    expect(r?.error).toBeUndefined();
    let ca = await ctl.models.Customer.findById(a._id).lean();
    expect(String(ca.groupId)).toBe(String(g._id));
    expect(ca.tagIds.map(String).sort()).toEqual([String(t1._id), String(t2._id)].sort());

    // Teg o'rniga guruh id — rad
    const bad = await actions.assignSegmentsAction(null, fd({ customerId: String(a._id), groupId: String(t1._id) }));
    expect(bad?.error).toBe(dict.customerCrm.assign.errBadSegment);

    // Ommaviy: b ga teg qo'shish, ikkalasidan t2 ni olib tashlash
    expect((await actions.bulkSegmentAction(null, fd({ customerIds: [String(b._id)], op: 'addTag', segmentId: String(t1._id) })))?.error).toBeUndefined();
    expect((await actions.bulkSegmentAction(null, fd({ customerIds: [String(a._id), String(b._id)], op: 'removeTag', segmentId: String(t2._id) })))?.error).toBeUndefined();
    expect((await actions.bulkSegmentAction(null, fd({ customerIds: [String(b._id)], op: 'setGroup', segmentId: String(g._id) })))?.error).toBeUndefined();
    let cb = await ctl.models.Customer.findById(b._id).lean();
    expect(cb.tagIds.map(String)).toEqual([String(t1._id)]);
    expect(String(cb.groupId)).toBe(String(g._id));
    expect((await actions.bulkSegmentAction(null, fd({ customerIds: [], op: 'addTag', segmentId: String(t1._id) })))?.error).toBe(dict.customerCrm.list.errNoneSelected);

    // O'chirish: guruh — $unset, teg — $pull
    expect((await actions.deleteSegmentAction(null, fd({ id: String(g._id) })))?.error).toBeUndefined();
    expect((await actions.deleteSegmentAction(null, fd({ id: String(t1._id) })))?.error).toBeUndefined();
    ca = await ctl.models.Customer.findById(a._id).lean();
    cb = await ctl.models.Customer.findById(b._id).lean();
    expect(ca.groupId).toBeUndefined();
    expect(cb.groupId).toBeUndefined();
    expect((ca.tagIds ?? []).map(String)).toEqual([]);
    expect((cb.tagIds ?? []).map(String)).toEqual([]);
    expect(await ctl.models.CustomerSegment.findById(g._id).lean()).toBeNull();
    expect(audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'customer.segment.delete' }));
  });

  it('huquqsiz — rad (loyalty.manage / loyalty.adjust)', async () => {
    ctl.denied = new Set(['loyalty.manage', 'loyalty.adjust']);
    const c = await customer();
    expect((await actions.saveSegmentAction(null, fd({ kind: 'tag', name: 'Yashirin' })))?.error).toBeTruthy();
    expect(await seg('tag', 'Yashirin')).toBeNull();
    expect((await actions.assignSegmentsAction(null, fd({ customerId: String(c._id) })))?.error).toBeTruthy();
    expect((await actions.bulkSegmentAction(null, fd({ customerIds: [String(c._id)], op: 'clearGroup' })))?.error).toBeTruthy();
    expect((await actions.deleteSegmentAction(null, fd({ id: new Types.ObjectId().toString() })))?.error).toBeTruthy();
    expect((await actions.adjustBonusAction(null, fd({ customerId: String(c._id), amount: '1000', note: 'sovg\'a' })))?.error).toBeTruthy();
    expect(await ctl.models.LoyaltyEntry.countDocuments({ customerId: c._id })).toBe(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("bonus tuzatish: ledger yoziladi, balans = ledger yig'indisi, auditga sabab bilan", async () => {
    const c = await customer();
    const id = String(c._id);
    expect((await actions.adjustBonusAction(null, fd({ customerId: id, amount: '10 000', note: 'Aksiya sovg\'asi' })))?.success).toBeTruthy();
    expect((await actions.adjustBonusAction(null, fd({ customerId: id, amount: '−2500', note: 'Xato tuzatish' })))?.success).toBeTruthy();

    const entries = await ctl.models.LoyaltyEntry.find({ customerId: c._id }).sort({ createdAt: 1, _id: 1 }).lean();
    expect(entries.map((e: { kind: string; amount: number; note: string; by: string }) => [e.kind, e.amount, e.note, e.by])).toEqual([
      ['adjust', 10000, "Aksiya sovg'asi", 'egasi'],
      ['adjust', -2500, 'Xato tuzatish', 'egasi'],
    ]);
    const sum = entries.reduce((a: number, e: { amount: number }) => a + e.amount, 0);
    const after = await ctl.models.Customer.findById(c._id).lean();
    expect(after.bonusBalance).toBe(7500);
    expect(after.bonusBalance).toBe(sum);

    expect(audit).toHaveBeenCalledTimes(2);
    expect(audit).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      action: 'loyalty.adjust', entity: 'customer', entityId: id,
      meta: expect.objectContaining({ amount: -2500, note: 'Xato tuzatish', before: 10000, after: 7500 }),
    }));
  });

  it("balansdan ko'p ayirish, nol, sababsiz va noto'g'ri summa — rad, ledger o'zgarmaydi", async () => {
    const c = await customer();
    const id = String(c._id);
    await actions.adjustBonusAction(null, fd({ customerId: id, amount: '3000', note: 'Boshlang\'ich' }));
    audit.mockClear();
    const l = dict.customerCrm.loyalty;
    expect((await actions.adjustBonusAction(null, fd({ customerId: id, amount: '-3001', note: 'Ortiqcha' })))?.error).toBe(l.errTooMuch);
    expect((await actions.adjustBonusAction(null, fd({ customerId: id, amount: '0', note: 'Nol summa' })))?.error).toBe(l.errZero);
    expect((await actions.adjustBonusAction(null, fd({ customerId: id, amount: '100', note: 'ab' })))?.error).toBe(l.errReason);
    expect((await actions.adjustBonusAction(null, fd({ customerId: id, amount: '1.5', note: 'Kasr son' })))?.error).toBe(l.errAmount);
    expect((await actions.adjustBonusAction(null, fd({ customerId: new Types.ObjectId().toString(), amount: '100', note: 'Yo\'q mijoz' })))?.error).toBe(l.errNotFound);
    expect(audit).not.toHaveBeenCalled();
    const after = await ctl.models.Customer.findById(c._id).lean();
    expect(after.bonusBalance).toBe(3000);
    expect(await ctl.models.LoyaltyEntry.countDocuments({ customerId: c._id })).toBe(1);

    // Aynan balans miqdorida ayirish — mumkin (0 ga tushadi)
    expect((await actions.adjustBonusAction(null, fd({ customerId: id, amount: '-3000', note: 'Hammasi' })))?.success).toBeTruthy();
    expect((await ctl.models.Customer.findById(c._id).lean()).bonusBalance).toBe(0);
  });

  it('karta raqami bir marta yaratiladi', async () => {
    const c = await customer();
    const r1 = await actions.ensureCardNoAction(null, fd({ customerId: String(c._id) }));
    expect(r1?.error).toBeUndefined();
    const no = (await ctl.models.Customer.findById(c._id).lean()).cardNo;
    expect(no).toMatch(/^LC\d{10}$/);
    await actions.ensureCardNoAction(null, fd({ customerId: String(c._id) }));
    expect((await ctl.models.Customer.findById(c._id).lean()).cardNo).toBe(no);
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it("yangi mijoz formasida guruh/teg (loyalty.manage bo'lsa)", async () => {
    await actions.saveSegmentAction(null, fd({ kind: 'group', name: 'Yangi guruh', color: '#000000' }));
    const g = await seg('group', 'Yangi guruh');
    const { createCustomerAction } = await import('@/app/actions/customers');
    const run = async (o: Record<string, string | string[]>) => {
      try { return await createCustomerAction(null, fd(o)); } catch (e) { if ((e as Error).message === 'NEXT_REDIRECT') return null; throw e; }
    };
    await run({ fullName: 'Formadan', phone: '+998901112233', segmentsField: '1', groupId: String(g._id) });
    const c = await ctl.models.Customer.findOne({ fullName: 'Formadan' }).lean();
    expect(String(c.groupId)).toBe(String(g._id));

    // Huquqsiz — segment maydonlari e'tiborsiz
    ctl.denied = new Set(['loyalty.manage']);
    await run({ fullName: 'Huquqsiz', phone: '+998901112234', segmentsField: '1', groupId: String(g._id) });
    const c2 = await ctl.models.Customer.findOne({ fullName: 'Huquqsiz' }).lean();
    expect(c2.groupId).toBeUndefined();
  });
});
