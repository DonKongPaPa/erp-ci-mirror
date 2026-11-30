import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

import {
  grantRevocationKey,
  markGrantRevoked,
} from '../../../server/grant-revocation-ledger.ts';
import { followupItemViewGrant } from './202611300006_seed_followup_grants.ts';

/**
 * R017-07 撤回：只撤 staff 的 items.view。
 *
 * 界面点验确认 #516 之后普通员工打不开 /main/purchase-requests/new，这条物料只读没有用途，
 * 按 AGENTS.md 第 13 条收窄回最小集合。R011-01 的「人人可提」是审批发起，不是请购。
 *
 * 已执行的 006 不改：本文件是新种子，全新安装时排在它之后跑，已有环境
 * `pnpm nocobase db apply` 只跑这一颗；不跑种子的环境执行
 * `pnpm nocobase authz upgrade-r017-revoke-staff-item-view`。
 * planning / dept_manager / purchase 的 items.view、staff 的其它授权一行不动。
 * 撤销记进账本，重跑 followup 命令不会把这一条加回来。
 */
export const REVOKE_ROLE = 'staff';
export const REVOKE_RESOURCE = 'items';
export const REVOKE_ACTION = 'view';
export const REVOCATION_KEY = grantRevocationKey(
  REVOKE_ROLE, REVOKE_RESOURCE, REVOKE_ACTION,
);

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonical(nested)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};

export interface StaffItemViewRevocationResult {
  readonly grants: PermissionGrant[];
  readonly changed: boolean;
}

/** 只删与声明逐字一致的那一条；管理员改过形状或本来就没有都不动别人的授权。 */
export function revokeStaffItemView(
  stored: readonly PermissionGrant[],
): StaffItemViewRevocationResult {
  const index = stored.findIndex(
    (grant) => canonical(grant) === canonical(followupItemViewGrant),
  );
  if (index < 0) {
    return { grants: [...stored], changed: false };
  }
  return { grants: stored.filter((_, position) => position !== index), changed: true };
}

export interface StaffItemViewRevocationReport {
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
}

const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as PermissionGrant[];

export async function persistStaffItemViewRevocation(
  query: QueryAdapter,
): Promise<StaffItemViewRevocationReport> {
  const row = await query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'grants'])
    .where('key', '=', REVOKE_ROLE)
    .executeTakeFirst();
  if (!row) {
    return { changed: [], unchanged: [], missing: [REVOKE_ROLE] };
  }
  const result = revokeStaffItemView(parseGrants(row.grants));
  // 没有这条授权也要记标记：以后跑 followup 命令不会把它加回来。
  await markGrantRevoked(query, REVOKE_ROLE, REVOKE_RESOURCE, REVOKE_ACTION);
  if (!result.changed) {
    return { changed: [], unchanged: [REVOKE_ROLE], missing: [] };
  }
  await query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(result.grants), updatedAt: new Date() })
    .where('key', '=', REVOKE_ROLE)
    .execute();
  return { changed: [REVOKE_ROLE], unchanged: [], missing: [] };
}

export default defineSeed({
  name: '202611300010_seed_staff_item_view_revocation',
  async run({ query }) {
    await persistStaffItemViewRevocation(query);
  },
});
