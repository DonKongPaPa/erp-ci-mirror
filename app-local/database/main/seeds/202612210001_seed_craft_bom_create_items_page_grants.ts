import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * 2026-12-21 体验官小修片 B（待确认页 R133-02 的默认答案，主会话裁决收窄）：
 * 演示「工艺」账号使用的业务角色 craft 补两条窄授权。
 *
 * ① `boms.create` —— 工艺能建 BOM；不给 `update` / `void`，也不给展开动作
 *    （已有的 `view` / `explode` 由 202611280022 种子给）。
 * ② `page:items:access` —— 打开物品页；craft 本来就有 `items.view` 与
 *    `processDocuments.maintain`，此前缺的只是页面访问权。
 *
 * 不授 `items.manage`（含改价，不是窄权限）、不给 BOM 的 `update` / `void`、
 * 不给工序管理（`mesSettings.maintain`）、不改别的角色。已执行的种子不可改，
 * 这一颗排在 202612200001 之后；已有环境走
 * `pnpm nocobase authz upgrade-r019-craft-bom-create-items-page`。
 * 幂等只看这两条授权（资源类型、资源 id、动作、范围）在不在 craft 上，
 * 管理员改过别的授权也照常补；已有的不覆盖、不重排；缺角色不在这里建。
 */
export const craftBomCreateGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'boms' },
  actions: [{ action: 'create' }],
};

export const craftItemsPageGrant: PermissionGrant = {
  resource: { type: 'page', id: 'items' },
  actions: [{ action: 'access' }],
};

/** craft 本片的两条新增授权，供清单测试与升级测试逐项钉住。 */
export const craftBomCreateItemsPageGrants: readonly PermissionGrant[] = [
  craftBomCreateGrant,
  craftItemsPageGrant,
];

export const craftBomCreateItemsPagePermissionSets: readonly PermissionSet[] = [
  definePermissionSet('craft')
    .grant(craftBomCreateGrant)
    .grant(craftItemsPageGrant)
    .build(),
];

export interface CraftBomCreateItemsPageGrantReport {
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

/** 已有环境：craft 缺的本条授权逐条补；整份授权被改过不影响判断。 */
export async function persistCraftBomCreateItemsPageGrants(
  query: QueryAdapter,
): Promise<CraftBomCreateItemsPageGrantReport> {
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
  for (const candidate of craftBomCreateItemsPageGrants) {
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
  name: '202612210001_seed_craft_bom_create_items_page_grants',
  async run({ query }) {
    await persistCraftBomCreateItemsPageGrants(query);
  },
});
