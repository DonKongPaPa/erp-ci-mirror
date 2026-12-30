import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-022 R022-02：销售订单详情与评审面板每一行显示物料现存量，只给计划开一个最窄的
 * 库存只读授权 `inventory.balanceView`（只允许读按物料汇总的现存量，不含仓库明细、
 * 批次、成本；不给库存页、库存流水或任何业务单据动作）。
 *
 * 已执行的种子不可改，这一颗排在 202612220003 之后。只给 planning 补这一条，
 * 销售、采购、仓管的授权一行不动（仓管已有的 stockView 照旧）；不建角色、不写
 * 用户指派。幂等只看本条授权（资源类型、资源 id、动作、范围）在不在 planning 上，
 * 管理员改过别的授权也照常补；已有的不覆盖、不重排。存量环境走
 * `pnpm nocobase authz upgrade-r134-stock-balance-view`。
 */
export const planningStockBalanceViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'inventory' },
  actions: [{ action: 'balanceView' }],
};

/** planning 本片的新增授权，供清单测试与升级测试逐项钉住。 */
export const planningStockBalanceViewGrants: readonly PermissionGrant[] = [
  planningStockBalanceViewGrant,
];

export const planningStockBalanceViewPermissionSets: readonly PermissionSet[] = [
  definePermissionSet('planning')
    .grant(planningStockBalanceViewGrant)
    .build(),
];

export interface PlanningStockBalanceViewGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

const TARGET = 'planning';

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

/** 已有环境：planning 缺的 balanceView 补上；整份授权被改过不影响判断。 */
export async function persistPlanningStockBalanceViewGrants(
  query: QueryAdapter,
): Promise<PlanningStockBalanceViewGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const row = await query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'grants'])
    .where('key', '=', TARGET)
    .executeTakeFirst();
  // planning 由 003 号种子建出；缺角色不在这里建。
  if (!row) {
    skipped.push(TARGET);
    return { granted, skipped };
  }
  const stored = parseGrants(row.grants);
  const missing: PermissionGrant[] = [];
  for (const candidate of planningStockBalanceViewGrants) {
    const absent = candidate.actions.filter(
      (action) => !hasAction(stored, candidate, action),
    );
    if (absent.length !== 0) {
      missing.push({ resource: candidate.resource, actions: absent });
    }
  }
  if (missing.length === 0) {
    skipped.push(TARGET);
    return { granted, skipped };
  }
  await query
    .updateTable('authorizationPermissionSets')
    .set({
      grants: JSON.stringify([...stored, ...missing]),
      updatedAt: new Date(),
    })
    .where('key', '=', TARGET)
    .execute();
  granted.push(TARGET);
  return { granted, skipped };
}

export default defineSeed({
  name: '202612230001_seed_planning_stock_balance_view_grants',
  async run({ query }) {
    await persistPlanningStockBalanceViewGrants(query);
  },
});
