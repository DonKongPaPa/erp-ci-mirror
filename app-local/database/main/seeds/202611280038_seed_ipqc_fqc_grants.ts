import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-070 复刻波 3 加片二：在 IQC 授权之上只追加两条。
 *
 * 车间拿 inspectionOrders.view（看 IPQC 结果），仓管拿新的窄读 fqcReceiveView
 * （建完工入库单用）。不碰已执行种子里四个角色的既有授权，不建新角色。
 * 幂等只看本条授权（资源 + 动作）在不在角色上，缺哪条补哪条；不比对整份授权，
 * 重跑不写、revision 不动。root 直通，不写进权限集。
 */
const NAMESPACE = 'app-local';
const RESOURCE = 'inspectionOrders';

export const IPQC_FQC_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  production: ['view'],
  warehouse: ['fqcReceiveView'],
};

export const ipqcFqcGrant = (role: string): PermissionGrant => ({
  resource: { type: 'composite', id: RESOURCE },
  actions: (IPQC_FQC_ACTIONS[role] ?? []).map((action) => ({ action })),
});

export const productionIpqcFqcGrant = ipqcFqcGrant('production');
export const warehouseIpqcFqcGrant = ipqcFqcGrant('warehouse');

export const ipqcFqcPermissionSets: readonly PermissionSet[] = [
  definePermissionSet('production')
    .title({ key: 'permissionSets.business.production', ns: NAMESPACE })
    .grant(productionIpqcFqcGrant)
    .build(),
  definePermissionSet('warehouse')
    .title({ key: 'permissionSets.business.warehouse', ns: NAMESPACE })
    .grant(warehouseIpqcFqcGrant)
    .build(),
];

export interface IpqcFqcGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

function grantsText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function parseGrants(value: unknown): PermissionGrant[] {
  return JSON.parse(grantsText(value)) as PermissionGrant[];
}

/** 一条授权已经在角色上：资源与动作都要对上；本片不带范围。 */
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

/** 已有环境：角色上缺的检验动作逐条补；整份授权被改过不影响这些动作的判断。 */
export async function persistIpqcFqcGrants(
  query: QueryAdapter,
): Promise<IpqcFqcGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const set of ipqcFqcPermissionSets) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', set.key)
      .executeTakeFirst();
    if (!row) {
      skipped.push(set.key);
      continue;
    }
    const stored = parseGrants(row.grants);
    const candidate = set.grants[0];
    if (candidate === undefined) {
      skipped.push(set.key);
      continue;
    }
    const missing = candidate.actions.filter(
      (action) => !hasAction(stored, candidate, action),
    );
    if (missing.length === 0) {
      skipped.push(set.key);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify([...stored, {
        resource: candidate.resource,
        actions: missing,
      }]), updatedAt: new Date() })
      .where('key', '=', set.key)
      .execute();
    granted.push(set.key);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202611280038_seed_ipqc_fqc_grants',
  async run({ query }) {
    await persistIpqcFqcGrants(query);
  },
});
