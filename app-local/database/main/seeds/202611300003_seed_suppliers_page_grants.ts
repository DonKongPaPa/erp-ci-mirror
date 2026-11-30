import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-096 第四片：供应商页的页面授权。已执行的种子不能改，所以另开一颗，排在 030002 之后。
 *
 * 只给采购角色「能打开供应商页」这一条 access；销售与其余角色默认看不到供应商页，
 * root 天然全通、不写进权限集。全新安装时随种子跑；已有环境执行 `pnpm nocobase db apply`
 * 只跑这一颗，或走 `pnpm nocobase authz upgrade-r096-supplier-page`。
 *
 * 幂等只看本条授权在不在：已补过、角色不存在都跳过，不覆盖管理员改过的整份授权，
 * 不重排其它授权，不建角色、不补用户指派。
 */
export const suppliersPageGrant: PermissionGrant = {
  resource: { type: 'page', id: 'suppliers' },
  actions: [{ action: 'access' }],
};

/** 只有采购预置；把别的岗位加进来就是显式放宽，要有理由。 */
export const SUPPLIERS_PAGE_TARGETS = ['purchase'] as const;

export interface SuppliersPageGrantReport {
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
      entry.resource.type === suppliersPageGrant.resource.type &&
      entry.resource.id === suppliersPageGrant.resource.id &&
      suppliersPageGrant.actions.every((action) =>
        entry.actions.some((have) => have.action === action.action && have.policy === undefined),
      ),
  );
}

export async function persistSuppliersPageGrants(
  query: QueryAdapter,
): Promise<SuppliersPageGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const key of SUPPLIERS_PAGE_TARGETS) {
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
      .set({ grants: JSON.stringify([...stored, suppliersPageGrant]), updatedAt: new Date() })
      .where('key', '=', key)
      .execute();
    granted.push(key);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202611300003_seed_suppliers_page_grants',
  async run({ query }) {
    await persistSuppliersPageGrants(query);
  },
});
