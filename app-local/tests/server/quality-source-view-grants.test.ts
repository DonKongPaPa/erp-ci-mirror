// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization';
import {
  userManagementServiceToken,
  type UserManagementService,
} from '@nocobase/app-plugin-users/server/tokens';
import { expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import qualitySourceViewSeed, {
  persistQualitySourceViewGrants,
  qualitySourceViewGrants,
  qualitySourceViewPermissionSets,
  qualitySourceViewRoles,
} from '../../database/main/seeds/202612230002_seed_quality_source_view_grants.js';
import AuthzUpgradeR135, {
  upgradeR135QualitySourceView,
  type R135QualitySourceViewUpgradeReport,
} from '../../cli/authz/upgrade-r135-quality-source-view.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-003：质量工单只读来源单据的授权、种子与升级命令。
 *
 * 三个资源各加一个最窄动作 `qualitySourceView`；种子只给 quality_manager 与
 * quality_inspector（持 fqc.ticket 的两个角色），升级命令给已有环境补缺的。
 * 新动作的列清单逐表逐列钉住：不含金额、经办人、联系人、电话、地址、备注。
 */
vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const RESOURCES = ['salesOrders', 'receivableRecons', 'salesReturns'] as const;
const OTHER_ROLES = [
  'dept_manager',
  'staff',
  'warehouse',
  'sales',
  'purchase',
  'finance',
  'craft',
  'planning',
  'production',
] as const;

interface StoredGrant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}
const uniq = (prefix: string): string =>
  `${prefix}-${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const grantOf = (id: string): StoredGrant => ({
  resource: { type: 'composite', id },
  actions: [{ action: 'qualitySourceView' }],
});
const grantsOf = (set: { grants: unknown }): StoredGrant[] =>
  JSON.parse(JSON.stringify(set.grants)) as StoredGrant[];
const actionsOn = (grants: readonly StoredGrant[], id: string): string[] =>
  grants
    .filter(
      (entry) =>
        entry.resource.type === 'composite' && entry.resource.id === id,
    )
    .flatMap((entry) => entry.actions.map((action) => action.action));
const can = (
  authz: AppAuthorization,
  userId: string,
  resource: string,
  action: string,
) =>
  authz.for({ principal: { type: 'user', id: userId } }).can({
    resource: { type: 'composite', id: resource },
    action,
  });
const makeRoleUser = async (
  users: UserManagementService,
  name: string,
  role: string,
): Promise<string> =>
  (
    await users.create({
      name,
      email: `${name}@example.test`,
      password: 'R003-source-grant-test-123!',
      roleScopes: { app: [role] },
    })
  ).id;
const services = (app: {
  container: { resolve(token: typeof authorizationToken): AppAuthorization };
}) => ({ authorization: app.container.resolve(authorizationToken) });

test('新动作在三个资源里定义且只读摘要所需的列，别的角色一份都没有', async ({
  app,
}) => {
  const authz = app.container.resolve(authorizationToken) as unknown as {
    compositeResources: {
      getAction: (resource: string, action: string) => unknown;
      list: () => { name: string; actions: { name: string }[] }[];
    };
  };
  type RegisteredAction = {
    grants: {
      resource: { id: string };
      actions: { policy: { fields?: unknown } }[];
    }[];
  };
  const actionsOfResource = (id: string): string[] =>
    authz.compositeResources
      .list()
      .find((resource) => resource.name === id)
      ?.actions.map((action) => action.name)
      .sort() ?? [];

  for (const id of RESOURCES) {
    expect(actionsOfResource(id), `${id} 缺 qualitySourceView`).toContain(
      'qualitySourceView',
    );
  }
  expect(
    actionsOfResource('purchaseOrders'),
    '采购订单本片不开放来源查询',
  ).not.toContain('qualitySourceView');

  const fieldsOf = (id: string): Record<string, string[]> => {
    const definition = authz.compositeResources.getAction(
      id,
      'qualitySourceView',
    ) as RegisteredAction | undefined;
    expect(definition, `${id}.qualitySourceView 没有注册`).toBeDefined();
    const fields: Record<string, string[]> = {};
    for (const grant of definition!.grants) {
      for (const action of grant.actions) {
        const raw = action.policy.fields;
        fields[grant.resource.id] = Array.isArray(raw)
          ? [...(raw as string[])].sort()
          : [];
      }
    }
    return fields;
  };

  const salesOrderFields = fieldsOf('salesOrders');
  expect(Object.keys(salesOrderFields).sort()).toEqual([
    'businessEntities',
    'customers',
    'items',
    'salesOrderLines',
    'salesOrders',
  ]);
  expect(salesOrderFields.salesOrders).toEqual([
    'customerId',
    'id',
    'orderDate',
    'orderNo',
    'status',
  ]);
  expect(salesOrderFields.salesOrderLines).toEqual([
    'itemId',
    'orderId',
    'qty',
    'returnedQty',
    'shippedQty',
  ]);
  expect(salesOrderFields.items).toEqual(['code', 'id', 'name']);
  expect(salesOrderFields.customers).toEqual(['entityId', 'id']);
  expect(salesOrderFields.businessEntities).toEqual(['id', 'name']);

  const reconFields = fieldsOf('receivableRecons');
  expect(Object.keys(reconFields).sort()).toEqual([
    'businessEntities',
    'customers',
    'receivableRecons',
    'reconSnapshotLines',
    'stockDocs',
  ]);
  expect(reconFields.receivableRecons).toEqual([
    'customerId',
    'docNo',
    'id',
    'reconDate',
    'status',
  ]);
  expect(reconFields.reconSnapshotLines).toEqual([
    'reconId',
    'side',
    'sourceDocId',
  ]);
  expect(reconFields.stockDocs).toEqual(['docNo', 'id']);
  expect(reconFields.customers).toEqual(['entityId', 'id']);
  expect(reconFields.businessEntities).toEqual(['id', 'name']);

  const returnFields = fieldsOf('salesReturns');
  expect(Object.keys(returnFields).sort()).toEqual([
    'businessEntities',
    'customers',
    'items',
    'returnDocLines',
    'returnDocs',
  ]);
  expect(returnFields.returnDocs).toEqual([
    'createdAt',
    'docNo',
    'docType',
    'id',
    'partnerId',
    'postedAt',
    'status',
  ]);
  expect(returnFields.returnDocLines).toEqual(['docId', 'itemId', 'returnQty']);
  expect(returnFields.items).toEqual(['code', 'id', 'name']);
  expect(returnFields.customers).toEqual(['entityId', 'id']);
  expect(returnFields.businessEntities).toEqual(['id', 'name']);

  const allFields = [
    ...Object.values(salesOrderFields),
    ...Object.values(reconFields),
    ...Object.values(returnFields),
  ].flat();
  for (const forbidden of [
    'amount',
    'price',
    'payableTotal',
    'taxIncludedTotal',
    'periodAmount',
    'handlerUserId',
    'handlerName',
    'contactName',
    'contactPhone',
    'phone',
    'deliveryAddress',
    'address',
    'remark',
    'note',
  ]) {
    expect(allFields, `窄读声明里出现了 ${forbidden}`).not.toContain(forbidden);
  }

  const users = app.container.resolve(userManagementServiceToken);
  for (const role of ['quality_manager', 'quality_inspector'] as const) {
    const userId = await makeRoleUser(users, uniq(`r003g${role === 'quality_manager' ? 'qm' : 'qi'}`), role);
    for (const id of RESOURCES) {
      expect(
        await can(
          authz as unknown as AppAuthorization,
          userId,
          id,
          'qualitySourceView',
        ),
        `${role} 应持有 ${id}.qualitySourceView`,
      ).toBe(true);
    }
  }
  for (const role of OTHER_ROLES) {
    const userId = await makeRoleUser(users, uniq(`r003o${role.slice(0, 4)}`), role);
    for (const id of RESOURCES) {
      expect(
        await can(
          authz as unknown as AppAuthorization,
          userId,
          id,
          'qualitySourceView',
        ),
        `${role} 不该拿到 ${id}.qualitySourceView`,
      ).toBe(false);
    }
  }
});

test('种子只声明两个质量角色、重跑不写，也不动别的角色', async ({
  app,
  connection,
}) => {
  expect(qualitySourceViewSeed.name).toBe(
    '202612230002_seed_quality_source_view_grants',
  );
  expect(qualitySourceViewRoles).toEqual([
    'quality_manager',
    'quality_inspector',
  ]);
  expect(qualitySourceViewGrants).toEqual(RESOURCES.map((id) => grantOf(id)));
  expect(qualitySourceViewPermissionSets.map((set) => set.key)).toEqual([
    ...qualitySourceViewRoles,
  ]);
  for (const set of qualitySourceViewPermissionSets) {
    expect(set.grants).toEqual(qualitySourceViewGrants);
  }

  const sets = app.container.resolve(authorizationToken).permissionSets;
  for (const role of qualitySourceViewRoles) {
    const stored = grantsOf((await sets.get(role))!);
    for (const id of RESOURCES) {
      expect(
        actionsOn(stored, id),
        `${role} 缺 ${id}.qualitySourceView`,
      ).toContain('qualitySourceView');
    }
  }
  for (const role of OTHER_ROLES) {
    const set = await sets.get(role);
    if (!set) continue;
    const stored = grantsOf(set);
    for (const id of RESOURCES) {
      expect(actionsOn(stored, id), `${role} 不该拿到 ${id}`).not.toContain(
        'qualitySourceView',
      );
    }
  }
  expect(await persistQualitySourceViewGrants(connection.query)).toEqual({
    granted: [],
    skipped: [...qualitySourceViewRoles],
  });
});

test('种子幂等只看本条授权：别的授权保留、只补缺的，重跑不写', async () => {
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
  };
  const otherGrant: StoredGrant = {
    resource: { type: 'composite', id: 'fqc' },
    actions: [{ action: 'ticket' }],
  };
  const partial: StoredGrant = {
    resource: { type: 'composite', id: 'salesOrders' },
    actions: [{ action: 'qualitySourceView' }],
  };
  stored.set('quality_manager', JSON.stringify([otherGrant, partial]));
  stored.set('quality_inspector', JSON.stringify([otherGrant]));

  expect(await persistQualitySourceViewGrants(query as never)).toEqual({
    granted: ['quality_manager', 'quality_inspector'],
    skipped: [],
  });
  expect(writes).toHaveLength(2);
  const manager = JSON.parse(
    stored.get('quality_manager') ?? '[]',
  ) as StoredGrant[];
  expect(manager.slice(0, 2)).toEqual([otherGrant, partial]);
  expect(actionsOn(manager, 'salesOrders')).toEqual(['qualitySourceView']);
  expect(actionsOn(manager, 'receivableRecons')).toEqual(['qualitySourceView']);
  expect(actionsOn(manager, 'salesReturns')).toEqual(['qualitySourceView']);
  const inspector = JSON.parse(
    stored.get('quality_inspector') ?? '[]',
  ) as StoredGrant[];
  expect(inspector[0]).toEqual(otherGrant);

  expect(await persistQualitySourceViewGrants(query as never)).toEqual({
    granted: [],
    skipped: ['quality_manager', 'quality_inspector'],
  });
  expect(writes, '重跑不写').toHaveLength(2);
  const absent = {
    selectFrom: () => ({
      select: () => ({
        where: () => ({ executeTakeFirst: async () => undefined }),
      }),
    }),
    updateTable: () => {
      throw new Error('不建新角色');
    },
  };
  expect(await persistQualitySourceViewGrants(absent as never)).toEqual({
    granted: [],
    skipped: ['quality_manager', 'quality_inspector'],
  });
});

test('升级命令给两个质量角色补三个动作、别的角色一行不动、重跑不写', async ({
  app,
  connection,
}) => {
  const authz = app.container.resolve(authorizationToken);
  const users = app.container.resolve(userManagementServiceToken);
  const managerId = await makeRoleUser(
    users,
    uniq('r003um'),
    'quality_manager',
  );
  const inspectorId = await makeRoleUser(
    users,
    uniq('r003ui'),
    'quality_inspector',
  );

  const strip = async (key: string): Promise<void> => {
    const current = await authz.permissionSets.get(key);
    const without = grantsOf(current!)
      .map((entry) => ({
        ...entry,
        actions: entry.actions.filter(
          (action) => action.action !== 'qualitySourceView',
        ),
      }))
      .filter((entry) => entry.actions.length > 0);
    await connection.query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify(without) })
      .where('key', '=', key)
      .execute();
  };
  await strip('quality_manager');
  await strip('quality_inspector');

  const untouched = new Map<string, string>();
  for (const key of OTHER_ROLES) {
    const set = await authz.permissionSets.get(key);
    if (set) untouched.set(key, JSON.stringify(set.grants));
  }
  expect(await can(authz, managerId, 'salesOrders', 'qualitySourceView')).toBe(
    false,
  );
  expect(
    await can(authz, inspectorId, 'salesOrders', 'qualitySourceView'),
  ).toBe(false);

  const report: R135QualitySourceViewUpgradeReport =
    await upgradeR135QualitySourceView(services(app), {
      info: () => undefined,
    });
  expect(report.targets).toEqual(['quality_manager', 'quality_inspector']);
  expect(report.changed).toEqual(['quality_manager', 'quality_inspector']);
  expect(report.unchanged).toEqual([]);
  expect(report.missing).toEqual([]);
  expect(report.invalid).toEqual([]);
  for (const [userId, role] of [
    [managerId, 'quality_manager'],
    [inspectorId, 'quality_inspector'],
  ] as const) {
    for (const id of RESOURCES) {
      expect(
        await can(authz, userId, id, 'qualitySourceView'),
        `${role} 补完后应可读 ${id}`,
      ).toBe(true);
    }
  }
  for (const key of OTHER_ROLES) {
    const set = await authz.permissionSets.get(key);
    if (set)
      expect(JSON.stringify(set.grants), `${key} 不该被动`).toBe(
        untouched.get(key),
      );
  }

  const revisions = new Map<string, string | undefined>();
  for (const role of ['quality_manager', 'quality_inspector'] as const) {
    revisions.set(role, (await authz.permissionSets.get(role))!.revision);
  }
  const second = await upgradeR135QualitySourceView(services(app), {
    info: () => undefined,
  });
  expect(second.changed).toEqual([]);
  expect(second.unchanged).toEqual(['quality_manager', 'quality_inspector']);
  for (const role of ['quality_manager', 'quality_inspector'] as const) {
    expect((await authz.permissionSets.get(role))!.revision).toBe(
      revisions.get(role),
    );
  }
});

test('升级命令已注册在 authz 主题下', () => {
  expect(AuthzUpgradeR135.summary).toContain('qualitySourceView');
  expect(AuthzUpgradeR135.description).toContain('salesOrders');
  expect(AuthzUpgradeR135.description).toContain('receivableRecons');
  expect(AuthzUpgradeR135.description).toContain('salesReturns');
});
