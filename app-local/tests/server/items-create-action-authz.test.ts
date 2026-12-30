// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { expect, vi } from 'vitest';

import {
  upgradeR019CraftItemsCreate,
  type R019CraftItemsCreateUpgradeReport,
} from '../../cli/authz/upgrade-r019-craft-items-create.js';
import craftItemsCreateSeed, {
  craftItemsCreateGrant,
  craftItemsCreateGrants,
  craftItemsCreatePermissionSets,
  persistCraftItemsCreateGrant,
} from '../../database/main/seeds/202612220001_seed_craft_items_create_grant.js';
import { createStandaloneServer } from '../../server/standalone.js';
import {
  get,
  jsonOf,
  makeRoleUser,
  ORIGIN,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 2026-12-22 待确认页 R133-02 的默认做法：物料主数据新增只能新建的窄动作
 * `items.create` —— 技术 / 工艺能建成品，但不能改价、不能改停用复制、不能维护
 * 单位与类目。只给演示「工艺」角色 craft；其余角色一行不动。已执行的种子不可改，
 * 新种子只补这一条，已有环境走 `authz upgrade-r019-craft-items-create`。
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

interface JsonGrant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}
interface ErrorBody {
  error?: {
    reason?: string;
    localizedMessage?: { message?: string };
  };
}

const parseGrants = (value: unknown): JsonGrant[] =>
  JSON.parse(
    typeof value === 'string' ? value : JSON.stringify(value),
  ) as JsonGrant[];

const flatGrants = (grants: readonly JsonGrant[]): string[] =>
  grants
    .flatMap((grant) =>
      grant.actions.map((action) =>
        JSON.stringify([
          grant.resource.type,
          grant.resource.id,
          action.action,
          action.policy ?? null,
        ]),
      ),
    )
    .sort();

const tupleOf = (type: string, id: string, action: string): string =>
  JSON.stringify([type, id, action, null]);

const countTuple = (
  grants: readonly JsonGrant[],
  type: string,
  id: string,
  action: string,
): number =>
  flatGrants(grants).filter((entry) => entry === tupleOf(type, id, action)).length;

const actionsOf = (
  grants: readonly JsonGrant[],
  type: string,
  id: string,
): string[] =>
  grants
    .filter((grant) => grant.resource.type === type && grant.resource.id === id)
    .flatMap((grant) => grant.actions.map((action) => action.action))
    .sort();

/** 去掉 items.create 授权动作，其余授权原样保留。 */
const stripItemsCreate = (grants: readonly JsonGrant[]): JsonGrant[] =>
  grants.flatMap((grant) => {
    const actions = grant.actions.filter(
      (action) =>
        !(
          grant.resource.type === 'composite' &&
          grant.resource.id === 'items' &&
          action.action === 'create'
        ),
    );
    return actions.length === 0 ? [] : [{ ...grant, actions }];
  });

async function expectStatus(response: Response, status: number): Promise<Row> {
  if (response.status !== status) {
    throw new Error(
      `期望 ${status}，实际 ${response.status}：${await response.text()}`,
    );
  }
  return await jsonOf(response);
}

async function makeAdminUnit(
  admin: TestSession,
): Promise<{ readonly unitCode: string; readonly categoryId: string }> {
  const unitCode = unique('U');
  await expectStatus(
    await admin.fetch('/units', write({ code: unitCode, name: '编造的单位' })),
    201,
  );
  const categoryId = randomUUID();
  await expectStatus(
    await admin.fetch('/item-categories', write({
      id: categoryId,
      code: unique('C'),
      name: '编造的分类',
    })),
    201,
  );
  return { unitCode, categoryId };
}

