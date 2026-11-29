import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-092：单台码四个动作的授权不能回头追加到已执行过的 034 种子上。
 * 这一颗是新文件：全新安装时排在 034 之后，已有环境 `db apply` 只跑这一颗。
 *
 * planning 生成/打印/作废；warehouse 生成/打印/作废加窄读定位；production 只有
 * lookup 窄读；质量、采购、销售、财务一份都不拿，追溯仍走既有单据读权限。
 * root 直通，不写任何权限集。幂等只看本条授权（资源、动作、范围）在不在角色上。
 */
export const PRODUCT_UNIT_ROLES = ['planning', 'warehouse', 'production'] as const;

export const PRODUCT_UNITS = 'productUnits';

/** 资源 → 动作，逐角色收窄；没有列到的角色一份都不拿。 */
export const PRODUCT_UNIT_ACTIONS_BY_ROLE: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = {
  planning: { [PRODUCT_UNITS]: ['generate', 'view', 'void'] },
  warehouse: { [PRODUCT_UNITS]: ['generate', 'lookup', 'view', 'void'] },
  production: { [PRODUCT_UNITS]: ['lookup'] },
};

export const productUnitGrantsFor = (role: string): PermissionGrant[] =>
  Object.entries(PRODUCT_UNIT_ACTIONS_BY_ROLE[role] ?? {}).map(([id, actions]) => ({
    resource: { type: 'composite', id },
    actions: actions.map((action) => ({ action })),
  }));

export const productUnitPermissionSets: readonly PermissionSet[] =
  PRODUCT_UNIT_ROLES.map((role) =>
    definePermissionSet(role)
      .grant(...(productUnitGrantsFor(role) as [PermissionGrant, ...PermissionGrant[]]))
      .build(),
  );

export interface ProductUnitGrantReport {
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

/** 已有环境：角色上缺的本片授权逐条补，整份授权被别的种子改过不影响判断。 */
export async function persistProductUnitGrants(
  query: QueryAdapter,
): Promise<ProductUnitGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const missing: string[] = [];

  for (const role of PRODUCT_UNIT_ROLES) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', role)
      .executeTakeFirst();
    if (!row) {
      // 三个角色都由更早的种子建：这一颗只补授权，不建角色。
      missing.push(role);
      continue;
    }
    const stored = parseGrants(row.grants);
    const additions: PermissionGrant[] = [];
    for (const candidate of productUnitGrantsFor(role)) {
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
  name: '202611280036_seed_product_unit_grants',
  async run({ query }) {
    await persistProductUnitGrants(query);
  },
});
