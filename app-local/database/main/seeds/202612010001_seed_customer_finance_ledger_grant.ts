import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-096 复刻补齐（第二批）：销售在客户详情里看本客户的开票与收款。
 *
 * 已执行的种子不能回头改，这一颗排在 202611300011 之后。只给现成的 sales 角色补一条
 * 窄读 `customers.financeLedgerView`：不建新角色、不补用户指派、不给财务单据的 view，
 * 不覆盖管理员改过的授权。幂等只看这一条授权（资源、动作）在不在角色上：在就跳过，
 * 不在才追加；已有的授权不重排；重跑不写，revision 不动。
 */
export const CUSTOMER_FINANCE_LEDGER_TARGETS = ['sales'] as const;

export const customerFinanceLedgerGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'customers' },
  actions: [{ action: 'financeLedgerView' }],
};

export interface CustomerFinanceLedgerGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

function grantsText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** 一条授权已经在角色上：资源与动作都要对上。 */
export function hasFinanceLedgerGrant(stored: readonly PermissionGrant[]): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === 'composite' &&
      entry.resource.id === 'customers' &&
      entry.actions.some((action) => action.action === 'financeLedgerView'),
  );
}

export async function persistCustomerFinanceLedgerGrant(
  query: QueryAdapter,
): Promise<CustomerFinanceLedgerGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const key of CUSTOMER_FINANCE_LEDGER_TARGETS) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', key)
      .executeTakeFirst();
    if (!row) {
      skipped.push(key);
      continue;
    }
    const existing = JSON.parse(grantsText(row.grants)) as PermissionGrant[];
    if (hasFinanceLedgerGrant(existing)) {
      skipped.push(key);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify([...existing, customerFinanceLedgerGrant]), updatedAt: new Date() })
      .where('key', '=', key)
      .execute();
    granted.push(key);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202612010001_seed_customer_finance_ledger_grant',
  async run({ query }) {
    await persistCustomerFinanceLedgerGrant(query);
  },
});
