import { getDict } from '@/lib/i18n/server';
import SystemsPanels from '@/components/super/SystemsPanels';
import SuperTelegramLink from '@/components/super/SuperTelegramLink';
import { PageTitle } from '@/components/super/ui';
import { requireSuperAdmin } from '@/lib/auth';
import { getMasterModels } from '@/lib/masterDb';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.superPanel.systems.metaTitle };
}

export default async function SuperSystemsPage() {
  const d = await getDict();
  const u = await requireSuperAdmin();
  const { SuperAdmin } = await getMasterModels();
  const sa = await SuperAdmin.findById(u.id, { telegramChatId: 1 }).lean();
  return (
    <>
      <PageTitle title={d.superPanel.systems.title} sub={d.superPanel.systems.sub} />
      <SuperTelegramLink linked={!!sa?.telegramChatId} />
      <SystemsPanels />
    </>
  );
}
