import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

import { purchaseRequestPageGrant } from './202611280012_seed_purchase_request_page_grants.ts';

/**
 * R017-07（用户 2026-11-30 答复）：#516 收窄后只有计划与采购能提请购；用户要求部门主管也保留。
 *
 * 已执行的 007 / 012 / 03000001 等种子不能改：本文件是新种子，全新安装时排在它们之后跑，
 * 已有环境 `pnpm nocobase db apply` 只跑这一颗；不跑种子的环境用
 * `pnpm nocobase authz upgrade-r017-dept-manager-requests` 对齐。
 *
 * 只给 dept_manager 补两条：purchaseRequests 的四个写动作（create / update / submit / void，
 * 范围「仅本人」）与请购单页面 access。不给 materialShortages.convert（那是计划与采购的事），
 * 不给 salesOrders 或任何别的资源；不建角色、不补用户指派。
 *
 * 幂等只看本条授权在不在：同资源同形状已在就跳过；同资源但形状被管理员改过则整条跳过、
 * 不覆盖、不重排。命令侧写库带 revision，读后被改过就报错退出。
 */
const RESOURCE = 'purchaseRequests';
/** 与 server/purchase-request-record-access.ts 的键逐字一致：仅本人。 */
export const PURCHASE_REQUEST_CREATOR_OWN = 'purchaseRequest.creatorOwn';
const WRITE_ACTIONS = ['create', 'update', 'submit', 'void'] as const;

export const deptManagerPurchaseRequestGrant: PermissionGrant = {
  resource: { type: 'composite', id: RESOURCE },
  actions: WRITE_ACTIONS.map((action) => ({
    action,
    policy: {
      type: 'composite',
      scopes: { [RESOURCE]: PURCHASE_REQUEST_CREATOR_OWN },
    },
  })),
};

export const DEPT_MANAGER_TARGET = 'dept_manager';
export const DEPT_MANAGER_GRANTS: readonly PermissionGrant[] = [
  deptManagerPurchaseRequestGrant,
  purchaseRequestPageGrant,
];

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

export interface DeptManagerRequestGrantResult {
  readonly grants: PermissionGrant[];
  readonly changed: boolean;
  readonly added: readonly string[];
}

/** 纯函数：只补缺的两条；形状被改过或已经补过都不写。 */
export function grantDeptManagerRequests(
  stored: readonly PermissionGrant[],
): DeptManagerRequestGrantResult {
  const grants = [...stored];
  const added: string[] = [];
  for (const candidate of DEPT_MANAGER_GRANTS) {
    if (grants.some((grant) => same(grant, candidate))) {
      continue;
    }
    const sameResource = grants.some(
      (grant) =>
        grant.resource.type === candidate.resource.type &&
        grant.resource.id === candidate.resource.id,
    );
    if (sameResource) {
      // 管理员改过这一条的形状：整条跳过，不覆盖。
      continue;
    }
    grants.push(candidate);
    added.push(
      candidate.resource.type === 'page'
        ? 'purchaseRequests.page.access'
        : 'purchaseRequests.write(own)',
    );
  }
  return { grants, changed: added.length > 0, added };
}

export interface DeptManagerRequestGrantReport {
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

/** 已有环境：`db apply` 跑这一颗；角色不存在或本条授权已对都不写。 */
export async function persistDeptManagerRequestGrants(
  query: QueryAdapter,
): Promise<DeptManagerRequestGrantReport> {
  const row = await query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'grants'])
    .where('key', '=', DEPT_MANAGER_TARGET)
    .executeTakeFirst();
  if (!row) {
    return { changed: [], unchanged: [], missing: [DEPT_MANAGER_TARGET] };
  }
  const result = grantDeptManagerRequests(parseGrants(row.grants));
  if (!result.changed) {
    return { changed: [], unchanged: [DEPT_MANAGER_TARGET], missing: [] };
  }
  await query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(result.grants), updatedAt: new Date() })
    .where('key', '=', DEPT_MANAGER_TARGET)
    .execute();
  return { changed: [DEPT_MANAGER_TARGET], unchanged: [], missing: [] };
}

export default defineSeed({
  name: '202611300005_seed_dept_manager_request_grants',
  async run({ query }) {
    await persistDeptManagerRequestGrants(query);
  },
});
