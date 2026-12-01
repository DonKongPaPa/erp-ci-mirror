import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-021 条目 8：采购从销售订单选料的窄读动作 `salesOrders.purchaseOptions`。
 * 只给 `purchase`（root 天然全通）；销售与其余角色不拿这个动作。
 * 种子由启动 / `db apply` 自动补跑，新库与升级库都覆盖；老环境另有
 * `authz upgrade-r021-purchase-from-sales`。
 */
export const purchaseOptionsGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'salesOrders' },
  actions: [{ action: 'purchaseOptions' }],
};

function parseGrants(value: unknown): PermissionGrant[] {
  return JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as PermissionGrant[];
}

export default defineSeed({
  name: '202612010021_seed_purchase_from_sales',
  async run({ query }: { readonly query: QueryAdapter }): Promise<void> {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', 'purchase')
      .executeTakeFirst();
    if (!row) return;
    const existing = parseGrants(row.grants);
    const already = existing.some((grant) =>
      grant.resource.type === 'composite'
      && grant.resource.id === 'salesOrders'
      && grant.actions.some((action) => action.action === 'purchaseOptions'));
    if (already) return;
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify([...existing, purchaseOptionsGrant]), updatedAt: new Date() })
      .where('key', '=', 'purchase')
      .execute();
  },
});
