import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

import {
  grantRevocationKey,
  listGrantRevocations,
} from '../../../server/grant-revocation-ledger.ts';

/**
 * R-022 复刻补齐第 7 条：报价参数与报价公式的授权。
 *
 * 只给销售：业务资源 `quotationConfigs` 的 view / create / update，以及两页的
 * 页面授权 `quotationParams`、`quotationFormulas`。不建角色、不动别的角色、
 * 不补用户指派；root 天然全通，不写进权限集。
 *
 * 幂等：每条授权都已在角色上就跳过；撤销账本里明确撤掉的单条动作不补回；
 * 管理员改过别的授权也不重排、不覆盖。
 *
 * 号段：主线种子已经占到 202612010020（库存成本），本片排 021。
 */
export const quotationConfigGrants: readonly PermissionGrant[] = [
  {
    resource: { type: 'composite', id: 'quotationConfigs' },
    actions: [{ action: 'view' }, { action: 'create' }, { action: 'update' }],
  },
  ...(['quotationParams', 'quotationFormulas'] as const).map(
    (id): PermissionGrant => ({
      resource: { type: 'page', id },
      actions: [{ action: 'access' }],
    }),
  ),
];

export const QUOTATION_CONFIG_TARGETS = ['sales'] as const;

export interface QuotationConfigGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as PermissionGrant[];

/** 页面 access 必须不带条件；业务动作只比资源与动作名（默认无 policy）。 */
function hasGrant(stored: readonly PermissionGrant[], wanted: PermissionGrant): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === wanted.resource.type &&
      entry.resource.id === wanted.resource.id &&
      wanted.actions.every((action) =>
        entry.actions.some((have) => have.action === action.action && have.policy === undefined),
      ),
  );
}

export async function persistQuotationConfigGrants(
  query: QueryAdapter,
): Promise<QuotationConfigGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const key of QUOTATION_CONFIG_TARGETS) {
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
    const revoked = await listGrantRevocations(query);
    // 撤销账本里明确撤掉的单条动作不再补；其余缺的才写。
    const missing = quotationConfigGrants
      .map((wanted) => ({
        resource: wanted.resource,
        actions: wanted.actions.filter(
          (action) => !revoked.has(grantRevocationKey(key, wanted.resource.id, action.action)),
        ),
      }))
      .filter((wanted) => wanted.actions.length > 0)
      .filter((wanted) => !hasGrant(stored, wanted));
    if (missing.length === 0) {
      skipped.push(key);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({
        grants: JSON.stringify([...stored, ...missing]),
        updatedAt: new Date(),
      })
      .where('key', '=', key)
      .execute();
    granted.push(key);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202612010021_seed_quotation_config_grants',
  async run({ query }) {
    await persistQuotationConfigGrants(query);
  },
});
