import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * 2026-11-30 界面审计补片：质量员的「查看」按 R-003 原设计没配派单规则表，
 * 但派单规则卡读七行用的是同一个 fqc.view 动作，于是整块显示「读取失败」。
 * 质量员日常按规则取责任部门，这里只给这一条最窄的读：fqc.view 在
 * fqcRoutingRules 一张表上 allRecords，不扩消息、初筛、工单、确认记录，
 * 也不给处理或维护动作。部门主管的查看仍然只有工单表，不跟着扩。
 *
 * 全新安装排在 006 之后；已有环境走
 * `pnpm nocobase authz upgrade-r003-quality-inspector-routing-rules`。
 * 种子只补一条授权，不建角色、不补用户指派、不改已执行的 001 种子；
 * 幂等只看本条授权，重跑一个字不写。
 */
export const QUALITY_INSPECTOR_TARGET = 'quality_inspector';
export const FQC_RESOURCE = 'fqc';
export const ROUTING_RULES_VIEW_ACTION = 'view';
export const ROUTING_RULES_VIEW_SCOPES = { fqcRoutingRules: 'allRecords' } as const;

export const routingRulesViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: FQC_RESOURCE },
  actions: [{
    action: ROUTING_RULES_VIEW_ACTION,
    policy: { type: 'composite', scopes: ROUTING_RULES_VIEW_SCOPES },
  }],
};

export const routingRulesViewPermissionSet: PermissionSet = definePermissionSet(
  QUALITY_INSPECTOR_TARGET,
)
  .grant(...([routingRulesViewGrant] as [PermissionGrant, ...PermissionGrant[]]))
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

export interface RoutingRulesViewGrantResult {
  readonly grants: PermissionGrant[];
  readonly changed: boolean;
  readonly added: readonly string[];
}

/** 纯函数：只补这一条 fqc.view(fqcRoutingRules)；已有同形状授权不写。 */
export function grantRoutingRulesView(
  stored: readonly PermissionGrant[],
): RoutingRulesViewGrantResult {
  const grants = [...stored];
  if (grants.some((grant) => same(grant, routingRulesViewGrant))) {
    return { grants, changed: false, added: [] };
  }
  grants.push(routingRulesViewGrant);
  return { grants, changed: true, added: ['fqc.view(fqcRoutingRules)'] };
}

export interface RoutingRulesViewGrantReport {
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

export async function persistRoutingRulesView(
  query: QueryAdapter,
): Promise<RoutingRulesViewGrantReport> {
  const row = await query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'grants'])
    .where('key', '=', QUALITY_INSPECTOR_TARGET)
    .executeTakeFirst();
  if (!row) {
    return { changed: [], unchanged: [], missing: [QUALITY_INSPECTOR_TARGET] };
  }
  const result = grantRoutingRulesView(parseGrants(row.grants));
  if (!result.changed) {
    return { changed: [], unchanged: [QUALITY_INSPECTOR_TARGET], missing: [] };
  }
  await query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(result.grants), updatedAt: new Date() })
    .where('key', '=', QUALITY_INSPECTOR_TARGET)
    .execute();
  return { changed: [QUALITY_INSPECTOR_TARGET], unchanged: [], missing: [] };
}

export default defineSeed({
  name: '202611300008_seed_quality_inspector_routing_rules_view',
  async run({ query }) {
    await persistRoutingRulesView(query);
  },
});
