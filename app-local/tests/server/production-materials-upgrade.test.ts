// @vitest-environment node
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import {
  ACTIONS_BY_ROLE,
  neededGrants,
  TARGETS,
  upgradeR020WorkOrderMaterials,
  type R020WorkOrderMaterialsUpgradeServices,
} from '../../cli/authz/upgrade-r020-work-order-materials.js';
import {
  PRODUCTION_MATERIAL_ROLES,
  productionMaterialGrantsFor,
} from '../../database/main/seeds/202611280037_seed_work_order_material_grants.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-020 加片三升级：037 种子给五个现成角色备好动作；升级只补缺的、重跑不写、
 * revision 不变、声明对不上整条跳过、别的角色不动。夹具全在真库。
 */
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
): R020WorkOrderMaterialsUpgradeServices => ({ authorization: app.container.resolve(authorizationToken) });

type JsonGrant = {
  resource: { type: string; id: string };
  actions: { action: string }[];
};
const grantsOf = (set: { grants: unknown }): JsonGrant[] =>
  JSON.parse(JSON.stringify(set.grants)) as JsonGrant[];
const RESOURCES = ['productionIssues', 'materialReturns', 'workOrders'];

async function stripGrants(connection: DatabaseConnection, key: string): Promise<void> {
  const row = await connection.query
    .selectFrom('authorizationPermissionSets').select('grants')
    .where('key', '=', key).executeTakeFirstOrThrow();
  const stored = JSON.parse(String(row.grants)) as JsonGrant[];
  const next = stored.filter((grant) =>
    !(grant.resource.type === 'composite' && RESOURCES.includes(grant.resource.id)));
  await connection.query.updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(next) }).where('key', '=', key).execute();
}

test('R-020 加片三：037 种子声明与升级逐条一致，只给五个角色', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  expect(ACTIONS_BY_ROLE).toEqual(
    Object.fromEntries(PRODUCTION_MATERIAL_ROLES.map((role) => [role,
      Object.fromEntries(productionMaterialGrantsFor(role).map((grant) => [
        grant.resource.id, grant.actions.map((action) => action.action),
      ]))])),
  );
  for (const target of TARGETS) {
    const set = await authz.permissionSets.get(target);
    expect(set, `seed 应当建 ${target}`).toBeDefined();
    const grants = grantsOf(set!);
    for (const wanted of neededGrants(target)) {
      const actions = grants
        .filter((grant) => grant.resource.id === wanted.resource.id)
        .flatMap((grant) => grant.actions.map((have) => have.action));
      expect(actions.length, `${target} 缺少 ${wanted.resource.id}`).toBeGreaterThan(0);
      for (const action of wanted.actions) {
        expect(actions).toContain(action.action);
      }
    }
  }
  expect(neededGrants('someone-else')).toEqual([]);
  expect(productionMaterialGrantsFor('purchase')).toEqual([]);
});

test('R-020 加片三：缺动作只补、重跑不写且 revision 不变；别的角色不动', async ({
  app, connection,
}) => {
  const authz = app.container.resolve(authorizationToken);
  for (const target of TARGETS) await stripGrants(connection, target);
  const beforeStaff = (await authz.permissionSets.list()).find((set) => set.key === 'staff');
  const beforeRevision = (await authz.permissionSets.get('warehouse'))?.revision;

  const report = await upgradeR020WorkOrderMaterials(services(app), { info: () => {} });
  expect(report.changed.sort()).toEqual([...TARGETS].sort());
  expect(report.unchanged).toEqual([]);
  expect(report.missing).toEqual([]);
  expect(report.invalid).toEqual([]);

  for (const target of TARGETS) {
    const grants = grantsOf((await authz.permissionSets.get(target))!);
    for (const wanted of neededGrants(target)) {
      expect(grants.some((entry) =>
        entry.resource.id === wanted.resource.id &&
        wanted.actions.every((action) => entry.actions.some((have) => have.action === action.action)),
      ), `${target} 的 ${wanted.resource.id} 动作没补上`).toBe(true);
    }
  }
  expect((await authz.permissionSets.list()).find((set) => set.key === 'staff')).toEqual(beforeStaff);
  expect((await authz.permissionSets.get('warehouse'))?.revision).not.toBe(beforeRevision);

  const revision = (await authz.permissionSets.get('warehouse'))?.revision;
  const again = await upgradeR020WorkOrderMaterials(services(app), { info: () => {} });
  expect(again.unchanged.sort()).toEqual([...TARGETS].sort());
  expect(again.changed).toEqual([]);
  expect(again.missing).toEqual([]);
  expect((await authz.permissionSets.get('warehouse'))?.revision).toBe(revision);
});

test('R-020 加片三：声明对不上时整条跳过，不写任何角色', async ({ app, connection }) => {
  const authz = app.container.resolve(authorizationToken);
  await stripGrants(connection, 'production');
  const before = grantsOf((await authz.permissionSets.get('production'))!);
  const revision = (await authz.permissionSets.get('production'))?.revision;
  const getAction = vi.spyOn(authz.compositeResources, 'getAction').mockReturnValue(undefined);
  try {
    const report = await upgradeR020WorkOrderMaterials(services(app), { info: () => {} });
    expect(report.invalid).toEqual([...TARGETS]);
    expect(report.changed).toEqual([]);
    expect(report.missing).toEqual([]);
  } finally {
    getAction.mockRestore();
  }
  expect(grantsOf((await authz.permissionSets.get('production'))!)).toEqual(before);
  expect((await authz.permissionSets.get('production'))?.revision).toBe(revision);
});
