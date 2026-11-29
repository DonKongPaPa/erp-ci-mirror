import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-023 W3-3/W3-4：工单与报工的授权不能回头追加到已执行过的 031/032 种子上。
 * 这一颗是新文件：全新安装时排在 032 之后，已有环境 `db apply` 只跑这一颗。
 *
 * planning 建内部生产单与工单；production 报工与上线/完成/关闭/重启；
 * warehouse 只读工单；质量只读报工（质量员另只读工单）；craft 只读工单。
 * root 直通，不写任何权限集。不建角色、不补用户指派、不覆盖已有授权。
 * 幂等只看本条授权（资源、动作、范围）在不在角色上：缺哪条补哪条，重跑不写。
 */
export const WORK_ORDER_ROLES = [
  'craft', 'planning', 'production', 'warehouse', 'quality_inspector', 'quality_manager',
] as const;

export const INTERNAL_ORDERS = 'internalProductionOrders';
export const WORK_ORDERS = 'workOrders';
export const WORK_REPORTS = 'workReports';

/** 资源 → 动作，逐角色收窄；没有列到的资源这个角色一份都不拿。 */
export const WORK_ORDER_ACTIONS_BY_ROLE: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = {
  craft: { [WORK_ORDERS]: ['view'] },
  planning: {
    [INTERNAL_ORDERS]: ['view', 'create', 'update', 'issue'],
    [WORK_ORDERS]: ['view', 'create'],
    [WORK_REPORTS]: ['view'],
  },
  production: {
    [INTERNAL_ORDERS]: ['view', 'create', 'update', 'issue'],
    [WORK_ORDERS]: ['view', 'operate'],
    [WORK_REPORTS]: ['view', 'create', 'post'],
  },
  warehouse: { [WORK_ORDERS]: ['view'] },
  quality_inspector: { [WORK_ORDERS]: ['view'], [WORK_REPORTS]: ['view'] },
  quality_manager: { [WORK_REPORTS]: ['view'] },
};

export const workOrderGrantsFor = (role: string): PermissionGrant[] =>
  Object.entries(WORK_ORDER_ACTIONS_BY_ROLE[role] ?? {}).map(([id, actions]) => ({
    resource: { type: 'composite', id },
    actions: actions.map((action) => ({ action })),
  }));

export const workOrderPermissionSets: readonly PermissionSet[] =
  WORK_ORDER_ROLES.map((role) =>
    definePermissionSet(role)
      .grant(...(workOrderGrantsFor(role) as [PermissionGrant, ...PermissionGrant[]]))
      .build(),
  );

export interface WorkOrderGrantReport {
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
export async function persistWorkOrderGrants(
  query: QueryAdapter,
): Promise<WorkOrderGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const missing: string[] = [];

  for (const role of WORK_ORDER_ROLES) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', role)
      .executeTakeFirst();
    if (!row) {
      // 六个角色都由更早的种子建：这一颗只补授权，不建角色。
      missing.push(role);
      continue;
    }
    const stored = parseGrants(row.grants);
    const additions: PermissionGrant[] = [];
    for (const candidate of workOrderGrantsFor(role)) {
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
  name: '202611280034_seed_work_order_grants',
  async run({ query }) {
    await persistWorkOrderGrants(query);
  },
});
