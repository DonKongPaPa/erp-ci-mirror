import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-020 复刻波 3：按工单领料、退料与完工入库的授权不能回头追加到已执行过的种子上。
 * 全新安装时排在 034 之后；已有环境只跑这一颗（或跑升级命令）。
 *
 * 车间与计划建申请、仓管过账与作废、质量只读、采购销售财务不进本片；
 * `workOrders.receiptView` 只给仓管。幂等只看本条授权（资源、动作、范围）在不在角色上。
 * 不建角色、不补用户指派、不覆盖已有授权；root 直通，不写权限集。
 */
export const PRODUCTION_MATERIAL_ROLES = [
  'planning', 'production', 'warehouse', 'quality_inspector', 'quality_manager',
] as const;

export const PRODUCTION_ISSUES = 'productionIssues';
export const MATERIAL_RETURNS = 'materialReturns';
export const WORK_ORDERS = 'workOrders';

export const PRODUCTION_MATERIAL_ACTIONS_BY_ROLE: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = {
  planning: {
    [PRODUCTION_ISSUES]: ['view', 'create', 'update'],
    [MATERIAL_RETURNS]: ['view', 'create', 'update'],
  },
  production: {
    [PRODUCTION_ISSUES]: ['view', 'create', 'update'],
    [MATERIAL_RETURNS]: ['view', 'create', 'update'],
  },
  warehouse: {
    [PRODUCTION_ISSUES]: ['post', 'void'],
    [MATERIAL_RETURNS]: ['post', 'void'],
    [WORK_ORDERS]: ['receiptView'],
  },
  quality_inspector: {
    [PRODUCTION_ISSUES]: ['view'],
    [MATERIAL_RETURNS]: ['view'],
  },
  quality_manager: {
    [PRODUCTION_ISSUES]: ['view'],
    [MATERIAL_RETURNS]: ['view'],
  },
};

export const productionMaterialGrantsFor = (role: string): PermissionGrant[] =>
  Object.entries(PRODUCTION_MATERIAL_ACTIONS_BY_ROLE[role] ?? {}).map(([id, actions]) => ({
    resource: { type: 'composite', id },
    actions: actions.map((action) => ({ action })),
  }));

export const productionMaterialPermissionSets: readonly PermissionSet[] =
  PRODUCTION_MATERIAL_ROLES.map((role) =>
    definePermissionSet(role)
      .grant(...(productionMaterialGrantsFor(role) as [PermissionGrant, ...PermissionGrant[]]))
      .build(),
  );

export interface ProductionMaterialGrantReport {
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

/** 已有环境：缺的本片授权逐条补，别的种子写过的授权不动。 */
export async function persistProductionMaterialGrants(
  query: QueryAdapter,
): Promise<ProductionMaterialGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const missing: string[] = [];

  for (const role of PRODUCTION_MATERIAL_ROLES) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', role)
      .executeTakeFirst();
    if (!row) {
      missing.push(role);
      continue;
    }
    const stored = parseGrants(row.grants);
    const additions: PermissionGrant[] = [];
    for (const candidate of productionMaterialGrantsFor(role)) {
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
  name: '202611280037_seed_work_order_material_grants',
  async run({ query }) {
    await persistProductionMaterialGrants(query);
  },
});
