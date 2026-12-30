import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-001 S1：群客户对应表与变更记录的授权。
 *
 * - 对应表增改（`fqcWechatGroups.manage`）只给质量主管与 root；
 * - 对应表查（`fqcWechatGroups.view`）与变更记录（`fqcWechatGroupChanges.view`）
 *   给质量主管、root、质量员；
 * - 「微信接入设置」页（页面授权 `wechatSettings` 的 access）给这三个角色；
 * - 不授予任何业务角色「用户 · 读」，也不给销售、仓管等无关角色。
 *
 * 新种子，不改已执行的 202611240001。幂等只看本条授权（资源、动作）在不在角色上，
 * 不比对整份授权；缺角色不在这里建。已有环境走
 * `pnpm nocobase authz upgrade-r137-wechat-groups`。
 */
export const WECHAT_SETTINGS_PAGE_ID = 'wechatSettings';

export const wechatSettingsPageGrant: PermissionGrant = {
  resource: { type: 'page', id: WECHAT_SETTINGS_PAGE_ID },
  actions: [{ action: 'access' }],
};

export const wechatGroupsViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'fqcWechatGroups' },
  actions: [{ action: 'view' }],
};

export const wechatGroupsManageGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'fqcWechatGroups' },
  actions: [{ action: 'manage' }],
};

export const wechatGroupChangesViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'fqcWechatGroupChanges' },
  actions: [{ action: 'view' }],
};

export const WECHAT_GROUP_ROLES = [
  'quality_manager',
  'quality_inspector',
  'root',
] as const;
export type WechatGroupRole = (typeof WECHAT_GROUP_ROLES)[number];

export const wechatGroupViewRoles = [
  'quality_manager',
  'quality_inspector',
  'root',
] as const;
export const wechatGroupManageRoles = ['quality_manager', 'root'] as const;

/** 该角色本片应补的全部授权：同一资源的动作合并在一条授权里。 */
export function wechatGroupGrantsFor(
  role: WechatGroupRole,
): readonly PermissionGrant[] {
  const canManage = (wechatGroupManageRoles as readonly string[]).includes(role);
  return [
    {
      resource: { type: 'composite', id: 'fqcWechatGroups' },
      actions: canManage
        ? [{ action: 'view' }, { action: 'manage' }]
        : [{ action: 'view' }],
    },
    wechatGroupChangesViewGrant,
    wechatSettingsPageGrant,
  ];
}

export const wechatGroupPermissionSets: readonly PermissionSet[] =
  WECHAT_GROUP_ROLES.map((role) => {
    const set = definePermissionSet(role);
    for (const grant of wechatGroupGrantsFor(role)) set.grant(grant);
    return set.build();
  });

export interface WechatGroupGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

function hasAction(
  stored: readonly PermissionGrant[],
  candidate: PermissionGrant,
  action: PermissionGrant['actions'][number],
): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === candidate.resource.type &&
      entry.resource.id === candidate.resource.id &&
      entry.actions.some(
        (have) =>
          have.action === action.action &&
          JSON.stringify(have.policy) === JSON.stringify(action.policy),
      ),
  );
}

/** 已有环境：按角色补缺的授权动作；不覆盖别的授权，重跑不写。 */
export async function persistWechatGroupGrants(
  query: QueryAdapter,
): Promise<WechatGroupGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const role of WECHAT_GROUP_ROLES) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', role)
      .executeTakeFirst();
    if (!row) {
      skipped.push(role);
      continue;
    }
    const stored = parseGrants(row.grants);
    const missing: PermissionGrant[] = [];
    for (const candidate of wechatGroupGrantsFor(role)) {
      const absent = candidate.actions.filter(
        (action) => !hasAction(stored, candidate, action),
      );
      if (absent.length > 0) {
        missing.push({ resource: candidate.resource, actions: absent });
      }
    }
    if (missing.length === 0) {
      skipped.push(role);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({
        grants: JSON.stringify([...stored, ...missing]),
        updatedAt: new Date(),
      })
      .where('key', '=', role)
      .execute();
    granted.push(role);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202612230005_seed_wechat_group_grants',
  async run({ query }) {
    await persistWechatGroupGrants(query);
  },
});
