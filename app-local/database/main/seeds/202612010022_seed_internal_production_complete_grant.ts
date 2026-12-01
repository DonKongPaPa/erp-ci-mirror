import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

import { INTERNAL_ORDERS } from './202611280034_seed_work_order_grants.ts';

/**
 * R-023 复刻补齐第三批（RS-MFG-015）：内部生产单的「生产完成」是独立动作，
 * 不与「下达」共用 issue。已有环境不能回头改 034 种子，这一颗是新文件：
 * 给现有能下达的两个角色补 complete；craft / warehouse / quality 只读，一行不动。
 * 不建角色、不补用户指派、不覆盖已有授权。
 * 幂等只看本条授权（资源、动作、范围）在不在角色上：缺哪条补哪条，重跑不写。
 */
export const INTERNAL_COMPLETE_ROLES = ['planning', 'production'] as const;

export const INTERNAL_COMPLETE_ACTIONS_BY_ROLE: Readonly<
  Record<string, readonly string[]>
> = {
  planning: [INTERNAL_ORDERS],
  production: [INTERNAL_ORDERS],
};

export const INTERNAL_COMPLETE_ACTION = 'complete';

export const internalCompleteGrantsFor = (role: string): PermissionGrant[] =>
  (INTERNAL_COMPLETE_ACTIONS_BY_ROLE[role] ?? []).map((id) => ({
    resource: { type: 'composite', id },
    actions: [{ action: INTERNAL_COMPLETE_ACTION }],
  }));

export const internalCompletePermissionSets: readonly PermissionSet[] =
  INTERNAL_COMPLETE_ROLES.map((role) =>
    definePermissionSet(role)
      .grant(
        ...(internalCompleteGrantsFor(role) as [PermissionGrant, ...PermissionGrant[]]),
      )
      .build(),
  );

export interface InternalCompleteGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
  readonly missing: readonly string[];
}

function grantsText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function parseGrants(value: unknown): PermissionGrant[] {
  return JSON.parse(grantsText(value)) as PermissionGrant[];
}

/** 一条授权已经在角色上：资源与动作都要对上，不带范围的宽授权不算。 */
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

/** 已有环境：角色上缺的本颗授权逐条补，整份授权被别的种子改过不影响判断。 */
export async function persistInternalCompleteGrants(
  query: QueryAdapter,
): Promise<InternalCompleteGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const missing: string[] = [];

  for (const role of INTERNAL_COMPLETE_ROLES) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', role)
      .executeTakeFirst();
    if (!row) {
      // 两个角色都由更早的种子建：这一颗只补授权，不建角色。
      missing.push(role);
      continue;
    }
    const stored = parseGrants(row.grants);
    const additions: PermissionGrant[] = [];
    for (const candidate of internalCompleteGrantsFor(role)) {
      const need = candidate.actions.filter(
        (action) => !hasAction(stored, candidate, action),
      );
      if (need.length > 0) additions.push({ resource: candidate.resource, actions: need });
    }
    if (additions.length === 0) {
      skipped.push(role);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify([...stored, ...additions]), updatedAt: new Date() })
      .where('key', '=', role)
      .execute();
    granted.push(role);
  }

  return { granted, skipped, missing };
}

export default defineSeed({
  name: '202612010022_seed_internal_production_complete_grant',
  async run({ query }) {
    await persistInternalCompleteGrants(query);
  },
});