test('只有 items.create 的账号建物料 201、带价被拒，改/复制/停用/单位与类目建改 403；items.manage 不变', async ({
  app,
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const authz = app.container.resolve(authorizationToken);
  const { unitCode, categoryId } = await makeAdminUnit(admin);

  // 对照组：root 走 unrestricted，带价建物料照旧 201 且两个价格落库并可读出。
  const managedItem = await expectStatus(
    await admin.fetch('/items', write({
      name: unique('管理员带价成品'),
      itemType: 'product',
      unitCode,
      basePurchasePrice: 12.5,
      baseSalesPrice: 20,
    })),
    201,
  );
  expect(managedItem.basePurchasePrice).toBe(12.5);
  expect(managedItem.baseSalesPrice).toBe(20);

  const createOnly = await makeRoleUser(admin, testApp, 'r019icreate', [
    {
      resource: { type: 'composite', id: 'items' },
      actions: [{ action: 'create' }],
    },
  ]);
  // 只保留自定义的 items.create 权限集，撤掉建用户时默认带上的 staff，避免别的写动作放行上传。
  for (const assignment of await authz.permissionSets.listAssignments('staff')) {
    if (assignment.subject.type === 'user' && assignment.subject.id === createOnly.id) {
      await authz.permissionSets.revoke(assignment.id);
    }
  }

  const created = await expectStatus(
    await createOnly.session.fetch('/items', write({
      name: unique('工艺新建成品'),
      itemType: 'product',
      unitCode,
    })),
    201,
  );
  expect(created.itemType).toBe('product');
  expect(created).not.toHaveProperty('basePurchasePrice');
  expect(created).not.toHaveProperty('baseSalesPrice');

  for (const [priceKey, value] of [
    ['basePurchasePrice', 9],
    ['baseSalesPrice', 11],
  ] as const) {
    const response = await createOnly.session.fetch('/items', write({
      name: unique('带价成品'),
      itemType: 'product',
      unitCode,
      [priceKey]: value,
    }));
    expect(response.status, `只有 items.create 时带 ${priceKey} 应被拒绝`).toBe(422);
    const body = (await response.json()) as ErrorBody;
    expect(body.error?.reason).toBe('ITEM_CREATE_PRICE_FORBIDDEN');
    expect(String(body.error?.localizedMessage?.message ?? '')).toContain(
      '新建物料不能带价格，价格由采购 / 计划填',
    );
  }

  for (const [label, response] of [
    ['读列表', await createOnly.session.fetch('/items', get())],
    ['改物料', await createOnly.session.fetch(
      `/items/${String(created.id)}`,
      write({ name: '冒名改' }, 'PATCH'),
    )],
    ['改物料价格', await createOnly.session.fetch(
      `/items/${String(created.id)}`,
      write({ basePurchasePrice: 1 }, 'PATCH'),
    )],
    ['停用物料', await createOnly.session.fetch(
      `/items/${String(created.id)}`,
      write({ status: 'inactive' }, 'PATCH'),
    )],
    ['复制物料', await createOnly.session.fetch(
      `/items/${String(created.id)}/copy`,
      write({}),
    )],
    ['建单位', await createOnly.session.fetch('/units', write({
      code: unique('U'),
      name: '冒名单位',
    }))],
    ['改单位', await createOnly.session.fetch(
      `/units/${unitCode}`,
      write({ name: '冒名单位' }, 'PATCH'),
    )],
    ['建分类', await createOnly.session.fetch('/item-categories', write({
      id: randomUUID(),
      code: unique('C'),
      name: '冒名分类',
    }))],
    ['改分类', await createOnly.session.fetch(
      `/item-categories/${categoryId}`,
      write({ name: '冒名分类' }, 'PATCH'),
    )],
  ] as const) {
    expect(response.status, `只有 items.create 的账号${label}应 403`).toBe(403);
  }

  // 上传端点本片不改：只有 items.create（没有 manage、也没有工艺文件维护权）仍 403。
  const form = new FormData();
  form.append(
    'file',
    new File([Buffer.from('%PDF-1.4\n编造的附件内容')], 'create-only.pdf', {
      type: 'application/pdf',
    }),
  );
  const upload = await createOnly.session.fetch('/doc-files', {
    method: 'POST',
    headers: { origin: ORIGIN },
    body: form,
  });
  expect(upload.status, '只有 items.create 不能上传物品图片/附件').toBe(403);

  // items.manage 的行为不变：带价新建仍成功，价格落库；也能改已有物料。
  const manageOnly = await makeRoleUser(admin, testApp, 'r019imanage', [
    {
      resource: { type: 'composite', id: 'items' },
      actions: [{ action: 'manage' }],
    },
  ]);
  const managed = await expectStatus(
    await manageOnly.session.fetch('/items', write({
      name: unique('主管带价成品'),
      itemType: 'product',
      unitCode,
      basePurchasePrice: 3.25,
      baseSalesPrice: 4.5,
    })),
    201,
  );
  const stored = await expectStatus(
    await admin.fetch(`/items/${String(managed.id)}`, get()),
    200,
  );
  expect(stored.basePurchasePrice).toBe(3.25);
  expect(stored.baseSalesPrice).toBe(4.5);
  await expectStatus(
    await manageOnly.session.fetch(
      `/items/${String(managed.id)}`,
      write({ name: unique('主管改名') }, 'PATCH'),
    ),
    200,
  );
});

test('items.create 动作声明：数据库权限只含新建会写的列，不含两个价格；不写单位与分类', async ({
  app,
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const authz = app.container.resolve(authorizationToken);
  expect(authz.compositeResources.getAction('items', 'create')?.title).toEqual({
    key: 'authorization.items.actions.create',
    ns: 'app-local',
  });

  const creator = await makeRoleUser(admin, testApp, 'r019igrant', [
    {
      resource: { type: 'composite', id: 'items' },
      actions: [{ action: 'create' }],
    },
  ]);
  const decision = await authz
    .for({ principal: { type: 'user', id: creator.id } })
    .authorize({
      resource: { type: 'composite', id: 'items' },
      action: 'create',
    });
  expect(decision.effect).not.toBe('deny');

  type PolicyNode = { fields?: readonly string[] | false };
  const database = ((decision.conditions as { database?: unknown } | undefined)
    ?.database ?? {}) as Record<string, { create?: PolicyNode | boolean }>;
  expect(Object.keys(database).sort(), 'items.create 不授单位与分类的写').toEqual([
    'items',
  ]);
  const createNode = database.items?.create;
  expect(createNode, 'items.create 必须带 items 的建权限').toBeDefined();
  expect(typeof createNode, '建权限应当限定列').toBe('object');
  const fields = [...((createNode as PolicyNode).fields as readonly string[])].sort();
  expect(fields).not.toContain('basePurchasePrice');
  expect(fields).not.toContain('baseSalesPrice');
  expect(fields).toEqual(
    [
      'name',
      'spec',
      'itemType',
      'categoryCode',
      'unitCode',
      'legacyCode',
      'note',
      'englishName',
      'stockMin',
      'stockMax',
      'barcode',
      'brand',
      'manufacturerModel',
      'auxUnitCode',
      'unitRatio',
      'purchaseLeadDays',
      'description',
      'imageFileIds',
    ].sort(),
  );
});

test('种子声明与全新库：只给 craft 加 items.create，其余角色不扩', async ({
  app,
}) => {
  expect(craftItemsCreateSeed.name).toBe(
    '202612220001_seed_craft_items_create_grant',
  );
  expect(typeof craftItemsCreateSeed.run).toBe('function');
  expect(craftItemsCreatePermissionSets.map((set) => set.key)).toEqual(['craft']);
  expect(craftItemsCreateGrants).toEqual([craftItemsCreateGrant]);
  expect(craftItemsCreateGrant).toEqual({
    resource: { type: 'composite', id: 'items' },
    actions: [{ action: 'create' }],
  });

  const authz = app.container.resolve(authorizationToken);
  const sets = new Map(
    (await authz.permissionSets.list()).map((set) => [
      set.key,
      parseGrants(set.grants),
    ]),
  );
  const craftGrants = sets.get('craft') ?? [];
  expect(countTuple(craftGrants, 'composite', 'items', 'create')).toBe(1);
  expect(actionsOf(craftGrants, 'composite', 'items')).toEqual([
    'create', 'view',
  ]);
  expect(actionsOf(craftGrants, 'composite', 'items')).not.toContain('manage');
  expect(actionsOf(craftGrants, 'composite', 'items')).not.toContain('viewPurchasePrice');
  expect(actionsOf(craftGrants, 'composite', 'items')).not.toContain('viewSalesPrice');

  expect(
    [...sets.entries()]
      .filter(([, grants]) => countTuple(grants, 'composite', 'items', 'create') > 0)
      .map(([key]) => key)
      .sort(),
    'items.create 只该给 craft',
  ).toEqual(['craft']);
  for (const [key, grants] of sets) {
    expect(
      actionsOf(grants, 'composite', 'items'),
      `${key} 不该拿到 items.manage`,
    ).not.toContain('manage');
  }
});

test('种子幂等：只看本条授权在不在，保留原授权且不重排；别的角色一行不动', async ({
  app,
  connection,
}) => {
  const authz = app.container.resolve(authorizationToken);
  const read = async (key: string): Promise<JsonGrant[]> => {
    const row = await connection.query
      .selectFrom('authorizationPermissionSets')
      .select(['grants'])
      .where('key', '=', key)
      .executeTakeFirst();
    return parseGrants(row?.grants);
  };
  const writeGrants = async (key: string, grants: readonly JsonGrant[]) => {
    await connection.query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify(grants) })
      .where('key', '=', key)
      .execute();
  };
  const snapshotOthers = async (): Promise<Map<string, string>> =>
    new Map(
      (await authz.permissionSets.list())
        .filter((set) => set.key !== 'craft')
        .map((set) => [
          set.key,
          JSON.stringify({
            revision: set.revision,
            title: set.title,
            grants: set.grants,
          }),
        ]),
    );

  const othersBefore = await snapshotOthers();
  const original = await read('craft');
  const withoutCreate = stripItemsCreate(original);
  // 故意少放一条无关授权：种子只补本条，不比对、不补回角色的整份授权。
  const modified = withoutCreate.slice(1);
  expect(modified.length).toBeLessThan(original.length);
  await writeGrants('craft', modified);

  expect(await persistCraftItemsCreateGrant(connection.query)).toEqual({
    granted: ['craft'],
    skipped: [],
  });
  const afterFirst = await read('craft');
  expect(afterFirst.slice(0, modified.length), '已有授权留在前面，不重排').toEqual(
    modified,
  );
  expect(flatGrants(afterFirst)).toEqual(
    [
      ...flatGrants(modified),
      tupleOf('composite', 'items', 'create'),
    ].sort(),
  );
  expect(countTuple(afterFirst, 'composite', 'items', 'create')).toBe(1);
  expect(await persistCraftItemsCreateGrant(connection.query)).toEqual({
    granted: [],
    skipped: ['craft'],
  });
  expect(await read('craft')).toEqual(afterFirst);

  const othersAfter = await snapshotOthers();
  expect([...othersAfter.keys()].sort()).toEqual([...othersBefore.keys()].sort());
  for (const [key, value] of othersBefore) {
    expect(othersAfter.get(key), `${key} 不该被动`).toBe(value);
  }

  const noRoleQuery = {
    selectFrom: () => ({
      select: () => ({
        where: () => ({
          executeTakeFirst: async () => undefined,
        }),
      }),
    }),
    updateTable: () => {
      throw new Error('缺角色时不该写');
    },
  };
  expect(await persistCraftItemsCreateGrant(noRoleQuery as never)).toEqual({
    granted: [],
    skipped: ['craft'],
  });
});

