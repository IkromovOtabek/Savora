import { getDict } from '@/lib/i18n/server';
import { getEffectivePlanPresets } from '@/lib/platformSettings';
import { CUSTOM_PLAN_PRESET } from '@/lib/plans';
import CreateOrgForm from './CreateOrgForm';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.superPanel.newOrg.metaTitle };
}

export default async function NewOrgPage() {
  // Tarif limitlari/narxi super panelda o'zgartirilishi mumkin — formaga amaldagisini beramiz
  const presets = { ...(await getEffectivePlanPresets()), custom: CUSTOM_PLAN_PRESET };
  return <CreateOrgForm presets={presets} />;
}
