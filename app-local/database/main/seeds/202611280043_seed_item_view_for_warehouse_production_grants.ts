import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * 仓管与车间补 items.view：出入库单与领料单的表单走 GET /api/items 取物料选项，
 * 门槛就是这个动作。只补这一个只读动作。
 *
 * 不给 viewPurchasePrice / viewSalesPrice / manage：价格仍由两个独立动作隔列，
 * 写动作只给 root。全新安装时排在 040 之后；已有环境走 authz upgrade-r077-item-view。
 * 不建角色、不补用户指派、不改任何已执行的种子写过的授权；
 * 幂等只看「本条授权在不在角色上」，缺哪条补哪条，重跑一个字不写。
 */
export const ITEM_VIEW_ROLES = ['warehouse', 'production'] as const;

export const ITEM_VIEW_RESOURCE = 'items';
export const ITEM_VIEW_ACTION = 'view';

export const itemViewGrantsFor = (_role: string): PermissionGrant[] => [{
  resource: { type: 'composite', id: ITEM_VIEW_RESOURCE },
  actions: [{ action: ITEM_VIEW_ACTION }],
}];

export const itemViewPermissionSets: readonly PermissionSet[] =
  ITEM_VIEW_ROLES.map((role) =>
    definePermissionSet(role)
      .grant(...(itemViewGrantsFor(role) as [PermissionGrant, ...PermissionGrant[]]))
      .build(),
  );

export interface ItemViewGrantReport {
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

/** 已有环境：角色上缺的本片授权逐条补，整份授权被别的种子改过不影响判断。 */
export async function persistItemViewGrants(
  query: QueryAdapter,
): Promise<ItemViewGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const missing: string[] = [];

  for (const role of ITEM_VIEW_ROLES) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', role)
      .executeTakeFirst();
    if (row === undefined) {
      // 两个角色都由更早的种子建：这一颗只补授权，不建角色。
      missing.push(role);
      continue;
    }
    const stored = parseGrants(row.grants);
    const additions: PermissionGrant[] = [];
    for (const candidate of itemViewGrantsFor(role)) {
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
  name: '202611280043_seed_item_view_for_warehouse_production_grants',
  async run({ query }) {
    await persistItemViewGrants(query);
  },
});
