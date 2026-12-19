/**
 * Inventarizatsiya amallari konteksti (server). Web server action, web JSON API va mobil API bir xil
 * `InventoryCtx` bilan lib/inventoryCount/ops.ts ni chaqiradi (ishlab chiqarish naqshi — lib/production/context.ts).
 */
import type { SessionUser } from '../session';
import type { getTenantModels } from '../tenantDb';
import type { OrgFeatures } from '../features';
import type { PermissionKey } from '../permissions';
import type { Dict } from '../i18n/dict';
import { tr } from '../i18n/fmt';

export type TenantModels = Awaited<ReturnType<typeof getTenantModels>>;
export type InventoryModels = Pick<TenantModels, 'Product' | 'Branch' | 'StockAdjustment' | 'InventoryCount' | 'InventoryCountLine' | 'ProductCategory'>;

export interface InventoryCtx {
  user: SessionUser;
  m: InventoryModels;
  /** Amaldagi huquqlar (o'chiq modul huquqlari kesilgan — loadUserPermissions) */
  perms: ReadonlySet<PermissionKey>;
  features: OrgFeatures;
  d: Dict;
  /** Audit izohiga qo'shimcha: ' (mobil)' */
  via?: string;
}

export type InventoryErrorCode = keyof Dict['inventoryCount']['errors'];

export interface InvErr {
  ok: false;
  code: InventoryErrorCode;
  error: string;
  status: number;
  details?: Record<string, unknown>;
}
export type InvResult<T> = { ok: true; data: T } | InvErr;

const HTTP_STATUS: Partial<Record<InventoryErrorCode, number>> = {
  moduleOff: 403,
  noPermission: 403,
  countNotFound: 404,
  branchNotFound: 404,
  productNotFound: 404,
  notCountable: 409,
  outOfScope: 409,
  badState: 409,
  openExists: 409,
  locked: 409,
  ambiguous: 409,
  conflict: 409,
  failed: 500,
};

export function fail(d: Dict, code: InventoryErrorCode, params?: Record<string, string | number>, details?: Record<string, unknown>): InvErr {
  const msg = d.inventoryCount.errors[code];
  return { ok: false, code, error: params ? tr(msg, params) : msg, status: HTTP_STATUS[code] ?? 400, ...(details ? { details } : {}) };
}

export function ok<T>(data: T): { ok: true; data: T } {
  return { ok: true, data };
}

/** Modul («inventory») + huquq; birinchi xato qaytadi */
export function guard(ctx: InventoryCtx, perm: PermissionKey | readonly PermissionKey[]): InvErr | null {
  if (!ctx.features.inventory) return fail(ctx.d, 'moduleOff', { label: ctx.d.catalog.features.inventory.label });
  const keys = typeof perm === 'string' ? [perm] : perm;
  if (keys.some((k) => ctx.perms.has(k))) return null;
  return fail(ctx.d, 'noPermission', { label: ctx.d.catalog.permissions[keys[0]].label });
}

export const validId = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);
export const iso = (d?: Date | string | null): string | null => (d ? new Date(d).toISOString() : null);
