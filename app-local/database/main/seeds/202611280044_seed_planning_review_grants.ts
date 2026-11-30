import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-077 P-4：给既有 planning 补一项缺口授权 —— `salesOrders.view`。
 * 排在 043 之后，不改任何已执行种子。
 *
 * 为什么只补 view：详情端点 `GET /sales-orders/:id` 只认 `salesOrders.view`，
 * 没有它计划经理连评审页签所在的详情都打不开。价格列由 `viewPrice` 单独隔列，
 * 这一片刻意不给 —— 详情端点在没有 viewPrice 时回包里没有单价、金额与税额列。
 * 评审六个动作与选人的 bizOptions.view 在 003 / 015 已经给过，不在这里重复。
 *
 * 幂等只看本条授权（资源、动作、范围）在不在 planning 上，不比对整份授权 ——
 * 管理员改过别的授权也照常补这条，已有的不覆盖、不重排。不建角色、不写用户指派。
 */
export const salesOrdersViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'salesOrders' },
  actions: [{ action: 'view' }],
};

/** planning 本片唯一新增授权，供清单测试与升级测试逐项钉住。 */
export const planningReviewGrants: readonly PermissionGrant[] = [
  salesOrdersViewGrant,
];

export const planningReviewPermissionSets: readonly PermissionSet[] = [
  definePermissionSet('planning')
    .grant(salesOrdersViewGrant)
    .build(),
];

export interface PlanningReviewGrantReport {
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
export async function persistPlanningReviewGrants(
  query: QueryAdapter,
): Promise<PlanningReviewGrantReport> {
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
  for (const candidate of planningReviewGrants) {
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
  name: '202611280044_seed_planning_review_grants',
  async run({ query }) {
    await persistPlanningReviewGrants(query);
  },
});
