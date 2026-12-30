import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';
import { randomUUID } from 'node:crypto';

/**
 * R-028 售后加片（R028-03）：新增「售后」角色。已执行的种子不改，另起一颗。
 *
 * 它只持两件事：客户页（customers）的页面授权与客户资源上的只读联系方式窄动作
 * `customers.viewContacts`。不授 customers.view / create / update / options /
 * financeLedgerView，不授供应商、联系记录、销售退货或其它页面。
 * root 直通，不写进任何权限集；销售、采购与其它角色的既有授权一字不改。
 *
 * 幂等只看 key 在不在：已存在时整颗跳过，不覆盖管理员改过的角色。
 */
const NAMESPACE = 'app-local';

export const AFTER_SALES_PERMISSION_SET = 'after_sales';
export const AFTER_SALES_TITLE = {
  key: 'permissionSets.business.afterSales',
  ns: NAMESPACE,
} as const;

const AFTER_SALES_PAGE_GRANT: PermissionGrant = {
  resource: { type: 'page', id: 'customers' },
  actions: [{ action: 'access' }],
};

const AFTER_SALES_VIEW_CONTACTS_GRANT: PermissionGrant = {
  resource: { type: 'composite', id: 'customers' },
  actions: [{ action: 'viewContacts' }],
};

export const AFTER_SALES_GRANTS: readonly PermissionGrant[] = [
  AFTER_SALES_PAGE_GRANT,
  AFTER_SALES_VIEW_CONTACTS_GRANT,
];

export const afterSalesPermissionSets: readonly PermissionSet[] = [
  definePermissionSet(AFTER_SALES_PERMISSION_SET)
    .title(AFTER_SALES_TITLE)
    .grant(AFTER_SALES_PAGE_GRANT)
    .grant(AFTER_SALES_VIEW_CONTACTS_GRANT)
    .build(),
];

export interface AfterSalesSeedReport {
  readonly created: readonly string[];
  readonly skipped: readonly string[];
}

export async function ensureAfterSalesPermissionSet(
  query: QueryAdapter,
): Promise<AfterSalesSeedReport> {
  const created: string[] = [];
  const skipped: string[] = [];
  for (const set of afterSalesPermissionSets) {
    const existing = await query
      .selectFrom('authorizationPermissionSets')
      .select('key')
      .where('key', '=', set.key)
      .executeTakeFirst();
    if (existing) {
      skipped.push(set.key);
      continue;
    }
    const now = new Date();
    await query
      .insertInto('authorizationPermissionSets')
      .values({
        id: randomUUID(),
        key: set.key,
        title: JSON.stringify(set.title),
        grants: JSON.stringify(set.grants),
        createdAt: now,
        updatedAt: now,
      })
      .execute();
    created.push(set.key);
  }
  return { created, skipped };
}

export default defineSeed({
  name: '202612200001_seed_after_sales_role',
  async run({ query }) {
    await ensureAfterSalesPermissionSet(query);
  },
});
