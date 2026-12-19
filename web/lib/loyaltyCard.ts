import { Types } from 'mongoose';
import { toDataURL } from 'qrcode';
import { getMasterModels } from './masterDb';
import { getTenantModels } from './tenantDb';
import { customerLoyaltyView, ensureCardNo, loadLoyaltySettings } from './loyalty/ops';
import type { LoyaltyTier } from './loyalty/calc';
import { phoneTailPattern } from './daftarOps';
import { canonicalPhone } from './phone';
import { hitRateLimit } from './rateLimit';
import { isDupKey } from './dbError';
import { tgEscape } from './telegram';
import { logError, logInfo } from './logger';

/**
 * Telegram sodiqlik kartasi — DO'KON MIJOZLARI uchun (xodimlar Mini App'i /tg dan alohida).
 *
 *   do'kon havolasi `t.me/<bot>?start=lc_<orgId>` → bot raqam so'raydi (TgLoyaltyLink: pending, 15 daq)
 *   → mijoz O'Z raqamini yuboradi (contact.user_id === from.id) → tenant'da telefon bo'yicha mijoz topiladi
 *   yoki yaratiladi, karta raqami (LC…) beriladi → linked → «Kartani ochish» (Mini App /tg/card).
 *
 * Mini App initData bilan /api/tg/card ga murojaat qiladi — shu Telegram foydalanuvchisining barcha
 * bog'langan do'konlari bo'yicha balans, daraja va QR (karta raqami) qaytadi. Dastur o'chirilgan do'kon — ko'rsatilmaydi.
 */

export const LOYALTY_START_PREFIX = 'lc_';
const START_RE = /^lc_([0-9a-f]{24})$/i;
const PENDING_TTL_MS = 15 * 60_000;

const appBase = () => process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
export const loyaltyCardUrl = () => `${appBase()}/tg/card`;
const botUsername = () => process.env.TELEGRAM_BOT_USERNAME?.replace(/^@/, '').trim() || '';

/** Do'kon sozlamalarida ko'rsatiladigan havola. Bot username sozlanmagan yoki orgId noto'g'ri — null. */
export function loyaltyBotLink(orgId: string): string | null {
  const bot = botUsername();
  if (!bot || !/^[0-9a-f]{24}$/i.test(String(orgId ?? ''))) return null;
  return `https://t.me/${bot}?start=${LOYALTY_START_PREFIX}${String(orgId).toLowerCase()}`;
}

/** `/start` parametri: faqat `lc_` + 24 hex (Organization _id). Boshqasi — null. */
export function parseLoyaltyStartParam(param: unknown): string | null {
  if (typeof param !== 'string') return null;
  const m = START_RE.exec(param.trim());
  return m ? m[1].toLowerCase() : null;
}

export interface TgContact {
  phone_number?: string;
  user_id?: number | string;
  first_name?: string;
  last_name?: string;
}

/** Kontakt yuboruvchining O'Z raqamimi (boshqa odamning kontaktini ulashib, uning kartasini olib bo'lmasin) */
export function isOwnContact(fromId: unknown, contact: TgContact | null | undefined): boolean {
  if (!contact || contact.user_id === undefined || contact.user_id === null || fromId === undefined || fromId === null) return false;
  const a = String(contact.user_id).trim();
  return a !== '' && a === String(fromId).trim();
}

/** Telegram raqami («998901234567», «+998 90…») → «+998 90 123 45 67»; O'zbekiston raqami bo'lmasa — null */
export function uzContactPhone(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const p = canonicalPhone(raw);
  return /^\+998 \d{2} \d{3} \d{2} \d{2}$/.test(p) ? p : null;
}

/** «+998 90 123 45 67» → «+998 90 *** ** 67» */
export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  if (d.length < 4) return '***';
  if (d.length === 12 && d.startsWith('998')) return `+998 ${d.slice(3, 5)} *** ** ${d.slice(-2)}`;
  return `${'*'.repeat(Math.max(0, d.length - 2))}${d.slice(-2)}`;
}

/* ───────────── Bot tomoni (app/api/telegram/webhook) ───────────── */

export interface LoyaltyBotReply {
  /** Asosiy xabar (bo'sh — yuborilmaydi) */
  text: string;
  /** Raqam tugmasi bilan yuborilsin */
  askContact?: boolean;
  /** Doimiy menyu qayta tiklansin (raqam tugmasi o'rniga) */
  restoreMenu?: boolean;
  /** Keyin «Kartani ochish» (web_app) tugmali xabar yuborilsin */
  card?: { text: string; button: string; url: string };
}

const CARD_BUTTON = '💳 Kartani ochish';
const cardMsg = (shops: string[]): LoyaltyBotReply['card'] => ({
  text: `💳 <b>${shops.map(tgEscape).join(', ')}</b> — sodiqlik kartangiz tayyor.\n\nXarid paytida kassirga kartadagi QR kodni ko'rsating — bonus yig'iladi va chegirma qo'llanadi.`,
  button: CARD_BUTTON,
  url: loyaltyCardUrl(),
});
const FAIL: LoyaltyBotReply = { text: 'Xatolik yuz berdi. Birozdan keyin qayta urinib ko\'ring.', restoreMenu: true };
const RATE: LoyaltyBotReply = { text: 'Juda ko\'p urinish. Birozdan keyin qayta urinib ko\'ring.', restoreMenu: true };

