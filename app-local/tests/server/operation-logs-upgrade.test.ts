// @vitest-environment node
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization';
import { expect } from 'vitest';

import upgradeR079OperationLog, {
  upgradeR079OperationLog as runUpgrade,
  type R079UpgradeServices,
} from '../../cli/authz/upgrade-r079-operation-log.js';
import { persistOperationLogGrants } from '../../database/main/seeds/202611280024_seed_operation_log_grants.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-079 验收第 10 条：新环境 seed 只给 root 一条 query；升级给已有环境的 root 补上，
 * 重跑不写、revision 不变；业务角色与价格动作一行不动。
 */
const it = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

interface JsonGrant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}
const grantsOf = (set: { grants: unknown }): JsonGrant[] =>
  JSON.parse(JSON.stringify(set.grants)) as JsonGrant[];
const hasQuery = (grants: readonly JsonGrant[]): boolean =>
  grants.some((grant) =>
    grant.resource.type === 'composite' &&
    grant.resource.id === 'operationLogs' &&
    grant.actions.some((entry) => entry.action === 'query'));
const services = (app: {
  container: { resolve(token: typeof authorizationToken): AppAuthorization };
}): R079UpgradeServices => ({ authorization: app.container.resolve(authorizationToken) });

it('新环境：seed 只给 root 一条 operationLogs.query，业务角色没有', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  const root = await authz.permissionSets.get('root');
  expect(root, 'root 权限集存在').toBeDefined();
  expect(hasQuery(grantsOf(root!)), 'root 有 query').toBe(true);
  for (const key of ['purchase', 'sales', 'warehouse', 'staff', 'finance', 'member', 'planning']) {
    const set = await authz.permissionSets.get(key);
    expect(set, `${key} 存在`).toBeDefined();
    expect(hasQuery(grantsOf(set!)), `${key} 不该拿到 query`).toBe(false);
  }
  // 价格动作只在原角色上，升级不碰它们。
  const purchase = grantsOf((await authz.permissionSets.get('purchase'))!);
  expect(purchase.some((grant) =>
    grant.resource.id === 'purchaseOrders' &&
    grant.actions.some((entry) => entry.action === 'viewPrice'))).toBe(true);
});

it('已有环境：只给 root 补 query，重跑不写且 revision 不变，别的角色与价格动作不动', async ({ app, connection }) => {
  const authz = app.container.resolve(authorizationToken);
  const beforeRoot = await authz.permissionSets.get('root');
  const beforeOthers = Object.fromEntries(
    await Promise.all(['purchase', 'sales', 'staff', 'finance'].map(async (key) => {
      const set = await authz.permissionSets.get(key);
      return [key, { grants: grantsOf(set!), revision: set?.revision }] as const;
    })),
  );

  // 造旧环境：把 root 的 query 授权整条删掉，revision 不动。
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(grantsOf(beforeRoot!).filter((grant) => grant.resource.id !== 'operationLogs')) })
    .where('key', '=', 'root')
    .execute();
  const oldRoot = await authz.permissionSets.get('root');
  expect(hasQuery(grantsOf(oldRoot!)), '旧环境没有 query').toBe(false);

  const first = await runUpgrade(services(app), { info: () => undefined });
  expect(first.changed).toEqual(['root']);
  const afterRoot = await authz.permissionSets.get('root');
  expect(hasQuery(grantsOf(afterRoot!)), '补上了 query').toBe(true);
  expect(afterRoot?.revision, '写入换了 revision').not.toBe(oldRoot?.revision);

  const second = await runUpgrade(services(app), { info: () => undefined });
  expect(second.unchanged).toEqual(['root']);
  expect(second.changed).toEqual([]);
  const again = await authz.permissionSets.get('root');
  expect(again?.revision, '重跑 revision 不变').toBe(afterRoot?.revision);
  expect(grantsOf(again!).filter((grant) => grant.resource.id === 'operationLogs')).toHaveLength(1);

  for (const [key, before] of Object.entries(beforeOthers)) {
    const set = await authz.permissionSets.get(key);
    expect(set?.revision, `${key} revision 不变`).toBe(before.revision);
    expect(grantsOf(set!), `${key} 授权不变`).toEqual(before.grants);
  }
});

it('种子按「本条授权在不在」判幂等：第二遍跳过，不比对整份授权', async ({ connection }) => {
  const adapter = (connection as unknown as { query: Parameters<typeof persistOperationLogGrants>[0] }).query;
  const first = await persistOperationLogGrants(adapter);
  expect(first.skipped, '已有 query，第一遍就跳过').toContain('root');
  const second = await persistOperationLogGrants(adapter);
  expect(second.skipped).toContain('root');
  expect(second.granted).toEqual([]);
});

it('升级命令已登记在 authz 主题下', () => {
  expect(upgradeR079OperationLog.summary).toContain('root');
  expect(upgradeR079OperationLog.description).toContain('operationLogs.query');
  expect(upgradeR079OperationLog.description).toContain('Idempotent');
});
