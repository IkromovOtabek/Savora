import { getTenantAdminSession } from '@/lib/tenantSession';
import { getDict } from '@/lib/i18n/server';
import { igConfigured } from '@/lib/instagram/api';
import { getOrgAccount } from '@/lib/instagram/account';
import { listConversations } from '@/lib/instagram/inbox';
import { aiConfigured } from '@/lib/ai/analyze';
import InstagramPanel from '@/components/tenant/ecom/InstagramPanel';
import '@/components/tenant/styles/admin.css';
import '@/components/tenant/styles/instagram.css';

export async function generateMetadata() {
  return { title: (await getDict()).instagram.metaTitle };
}

/** Instagram Direct: ulash, AI sotuvchi, suhbatlar (lib/instagram) */
export default async function InstagramPage({ searchParams }: { searchParams: Promise<{ ig?: string; c?: string }> }) {
  const sp = await searchParams;
  const { org } = await getTenantAdminSession();
  const acc = await getOrgAccount(String(org._id));
  const list = acc ? await listConversations(org.dbName) : [];
  const status = sp.ig === 'connected' || sp.ig === 'denied' || sp.ig === 'failed' ? sp.ig : undefined;

  return (
    <InstagramPanel
      configured={igConfigured()}
      aiReady={aiConfigured()}
      account={acc ? {
        username: acc.username, name: acc.name, pictureUrl: acc.pictureUrl,
        aiEnabled: acc.aiEnabled, commentReply: acc.commentReply, lastError: acc.lastError,
      } : null}
      initialList={list}
      initialConv={typeof sp.c === 'string' ? sp.c : undefined}
      status={status}
    />
  );
}
