// @vitest-environment node
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization';
import type { QueryAdapter } from '@nocobase/db';
import { expect, vi } from 'vitest';

import AuthzUpgradeR136WarehouseFqcAndReceive, {
  GRANT as UPGRADE_GRANT,
  TARGETS as UPGRADE_TARGETS,
  upgradeR136WarehouseFqcAndReceive,
  type R136WarehouseFqcAndReceiveUpgradeServices,
} from '../../cli/authz/upgrade-r136-warehouse-fqc-and-receive.js';
import warehouseFqcAndReceiveSeed, {
  persistWarehouseFqcAndReceiveGrants,
  warehouseFqcAndReceiveGrant,
  warehouseFqcAndReceivePermissionSets,
  warehouseFqcAndReceiveRoles,
} from '../../database/main/seeds/202612230004_seed_warehouse_fqc_and_receive_grants.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-099 设计更正：一步完工检验并入库的窄动作 `workOrders.fqcAndReceive`。
 * 种子只给仓管，幂等只看本条授权；升级命令只补仓管这一条、重跑不写；
 * 不给仓管单独的检验单创建权，别的角色动作不动。
 */
vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

interface StoredGrant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}
const parseGrants = (value: unknown): StoredGrant[] =>
  JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as StoredGrant[];
const actionsOf = (grants: readonly StoredGrant[], id: string): string[] =>
  grants
    .filter((grant) => grant.resource.type === 'composite' && grant.resource.id === id)
    .flatMap((grant) => grant.actions.map((action) => action.action))
    .sort();
const services = (app: {
  container: { resolve(token: typeof authorizationToken): AppAuthorization };
}): R136WarehouseFqcAndReceiveUpgradeServices => ({
  authorization: app.container.resolve(authorizationToken),
});

test('新动作存在；种子只给仓管，别的角色没有，也不给检验单创建权', async ({ app }) => {
  expect(warehouseFqcAndReceiveSeed.name).toBe(
    '202612230004_seed_warehouse_fqc_and_receive_grants',
  );
  expect(warehouseFqcAndReceiveRoles).toEqual(['warehouse']);
  expect(warehouseFqcAndReceivePermissionSets.map((set) => set.key)).toEqual([
    'warehouse',
  ]);
  for (const set of warehouseFqcAndReceivePermissionSets) {
    expect(set.grants).toEqual([warehouseFqcAndReceiveGrant]);
  }
  expect(warehouseFqcAndReceiveGrant).toEqual({
    resource: { type: 'composite', id: 'workOrders' },
    actions: [{ action: 'fqcAndReceive' }],
  });
  expect(UPGRADE_TARGETS).toEqual(['warehouse']);
  expect(UPGRADE_GRANT).toEqual(warehouseFqcAndReceiveGrant);
  expect(AuthzUpgradeR136WarehouseFqcAndReceive.description).toContain(
    'workOrders.fqcAndReceive',
  );

  const authz = app.container.resolve(authorizationToken);
  expect(
    authz.compositeResources.getAction('workOrders', 'fqcAndReceive'),
    '新动作必须登记在 workOrders 资源上',
  ).toBeDefined();
  const sets = await authz.permissionSets.list();
  const grantsOf = (role: string) =>
    parseGrants(sets.find((set) => set.key === role)?.grants ?? []);
  expect(actionsOf(grantsOf('warehouse'), 'workOrders'), '仓管应有 fqcAndReceive').toContain(
    'fqcAndReceive',
  );
  // 只给一步动作，不给仓管单独的检验单创建权：其它检验单仍走原来的动作。
  const warehouseInspectionActions = actionsOf(grantsOf('warehouse'), 'inspectionOrders');
  expect(warehouseInspectionActions).not.toContain('create');
  expect(warehouseInspectionActions).not.toContain('view');
  expect(warehouseInspectionActions).not.toContain('update');
  for (const role of [
    'quality_manager', 'quality_inspector', 'purchase', 'dept_manager', 'staff',
    'sales', 'finance', 'afterSales', 'planning', 'craft', 'production',
  ]) {
    expect(
      actionsOf(grantsOf(role), 'workOrders'),
      `${role} 不该拿到 workOrders.fqcAndReceive`,
    ).not.toContain('fqcAndReceive');
  }
});

