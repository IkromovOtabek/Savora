'use server';

import { headers } from 'next/headers';
import { hitRateLimit } from '@/lib/rateLimit';
import { clientIpFrom } from '@/lib/security';
import { getMasterModels } from '@/lib/masterDb';
import { normalizePhone, isValidUzPhone } from '@/lib/sms';
import { parseBusinessType, BUSINESS_TYPES } from '@/lib/businessTypes';
import { sendTelegram, tgEscape } from '@/lib/telegram';
import { getI18n } from '@/lib/i18n/server';

export type DemoRequestState = { ok?: boolean; error?: string } | null;

/** Landing «Demo olish» formasi: so'rov saqlanadi va admin Telegram chatiga yuboriladi */
export async function demoRequestAction(_prev: DemoRequestState, formData: FormData): Promise<DemoRequestState> {
  const { d, locale } = await getI18n();
  const t = d.landing.demoForm;

  const name = String(formData.get('name') || '').trim().slice(0, 80);
  const phone = normalizePhone(String(formData.get('phone') || ''));
  const shopName = String(formData.get('shopName') || '').trim().slice(0, 100);
  const rawType = String(formData.get('businessType') || '');

  if (name.length < 2) return { error: t.errName };
  if (!isValidUzPhone(phone)) return { error: t.errPhone };
  if (shopName.length < 2) return { error: t.errShop };
  if (!rawType) return { error: t.errType };
  const businessType = parseBusinessType(rawType);

  // Spam himoyasi: bitta IP'dan soatiga 5 tagacha so'rov
  const ip = clientIpFrom(await headers());
  const rl = await hitRateLimit(`demo-ip:${ip}`, 5, 60 * 60 * 1000);
  if (!rl.ok) return { error: t.errRate };

  try {
    const { DemoRequest } = await getMasterModels();
    await DemoRequest.create({ name, phone: `+${phone}`, shopName, businessType, ip, locale });
  } catch {
    return { error: t.errServer };
  }

  await sendTelegram(
    [
      '🗓 <b>Yangi demo so\'rovi</b>',
      `👤 ${tgEscape(name)}`,
      `📞 +${phone}`,
      `🏪 ${tgEscape(shopName)} — ${tgEscape(BUSINESS_TYPES[businessType].label)}`,
    ].join('\n'),
  ).catch(() => false);

  return { ok: true };
}
