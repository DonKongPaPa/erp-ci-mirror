import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * 2026-11-30 夜间复核补片：R-003 的质量主管「查看」按设计配了派单规则表，
 * 但开发库里存量授权在多次升级后没把 fqcRoutingRules 的范围带到读端点，
 * GET /quality/routing-rules 仍 403。质量主管本来就该看派单规则（R-003 / R-067），
 * 这里补一条独立窄读：fqc.view 只在 fqcRoutingRules 一张表上 allRecords。
 * 不给写动作、不扩消息/初筛/工单三张表；确认记录表沿用主管已有的范围键；
 * 部门主管仍 403。
 *
 * 排在 010 之后；已有环境 `pnpm nocobase db apply` 也只跑这一颗，
 * 不跑种子的环境用 `pnpm nocobase authz upgrade-r003-quality-manager-routing-rules`。
 * 种子只补一条授权，不建角色、不补用户指派、不改已执行的 001 种子；
 * 幂等只看本条授权，重跑一个字不写。
 */
export const QUALITY_MANAGER_TARGET = 'quality_manager';
export const FQC_RESOURCE = 'fqc';
export const MANAGER_ROUTING_RULES_VIEW_ACTION = 'view';
// 质量主管原本的 fqc.view 已带确认记录表范围；这里照同一形状带上，
// 有效授权面不变，R002 的升级也不会把这条新授权当成「缺范围」再改写一次。
export const MANAGER_ROUTING_RULES_VIEW_SCOPES = {
  fqcRoutingRules: 'allRecords',
  fqcScreeningReviews: 'allRecords',
} as const;

export const managerRoutingRulesViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: FQC_RESOURCE },
  actions: [{
    action: MANAGER_ROUTING_RULES_VIEW_ACTION,
    policy: { type: 'composite', scopes: MANAGER_ROUTING_RULES_VIEW_SCOPES },
  }],
};

export const routingRulesViewPermissionSet: PermissionSet = definePermissionSet(
  QUALITY_MANAGER_TARGET,
)
  .grant(...([managerRoutingRulesViewGrant] as [PermissionGrant, ...PermissionGrant[]]))
  .build();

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

export interface ManagerRoutingRulesViewGrantResult {
  readonly grants: PermissionGrant[];
  readonly changed: boolean;
  readonly added: readonly string[];
}

/** 纯函数：只补这一条 fqc.view(fqcRoutingRules)；已有同形状授权不写。 */
export function grantManagerRoutingRulesView(
  stored: readonly PermissionGrant[],
): ManagerRoutingRulesViewGrantResult {
  const grants = [...stored];
  if (grants.some((grant) => same(grant, managerRoutingRulesViewGrant))) {
    return { grants, changed: false, added: [] };
  }
  grants.push(managerRoutingRulesViewGrant);
  return { grants, changed: true, added: ['fqc.view(fqcRoutingRules)'] };
}

export interface ManagerRoutingRulesViewGrantReport {
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

export async function persistManagerRoutingRulesView(
  query: QueryAdapter,
): Promise<ManagerRoutingRulesViewGrantReport> {
  const row = await query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'grants'])
    .where('key', '=', QUALITY_MANAGER_TARGET)
    .executeTakeFirst();
  if (!row) {
    return { changed: [], unchanged: [], missing: [QUALITY_MANAGER_TARGET] };
  }
  const result = grantManagerRoutingRulesView(parseGrants(row.grants));
  if (!result.changed) {
    return { changed: [], unchanged: [QUALITY_MANAGER_TARGET], missing: [] };
  }
  await query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(result.grants), updatedAt: new Date() })
    .where('key', '=', QUALITY_MANAGER_TARGET)
    .execute();
  return { changed: [QUALITY_MANAGER_TARGET], unchanged: [], missing: [] };
}

export default defineSeed({
  name: '202611300011_seed_quality_manager_routing_rules_view',
  async run({ query }) {
    await persistManagerRoutingRulesView(query);
  },
});
