import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * 2026-11-30 界面审计：财务侧栏的「销售退货」点开是 403。
 *
 * R-020 的授权表写明 `salesReturns.view` / create / update / void 给销售，
 * `post` 给仓管，财务只有 `salesReturns.financeView`（供 R-065 应收对账的退货腿），
 * 明确「不拿写动作、不拿价格」。027 种子却给了财务 page.salesReturns.access，
 * 于是页面入口出现了，列表端点按设计仍要求 view —— 白点一次。
 * 这里只撤这一条页面授权，业务资源授权一行不动；撤销后侧栏与直接输入地址都进不去。
 *
 * 排在 008 之后；已有环境 `pnpm nocobase db apply` 也只跑这一颗，
 * 不跑种子的环境用 `pnpm nocobase authz upgrade-r020-finance-sales-returns-page-revocation`。
 * 幂等只看这条授权在不在；管理员改过的形状原样留下，不重排其它条目。
 */
export const SALES_RETURNS_PAGE_ID = 'salesReturns';
export const FINANCE_TARGET = 'finance';

export const salesReturnsPageGrant: PermissionGrant = {
  resource: { type: 'page', id: SALES_RETURNS_PAGE_ID },
  actions: [{ action: 'access' }],
};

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

export interface FinanceSalesReturnsPageRevokeResult {
  readonly grants: PermissionGrant[];
  readonly changed: boolean;
}

/** 纯函数：只删与声明逐字一致的 access；带 policy 的条件授权、改过的形状都原样留下。 */
export function revokeFinanceSalesReturnsPageGrant(
  stored: readonly PermissionGrant[],
): FinanceSalesReturnsPageRevokeResult {
  const index = stored.findIndex((grant) => same(grant, salesReturnsPageGrant));
  if (index < 0) return { grants: [...stored], changed: false };
  return {
    grants: [...stored.slice(0, index), ...stored.slice(index + 1)],
    changed: true,
  };
}

export interface FinanceSalesReturnsPageRevokeReport {
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

export async function persistFinanceSalesReturnsPageRevocation(
  query: QueryAdapter,
): Promise<FinanceSalesReturnsPageRevokeReport> {
  const row = await query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'grants'])
    .where('key', '=', FINANCE_TARGET)
    .executeTakeFirst();
  if (!row) {
    return { changed: [], unchanged: [], missing: [FINANCE_TARGET] };
  }
  const result = revokeFinanceSalesReturnsPageGrant(parseGrants(row.grants));
  if (!result.changed) {
    return { changed: [], unchanged: [FINANCE_TARGET], missing: [] };
  }
  await query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(result.grants), updatedAt: new Date() })
    .where('key', '=', FINANCE_TARGET)
    .execute();
  return { changed: [FINANCE_TARGET], unchanged: [], missing: [] };
}

export default defineSeed({
  name: '202611300009_seed_finance_sales_returns_page_revocation',
  async run({ query }) {
    await persistFinanceSalesReturnsPageRevocation(query);
  },
});
