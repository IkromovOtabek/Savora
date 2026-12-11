/** Modul kalitlari — server/client va Mongoose schema uchun (features.ts dan ajratilgan) */
export const FEATURE_KEYS = [
  'sales',
  'kassa',
  'variant',
  'creditKassa',
  'kirimChiqim',
  // Moliya → «Kassa / bank»: hisoblar (Naqd, Plastik, banklar) qoldig'i, jurnal, perekit — telefon do'konida standart
  'kassaBank',
  'monitoring',
  'products',
  'inventory',
  'users',
  'export',
  'mediaUpload',
  'transferred',
  'audit',
  'daftar',
  'nasiya',
  'ai',
  'tasks',
  // Restoran moduli (docs/RESTORAN_API.md): zal/stollar/buyurtma, oshxona ekrani (KDS), mijoz QR-menyusi
  'tables',
  'kitchen',
  'qrMenu',
  // Menyuda alohida «Bar» bo'limi va bar mahsulotiga barkod — faqat Super Admin yoqqan do'konda (presetda yo'q)
  'barMenu',
  // Ishlab chiqarish va ombor kirimi (docs/SEX_API.md): texkarta + ishlab chiqarish akti + tannarx,
  // kirim akti + yetkazib beruvchiga buyurtma, ishbay haq
  'production',
  'purchasing',
  'piecework',
] as const;

export type FeatureKey = (typeof FEATURE_KEYS)[number];
export type OrgFeatures = Record<FeatureKey, boolean>;

export type OrgFeatureSource = {
  plan: { tier: string; maxFilial: number; maxUsers: number };
  features?: Partial<OrgFeatures>;
  businessType?: string;
};

export const TENANT_COLLECTIONS = ['users', 'branches', 'products', 'customers', 'sales', 'credit_banks', 'cash_flows'] as const;
