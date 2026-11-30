import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-096 第五片之二：撤掉已执行种子给销售 / 采购的「往来单位」页面授权。
 * 旧页面与路由已删，权限编辑器不该再列出一个打不开的页面；业务资源授权一行不动。
 *
 * 已执行的 001 / 002 / 003 颗种子不改：本文件排在它们之后，全新安装只跑新的一颗，
 * 已有环境 `pnpm nocobase db apply` 也只跑这一颗；不跑种子的环境用升级命令
 * `pnpm nocobase authz upgrade-r096-partners-page-revocation` 对齐。
 *
 * 幂等只看这一条页面授权在不在：撤销了、角色不存在、管理员改过这条形状都跳过，
 * 不覆盖整份授权、不重排其它条目、不建角色、不补用户指派。
 */
export const PARTNERS_PAGE_ID = 'partners';
export const PARTNERS_PAGE_TARGETS = ['sales', 'purchase'] as const;

export const partnersPageGrant: PermissionGrant = {
  resource: { type: 'page', id: PARTNERS_PAGE_ID },
  actions: [{ action: 'access' }],
};

/** 键排序后比较：库里读回来的字段顺序与声明的不必一致。 */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonical(nested)}`)
      .join(',')}`;
  }
  return JSON.stringify(value);
};

const same = (left: unknown, right: unknown): boolean => canonical(left) === canonical(right);

export interface PartnersPageRevokeResult {
  readonly grants: PermissionGrant[];
  readonly changed: boolean;
}

/**
 * 纯函数：只删与声明逐字一致的 access；带 policy 的条件授权、改过的形状都原样留下。
 */
export function revokePartnersPageGrant(
  stored: readonly PermissionGrant[],
): PartnersPageRevokeResult {
  const index = stored.findIndex((grant) => same(grant, partnersPageGrant));
  if (index < 0) return { grants: [...stored], changed: false };
  return {
    grants: [...stored.slice(0, index), ...stored.slice(index + 1)],
    changed: true,
  };
}

export interface PartnersPageRevokeReport {
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

/** 已有环境：`db apply` 跑这一颗；角色不存在或本条授权已撤都不写。 */
export async function persistPartnersPageRevocation(
  query: QueryAdapter,
): Promise<PartnersPageRevokeReport> {
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  for (const key of PARTNERS_PAGE_TARGETS) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', key)
      .executeTakeFirst();
    if (!row) {
      missing.push(key);
      continue;
    }
    const result = revokePartnersPageGrant(parseGrants(row.grants));
    if (!result.changed) {
      unchanged.push(key);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify(result.grants), updatedAt: new Date() })
      .where('key', '=', key)
      .execute();
    changed.push(key);
  }
  return { changed, unchanged, missing };
}

export default defineSeed({
  name: '202611300004_seed_partners_page_revocation',
  async run({ query }) {
    await persistPartnersPageRevocation(query);
  },
});
