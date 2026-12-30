import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * 2026-12-22 待确认页 R133-02 的默认做法：演示「工艺」账号使用的业务角色 craft
 * 补一条只能新建的窄授权 `items.create`。
 *
 * 物料主数据原来只有 `items.manage` 一条写路径，它同时能改价、改停用、复制、
 * 建改单位与类目；直接授太宽。`items.create` 只含新建会写的列，不含两个基准价
 * （新建物料不能带价格，价格由采购 / 计划填）。不授 `items.viewPurchasePrice` /
 * `items.viewSalesPrice` / `items.manage`，不给别的角色，也不改别的种子。
 *
 * 已执行的种子不可改；这一颗排在 202612210001 之后。已有环境走
 * `pnpm nocobase authz upgrade-r019-craft-items-create`。幂等只看这一条授权
 * （资源类型、资源 id、动作、范围）在不在 craft 上，管理员改过别的授权也照常补；
 * 已有的不覆盖、不重排；缺角色不在这里建。
 */
export const craftItemsCreateGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'items' },
  actions: [{ action: 'create' }],
};

/** craft 本片的唯一新增授权，供清单测试与升级测试钉住。 */
export const craftItemsCreateGrants: readonly PermissionGrant[] = [
  craftItemsCreateGrant,
];

export const craftItemsCreatePermissionSets: readonly PermissionSet[] = [
  definePermissionSet('craft').grant(craftItemsCreateGrant).build(),
];

export interface CraftItemsCreateGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

const TARGET = 'craft';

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

/** 已有环境：craft 缺的 items.create 逐条补；整份授权被改过不影响判断。 */
export async function persistCraftItemsCreateGrant(
  query: QueryAdapter,
): Promise<CraftItemsCreateGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const row = await query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'grants'])
    .where('key', '=', TARGET)
    .executeTakeFirst();
  // craft 由 202611280022 种子建出；缺角色不在这里建，交给已有环境自己维护。
  if (!row) {
    skipped.push(TARGET);
    return { granted, skipped };
  }
  const stored = parseGrants(row.grants);
  const missing: PermissionGrant[] = [];
  for (const candidate of craftItemsCreateGrants) {
    const absent = candidate.actions.filter(
      (action) => !hasAction(stored, candidate, action),
    );
    if (absent.length !== 0) {
      missing.push({ resource: candidate.resource, actions: absent });
    }
  }
  if (missing.length === 0) {
    skipped.push(TARGET);
    return { granted, skipped };
  }
  await query
    .updateTable('authorizationPermissionSets')
    .set({
      grants: JSON.stringify([...stored, ...missing]),
      updatedAt: new Date(),
    })
    .where('key', '=', TARGET)
    .execute();
  granted.push(TARGET);
  return { granted, skipped };
}

export default defineSeed({
  name: '202612220001_seed_craft_items_create_grant',
  async run({ query }) {
    await persistCraftItemsCreateGrant(query);
  },
});