test('升级命令：新库已有 items.create 时重跑不写、revision 不变', async ({
  app,
}) => {
  const authz = app.container.resolve(authorizationToken);
  const before = new Map(
    (await authz.permissionSets.list()).map((set) => [set.key, set.revision]),
  );
  const report = await upgradeR019CraftItemsCreate(
    { authorization: authz },
    { info: () => undefined },
  );
  expect(report).toEqual({
    targets: ['craft'],
    changed: [],
    unchanged: ['craft'],
    missing: [],
    invalid: [],
  });
  for (const [key, revision] of before) {
    expect(
      (await authz.permissionSets.get(key))?.revision,
      `${key} 不该被改动`,
    ).toBe(revision);
  }
  const craftGrants = parseGrants((await authz.permissionSets.get('craft'))!.grants);
  expect(countTuple(craftGrants, 'composite', 'items', 'create')).toBe(1);
}, 30_000);

test('升级命令：旧环境补 items.create、保留原授权，重跑不写 revision 不变；别的角色逐条不变', async ({
  app,
  connection,
}) => {
  const authz = app.container.resolve(authorizationToken);
  const read = async (key: string): Promise<JsonGrant[]> => {
    const row = await connection.query
      .selectFrom('authorizationPermissionSets')
      .select(['grants'])
      .where('key', '=', key)
      .executeTakeFirst();
    return parseGrants(row?.grants);
  };
  const original = await read('craft');
  const stripped = stripItemsCreate(original);
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(stripped) })
    .where('key', '=', 'craft')
    .execute();

  const othersBefore = new Map(
    (await authz.permissionSets.list())
      .filter((set) => set.key !== 'craft')
      .map((set) => [
        set.key,
        JSON.stringify({
          revision: set.revision,
          title: set.title,
          grants: set.grants,
        }),
      ]),
  );
  const revisionBefore = (await authz.permissionSets.get('craft'))?.revision;
  const logs: string[] = [];

  const first = await upgradeR019CraftItemsCreate(
    { authorization: authz },
    { info: (line) => logs.push(line) },
  );
  expect(first).toEqual({
    targets: ['craft'],
    changed: ['craft'],
    unchanged: [],
    missing: [],
    invalid: [],
  });
  const after = await read('craft');
  expect(after.slice(0, stripped.length), '原有授权保留且不重排').toEqual(stripped);
  expect(flatGrants(after)).toEqual(
    [
      ...flatGrants(stripped),
      tupleOf('composite', 'items', 'create'),
    ].sort(),
  );
  expect(countTuple(after, 'composite', 'items', 'create')).toBe(1);
  const craftAfter = await authz.permissionSets.get('craft');
  expect(craftAfter?.revision, '写入应更新 revision').not.toBe(revisionBefore);

  for (const set of await authz.permissionSets.list()) {
    if (set.key === 'craft') continue;
    expect(
      JSON.stringify({
        revision: set.revision,
        title: set.title,
        grants: set.grants,
      }),
      `${set.key} 不该被动`,
    ).toBe(othersBefore.get(set.key));
  }

  const revisionAfter = craftAfter?.revision;
  const again = await upgradeR019CraftItemsCreate(
    { authorization: authz },
    { info: (line) => logs.push(line) },
  );
  expect(again).toEqual({
    targets: ['craft'],
    changed: [],
    unchanged: ['craft'],
    missing: [],
    invalid: [],
  });
  expect((await authz.permissionSets.get('craft'))?.revision).toBe(revisionAfter);
  expect(await read('craft')).toEqual(after);
  expect(
    logs.some((line) => line.includes('[r019-craft-items-create] craft: added')),
  ).toBe(true);
});

