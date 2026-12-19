import { NextResponse } from 'next/server';
import { Types } from 'mongoose';
import { authenticateMobile } from '@/lib/mobileAuth';
import { mobilePermissionDenied } from '@/lib/permissionGuard';
import { getMobileFeatures } from '@/lib/mobileOrg';
import { getTenantModels } from '@/lib/tenantDb';
import { getDictionary } from '@/lib/i18n/dict';
import { mobileLocale } from '@/lib/restaurant/session';
import { parseQty } from '@/lib/qty';
import { parseIntegerSum } from '@/lib/security';
import { getSaleRules } from '@/lib/shopSettings';
import { loadSaleLines, saleCoreErrorText } from '@/lib/sales/createSales';
import { logError } from '@/lib/logger';
import { parsePricingChoice, priceMobileCart, pricingJson } from '../_pricing';

/** Savatda ko'pi bilan (mobil sotuv MAX_ITEMS bilan bir xil) */
const MAX_ITEMS = 20;

/**
 * Mobil chek oldi narxi (onlayn): aksiyalar, mijoz darajasi, bonus, promokod — kassa bilan bir yadro
 * (lib/sales/posPricing). Hech narsa yozmaydi (bonus/limit band qilinmaydi).
 * Body: { items: [{ productId, qty?, price? }], customerId?, customerPhone?, promoCode?, bonus?, discount?: { kind, value } }
 * Javob: { total, subtotal, promoTotal, tierPercent, tierTotal, bonusMax, bonusUsed, rounding, promos, lines, customer }
 * Xato: { error, code } (code — lib/sales/posPricing PosPricingError yoki sotuv yadrosi kodi)
 */
export async function POST(req: Request) {
  const auth = await authenticateMobile(req);
  if (auth instanceof NextResponse) return auth;
  const user = auth;
  if (!user || !user.dbName) return NextResponse.json({ error: 'Avtorizatsiya kerak.', code: 'unauthorized' }, { status: 401 });
  { const denied = await mobilePermissionDenied(user, 'sale.create'); if (denied) return denied; }
  const features = await getMobileFeatures(user.organizationId);
  if (!features?.sales) return NextResponse.json({ error: 'Sotuv moduli yoqilmagan.', code: 'featureOff' }, { status: 403 });
  const d = getDictionary(mobileLocale(req));
  const bad = (code = 'badRequest') => NextResponse.json({ error: d.sales.pos.badPayment, code }, { status: 400 });

  let body: { items?: unknown; customerId?: unknown; customerPhone?: unknown; promoCode?: unknown; bonus?: unknown; discount?: unknown };
  try { body = await req.json(); } catch { return bad(); }

  const rawItems = Array.isArray(body.items) ? body.items : null;
  if (!rawItems || rawItems.length < 1 || rawItems.length > MAX_ITEMS) return bad('badItems');
  const items = rawItems.map((it) => {
    const o = (it ?? {}) as { productId?: unknown; qty?: unknown; price?: unknown };
    return {
      productId: String(o.productId ?? ''),
      qty: o.qty == null || o.qty === '' ? undefined : parseQty(o.qty as string | number, 'kg'),
      price: o.price == null || o.price === '' ? undefined : parseIntegerSum(o.price),
    };
  });
  if (items.some((l) => !Types.ObjectId.isValid(l.productId) || l.qty === null || l.price === null)) return bad('badItems');
  if (new Set(items.map((l) => l.productId)).size !== items.length) return bad('badItems');
  const choice = parsePricingChoice(body);
  if (!choice) return bad();
  const phone = typeof body.customerPhone === 'string' ? body.customerPhone.replace(/\D/g, '') : '';
  if (phone && (phone.length < 9 || phone.length > 15)) return bad('badPhone');

  try {
    const m = await getTenantModels(user.dbName);
    const rules = await getSaleRules(m.ShopSettings);
    const loaded = await loadSaleLines(m, user, items.map((l) => ({ productId: l.productId, qty: l.qty ?? undefined })), rules);
    if (!loaded.ok) return NextResponse.json({ error: saleCoreErrorText(loaded.error, d), code: loaded.error.code }, { status: 400 });
    const r = await priceMobileCart(m, user, { lines: loaded.lines, prices: items.map((l) => l.price ?? undefined), choice, customerPhone: phone }, rules, d);
    if (!r.ok) return NextResponse.json({ error: r.error, code: r.code }, { status: r.status });
    return NextResponse.json(await pricingJson(m, loaded.lines, r.data), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    logError('mobile.pos.price', err, { dbName: user.dbName });
    return NextResponse.json({ error: d.sales.actions.sellFailed, code: 'failed' }, { status: 500 });
  }
}
