import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-132：面向客户的打印动作。新种子，不改已执行的 202611280006 —— 框架只会警告
 * 校验和不匹配，不会重跑。
 *
 * 只给销售两个动作：`docPrintQuotation.print`、`docPrintSalesOrder.print`（带价格，
 * 不拆无价档）；root 不受限，仓管、采购、计划等其它角色一份都不给。
 * 幂等只看本条授权：逐个动作在不在 sales 上，管理员改过别的授权也照常补；
 * 已有的不覆盖、不重排；缺 sales 角色不在这里建。存量环境走
 * `pnpm nocobase authz upgrade-r132`。
 */
export const docPrintQuotationGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'docPrintQuotation' },
  actions: [{ action: 'print' }],
};

export const docPrintSalesOrderGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'docPrintSalesOrder' },
  actions: [{ action: 'print' }],
};

/** 销售本片的两条新增授权，供清单测试与升级测试逐项钉住。 */
export const salesCustomerDocPrintGrants: readonly PermissionGrant[] = [
  docPrintQuotationGrant,
  docPrintSalesOrderGrant,
];

export const docPrintCustomerPermissionSets: readonly PermissionSet[] = [
  definePermissionSet('sales')
    .grant(docPrintQuotationGrant)
    .grant(docPrintSalesOrderGrant)
    .build(),
];

export interface DocPrintCustomerGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

const TARGET = 'sales';

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

function hasAction(
  stored: readonly PermissionGrant[],
  candidate: PermissionGrant,
  action: PermissionGrant['actions'][number],
): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === candidate.resource.type &&
      entry.resource.id === candidate.resource.id &&
      entry.actions.some(
        (have) =>
          have.action === action.action &&
          JSON.stringify(have.policy) === JSON.stringify(action.policy),
      ),
  );
}

/** 已有环境：sales 缺的客户打印动作逐条补；不因为别的授权被改过就跳过。 */
export async function persistDocPrintCustomerGrants(
  query: QueryAdapter,
): Promise<DocPrintCustomerGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const row = await query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'grants'])
    .where('key', '=', TARGET)
    .executeTakeFirst();
  if (!row) {
    skipped.push(TARGET);
    return { granted, skipped };
  }
  const stored = parseGrants(row.grants);
  const missing: PermissionGrant[] = [];
  for (const candidate of salesCustomerDocPrintGrants) {
    const absent = candidate.actions.filter(
      (action) => !hasAction(stored, candidate, action),
    );
    if (absent.length !== 0) {
      missing.push({ resource: candidate.resource, actions: absent });
    }
  }
  if (missing.length === 0) {
    skipped.push(TARGET);
    return { granted, skipped };
  }
  await query
    .updateTable('authorizationPermissionSets')
    .set({
      grants: JSON.stringify([...stored, ...missing]),
      updatedAt: new Date(),
    })
    .where('key', '=', TARGET)
    .execute();
  granted.push(TARGET);
  return { granted, skipped };
}

export default defineSeed({
  name: '202612220003_seed_doc_print_customer_grants',
  async run({ query }) {
    await persistDocPrintCustomerGrants(query);
  },
});
