import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

import {
  grantRevocationKey,
  listGrantRevocations,
} from '../../../server/grant-revocation-ledger.ts';

/**
 * R-086 第 8 条：销售流程设置与员工目标管理的授权。
 *
 * 流程阶段三动作 + 页面只给 sales；员工目标三动作 + 页面给 sales 与 dept_manager。
 * viewAll 不给任何权限集 —— root 天然全通，因此只有 root 能看到全部员工的目标。
 * 不建角色、不动别的角色；root 不写进权限集。
 *
 * 幂等：本条动作都已在授权里就不写；撤销账本里明确撤掉的动作不补回；
 * 管理员改过别的授权也不重排、不覆盖。
 *
 * 号段：当前最大种子 202612020001，本片排 02（202612020002）。
 */
const STAGE_GRANTS: readonly PermissionGrant[] = [
  {
    resource: { type: 'composite', id: 'salesFlowStages' },
    actions: [{ action: 'view' }, { action: 'create' }, { action: 'update' }],
  },
  { resource: { type: 'page', id: 'salesFlowStages' }, actions: [{ action: 'access' }] },
];

const TARGET_GRANTS: readonly PermissionGrant[] = [
  {
    resource: { type: 'composite', id: 'salesTargets' },
    actions: [{ action: 'view' }, { action: 'create' }, { action: 'update' }],
  },
  { resource: { type: 'page', id: 'salesTargets' }, actions: [{ action: 'access' }] },
];

const TARGETS: Readonly<Record<string, readonly PermissionGrant[]>> = {
  sales: [...STAGE_GRANTS, ...TARGET_GRANTS],
  dept_manager: TARGET_GRANTS,
};

const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as PermissionGrant[];

function hasGrant(stored: readonly PermissionGrant[], wanted: PermissionGrant): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === wanted.resource.type &&
      entry.resource.id === wanted.resource.id &&
      wanted.actions.every((action) =>
        entry.actions.some((have) => have.action === action.action && have.policy === undefined),
      ),
  );
}

export interface SalesGoalsGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

export async function persistSalesGoalsGrants(
  query: QueryAdapter,
): Promise<SalesGoalsGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const revoked = await listGrantRevocations(query);
  for (const [key, wanted] of Object.entries(TARGETS)) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', key)
      .executeTakeFirst();
    if (!row) {
      skipped.push(key);
      continue;
    }
    const stored = parseGrants(row.grants);
    const missing = wanted
      .map((entry) => ({
        resource: entry.resource,
        actions: entry.actions.filter(
          (action) => !revoked.has(grantRevocationKey(key, entry.resource.id, action.action)),
        ),
      }))
      .filter((entry) => entry.actions.length > 0)
      .filter((entry) => !hasGrant(stored, entry));
    if (missing.length === 0) {
      skipped.push(key);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify([...stored, ...missing]), updatedAt: new Date() })
      .where('key', '=', key)
      .execute();
    granted.push(key);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202612020002_seed_sales_goals_grants',
  async run({ query }: { readonly query: QueryAdapter }): Promise<void> {
    await persistSalesGoalsGrants(query);
  },
});