type TenantModels = Awaited<ReturnType<typeof getTenantModels>>;

/** Do'kon (faol) + sodiqlik dasturi yoqilganmi. Aks holda — sabab. */
async function loadShop(orgId: string): Promise<
  { ok: true; name: string; models: TenantModels } | { ok: false; reason: 'notFound' | 'disabled' }
> {
  const { Organization } = await getMasterModels();
  const org = await Organization.findById(orgId, { name: 1, dbName: 1, status: 1 }).lean();
  if (!org || !org.dbName || org.status === 'suspended') return { ok: false, reason: 'notFound' };
  const models = await getTenantModels(org.dbName);
  const s = await loadLoyaltySettings(models);
  if (!s.enabled) return { ok: false, reason: 'disabled' };
  return { ok: true, name: org.name, models };
}

/** /start lc_<orgId> — raqam so'raydi (yoki allaqachon bog'langan bo'lsa — kartani ochish tugmasi) */
export async function botStartLoyalty(param: string, telegramUserId: string, chatId: string): Promise<LoyaltyBotReply> {
  const orgId = parseLoyaltyStartParam(param);
  if (!orgId) return { text: '⛔️ Havola noto\'g\'ri. Do\'kondagi QR kod yoki havolani qaytadan oching.', restoreMenu: true };
  try {
    const rl = await hitRateLimit(`tg-lc-start:${telegramUserId}`, 20, 60 * 60_000);
    if (!rl.ok) return RATE;
    const shop = await loadShop(orgId);
    if (!shop.ok) {
      return shop.reason === 'disabled'
        ? { text: 'Bu do\'konda sodiqlik dasturi hozircha yoqilmagan. Do\'kon xodimidan so\'rang.', restoreMenu: true }
        : { text: 'Do\'kon topilmadi. Havolani do\'kondan qaytadan oling.', restoreMenu: true };
    }
    const { TgLoyaltyLink } = await getMasterModels();
    const oid = new Types.ObjectId(orgId);
    const existing = await TgLoyaltyLink.findOne({ telegramUserId, orgId: oid }).lean();
    if (existing?.status === 'linked' && existing.customerId) {
      const cardNo = await ensureCardNo(shop.models, String(existing.customerId));
      if (cardNo) return { text: '', card: cardMsg([shop.name]) };
      // Mijoz tenant'da o'chirilgan — qaytadan bog'lanadi
    }
    const set = { status: 'pending' as const, chatId, expiresAt: new Date(Date.now() + PENDING_TTL_MS) };
    try {
      await TgLoyaltyLink.updateOne({ telegramUserId, orgId: oid }, { $set: set, $unset: { customerId: '', linkedAt: '' } }, { upsert: true });
    } catch (err) {
      // Parallel ikki /start — upsert bir xil kalitga: ikkinchisi oddiy yangilash bilan
      if (!isDupKey(err)) throw err;
      await TgLoyaltyLink.updateOne({ telegramUserId, orgId: oid }, { $set: set, $unset: { customerId: '', linkedAt: '' } });
    }
    return {
      text: `💳 <b>${tgEscape(shop.name)}</b> — sodiqlik kartasi.\n\nPastdagi <b>«📱 Raqamni yuborish»</b> tugmasini bosing — raqamingiz bo'yicha kartangiz ochiladi va bonuslaringiz ko'rinadi.`,
      askContact: true,
    };
  } catch (err) {
    logError('loyalty card start failed', err, { orgId });
    return FAIL;
  }
}

/** Tenant'da mijoz: avval aynan shu raqam, keyin raqamlar bo'yicha (eng eskisi), topilmasa — yangi */
export async function findOrCreateLoyaltyCustomer(
  models: Pick<TenantModels, 'Customer'>,
  phone: string,
  name: string,
): Promise<string> {
  const exact = await models.Customer.findOne({ phone }, { _id: 1 }).sort({ createdAt: 1 }).lean();
  if (exact) return String(exact._id);
  const re = phoneTailPattern(phone);
  if (re) {
    const byDigits = await models.Customer.findOne({ phone: re }, { _id: 1 }).sort({ createdAt: 1 }).lean();
    if (byDigits) return String(byDigits._id);
  }
  const created = await models.Customer.create({ fullName: name || 'Telegram mijoz', phone });
  return String(created._id);
}

/**
 * Kontakt keldi. Kutilayotgan sodiqlik bog'lanishi bo'lmasa — null (ro'yxatdan o'tish oqimiga o'tadi).
 * Bir nechta do'kon kutilayotgan bo'lsa — hammasi shu raqamga bog'lanadi.
 */
