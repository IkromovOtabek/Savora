/**
 * `InventoryCtx` qurish: web server action (sessiya), web API (eksport) va mobil API (Bearer token).
 * Huquqlar har safar tenant DB'dan (loadUserPermissions — o'chiq modul huquqlari kesilgan).
 */
import { NextResponse } from 'next/server';
import { getTenantSession } from '../tenantSession';
import { getApiTenantContext } from '../auth';
import { authenticateMobile } from '../mobileAuth';
import { getMasterModels } from '../masterDb';
import { getTenantModels } from '../tenantDb';
import { resolveOrgFeatures } from '../features';
import { loadUserPermissions } from '../permissionGuard';
import { getDict } from '../i18n/server';
import { getDictionary } from '../i18n/dict';
import type { InvErr, InvResult, InventoryCtx } from './context';

export async function inventoryCtxFromSession(): Promise<InventoryCtx> {
  const { user, features, ...models } = await getTenantSession();
  const [perms, d] = await Promise.all([loadUserPermissions(user), getDict()]);
  return { user, m: models, perms, features, d };
}

export async function inventoryCtxFromApi(): Promise<InventoryCtx | NextResponse> {
  const ctx = await getApiTenantContext();
  const d = await getDict();
  if (!ctx) return NextResponse.json({ error: d.stock.export.authRequired, code: 'unauthorized' }, { status: 401 });
  const { user, org } = ctx;
  const [models, perms] = await Promise.all([getTenantModels(user.dbName!), loadUserPermissions(user)]);
  return { user, m: models, perms, features: resolveOrgFeatures(org), d };
}

/** Mobil (Bearer token; muddati tugagan do'konda yozish — 402, lib/mobileAuth). Xabarlar o'zbekcha */
export async function inventoryCtxFromMobile(req: Request): Promise<InventoryCtx | NextResponse> {
  const auth = await authenticateMobile(req);
  if (auth instanceof NextResponse) return auth;
  if (!auth.dbName || !auth.organizationId) return NextResponse.json({ error: 'Avtorizatsiya kerak.', code: 'unauthorized' }, { status: 401 });
  const { Organization } = await getMasterModels();
  const org = await Organization.findById(auth.organizationId).select('plan features businessType').lean();
  if (!org) return NextResponse.json({ error: 'Avtorizatsiya kerak.', code: 'unauthorized' }, { status: 401 });
  const [models, perms] = await Promise.all([getTenantModels(auth.dbName), loadUserPermissions(auth)]);
  return { user: auth, m: models, perms, features: resolveOrgFeatures(org), d: getDictionary('uz'), via: ' (mobil)' };
}

export function toResponse<T>(r: InvResult<T>, okStatus = 200): NextResponse {
  if (r.ok) return NextResponse.json(r.data, { status: okStatus, headers: { 'Cache-Control': 'no-store' } });
  return errorResponse(r);
}

export function errorResponse(e: InvErr): NextResponse {
  return NextResponse.json({ error: e.error, code: e.code, ...(e.details ? { details: e.details } : {}) }, { status: e.status, headers: { 'Cache-Control': 'no-store' } });
}
