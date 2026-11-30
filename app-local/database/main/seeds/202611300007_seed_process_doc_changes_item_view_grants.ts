import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * 2026-11-30 界面审计补片：R-067 设计的「近期变更」页除了 processDocuments.view，
 * 还要求 items.view（物料下拉与变更列表按可见物料裁剪）。039 种子只给了前者，
 * craft / 两个质量角色点进页面时两条端点一起 403；planning 已由 006 后续种子补过，
 * 这里不再重复。
 *
 * 只补 items.view 一个只读动作，不带 viewPurchasePrice / viewSalesPrice / manage，
 * 不建角色、不补用户指派、不改任何已执行种子。全新安装排在 005 之后；已有环境走
 * `pnpm nocobase authz upgrade-r067-process-doc-changes-item-view`。
 * 幂等只看本条授权：形状已在就跳过，重跑一个字不写。
 */
export const ITEM_VIEW_ROLES_FOR_CHANGES = [
  'craft',
  'quality_manager',
  'quality_inspector',
] as const;
export const ITEM_VIEW_RESOURCE = 'items';
export const ITEM_VIEW_ACTION = 'view';

export const itemViewGrantForChanges: PermissionGrant = {
  resource: { type: 'composite', id: ITEM_VIEW_RESOURCE },
  actions: [{ action: ITEM_VIEW_ACTION }],
};

export const itemViewPermissionSetsForChanges: readonly PermissionSet[] =
  ITEM_VIEW_ROLES_FOR_CHANGES.map((role) =>
    definePermissionSet(role)
      .grant(...([itemViewGrantForChanges] as [PermissionGrant, ...PermissionGrant[]]))
      .build(),
  );

/** 键排序后比较：库里读回来的字段顺序与代码里声明的不必一致。 */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonical(nested)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};
const same = (left: unknown, right: unknown): boolean => canonical(left) === canonical(right);

export interface ItemViewChangesGrantResult {
  readonly grants: PermissionGrant[];
  readonly changed: boolean;
  readonly added: readonly string[];
}

/** 纯函数：只补这一条 items.view；已有同形状授权或管理员改过形状都不写。 */
export function grantItemViewForChanges(
  stored: readonly PermissionGrant[],
): ItemViewChangesGrantResult {
  const grants = [...stored];
  if (grants.some((grant) => same(grant, itemViewGrantForChanges))) {
    return { grants, changed: false, added: [] };
  }
  grants.push(itemViewGrantForChanges);
  return { grants, changed: true, added: ['items.view'] };
}

export interface ItemViewChangesGrantReport {
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

export async function persistItemViewForChanges(
  query: QueryAdapter,
): Promise<ItemViewChangesGrantReport> {
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  for (const role of ITEM_VIEW_ROLES_FOR_CHANGES) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', role)
      .executeTakeFirst();
    if (!row) {
      missing.push(role);
      continue;
    }
    const result = grantItemViewForChanges(parseGrants(row.grants));
    if (!result.changed) {
      unchanged.push(role);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify(result.grants), updatedAt: new Date() })
      .where('key', '=', role)
      .execute();
    changed.push(role);
  }
  return { changed, unchanged, missing };
}

export default defineSeed({
  name: '202611300007_seed_process_doc_changes_item_view_grants',
  async run({ query }) {
    await persistItemViewForChanges(query);
  },
});