test('升级命令：声明对不上或角色缺失时不写库', async () => {
  const updates: unknown[] = [];
  const broken = {
    permissionSets: {
      list: async () => [{ key: 'craft', grants: [], revision: 'r1' }],
      update: async (...args: unknown[]) => {
        updates.push(args);
      },
    },
    compositeResources: {
      getAction: (resource: string, action: string) =>
        resource === 'items' && action === 'create'
          ? undefined
          : { name: action },
      validateGrant: () => undefined,
    },
  };
  const invalidReport: R019CraftItemsCreateUpgradeReport =
    await upgradeR019CraftItemsCreate(
      { authorization: broken as never },
      { info: () => undefined },
    );
  expect(invalidReport).toEqual({
    targets: ['craft'],
    changed: [],
    unchanged: [],
    missing: [],
    invalid: ['craft'],
  });
  expect(updates).toHaveLength(0);

  const missingServices = {
    permissionSets: {
      list: async () => [],
      update: async (...args: unknown[]) => {
        updates.push(args);
      },
    },
    compositeResources: {
      getAction: () => ({ name: 'ok' }),
      validateGrant: () => undefined,
    },
  };
  const missingReport = await upgradeR019CraftItemsCreate(
    { authorization: missingServices as never },
    { info: () => undefined },
  );
  expect(missingReport).toEqual({
    targets: ['craft'],
    changed: [],
    unchanged: [],
    missing: ['craft'],
    invalid: [],
  });
  expect(updates).toHaveLength(0);
});
