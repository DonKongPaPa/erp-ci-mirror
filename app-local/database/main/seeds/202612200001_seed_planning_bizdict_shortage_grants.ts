import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * 2026-12-20 流程体验官首轮试跑 A2-F04 / A2-F01：给既有 planning 补两条只读授权。
 *
 * ① `bizDict.view` —— 首页「订单交付提醒」读 `settings/reminder-days`、订单总台账
 *    读 `biz-dict/entries?dictType=project`、请购表单的项目下拉都靠它；只读，不给
 *    `bizDict.manage`，客户档案类字典仍要 `customers.view`，这一条不绕过它。
 * ② 缺料查询页 `page:materialShortages:access` —— 页面路由要页面授权，202611280033
 *    只给了 `materialShortages` 的五个业务动作（routes.ts 注释「种子另补」一直没补），
 *    缺料查询页计划一直打不开。
 *
 * 已执行的种子不可改，这一颗排在 202612130003 之后。只给 planning 补这两条，
 * 别的角色一行不动；不给计划库存页、库存流水、价格或成本相关授权；不建角色、
 * 不写用户指派。幂等只看这两条授权（资源类型、资源 id、动作、范围）在不在
 * planning 上，管理员改过别的授权也照常补；已有的不覆盖、不重排。
 */
export const planningBizDictViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'bizDict' },
  actions: [{ action: 'view' }],
};
export const planningMaterialShortagesPageGrant: PermissionGrant = {
  resource: { type: 'page', id: 'materialShortages' },
  actions: [{ action: 'access' }],
};

/** planning 本片的两条新增授权，供清单测试与升级测试逐项钉住。 */
export const planningBizDictShortageGrants: readonly PermissionGrant[] = [
  planningBizDictViewGrant,
  planningMaterialShortagesPageGrant,
];

export const planningBizDictShortagePermissionSets: readonly PermissionSet[] = [
  definePermissionSet('planning')
    .grant(planningBizDictViewGrant)
    .grant(planningMaterialShortagesPageGrant)
    .build(),
];

export interface PlanningBizDictShortageGrantReport {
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
export async function persistPlanningBizDictShortageGrants(
  query: QueryAdapter,
): Promise<PlanningBizDictShortageGrantReport> {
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
  for (const candidate of planningBizDictShortageGrants) {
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
  name: '202612200001_seed_planning_bizdict_shortage_grants',
  async run({ query }) {
    await persistPlanningBizDictShortageGrants(query);
  },
});
