import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-105 建议、R-068 期初成本：库存成本单独一个动作，只给 finance 与 root。
 * `stockView` 仍按原授权；持有 `costView` 的会话可在 /stock/balances 读到成本两列，
 * 没有成本授权时端点不回这两个键。种子由启动 / `db apply` 自动补跑，已有环境不用另跑 CLI；
 * 本种子同时覆盖新库与升级库。
 */
export const inventoryCostViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'inventory' },
  actions: [{ action: 'costView' }],
};

function parseGrants(value: unknown): PermissionGrant[] {
  return JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as PermissionGrant[];
}

export default defineSeed({
  name: '202612010020_seed_inventory_cost_view',
  async run({ query }: { readonly query: QueryAdapter }): Promise<void> {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', 'finance')
      .executeTakeFirst();
    if (!row) return;
    const existing = parseGrants(row.grants);
    const already = existing.some((grant) =>
      grant.resource.type === 'composite'
      && grant.resource.id === 'inventory'
      && grant.actions.some((action) => action.action === 'costView'));
    if (already) return;
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify([...existing, inventoryCostViewGrant]), updatedAt: new Date() })
      .where('key', '=', 'finance')
      .execute();
  },
});
