import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

import {
  grantRevocationKey,
  listGrantRevocations,
} from '../../../server/grant-revocation-ledger.ts';

/**
 * 2026-12-13 界面冒烟 C：仓管打开新建入库页时 `GET /suppliers/options` 回 403。
 *
 * 入库单四种原因里 `purchase_receipt` / `other_in` 要选供应商、`sales_return` 要选客户；
 * 出库单的 `sales_issue` 要选客户、`purchase_return` / `other_out` 要选供应商
 * （`wiki/项目决策/需求/需求设计/R-020.md:348-357`）。仓管是唯一进出这两张页面的角色，
 * 但主种子只给了页面与库存读写，没有任何往来单位读授权，表单因此请求失败。
 *
 * 已执行的种子不能回头改，这一颗只给现成的 `warehouse` 角色补两个窄读动作：
 * `suppliers.options` 与 `customers.options`。它们只覆盖 `/suppliers/options` 与
 * `/customers/options`，端点只回 `id` / `code` / `name`，不碰联系人、电话、地址与银行信息；
 * **不授** `suppliers.view` / `customers.view`，列表与详情对仓管仍是 403，另两个角色不动。
 * root 天然全通，不写进任何权限集。
 *
 * 幂等只看这两个动作在不在角色上：在就跳过，不在才按动作追加；已有的授权不重排、
 * 管理员改过的授权不覆盖；撤销账本里明确撤掉的也不补回。重跑不写，revision 不动。
 * 种子由启动 / `db apply` 自动补跑，新库与升级库都覆盖。
 */
export const PARTNER_OPTIONS_TARGETS = ['warehouse'] as const;

export const PARTNER_OPTIONS_GRANTS: readonly PermissionGrant[] = [
  {
    resource: { type: 'composite', id: 'suppliers' },
    actions: [{ action: 'options' }],
  },
  {
    resource: { type: 'composite', id: 'customers' },
    actions: [{ action: 'options' }],
  },
];

const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as PermissionGrant[];

/** 只认不带 policy 的动作：管理员给同一条动作挂过数据范围时要单独补，不能被当成已有。 */
function hasAction(stored: readonly PermissionGrant[], wanted: PermissionGrant): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === wanted.resource.type &&
      entry.resource.id === wanted.resource.id &&
      wanted.actions.every((action) =>
        entry.actions.some((have) => have.action === action.action && have.policy === undefined),
      ),
  );
}

export interface PartnerOptionsGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

export async function persistPartnerOptionsGrants(
  query: QueryAdapter,
): Promise<PartnerOptionsGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const revoked = await listGrantRevocations(query);
  for (const key of PARTNER_OPTIONS_TARGETS) {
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
    const missing = PARTNER_OPTIONS_GRANTS
      .map((entry) => ({
        resource: entry.resource,
        actions: entry.actions.filter(
          (action) => !revoked.has(grantRevocationKey(key, entry.resource.id, action.action)),
        ),
      }))
      .filter((entry) => entry.actions.length > 0)
      .filter((entry) => !hasAction(stored, entry));
    if (missing.length === 0) {
      skipped.push(key);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify([...stored, ...missing]), updatedAt: new Date() })
      .where('key', '=', key)
      .execute();
    granted.push(key);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202612130002_seed_partner_options_grants',
  async run({ query }: { readonly query: QueryAdapter }): Promise<void> {
    await persistPartnerOptionsGrants(query);
  },
});
