'use server';

import { revalidatePath } from 'next/cache';
import { requireSuperAdmin } from '@/lib/auth';
import { getMasterModels } from '@/lib/masterDb';
import { generateLinkCode } from '@/lib/telegramAuth';
import { getDict } from '@/lib/i18n/server';

const CODE_TTL_MS = 10 * 60 * 1000; // 10 daqiqa

export interface SuperTgLinkState {
  ok?: boolean;
  link?: string;
  error?: string;
}

/** Super admin uchun botga ulash havolasi: t.me/<bot>?start=sa_<code> */
export async function createSuperTelegramLinkAction(): Promise<SuperTgLinkState> {
  const u = await requireSuperAdmin();
  const t = (await getDict()).superPanel.systems;
  const botUser = (process.env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '');
  if (!botUser || !process.env.TELEGRAM_BOT_TOKEN) return { error: t.tgBotMissing };

  try {
    const code = generateLinkCode();
    const { SuperAdmin } = await getMasterModels();
    await SuperAdmin.updateOne(
      { _id: u.id },
      { $set: { telegramLinkCode: code, telegramLinkCodeExpiresAt: new Date(Date.now() + CODE_TTL_MS) } },
    );
    return { ok: true, link: `https://t.me/${botUser}?start=sa_${code}` };
  } catch {
    return { error: t.tgLinkFailed };
  }
}

/** Super admin Telegram'ini uzish */
export async function unlinkSuperTelegramAction(): Promise<void> {
  const u = await requireSuperAdmin();
  const { SuperAdmin } = await getMasterModels();
  await SuperAdmin.updateOne(
    { _id: u.id },
    { $unset: { telegramChatId: '', telegramLinkCode: '', telegramLinkCodeExpiresAt: '' } },
  );
  revalidatePath('/super/systems');
}
