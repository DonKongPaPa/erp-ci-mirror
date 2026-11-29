import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-091：看板只读动作的新种子，全新安装时排在 034 之后；已有环境走升级命令。
 *
 * 只给七个现成岗位 productionDashboards.view，root 直通不写权限集。
 * 不建角色、不补用户指派、不改别的种子写过的授权；
 * 幂等只看「本条授权在不在角色上」，缺哪条补哪条，重跑一个字不写。
 * 页面入口由页面片的种子登记 —— 本片没有页面，不猜页面 id。
 */
export const DASHBOARD_ROLES = [
  'planning', 'production', 'warehouse', 'quality_manager',
  'quality_inspector', 'finance', 'craft',
] as const;

export const DASHBOARD_RESOURCE = 'productionDashboards';
export const DASHBOARD_ACTION = 'view';

export const dashboardGrantsFor = (_role: string): PermissionGrant[] => [{
  resource: { type: 'composite', id: DASHBOARD_RESOURCE },
  actions: [{ action: DASHBOARD_ACTION }],
}];

export const dashboardPermissionSets: readonly PermissionSet[] =
  DASHBOARD_ROLES.map((role) =>
    definePermissionSet(role)
      .grant(...(dashboardGrantsFor(role) as [PermissionGrant, ...PermissionGrant[]]))
      .build(),
  );

export interface DashboardGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
  readonly missing: readonly string[];
}

function parseGrants(value: unknown): PermissionGrant[] {
  return JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as PermissionGrant[];
}

/** 资源与动作都对上才算本条授权已在；范围不同的宽授权不算。 */
function hasAction(
  stored: readonly PermissionGrant[],
  candidate: PermissionGrant,
  action: PermissionGrant['actions'][number],
): boolean {
  return stored.some((entry) =>
    entry.resource.type === candidate.resource.type &&
    entry.resource.id === candidate.resource.id &&
    entry.actions.some((have) =>
      have.action === action.action &&
      JSON.stringify(have.policy) === JSON.stringify(action.policy)));
}

export async function persistDashboardGrants(
  query: QueryAdapter,
): Promise<DashboardGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const missing: string[] = [];
  for (const role of DASHBOARD_ROLES) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', role)
      .executeTakeFirst();
    if (row === undefined) {
      missing.push(role);
      continue;
    }
    const stored = parseGrants(row.grants);
    const additions: PermissionGrant[] = [];
    for (const candidate of dashboardGrantsFor(role)) {
      const need = candidate.actions.filter((action) => !hasAction(stored, candidate, action));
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
  name: '202611280040_seed_production_dashboard_grants',
  async run({ query }) {
    await persistDashboardGrants(query);
  },
});
