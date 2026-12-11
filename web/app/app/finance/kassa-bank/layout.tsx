import { requireFeature } from '@/lib/auth';

/** Kassa / bank — Moliya layout'i (egasi + Kirim-Chiqim) ustiga alohida modul: telefon do'konida standart */
export default async function KassaBankLayout({ children }: { children: React.ReactNode }) {
  await requireFeature('kassaBank');
  return children;
}
