import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-077 P-3：给既有 planning 角色补两项缺口授权。排在 040 之后，不改任何已执行种子。
 *
 * ① purchaseOrders.ledgerView —— 采购订单的窄台账读，列口径与 salesOrders.ledgerView
 *    一致（不回价格、金额、客户/供应商联系方式），planning 拿它而不拿订单 view。
 * ② stocktakings.view —— 设计对照表 R-077.md:44 只写「计划经理复盘」未列具体动作，
 *    R-077.md:79 写 `stocktaking.*`；按「拿不准按窄的给」只授 view。
 *
 * 幂等只看本条授权（资源、动作、范围）在不在 planning 上，不比对整份授权 ——
 * 管理员改过别的授权也照常补这条，已有的不覆盖、不重排。不建角色、不写用户指派。
 */
/** R-077.md:79：数据范围用 allRecords 起步；范围键是 storable 集合名。 */
const LEDGER_SCOPES = {
  purchaseOrders: 'allRecords',
  purchaseOrderLines: 'allRecords',
  partners: 'allRecords',
  bizDictEntries: 'allRecords',
} as const;
const purchaseLedgerGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'purchaseOrders' },
  actions: [{
    action: 'ledgerView',
    policy: { type: 'composite', scopes: LEDGER_SCOPES },
  }],
};
const stocktakingViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'stocktakings' },
  actions: [{ action: 'view' }],
};

/** planning 本片的两条新增授权，供清单测试与升级测试逐项钉住。 */
export const planningGapGrants: readonly PermissionGrant[] = [
  purchaseLedgerGrant,
  stocktakingViewGrant,
];

export const planningGapPermissionSets: readonly PermissionSet[] = [
  definePermissionSet('planning')
    .grant(purchaseLedgerGrant)
    .grant(stocktakingViewGrant)
    .build(),
];

export interface PlanningGapGrantReport {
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

/** 已有环境：缺的本条授权逐条补；整份授权被改过不影响判断。 */
export async function persistPlanningGapGrants(
  query: QueryAdapter,
): Promise<PlanningGapGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const row = await query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'grants'])
    .where('key', '=', 'planning')
    .executeTakeFirst();
  // planning 由 003 号种子建出；缺角色不在这里建，交给已有环境自己维护。
  if (!row) {
    skipped.push('planning');
    return { granted, skipped };
  }
  const stored = parseGrants(row.grants);
  const missing: PermissionGrant[] = [];
  for (const candidate of planningGapGrants) {
    const absent = candidate.actions.filter(
      (action) => !hasAction(stored, candidate, action),
    );
    if (absent.length !== 0) {
      missing.push({ resource: candidate.resource, actions: absent });
    }
  }
  if (missing.length === 0) {
    skipped.push('planning');
    return { granted, skipped };
  }
  await query
    .updateTable('authorizationPermissionSets')
    .set({
      grants: JSON.stringify([...stored, ...missing]),
      updatedAt: new Date(),
    })
    .where('key', '=', 'planning')
    .execute();
  granted.push('planning');
  return { granted, skipped };
}

export default defineSeed({
  name: '202611280041_seed_planning_gap_grants',
  async run({ query }) {
    await persistPlanningGapGrants(query);
  },
});
