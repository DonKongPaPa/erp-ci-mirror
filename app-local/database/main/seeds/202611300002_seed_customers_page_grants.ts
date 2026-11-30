import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-096 第三片：客户页的页面授权。已执行的种子不能改，所以另开一颗，排在 030001 之后。
 *
 * 只给销售角色「能打开客户页」这一条 access；采购与其余角色默认看不到客户页，
 * root 天然全通、不写进权限集。全新安装时随种子跑；已有环境执行 `pnpm nocobase db apply`
 * 只跑这一颗，或走 `pnpm nocobase authz upgrade-r096-customer-page`。
 *
 * 幂等只看本条授权在不在：已补过、角色不存在都跳过，不覆盖管理员改过的整份授权，
 * 不重排其它授权，不建角色、不补用户指派。
 */
export const customersPageGrant: PermissionGrant = {
  resource: { type: 'page', id: 'customers' },
  actions: [{ action: 'access' }],
};

/** 只有销售预置；把别的岗位加进来就是显式放宽，要有理由。 */
export const CUSTOMERS_PAGE_TARGETS = ['sales'] as const;

export interface CustomersPageGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

/** 「已有」必须是不带条件的 access：带条件的页面授权框架不放行，只看动作名会误判。 */
function hasGrant(stored: readonly PermissionGrant[]): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === customersPageGrant.resource.type &&
      entry.resource.id === customersPageGrant.resource.id &&
      customersPageGrant.actions.every((action) =>
        entry.actions.some((have) => have.action === action.action && have.policy === undefined),
      ),
  );
}

export async function persistCustomersPageGrants(
  query: QueryAdapter,
): Promise<CustomersPageGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const key of CUSTOMERS_PAGE_TARGETS) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', key)
      .executeTakeFirst();
    if (!row) {
      skipped.push(key);
      continue;
    }
    const stored = parseGrants(row.grants);
    if (hasGrant(stored)) {
      skipped.push(key);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify([...stored, customersPageGrant]), updatedAt: new Date() })
      .where('key', '=', key)
      .execute();
    granted.push(key);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202611300002_seed_customers_page_grants',
  async run({ query }) {
    await persistCustomersPageGrants(query);
  },
});
