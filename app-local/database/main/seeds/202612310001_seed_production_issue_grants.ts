import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-155 S3：领料走通需要补的三处授权，不能回头追加到已执行过的种子上。
 * 全新安装时排在 202612230005 之后；已有环境 `pnpm nocobase db apply` 只跑这一颗。
 *
 * 只补最窄的三个动作，不补整项权限：
 * - warehouse 补 `productionIssues.view`：领料单页面（路由与页面守卫）与列表/详情端点
 *   都按这个动作把关，仓管此前只有 post / void，进不了页面；
 * - production 与 planning 补 `inventory.warehouseView`（领料表单的仓库下拉）
 *   与 `boms.explode`（领料表单算计划消耗量）。
 * planning 的 `boms.explode` 在 202611280022 已经有过；幂等只看本条授权在不在，
 * 已有的跳过、不重复写。不建角色、不补用户指派、不覆盖已有授权；root 直通。
 */
export const PRODUCTION_ISSUE_GRANT_ROLES = ['warehouse', 'production', 'planning'] as const;

const PRODUCTION_ISSUES = 'productionIssues';
const INVENTORY = 'inventory';
const BOMS = 'boms';

export const warehouseIssueViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: PRODUCTION_ISSUES },
  actions: [{ action: 'view' }],
};

export const inventoryWarehouseViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: INVENTORY },
  actions: [{ action: 'warehouseView' }],
};

export const bomExplodeGrant: PermissionGrant = {
  resource: { type: 'composite', id: BOMS },
  actions: [{ action: 'explode' }],
};

/** 声明给各角色的新增授权；planning 的 explode 已有，运行时幂等跳过。 */
export const PRODUCTION_ISSUE_GRANTS_BY_ROLE: Readonly<
  Record<string, readonly PermissionGrant[]>
> = {
  warehouse: [warehouseIssueViewGrant],
  production: [inventoryWarehouseViewGrant, bomExplodeGrant],
  planning: [inventoryWarehouseViewGrant, bomExplodeGrant],
};

export const productionIssueGrantsFor = (role: string): readonly PermissionGrant[] =>
  PRODUCTION_ISSUE_GRANTS_BY_ROLE[role] ?? [];

export const productionIssueGrantPermissionSets: readonly PermissionSet[] =
  PRODUCTION_ISSUE_GRANT_ROLES.map((role) =>
    definePermissionSet(role)
      .grant(...(productionIssueGrantsFor(role) as [PermissionGrant, ...PermissionGrant[]]))
      .build(),
  );

export interface ProductionIssueGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

/** 一条授权已经在角色上：资源、动作与范围都要对上，宽范围不算。 */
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

/** 已有环境：角色上缺的授权逐条补，已有的跳过；缺角色不在这里建。 */
export async function persistProductionIssueGrants(
  query: QueryAdapter,
): Promise<ProductionIssueGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];

  for (const role of PRODUCTION_ISSUE_GRANT_ROLES) {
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
    const additions: PermissionGrant[] = [];
    for (const candidate of productionIssueGrantsFor(role)) {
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

  return { granted, skipped };
}

export default defineSeed({
  name: '202612310001_seed_production_issue_grants',
  async run({ query }) {
    await persistProductionIssueGrants(query);
  },
});
