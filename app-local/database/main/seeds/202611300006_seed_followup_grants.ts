import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

import { grantRevocationKey } from '../../../server/grant-revocation-ledger.ts';
import { deptManagerPurchaseRequestGrant } from './202611300005_seed_dept_manager_request_grants.ts';

/**
 * R017-07 / R017-01 后续：三处授权补齐，全部是新种子，排在 202611300005 之后。
 *
 * - dept_manager：把 005 的四条写动作与缺的 view 合成同一条 purchaseRequests 授权
 *   （五个动作、同一个「仅本人」范围）。绝不能另起一条：上一片命令看到「同资源不同形状」
 *   会整条跳过，先跑本片再跑那条命令时四个写动作永远补不上。
 * - purchase：补 purchaseRequests 的 create/update/submit/void（仅本人）。原有的
 *   view（全部）与 materialShortages.convert 一行不动；采购物料由计划与采购发起。
 * - planning / dept_manager / staff：补 composite items 的 view（不开页面 access，
 *   不碰两个价格动作），形状照 202611280043 的样板；请购表单的物料下拉靠它。
 *
 * 不建角色、不补用户指派、不给别的角色或资源授权。幂等只看本条授权在不在；
 * 同资源同动作的形状被管理员改过则整条跳过，不覆盖、不重排。
 */
const RESOURCE = 'purchaseRequests';
/** 与 server/purchase-request-record-access.ts 的键逐字一致：仅本人。 */
export const PURCHASE_REQUEST_CREATOR_OWN = 'purchaseRequest.creatorOwn';
const WRITE_ACTIONS = ['create', 'update', 'submit', 'void'] as const;

const scoped = (action: string): PermissionGrant['actions'][number] => ({
  action,
  policy: { type: 'composite', scopes: { [RESOURCE]: PURCHASE_REQUEST_CREATOR_OWN } },
});

/** 五个动作一条授权：详情只读与四个写动作共用「仅本人」范围。 */
export const deptManagerFullGrant: PermissionGrant = {
  resource: { type: 'composite', id: RESOURCE },
  actions: ['view', ...WRITE_ACTIONS].map((action) => scoped(action)),
};
export const purchaseWritesGrant: PermissionGrant = {
  resource: { type: 'composite', id: RESOURCE },
  actions: WRITE_ACTIONS.map((action) => scoped(action)),
};
export const followupItemViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'items' },
  actions: [{ action: 'view' }],
};

export const FOLLOWUP_TARGETS = [
  { key: 'dept_manager', grants: [deptManagerFullGrant, followupItemViewGrant] },
  { key: 'purchase', grants: [purchaseWritesGrant] },
  { key: 'planning', grants: [followupItemViewGrant] },
  { key: 'staff', grants: [followupItemViewGrant] },
] as const;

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

export interface FollowupGrantResult {
  readonly grants: PermissionGrant[];
  readonly changed: boolean;
  readonly added: readonly string[];
}

export function grantsFor(key: string): readonly PermissionGrant[] {
  const target = FOLLOWUP_TARGETS.find((entry) => entry.key === key);
  return target?.grants ?? [];
}

/** 只补缺的动作；同资源同动作但形状被改过就整条跳过。 */
export function grantFollowupGrants(
  key: string,
  stored: readonly PermissionGrant[],
  /** 撤销账本里的键：明确撤掉过的动作不再补，例如 staff:items:view。 */
  revoked: ReadonlySet<string> = new Set(),
): FollowupGrantResult {
  const grants = [...stored];
  const added: string[] = [];

  // 部门主管：把 005 的四动作整条换成五动作，保持「一条资源一条授权」，
  // 这样上一片命令按形状判断时只会认出「已经齐了」，不会误判为管理员改过。
  if (key === 'dept_manager') {
    const index = grants.findIndex(
      (grant) => grant.resource.type === 'composite' && grant.resource.id === RESOURCE,
    );
    if (index < 0) {
      grants.push(deptManagerFullGrant);
      added.push('purchaseRequests.view+writes(own)');
    } else if (same(grants[index], deptManagerPurchaseRequestGrant)) {
      grants[index] = deptManagerFullGrant;
      added.push('purchaseRequests.view');
    }
    // 已是五动作或管理员改过形状都不写。
  }

  for (const candidate of grantsFor(key)) {
    if (candidate === deptManagerFullGrant) continue;
    const needed = candidate.actions.filter(
      (action) => !revoked.has(grantRevocationKey(key, candidate.resource.id, action.action)),
    );
    if (needed.length === 0) continue;
    const missing: PermissionGrant['actions'][number][] = [];
    let tampered = false;
    for (const action of needed) {
      const found = grants
        .filter(
          (grant) =>
            grant.resource.type === candidate.resource.type &&
            grant.resource.id === candidate.resource.id,
        )
        .flatMap((grant) => grant.actions)
        .filter((entry) => entry.action === action.action);
      if (found.length === 0) {
        missing.push(action);
      } else if (!found.some((entry) => same(entry.policy, action.policy))) {
        tampered = true;
      }
    }
    if (tampered || missing.length === 0) continue;
    grants.push({ resource: { ...candidate.resource }, actions: missing });
    added.push(...missing.map((action) => `${candidate.resource.id}.${action.action}`));
  }
  return { grants, changed: added.length > 0, added };
}

export interface FollowupGrantReport {
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
}

const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as PermissionGrant[];

/** 已有环境：`db apply` 跑这一颗；角色不存在或本条授权已对都不写。 */
export async function persistFollowupGrants(
  query: QueryAdapter,
): Promise<FollowupGrantReport> {
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  for (const target of FOLLOWUP_TARGETS) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', target.key)
      .executeTakeFirst();
    if (!row) {
      missing.push(target.key);
      continue;
    }
    const result = grantFollowupGrants(target.key, parseGrants(row.grants));
    if (!result.changed) {
      unchanged.push(target.key);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify(result.grants), updatedAt: new Date() })
      .where('key', '=', target.key)
      .execute();
    changed.push(target.key);
  }
  return { changed, unchanged, missing };
}

export default defineSeed({
  name: '202611300006_seed_followup_grants',
  async run({ query }) {
    await persistFollowupGrants(query);
  },
});
