import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-099 设计更正：一步「完工检验并入库」的新窄动作 `workOrders.fqcAndReceive`。
 *
 * 它只管 `POST /api/work-orders/:id/fqc-and-receive` 这一个端点；客户那里完工检验
 * 与入库是同一个人（仓管）做的，而四个演示角色里只有仓管本来就持入库过账，所以
 * 种子只给仓管（root 本来就有）；质量员、生产、采购等其它角色一份都不给。
 * 不给仓管单独的 `inspectionOrders.create`——仓管不能借这个动作去建别的检验单；
 * 分开走的路仍按原来的动作判定，本种子不改。
 *
 * 幂等只看本条授权（资源类型、资源 id、动作、范围）在不在 warehouse 上：角色带着
 * 别的种子加的授权也照常补，已有本条就跳过；缺角色不在这里建。已有环境走
 * `pnpm nocobase authz upgrade-r136-warehouse-fqc-and-receive`。
 */
export const warehouseFqcAndReceiveRoles = ['warehouse'] as const;

export const warehouseFqcAndReceiveGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'workOrders' },
  actions: [{ action: 'fqcAndReceive' }],
};

export const warehouseFqcAndReceivePermissionSets: readonly PermissionSet[] =
  warehouseFqcAndReceiveRoles.map((role) =>
    definePermissionSet(role).grant(warehouseFqcAndReceiveGrant).build());

export interface WarehouseFqcAndReceiveGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

function hasFqcAndReceive(grants: readonly PermissionGrant[]): boolean {
  return grants.some((entry) =>
    entry.resource.type === warehouseFqcAndReceiveGrant.resource.type &&
    entry.resource.id === warehouseFqcAndReceiveGrant.resource.id &&
    entry.actions.some((action) =>
      warehouseFqcAndReceiveGrant.actions.some((wanted) =>
        action.action === wanted.action &&
        JSON.stringify(action.policy) === JSON.stringify(wanted.policy))));
}

export async function persistWarehouseFqcAndReceiveGrants(
  query: QueryAdapter,
): Promise<WarehouseFqcAndReceiveGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const role of warehouseFqcAndReceiveRoles) {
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
    if (hasFqcAndReceive(stored)) {
      skipped.push(role);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({
        grants: JSON.stringify([...stored, warehouseFqcAndReceiveGrant]),
        updatedAt: new Date(),
      })
      .where('key', '=', role)
      .execute();
    granted.push(role);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202612230004_seed_warehouse_fqc_and_receive_grants',
  async run({ query }) {
    await persistWarehouseFqcAndReceiveGrants(query);
  },
});
