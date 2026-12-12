import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * RS-FIN-019：财务侧采购物品入库追踪表的页面授权。
 *
 * 当前最大种子 202612020001，本片排 202612020002。只给 finance 角色加这一条页面 access；
 * 已执行种子不改，已有环境重跑只补缺的一条，管理员改过授权不覆盖。
 */
const FINANCE_KEY = 'finance';
export const DELIVERY_TRACKING_PAGE_GRANT: PermissionGrant = {
  resource: { type: 'page', id: 'deliveryTracking' },
  actions: [{ action: 'access' }],
};

const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as PermissionGrant[];

function hasGrant(stored: readonly PermissionGrant[]): boolean {
  return stored.some((entry) =>
    entry.resource.type === DELIVERY_TRACKING_PAGE_GRANT.resource.type &&
    entry.resource.id === DELIVERY_TRACKING_PAGE_GRANT.resource.id &&
    entry.actions.some((action) => action.action === 'access'));
}

export async function persistDeliveryTrackingPageGrant(
  query: QueryAdapter,
): Promise<{ granted: readonly string[]; skipped: readonly string[] }> {
  const row = await query.selectFrom('authorizationPermissionSets')
    .select(['key', 'grants']).where('key', '=', FINANCE_KEY).executeTakeFirst();
  if (row === undefined) return { granted: [], skipped: [FINANCE_KEY] };
  const stored = parseGrants(row.grants);
  if (hasGrant(stored)) return { granted: [], skipped: [FINANCE_KEY] };
  await query.updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify([...stored, DELIVERY_TRACKING_PAGE_GRANT]), updatedAt: new Date() })
    .where('key', '=', FINANCE_KEY).execute();
  return { granted: [FINANCE_KEY], skipped: [] };
}

export default defineSeed({
  name: '202612020002_seed_delivery_tracking_page_grant',
  async run({ query }) {
    await persistDeliveryTrackingPageGrant(query);
  },
});