export async function botLoyaltyContact(telegramUserId: string, chatId: string, contact: TgContact): Promise<LoyaltyBotReply | null> {
  try {
    const { TgLoyaltyLink } = await getMasterModels();
    const pending = await TgLoyaltyLink.find({ telegramUserId, status: 'pending', expiresAt: { $gt: new Date() } })
      .sort({ updatedAt: -1 }).limit(5).lean();
    if (!pending.length) return null;
    if (!isOwnContact(telegramUserId, contact)) {
      return { text: 'Iltimos, <b>o\'zingizning</b> raqamingizni pastdagi tugma orqali yuboring.', askContact: true };
    }
    const rl = await hitRateLimit(`tg-lc-contact:${telegramUserId}`, 10, 60 * 60_000);
    if (!rl.ok) return RATE;
    const phone = uzContactPhone(contact.phone_number);
    if (!phone) return { text: '⛔️ Hozircha faqat O\'zbekiston raqamlari (+998) qabul qilinadi.', restoreMenu: true };
    const name = [contact.first_name, contact.last_name].filter(Boolean).join(' ').trim().replace(/\s+/g, ' ').slice(0, 80);

    const linked: string[] = [];
    let failed = false;
    for (const p of pending) {
      try {
        const shop = await loadShop(String(p.orgId));
        if (!shop.ok) {
          await TgLoyaltyLink.deleteOne({ _id: p._id, status: 'pending' });
          continue;
        }
        const customerId = await findOrCreateLoyaltyCustomer(shop.models, phone, name);
        const cardNo = await ensureCardNo(shop.models, customerId);
        if (!cardNo) throw new Error('karta raqami berilmadi');
        await TgLoyaltyLink.updateOne(
          { _id: p._id },
          { $set: { status: 'linked', customerId: new Types.ObjectId(customerId), phone, chatId, linkedAt: new Date() }, $unset: { expiresAt: '' } },
        );
        linked.push(shop.name);
        logInfo('loyalty card linked', { orgId: String(p.orgId) });
      } catch (err) {
        failed = true;
        logError('loyalty card link failed', err, { orgId: String(p.orgId) });
      }
    }
    if (!linked.length) {
      return failed ? FAIL : { text: 'Bu do\'konda sodiqlik dasturi hozircha faol emas.', restoreMenu: true };
    }
    return { text: `✅ Raqam tasdiqlandi: <b>${tgEscape(phone)}</b>`, restoreMenu: true, card: cardMsg(linked) };
  } catch (err) {
    logError('loyalty card contact failed', err);
    return FAIL;
  }
}

/* ───────────── Mini App (app/api/tg/card) ───────────── */

export interface LoyaltyCardView {
  orgId: string;
  shopName: string;
  customerName: string;
  phoneMasked: string;
  balance: number;
  tier: LoyaltyTier | null;
  tierPercent: number;
  /** Keyingi daraja va unga yetish uchun qolgan xarid summasi */
  nextTier: (LoyaltyTier & { amountLeft: number }) | null;
  cashbackPercent: number;
  cardNo: string;
  qrDataUrl: string;
}

/** Telegram foydalanuvchisining barcha bog'langan kartalari (dastur o'chirilgan / do'kon yo'q — tashlab ketiladi) */
export async function loyaltyCardsFor(telegramUserId: string): Promise<LoyaltyCardView[]> {
  const { TgLoyaltyLink } = await getMasterModels();
  const links = await TgLoyaltyLink.find({ telegramUserId, status: 'linked' }).sort({ linkedAt: 1 }).limit(20).lean();
  const out: LoyaltyCardView[] = [];
  for (const l of links) {
    if (!l.customerId) continue;
    try {
      const shop = await loadShop(String(l.orgId));
      if (!shop.ok) continue;
      const cid = String(l.customerId);
      const view = await customerLoyaltyView(shop.models, cid, { by: 'telegram' });
      if (!view) continue; // mijoz o'chirilgan
      const cardNo = view.cardNo ?? (await ensureCardNo(shop.models, cid));
      if (!cardNo) continue;
      const c = await shop.models.Customer.findById(cid, { fullName: 1, phone: 1 }).lean();
      out.push({
        orgId: String(l.orgId),
        shopName: shop.name,
        customerName: c?.fullName ?? '',
        phoneMasked: c?.phone ? maskPhone(c.phone) : '',
        balance: view.balance,
        tier: view.tier,
        tierPercent: view.tierPercent,
        nextTier: view.nextTier
          ? { ...view.nextTier, amountLeft: Math.max(0, Math.round(view.nextTier.minSpend - view.lifetimeSpend)) }
          : null,
        cashbackPercent: view.cashbackPercent,
        cardNo,
        qrDataUrl: await toDataURL(cardNo, { margin: 1, width: 360, errorCorrectionLevel: 'M' }),
      });
    } catch (err) {
      logError('loyalty card view failed', err, { orgId: String(l.orgId) });
    }
  }
  return out;
}
