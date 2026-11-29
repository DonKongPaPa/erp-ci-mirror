import type { PermissionSet } from '@nocobase/authorization/permission-sets';

import { businessPermissionSets } from '../../database/main/seeds/202611240001_seed_business_permission_sets.js';

/**
 * R-077 对照表夹具：把「已执行种子」里的 composite 授权投影成
 * 「角色 × 资源 × 动作（+ 记录范围）」事实表。
 *
 * 4.2 对照表逐项比的是 composite 这一层；页面、知识库与裸数据库集合不在表里。
 * 测试从这张事实表读结论，变异自检只改本文件，不动种子文件。
 */
export interface R077GrantFact {
  readonly role: string;
  readonly resource: string;
  readonly action: string;
  readonly scopes?: Readonly<Record<string, string>>;
}

export interface R077ResourceFact {
  readonly role: string;
  readonly type: string;
  readonly id: string;
}

/** 默认投影已执行的基础种子；R-076 的打印种子由测试显式传入。 */
export function r077GrantFacts(
  sets: readonly PermissionSet[] = businessPermissionSets,
): R077GrantFact[] {
  const facts: R077GrantFact[] = [];
  for (const set of sets) {
    for (const grant of set.grants) {
      if (grant.resource.type !== 'composite') continue;
      for (const action of grant.actions) {
        const policy = action.policy;
        const scopes =
          policy?.type === 'composite' &&
          policy.scopes !== undefined &&
          typeof policy.scopes === 'object'
            ? (policy.scopes as Record<string, string>)
            : undefined;
        facts.push({
          role: set.key,
          resource: grant.resource.id,
          action: action.action,
          ...(scopes === undefined ? {} : { scopes }),
        });
      }
    }
  }
  return facts;
}

/** 全部资源类型都投影，供「没有给「用户」资源的任何动作」断言使用。 */
export function r077ResourceFacts(
  sets: readonly PermissionSet[] = businessPermissionSets,
): R077ResourceFact[] {
  const facts: R077ResourceFact[] = [];
  for (const set of sets) {
    for (const grant of set.grants) {
      facts.push({
        role: set.key,
        type: grant.resource.type,
        id: grant.resource.id,
      });
    }
  }
  return facts;
}

/**
 * 按角色 / 资源 / 动作找一条事实，忽略 scopes 上的差异。
 * 「必须没有」的断言必须用这个函数，不能用带 scopes 的对象做 toContainEqual：
 * 那样一条带记录范围的授权会漏过反向断言。
 */
export function r077Find(
  facts: readonly R077GrantFact[],
  role: string,
  resource: string,
  action: string,
): R077GrantFact | undefined {
  return facts.find(
    (fact) =>
      fact.role === role &&
      fact.resource === resource &&
      fact.action === action,
  );
}