test('种子幂等只看本条授权：带着别的授权也照常补，已有本条就跳过，缺角色不建角色', async () => {
  const stored = new Map<string, string>();
  const writes: { key: string; grants: string }[] = [];
  const query = {
    selectFrom: () => ({
      select: () => ({
        where: (_column: string, _op: string, key: string) => ({
          executeTakeFirst: async () => {
            const value = stored.get(key);
            return value === undefined ? undefined : { key, grants: value };
          },
        }),
      }),
    }),
    updateTable: () => ({
      set: (value: { grants: string }) => ({
        where: (_column: string, _op: string, key: string) => ({
          execute: async () => {
            writes.push({ key, grants: value.grants });
            stored.set(key, value.grants);
          },
        }),
      }),
    }),
  } as unknown as QueryAdapter;
  const other = {
    resource: { type: 'composite', id: 'inventory' },
    actions: [{ action: 'stockPost' }],
  };
  stored.set('warehouse', JSON.stringify([other]));
  expect(await persistWarehouseFqcAndReceiveGrants(query)).toEqual({
    granted: ['warehouse'],
    skipped: [],
  });
  expect(writes.map((write) => write.key)).toEqual(['warehouse']);
  expect(JSON.parse(writes[0]!.grants)).toEqual([other, warehouseFqcAndReceiveGrant]);
  expect(await persistWarehouseFqcAndReceiveGrants(query)).toEqual({
    granted: [],
    skipped: ['warehouse'],
  });
  expect(writes).toHaveLength(1);

  const absent = new Map<string, string>();
  const absentWrites: string[] = [];
  const absentQuery = {
    selectFrom: () => ({
      select: () => ({
        where: (_column: string, _op: string, key: string) => ({
          executeTakeFirst: async () => {
            const value = absent.get(key);
            return value === undefined ? undefined : { key, grants: value };
          },
        }),
      }),
    }),
    updateTable: () => ({
      set: () => ({
        where: (_column: string, _op: string, key: string) => ({
          execute: async () => {
            absentWrites.push(key);
          },
        }),
      }),
    }),
  } as unknown as QueryAdapter;
  expect(await persistWarehouseFqcAndReceiveGrants(absentQuery)).toEqual({
    granted: [],
    skipped: ['warehouse'],
  });
  expect(absentWrites, '缺角色不建角色').toEqual([]);
});

test('升级命令只给仓管补 fqcAndReceive、别的角色一行不动、重跑不写', async ({
  app,
  connection,
}) => {
  const authz = app.container.resolve(authorizationToken);
  const otherRoles = [
    'quality_manager', 'quality_inspector', 'purchase', 'dept_manager', 'staff',
    'sales', 'finance', 'afterSales', 'planning', 'craft', 'production',
  ];
  const readSets = async (): Promise<Map<string, string>> => {
    const map = new Map<string, string>();
    for (const key of ['warehouse', ...otherRoles]) {
      const set = await authz.permissionSets.get(key);
      if (set) map.set(key, JSON.stringify(set.grants));
    }
    return map;
  };
  const before = await readSets();
  const warehouseBefore = parseGrants(
    JSON.parse(before.get('warehouse') ?? '[]'),
  );
  const withoutGrant = warehouseBefore
    .map((grant) => {
      if (grant.resource.type !== 'composite' || grant.resource.id !== 'workOrders') {
        return grant;
      }
      return {
        ...grant,
        actions: grant.actions.filter((action) => action.action !== 'fqcAndReceive'),
      };
    })
    .filter((grant) => grant.actions.length > 0);
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(withoutGrant) })
    .where('key', '=', 'warehouse')
    .execute();
  const stripped = await readSets();
  expect(actionsOf(parseGrants(stripped.get('warehouse')), 'workOrders'))
    .not.toContain('fqcAndReceive');

  const report = await upgradeR136WarehouseFqcAndReceive(services(app), {
    info: () => undefined,
  });
  expect(report).toEqual({
    targets: ['warehouse'],
    changed: ['warehouse'],
    unchanged: [],
    missing: [],
    invalid: [],
  });
  const afterUpgrade = await readSets();
  expect(actionsOf(parseGrants(afterUpgrade.get('warehouse')), 'workOrders'))
    .toContain('fqcAndReceive');
  const warehouseInspectionActions = actionsOf(
    parseGrants(afterUpgrade.get('warehouse')),
    'inspectionOrders',
  );
  expect(
    warehouseInspectionActions,
    '不能借升级命令给仓管补出 inspectionOrders.create',
  ).not.toContain('create');
  expect(warehouseInspectionActions).toEqual(
    actionsOf(parseGrants(before.get('warehouse')), 'inspectionOrders'),
  );
  for (const role of otherRoles) {
    expect(afterUpgrade.get(role), `${role} 不该被动`).toBe(stripped.get(role));
  }

  const revision = (await authz.permissionSets.get('warehouse'))!.revision;
  const second = await upgradeR136WarehouseFqcAndReceive(services(app), {
    info: () => undefined,
  });
  expect(second).toEqual({
    targets: ['warehouse'],
    changed: [],
    unchanged: ['warehouse'],
    missing: [],
    invalid: [],
  });
  expect((await authz.permissionSets.get('warehouse'))!.revision).toBe(revision);
});
