import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-133 第一片：报价成本的新窄动作 `quotations.viewCost`。
 *
 * 有它的账号才在报价单响应里拿到 `unitCost`（单件估算成本）；不给销售 BOM 动作，
 * 也不给 `items.viewPurchasePrice`。四个演示角色里只有销售真的持有 `quotations.view`
 * 与报价单页面授权（`202611280009_seed_quotation_grants` / `202611280016_seed_quotation_page_grants`），
 * 工艺、计划、财务没有报价单读权，给它们只会在现查端点留一个没有界面入口的动作，
 * 所以种子只给销售（root 本来就有）；别的角色一行不动。
 *
 * 幂等只看本条授权（资源类型、资源 id、动作、范围）在不在该角色上：角色带着
 * 别的授权也照常补，已有本条就跳过；缺角色不在这里建。已有环境走
 * `pnpm nocobase authz upgrade-r133-quotation-view-cost`。
 */
export const quotationViewCostRoles = ['sales'] as const;

export const quotationViewCostGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'quotations' },
  actions: [{ action: 'viewCost' }],
};

export const quotationViewCostPermissionSets: readonly PermissionSet[] =
  quotationViewCostRoles.map((role) =>
    definePermissionSet(role).grant(quotationViewCostGrant).build());

export interface QuotationViewCostGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

function hasViewCost(grants: readonly PermissionGrant[]): boolean {
  return grants.some((entry) =>
    entry.resource.type === quotationViewCostGrant.resource.type &&
    entry.resource.id === quotationViewCostGrant.resource.id &&
    entry.actions.some((action) =>
      quotationViewCostGrant.actions.some((wanted) =>
        action.action === wanted.action &&
        JSON.stringify(action.policy) === JSON.stringify(wanted.policy))));
}

export async function persistQuotationViewCostGrants(
  query: QueryAdapter,
): Promise<QuotationViewCostGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const role of quotationViewCostRoles) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', role)
      .executeTakeFirst();
    if (!row) {
      skipped.push(role);
      continue;
    }
    const stored = parseGrants(row.grants);
    if (hasViewCost(stored)) {
      skipped.push(role);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({
        grants: JSON.stringify([...stored, quotationViewCostGrant]),
        updatedAt: new Date(),
      })
      .where('key', '=', role)
      .execute();
    granted.push(role);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202612220002_seed_quotation_view_cost_grants',
  async run({ query }) {
    await persistQuotationViewCostGrants(query);
  },
});
