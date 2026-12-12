import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

import {
  grantRevocationKey,
  listGrantRevocations,
} from '../../../server/grant-revocation-ledger.ts';

/**
 * 复刻补齐（采购与库存流水线，R-071 条目 10 / R-015）：供应商报价的授权。
 *
 * 只给采购：`supplierQuotations` 的 view / create / update / void 与页面 access。
 * 不建角色、不动别的角色；root 天然全通，不写进权限集。销售 / 仓库 / 财务不拿。
 *
 * 幂等：本条动作都已在授权里就不写；撤销账本里明确撤掉的动作不补回；
 * 管理员改过别的授权也不重排、不覆盖。
 *
 * 号段：当前最大种子 `202612010022`（内部生产完工），本片排 23。设计里的占位号
 * `202611300012` 写于当时最大号 010，若与其他片撞号则只改本片号。
 */
export const supplierQuotationGrants: readonly PermissionGrant[] = [
  {
    resource: { type: 'composite', id: 'supplierQuotations' },
    actions: [
      { action: 'view' },
      { action: 'create' },
      { action: 'update' },
      { action: 'void' },
    ],
  },
  {
    resource: { type: 'page', id: 'supplierQuotations' },
    actions: [{ action: 'access' }],
  },
];

export const SUPPLIER_QUOTATION_TARGETS = ['purchase'] as const;

export interface SupplierQuotationGrantReport {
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

export async function persistSupplierQuotationGrants(
  query: QueryAdapter,
): Promise<SupplierQuotationGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const key of SUPPLIER_QUOTATION_TARGETS) {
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
    const missing = supplierQuotationGrants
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
  name: '202612010023_seed_supplier_quotation_grants',
  async run({ query }: { readonly query: QueryAdapter }): Promise<void> {
    await persistSupplierQuotationGrants(query);
  },
});
