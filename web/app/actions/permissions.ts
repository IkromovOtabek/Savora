'use server';

import { isValidObjectId } from 'mongoose';
import { revalidatePath } from 'next/cache';
import { requireSuperAdmin } from '@/lib/auth';
import { getTenantPermSession } from '@/lib/tenantSession';
import { getTenantModels } from '@/lib/tenantDb';
import { getMasterModels } from '@/lib/masterDb';
import { capGrantsToActor, userCan } from '@/lib/permissionGuard';
import { blockDisabledModuleGrants, effectivePermissionsWithRole, isPermissionKey, rolePermissionList, normalizeUserPermissions, PERMISSIONS, PERMISSIONS_VERSION, type PermissionKey } from '@/lib/permissions';
import { recordAudit } from '@/lib/audit';
import { getDict, type Dict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';

type State = { error?: string; success?: string } | null;

type TenantUserModel = Awaited<ReturnType<typeof getTenantModels>>['User'];

/**
 * Bitta filial-login huquqlarini saqlaydi. Admin (do'kon egasi) huquqlari o'zgarmaydi —
 * u doim hammasiga ega. Natija rol standartiga teng bo'lsa — maydon tozalanadi.
 */
async function savePermissions(
  User: TenantUserModel,
  userId: string,
  raw: readonly unknown[],
  reset: boolean,
  d: Dict,
): Promise<{ ok: true; username: string; list: PermissionKey[] | undefined } | { ok: false; error: string }> {
  if (!isValidObjectId(userId)) return { ok: false, error: d.crm.team.errUserNotFound };
  const target = await User.findById(userId);
  if (!target) return { ok: false, error: d.crm.team.errUserNotFound };
  if (target.role !== 'user') return { ok: false, error: d.crm.team.errAdminAlways };

  const list = reset ? undefined : normalizeUserPermissions(raw);
  target.set('permissions', list);
  target.set('permVersion', list ? PERMISSIONS_VERSION : undefined);
  // Shaxsiy sozlash — rol bog'lanishi olib tashlanadi (aks holda rol ustun turib, o'zgarish ta'sir qilmasdi)
  target.set('roleId', undefined);
  await target.save();
  return { ok: true, username: target.username, list };
}

function summaryOf(list: PermissionKey[] | undefined): string {
  if (!list) return 'rol standarti';
  if (list.length === 0) return 'hech qanday huquq';
  return list.map((k) => PERMISSIONS[k].label).join(', ');
}

/** Do'kon egasi — filial login huquqlarini o'zgartiradi (/app/users) */
export async function updateUserPermissionsAction(_prev: State, formData: FormData): Promise<State> {
  const { user, User, features } = await getTenantPermSession('users.manage');
  const d = await getDict();
  if (!(await userCan(user, 'users.manage'))) return { error: tr(d.catalog.permissionDeniedNamed, { label: d.catalog.permissions['users.manage'].label }) };

  const userId = String(formData.get('userId') || '');
  const reset = formData.get('reset') === '1';
  // Filial login o'z huquqini/rolini o'zgartira olmaydi (o'ziga huquq qo'shib olmasin)
  if (user.role !== 'admin' && userId === user.id) return { error: d.catalog.selfEditDenied };

  // Rol biriktirish: roleId berilgan (bo'sh emas) — huquqlar roldan olinadi
  const roleId = String(formData.get('roleId') || '');
  if (roleId) {
    const { Role } = await getTenantModels(user.dbName!);
    if (!isValidObjectId(roleId) || !isValidObjectId(userId)) return { error: d.crm.team.roles.notFound };
    const role = await Role.findById(roleId).select('name permissions permVersion').lean();
    if (!role) return { error: d.crm.team.roles.notFound };
    // Filial login faqat o'zida bor huquqlardan oshmaydigan rolni biriktira oladi
    if (user.role !== 'admin') {
      const rolePerms = rolePermissionList(role);
      if ((await capGrantsToActor(user, rolePerms, new Set())).length !== rolePerms.length) return { error: d.catalog.grantBeyondOwn };
    }
    const target = await User.findOneAndUpdate({ _id: userId, role: 'user' }, { $set: { roleId: role._id } }).select('username').lean();
    if (!target) return { error: d.crm.team.errUserNotFound };
    await recordAudit(user, { action: 'user.role', entity: 'user', entityId: userId, summary: `Rol biriktirildi: ${target.username} — ${role.name}` });
    revalidatePath('/app/users');
    return { success: tr(d.crm.team.roles.assigned, { name: role.name }) };
  }
  // O'chiq modul (Super Admin) huquqini egasi yangidan bera olmaydi — faqat avval bori qoladi.
  // Avvalgi holat rol bog'lanishi uzilishidan OLDIN o'qiladi.
  let prev = new Set<PermissionKey>();
  if (isValidObjectId(userId)) {
    const { Role } = await getTenantModels(user.dbName!);
    const cur = await User.findOne({ _id: userId, role: 'user' }).select('role permissions permVersion roleId').lean();
    const curRole = cur?.roleId ? await Role.findById(cur.roleId).select('permissions permVersion').lean() : null;
    if (cur) prev = effectivePermissionsWithRole(cur, curRole);
  }
  const raw = await capGrantsToActor(user, blockDisabledModuleGrants(formData.getAll('perm'), prev, features), prev);

  // Shaxsiy sozlash — rol bog'lanishi olib tashlanadi
  if (isValidObjectId(userId)) await User.updateOne({ _id: userId, role: 'user' }, { $unset: { roleId: 1 } });

  const res = await savePermissions(User, userId, raw, reset, d);
  if (!res.ok) return { error: res.error };

  await recordAudit(user, {
    action: 'user.permissions',
    entity: 'user',
    entityId: userId,
    summary: `Huquqlar o'zgardi: ${res.username} — ${summaryOf(res.list)}`,
    meta: { permissions: res.list ?? null },
  });
  revalidatePath('/app/users');
  return { success: reset ? d.crm.team.permsReset : d.crm.team.permsSaved };
}

/**
 * Super admin — do'kon ichidagi barcha filial loginlari huquqlari matritsasini saqlaydi.
 * Forma: userId (bir nechta) + perm_<userId> (belgilangan huquqlar).
 */
export async function superUpdateOrgPermissionsAction(_prev: State, formData: FormData): Promise<State> {
  const admin = await requireSuperAdmin();
  const d = await getDict();

  const orgId = String(formData.get('orgId') || '');
  if (!orgId || !isValidObjectId(orgId)) return { error: d.crm.team.errOrgId };
  const { Organization } = await getMasterModels();
  const org = await Organization.findById(orgId).select('dbName').lean();
  if (!org) return { error: d.crm.team.errOrgNotFound };

  const { User, Role } = await getTenantModels(org.dbName);
  const resetUser = String(formData.get('resetUser') || '');
  const userIds = [...new Set(formData.getAll('userId').map(String))].filter((id) => isValidObjectId(id));
  // O'zgarmagan ustunlar saqlanmaydi — rol biriktirilgan xodimning roli bekorga uzilmasin
  const current = await User.find({ _id: { $in: userIds }, role: 'user' }).select('role permissions permVersion roleId').lean();
  const roleIds = current.map((u) => u.roleId).filter(Boolean);
  const roles = roleIds.length ? await Role.find({ _id: { $in: roleIds } }).select('permissions permVersion').lean() : [];
  const roleById = new Map(roles.map((r) => [String(r._id), r]));
  const currentById = new Map(current.map((u) => [String(u._id), u]));
  let saved = 0;
  for (const userId of userIds) {
    const raw = formData.getAll(`perm_${userId}`);
    const cur = currentById.get(userId);
    if (cur && resetUser !== userId) {
      const now = effectivePermissionsWithRole(cur, cur.roleId ? roleById.get(String(cur.roleId)) : null);
      const next = new Set(raw.filter((k): k is PermissionKey => isPermissionKey(k) && !PERMISSIONS[k].adminOnly));
      if (now.size === next.size && [...now].every((k) => next.has(k))) continue;
    }
    const res = await savePermissions(User, userId, raw, resetUser === userId, d);
    if (!res.ok) return { error: res.error };
    saved++;
    await recordAudit(
      { username: `platforma:${admin.username}`, role: 'super_admin', dbName: org.dbName },
      {
        action: 'user.permissions',
        entity: 'user',
        entityId: userId,
        summary: `Platforma huquqlarni o'zgartirdi: ${res.username} — ${summaryOf(res.list)}`,
        meta: { permissions: res.list ?? null },
      },
    );
  }

  revalidatePath(`/super/organizations/${orgId}`);
  return { success: saved ? tr(d.crm.team.permsSavedN, { n: saved }) : d.crm.team.noBranchLogins };
}
