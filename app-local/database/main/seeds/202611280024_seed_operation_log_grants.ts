import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-079：全局查询的新窄动作 `operationLogs.query`，默认只有管理员。
 *
 * 这一颗是新文件：全新安装时紧跟原种子跑；已有环境执行 `pnpm nocobase db apply`
 * 时只跑这一颗。只给 root 补这一条授权 —— root 是 unrestricted，天然持有新动作，
 * 这里显式写出来是为了让「谁能全局查」可审计；业务角色一条都不给。
 *
 * 幂等只看这一条授权在不在 root 上：在有就跳过，不在就 append，不比对整份授权。
 * 管理员后来去掉这条授权，种子只在首次执行时跑一次，不会反复加回来。
 */
export const OPERATION_LOG_QUERY_GRANT: PermissionGrant = {
  resource: { type: 'composite', id: 'operationLogs' },
  actions: [{ action: 'query' }],
};

export const operationLogPermissionSets: readonly PermissionSet[] = [
  definePermissionSet('root').grant(OPERATION_LOG_QUERY_GRANT).build(),
];

export interface OperationLogGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

/** json 列在 QueryAdapter 里读回来是字符串；兼容已解析成对象的情况。 */
function grantsText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function hasQueryGrant(value: unknown): boolean {
  const grants = JSON.parse(grantsText(value)) as PermissionGrant[];
  return grants.some(
    (grant) =>
      grant.resource.type === 'composite' &&
      grant.resource.id === 'operationLogs' &&
      grant.actions.some((entry) => entry.action === 'query'),
  );
}

/**
 * 只给 root 补缺的那一条 query 授权；返回补过的与跳过的 key。
 *
 * 三条跳过路径：root 不存在；这条授权已经在；没有可写的 revision（不覆盖别人的改动）。
 */
export async function persistOperationLogGrants(
  query: QueryAdapter,
): Promise<OperationLogGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];

  const row = await query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'grants', 'revision'])
    .where('key', '=', 'root')
    .executeTakeFirst();
  if (!row) {
    skipped.push('root');
    return { granted, skipped };
  }
  if (hasQueryGrant(row.grants)) {
    skipped.push('root');
    return { granted, skipped };
  }
  if (typeof row.revision !== 'string') {
    skipped.push('root');
    return { granted, skipped };
  }
  const grants = JSON.parse(grantsText(row.grants)) as PermissionGrant[];
  await query
    .updateTable('authorizationPermissionSets')
    .set({
      grants: JSON.stringify([...grants, OPERATION_LOG_QUERY_GRANT]),
      updatedAt: new Date(),
    })
    .where('key', '=', 'root')
    .execute();
  granted.push('root');
  return { granted, skipped };
}

export default defineSeed({
  name: '202611280024_seed_operation_log_grants',
  async run({ query }) {
    await persistOperationLogGrants(query);
  },
});
