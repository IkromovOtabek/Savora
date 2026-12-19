import { NextResponse } from 'next/server';
import { Types } from 'mongoose';
import { authenticateMobile } from '@/lib/mobileAuth';
import { mobilePermissionDenied } from '@/lib/permissionGuard';
import { getMobileFeatures } from '@/lib/mobileOrg';
import { getTenantModels } from '@/lib/tenantDb';
import { getDictionary } from '@/lib/i18n/dict';
import { tr } from '@/lib/i18n/fmt';
import { mobileLocale } from '@/lib/restaurant/session';
import { customerLoyaltyView, loadLoyaltySettings, parseCardCode } from '@/lib/loyalty/ops';
import { findCustomerByPhone } from '@/lib/daftarOps';
import { logError } from '@/lib/logger';

/**
 * Kassada mijozni topish (karta skaneri / tanlangan mijoz): ?code= — sodiqlik kartasi (LC + 10 raqam),
 * mijoz id yoki telefon → { customer: { id, name, phone, cardNo? }, loyalty: { enabled, redeemEnabled, maxRedeemPercent,
 * balance, tierPercent, cashbackPercent, groupName? } }. Topilmasa — 404 { error, code: 'notFound' }.
 */
export async function GET(req: Request) {
  const auth = await authenticateMobile(req);
  if (auth instanceof NextResponse) return auth;
  if (!auth.dbName) return NextResponse.json({ error: 'Avtorizatsiya kerak.', code: 'unauthorized' }, { status: 401 });
  { const denied = await mobilePermissionDenied(auth, 'sale.create'); if (denied) return denied; }
  const features = await getMobileFeatures(auth.organizationId);
  if (!features?.sales) return NextResponse.json({ error: 'Sotuv moduli yoqilmagan.', code: 'featureOff' }, { status: 403 });
  const d = getDictionary(mobileLocale(req));

  const raw = (new URL(req.url).searchParams.get('code') ?? '').trim().slice(0, 40);
  const notFound = () => NextResponse.json({ error: tr(d.loyalty.pos.cardNotFound, { code: raw }), code: 'notFound' }, { status: 404 });
  if (!raw) return notFound();
  try {
    const m = await getTenantModels(auth.dbName);
    const card = parseCardCode(raw);
    const digits = raw.replace(/\D/g, '');
    const c = card
      ? await m.Customer.findOne({ cardNo: card }, { fullName: 1, phone: 1, cardNo: 1 }).lean()
      : Types.ObjectId.isValid(raw) && /^[a-f0-9]{24}$/i.test(raw)
        ? await m.Customer.findById(raw, { fullName: 1, phone: 1, cardNo: 1 }).lean()
        : digits.length >= 9 && digits.length <= 15 ? await findCustomerByPhone(m, digits) : null;
    if (!c) return notFound();
    const settings = await loadLoyaltySettings(m);
    const view = settings.enabled ? await customerLoyaltyView(m, String(c._id), { settings, by: auth.username }) : null;
    return NextResponse.json({
      customer: { id: String(c._id), name: c.fullName, phone: c.phone, ...(c.cardNo ? { cardNo: c.cardNo } : {}) },
      loyalty: {
        enabled: settings.enabled,
        redeemEnabled: settings.enabled && settings.redeemEnabled,
        maxRedeemPercent: settings.maxRedeemPercent,
        balance: view?.balance ?? 0,
        tierPercent: view?.tierPercent ?? 0,
        cashbackPercent: view?.cashbackPercent ?? 0,
        ...(view?.groupName ? { groupName: view.groupName } : {}),
      },
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    logError('mobile.customers.loyalty', err);
    return NextResponse.json({ error: d.sales.actions.sellFailed, code: 'failed' }, { status: 500 });
  }
}
