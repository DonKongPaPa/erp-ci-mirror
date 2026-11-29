// @vitest-environment node
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import AuthzUpgradeR070IpqcFqc, {
  neededGrants,
  TARGETS,
  upgradeIpqcFqc,
  type IpqcFqcUpgradeServices,
} from '../../cli/authz/upgrade-r070-ipqc-fqc.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/** R-070 加片二升级命令：只加不改、幂等、带 revision、声明对不上整条跳过。 */
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const services = (
  app: { container: { resolve(token: typeof authorizationToken): AppAuthorization } },
): IpqcFqcUpgradeServices => ({ authorization: app.container.resolve(authorizationToken) });

type JsonGrant = {
  resource: { type: string; id: string };
  actions: { action: string }[];
};
const grantsOf = (set: { grants: unknown }): JsonGrant[] =>
  JSON.parse(JSON.stringify(set.grants)) as JsonGrant[];

/** 只摘掉本片的动作，别的授权（含仓管已有的 receiveView）留在原位。 */
async function stripGrants(
  connection: DatabaseConnection,
  key: string,
  actions: readonly string[],
): Promise<void> {
  const row = await connection.query
    .selectFrom('authorizationPermissionSets')
    .select('grants')
    .where('key', '=', key)
    .executeTakeFirstOrThrow();
  const stored = JSON.parse(String(row.grants)) as JsonGrant[];
  const next = stored.flatMap((grant) => {
    if (grant.resource.type !== 'composite' || grant.resource.id !== 'inspectionOrders') {
      return [grant];
    }
    const kept = grant.actions.filter((action) => !actions.includes(action.action));
    return kept.length === 0 ? [] : [{ ...grant, actions: kept }];
  });
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(next) })
    .where('key', '=', key)
    .execute();
}

test('R-070 加片二：种子已给车间与仓管准备好本片动作，命令声明一致', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  for (const target of TARGETS) {
    const set = await authz.permissionSets.get(target);
    expect(set, `seed 应当建 ${target}`).toBeDefined();
    const grants = grantsOf(set!);
    // 新种子在 IQC 授权旁边追加一条同资源的授权，要合并所有同资源条目再看动作。
    const actions = grants
      .filter((entry) => entry.resource.type === 'composite' && entry.resource.id === 'inspectionOrders')
      .flatMap((entry) => entry.actions.map((action) => action.action));
    expect(actions.length, `${target} 缺少 inspectionOrders 授权`).toBeGreaterThan(0);
    for (const wanted of neededGrants(target)) {
      for (const action of wanted.actions) {
        expect(actions).toContain(action.action);
      }
    }
  }
  expect(AuthzUpgradeR070IpqcFqc.description).toContain('fqcReceiveView');
  expect(neededGrants('someone-else')).toEqual([]);
});

test('R-070 加片二：升级补出缺的动作，重跑不写，别的角色不动', async ({ app, connection }) => {
  const authz = app.container.resolve(authorizationToken);
  const iqcBefore = (await authz.permissionSets.get('warehouse'))!.grants;
  await stripGrants(connection, 'production', ['view']);
  await stripGrants(connection, 'warehouse', ['fqcReceiveView']);
  const before = (await authz.permissionSets.list()).find((set) => set.key === 'staff');
  const beforeRevision = (await authz.permissionSets.get('warehouse'))?.revision;
  const lines: string[] = [];
  const report = await upgradeIpqcFqc(services(app), { info: (line) => lines.push(line) });
  expect(report.changed).toEqual([...TARGETS]);
  expect(report.unchanged).toEqual([]);
  expect(report.invalid).toEqual([]);
  expect(report.missing).toEqual([]);

  for (const target of TARGETS) {
    const grants = grantsOf((await authz.permissionSets.get(target))!);
    for (const wanted of neededGrants(target)) {
      expect(grants.some((entry) =>
        entry.resource.id === wanted.resource.id &&
        wanted.actions.every((action) => entry.actions.some((have) => have.action === action.action)),
      ), `${target} 的检验动作没补上`).toBe(true);
    }
  }
  expect((await authz.permissionSets.list()).find((set) => set.key === 'staff')).toEqual(before);
  expect((await authz.permissionSets.get('warehouse'))?.revision).not.toBe(beforeRevision);
  const iqcAfter = (await authz.permissionSets.get('warehouse'))!.grants;
  const actionsAfter = new Set(
    (iqcAfter as unknown as JsonGrant[])
      .filter((grant) => grant.resource.id === 'inspectionOrders')
      .flatMap((grant) => grant.actions.map((action) => action.action)),
  );
  expect(actionsAfter.has('receiveView'), 'IQC 既有授权不能被升级改写掉').toBe(true);
  const actionsBefore = new Set(
    (iqcBefore as unknown as JsonGrant[])
      .filter((grant) => grant.resource.id === 'inspectionOrders')
      .flatMap((grant) => grant.actions.map((action) => action.action)),
  );
  expect(actionsBefore.has('receiveView')).toBe(true);

  const revision = (await authz.permissionSets.get('warehouse'))?.revision;
  const again = await upgradeIpqcFqc(services(app), { info: () => {} });
  expect(again.unchanged).toEqual([...TARGETS]);
  expect(again.changed).toEqual([]);
  expect((await authz.permissionSets.get('warehouse'))?.revision).toBe(revision);
});

test('R-070 加片二：声明对不上时整条跳过，不写任何角色', async ({ app, connection }) => {
  const authz = app.container.resolve(authorizationToken);
  await stripGrants(connection, 'production', ['view']);
  const before = grantsOf((await authz.permissionSets.get('production'))!);
  const revision = (await authz.permissionSets.get('production'))?.revision;
  const getAction = vi.spyOn(authz.compositeResources, 'getAction').mockReturnValue(undefined);
  try {
    const report = await upgradeIpqcFqc(services(app), { info: () => {} });
    expect(report.invalid).toEqual([...TARGETS]);
    expect(report.changed).toEqual([]);
  } finally {
    getAction.mockRestore();
  }
  expect(grantsOf((await authz.permissionSets.get('production'))!)).toEqual(before);
  expect((await authz.permissionSets.get('production'))?.revision).toBe(revision);
});
