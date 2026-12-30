// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken, type AppAuthorization } from '@nocobase/app-plugin-authorization';
import type { AuthorizationSnapshot } from '@nocobase/app-plugin-authorization/client';
import { expect, vi } from 'vitest';

import { upgradeR019CraftBomCreateItemsPage } from '../../cli/authz/upgrade-r019-craft-bom-create-items-page.js';
import craftGrantsSeed, {
  craftBomCreateGrant,
  craftBomCreateItemsPageGrants,
  craftBomCreateItemsPagePermissionSets,
  craftItemsPageGrant,
  persistCraftBomCreateItemsPageGrants,
} from '../../database/main/seeds/202612210001_seed_craft_bom_create_items_page_grants.js';
import { createStandaloneServer } from '../../server/standalone.js';
import {
  get,
  jsonOf,
  ORIGIN,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 2026-12-21 体验官小修片 B（R133-02 的默认答案，已按主会话裁决收窄）：
 * 只给业务角色 craft（演示「工艺」）补两条授权 —— `boms.create` 与
 * `page:items:access`。不给 `items.manage`（含改价）、不给 BOM 的 `update` /
 * `void`、不给工序管理（`mesSettings.maintain`）。
 *
 * 工艺此前已有 `items.view` 与 `processDocuments.maintain`；补上物品页 access 后
 * 才进得了物品页并上传工艺文件。上传走通用 `POST /doc-files`，护栏原先只认别的
 * 单据写动作、漏了 `processDocuments.maintain`，本片补上这一条既有动作的衔接。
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

const PASSWORD = 'CraftBomItems-123!';

interface JsonGrant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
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

const stripNewActions = (grants: readonly JsonGrant[]): JsonGrant[] =>
  grants.flatMap((grant) => {
    const actions = grant.actions.filter((action) => {
      if (
        grant.resource.type === 'composite' &&
        grant.resource.id === 'boms' &&
        action.action === 'create'
      ) {
        return false;
      }
      if (
        grant.resource.type === 'page' &&
        grant.resource.id === 'items' &&
        action.action === 'access'
      ) {
        return false;
      }
      return true;
    });
    return actions.length === 0 ? [] : [{ ...grant, actions }];
  });

async function expectStatus(response: Response, status: number): Promise<Row> {
  if (response.status !== status) {
    throw new Error(`期望 ${status}，实际 ${response.status}：${await response.text()}`);
  }
  return await jsonOf(response);
}

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  authz: AppAuthorization,
  role: string,
): Promise<{ readonly session: TestSession; readonly userId: string }> {
  const username = unique('craft');
  const created = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username.toLowerCase()}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [role] },
    })),
    201,
  );
  const userId = String(((created.data as Row | undefined)?.id ?? created.id ?? ''));
  expect(userId, '建用户响应应当带 id').not.toBe('');
  for (const assignment of await authz.permissionSets.listAssignments('staff')) {
    if (assignment.subject.type === 'user' && assignment.subject.id === userId) {
      await authz.permissionSets.revoke(assignment.id);
    }
  }
  return {
    userId,
    session: await signIn(testApp, { username, password: PASSWORD }),
  };
}

async function fixture(admin: TestSession): Promise<{
  readonly unitCode: string;
  readonly productId: string;
  readonly materialId: string;
}> {
  const unitCode = unique('U');
  await expectStatus(
    await admin.fetch('/units', write({ code: unitCode, name: '编造的单位' })),
    201,
  );
  const product = await expectStatus(
    await admin.fetch('/items', write({
      name: unique('成品'),
      itemType: 'product',
      unitCode,
    })),
    201,
  );
  const material = await expectStatus(
    await admin.fetch('/items', write({
      name: unique('配件'),
      itemType: 'material',
      unitCode,
    })),
    201,
  );
  return {
    unitCode,
    productId: String(product.id),
    materialId: String(material.id),
  };
}

async function uploadPdf(session: TestSession, name: string): Promise<Row> {
  const form = new FormData();
  form.append('file', new File(
    [Buffer.from('%PDF-1.4\n编造的图纸内容')],
    name,
    { type: 'application/pdf' },
  ));
  const response = await session.fetch('/doc-files', {
    method: 'POST',
    headers: { origin: ORIGIN },
    body: form,
  });
  return await expectStatus(response, 201);
}

function snapshotCan(
  snapshot: AuthorizationSnapshot,
  type: string,
  id: string,
  action: string,
): boolean {
  return snapshot.permissions.some(
    (permission) =>
      permission.resource.type === type &&
      permission.resource.id === id &&
      permission.actions.includes(action),
  );
}

test('种子声明与全新库：craft 有 boms.create、items 页 access 与 items.create，别的角色不扩', async ({
  app,
}) => {
  expect(craftGrantsSeed.name).toBe(
    '202612210001_seed_craft_bom_create_items_page_grants',
  );
  expect(typeof craftGrantsSeed.run).toBe('function');
  expect(craftBomCreateItemsPagePermissionSets.map((set) => set.key)).toEqual([
    'craft',
  ]);
  expect(craftBomCreateItemsPageGrants).toEqual([
    craftBomCreateGrant,
    craftItemsPageGrant,
  ]);
  expect(craftBomCreateGrant).toEqual({
    resource: { type: 'composite', id: 'boms' },
    actions: [{ action: 'create' }],
  });
  expect(craftItemsPageGrant).toEqual({
    resource: { type: 'page', id: 'items' },
    actions: [{ action: 'access' }],
  });

  const authz = app.container.resolve(authorizationToken);
  const sets = new Map(
    (await authz.permissionSets.list()).map((set) => [
      set.key,
      parseGrants(set.grants),
    ]),
  );
  const craftGrants = sets.get('craft') ?? [];
  expect(countTuple(craftGrants, 'composite', 'boms', 'create')).toBe(1);
  expect(countTuple(craftGrants, 'page', 'items', 'access')).toBe(1);
  expect(actionsOf(craftGrants, 'composite', 'boms')).toEqual([
    'create', 'explode', 'view',
  ]);
  expect(actionsOf(craftGrants, 'composite', 'items')).toEqual([
    'create', 'view',
  ]);
  expect(actionsOf(craftGrants, 'composite', 'items')).not.toContain('manage');
  expect(actionsOf(craftGrants, 'composite', 'items')).not.toContain('viewPurchasePrice');
  expect(actionsOf(craftGrants, 'composite', 'items')).not.toContain('viewSalesPrice');

  expect(
    [...sets.entries()]
      .filter(([, grants]) => countTuple(grants, 'composite', 'boms', 'create') > 0)
      .map(([key]) => key)
      .sort(),
    'boms.create 只该给 craft（planning 仍是只读）',
  ).toEqual(['craft']);
  expect(
    [...sets.entries()]
      .filter(([, grants]) => countTuple(grants, 'composite', 'items', 'create') > 0)
      .map(([key]) => key)
      .sort(),
    'items.create 只该给 craft',
  ).toEqual(['craft']);
  expect(
    [...sets.entries()]
      .filter(([, grants]) => countTuple(grants, 'page', 'items', 'access') > 0)
      .map(([key]) => key)
      .sort(),
    '物料页 access 在原有销售、采购之外只加了 craft',
  ).toEqual(['craft', 'purchase', 'sales']);
  for (const [key, grants] of sets) {
    expect(
      actionsOf(grants, 'composite', 'items'),
      `${key} 不该拿到 items.manage 或价格动作`,
    ).not.toContain('manage');
    if (key !== 'craft') {
      expect(
        actionsOf(grants, 'composite', 'boms'),
        `${key} 的 BOM 授权不该被本片改动`,
      ).not.toContain('create');
    }
  }
});

test('种子幂等：只补缺的本条授权、保留原授权且不重排；别的角色一行不动', async ({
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
  const stripped = stripNewActions(original);
  await writeGrants('craft', stripped);

  expect(await persistCraftBomCreateItemsPageGrants(connection.query)).toEqual({
    granted: ['craft'],
    skipped: [],
  });
  const afterFirst = await read('craft');
  expect(afterFirst.slice(0, stripped.length), '已有授权留在前面，不重排').toEqual(
    stripped,
  );
  expect(flatGrants(afterFirst)).toEqual(
    [
      ...flatGrants(stripped),
      tupleOf('composite', 'boms', 'create'),
      tupleOf('page', 'items', 'access'),
    ].sort(),
  );
  expect(await persistCraftBomCreateItemsPageGrants(connection.query)).toEqual({
    granted: [],
    skipped: ['craft'],
  });
  expect(await read('craft')).toEqual(afterFirst);

  // 只缺页面 access 时只补这一条，不重复追加 boms.create。
  const withoutPage = afterFirst.filter(
    (grant) => !(grant.resource.type === 'page' && grant.resource.id === 'items'),
  );
  await writeGrants('craft', withoutPage);
  expect(await persistCraftBomCreateItemsPageGrants(connection.query)).toEqual({
    granted: ['craft'],
    skipped: [],
  });
  const partial = await read('craft');
  expect(countTuple(partial, 'composite', 'boms', 'create')).toBe(1);
  expect(countTuple(partial, 'page', 'items', 'access')).toBe(1);

  const othersAfter = await snapshotOthers();
  expect([...othersAfter.keys()].sort()).toEqual([...othersBefore.keys()].sort());
  for (const [key, value] of othersBefore) {
    expect(othersAfter.get(key), `${key} 不该被动`).toBe(value);
  }
});

test('升级命令：旧环境补两条、保留原授权，重跑不写 revision 不变；别的角色逐条不变', async ({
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
  const stripped = stripNewActions(original);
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

  const first = await upgradeR019CraftBomCreateItemsPage(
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
      tupleOf('composite', 'boms', 'create'),
      tupleOf('page', 'items', 'access'),
    ].sort(),
  );
  expect(countTuple(after, 'composite', 'boms', 'create')).toBe(1);
  expect(countTuple(after, 'page', 'items', 'access')).toBe(1);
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
  const again = await upgradeR019CraftBomCreateItemsPage(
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
    logs.some((line) =>
      line.includes('[r019-craft-bom-create-items-page] craft: added'),
    ),
  ).toBe(true);
});

test('种子缺角色、升级声明对不上或角色缺失：整条跳过、不写库', async () => {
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
  expect(
    await persistCraftBomCreateItemsPageGrants(noRoleQuery as never),
  ).toEqual({ granted: [], skipped: ['craft'] });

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
        resource === 'boms' && action === 'create'
          ? undefined
          : { name: action },
      validateGrant: () => undefined,
    },
  };
  expect(
    await upgradeR019CraftBomCreateItemsPage(
      { authorization: broken as never },
      { info: () => undefined },
    ),
  ).toEqual({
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
  expect(
    await upgradeR019CraftBomCreateItemsPage(
      { authorization: missingServices as never },
      { info: () => undefined },
    ),
  ).toEqual({
    targets: ['craft'],
    changed: [],
    unchanged: [],
    missing: ['craft'],
    invalid: [],
  });
  expect(updates).toHaveLength(0);
});

test('正例：craft 能进物品页读列表与详情、在物品页上传工艺文件、新建 BOM', async ({
  app,
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const authz = app.container.resolve(authorizationToken);
  const { productId, materialId } = await fixture(admin);
  const craft = await makeUser(admin, testApp, authz, 'craft');

  const permissions = await expectStatus(
    await craft.session.fetch('/authorization/permissions', get()),
    200,
  );
  const snapshot = permissions.data as AuthorizationSnapshot;
  expect(snapshotCan(snapshot, 'page', 'items', 'access')).toBe(true);
  expect(snapshotCan(snapshot, 'composite', 'boms', 'create')).toBe(true);
  expect(snapshotCan(snapshot, 'composite', 'boms', 'view')).toBe(true);
  expect(snapshotCan(snapshot, 'composite', 'items', 'view')).toBe(true);
  expect(snapshotCan(snapshot, 'composite', 'items', 'create')).toBe(true);
  expect(snapshotCan(snapshot, 'composite', 'processDocuments', 'maintain')).toBe(true);
  const pageDecision = await authz
    .for({ principal: { type: 'user', id: craft.userId } })
    .authorize({ resource: { type: 'page', id: 'items' }, action: 'access' });
  expect(['permit', 'conditional']).toContain(pageDecision.effect);

  const list = await expectStatus(
    await craft.session.fetch('/items?page=1&pageSize=100', get()),
    200,
  );
  expect(
    ((list.items as Row[] | undefined) ?? []).map((row) => String(row.id)),
    'craft 能在物品列表里看到成品',
  ).toContain(productId);
  const detail = await expectStatus(
    await craft.session.fetch(`/items/${productId}`, get()),
    200,
  );
  expect(String(detail.id)).toBe(productId);

  const fileId = String((await uploadPdf(craft.session, 'craft-drawing.pdf')).id);
  const document = await expectStatus(
    await craft.session.fetch(
      '/process-documents',
      write({
        itemId: productId,
        category: 'drawing',
        name: 'craft-drawing.pdf',
        fileId,
      }),
    ),
    201,
  );
  expect(document.itemId).toBe(productId);
  expect(document.version).toBe(1);

  const bom = await expectStatus(
    await craft.session.fetch('/boms', write({
      version: '1',
      productId,
      effectiveFrom: '2026-01-01',
      lines: [{ itemId: materialId, qty: 2 }],
    })),
    201,
  );
  expect((bom.product as Row).id).toBe(productId);
  expect(bom.status).toBe('active');
  expect((bom.lines as Row[] | undefined) ?? []).toHaveLength(1);
});

test('反向断言：craft 能新建不带价格的物料，仍不能复制/改物料、改/作废 BOM、维护工序', async ({
  app,
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const authz = app.container.resolve(authorizationToken);
  const { unitCode, productId, materialId } = await fixture(admin);
  const craft = await makeUser(admin, testApp, authz, 'craft');

  const principal = authz.for({
    principal: { type: 'user', id: craft.userId },
  });
  for (const [type, id, action] of [
    ['composite', 'items', 'manage'],
    ['composite', 'items', 'viewPurchasePrice'],
    ['composite', 'items', 'viewSalesPrice'],
    ['composite', 'boms', 'update'],
    ['composite', 'boms', 'void'],
    ['composite', 'mesSettings', 'maintain'],
  ] as const) {
    const decision = await principal.authorize({
      resource: { type, id },
      action,
    });
    expect(decision.effect, `craft 不该拿到 ${type}/${id}/${action}`).toBe('deny');
  }

  // 物料新建照 items.create 放行（不带价格）；复制 / 改物料仍 403。
  // 对照组：root 改得动，证明端点本身可用。
  expect((await admin.fetch(
    `/items/${productId}`,
    write({ name: unique('管理员改名') }, 'PATCH'),
  )).status).toBe(200);
  const created = await expectStatus(
    await craft.session.fetch('/items', write({
      name: unique('工艺新建成品'),
      itemType: 'product',
      unitCode,
    })),
    201,
  );
  expect(created.itemType).toBe('product');
  const priced = await craft.session.fetch('/items', write({
    name: unique('工艺带价成品'),
    itemType: 'product',
    unitCode,
    basePurchasePrice: 1,
  }));
  expect(priced.status, 'craft 新建不能带价格').toBe(422);
  expect((await jsonOf(priced)).error?.reason).toBe('ITEM_CREATE_PRICE_FORBIDDEN');
  for (const [label, response] of [
    ['复制物料', await craft.session.fetch(`/items/${productId}/copy`, write({}))],
    ['改物料', await craft.session.fetch(
      `/items/${productId}`,
      write({ name: unique('冒名') }, 'PATCH'),
    )],
    ['改物料价格', await craft.session.fetch(
      `/items/${productId}`,
      write({ baseSalesPrice: 1 }, 'PATCH'),
    )],
  ] as const) {
    expect(response.status, `craft ${label} 应被拒绝`).toBe(403);
  }

  const bom = await expectStatus(
    await admin.fetch('/boms', write({
      version: '1',
      productId,
      effectiveFrom: '2026-01-01',
      lines: [{ itemId: materialId, qty: 2 }],
    })),
    201,
  );
  const bomId = String(bom.id);
  expect((await admin.fetch(
    `/boms/${bomId}`,
    write({ remark: '管理员改' }, 'PATCH'),
  )).status).toBe(200);
  for (const [label, response] of [
    ['改 BOM', await craft.session.fetch(
      `/boms/${bomId}`,
      write({ remark: '冒名改' }, 'PATCH'),
    )],
    ['作废 BOM', await craft.session.fetch(
      `/boms/${bomId}/void`,
      write({ reason: '冒名作废' }),
    )],
  ] as const) {
    expect(response.status, `craft ${label} 应被拒绝`).toBe(403);
  }

  const operation = await expectStatus(
    await admin.fetch('/operations', write({
      code: unique('OP'),
      name: '编造的工序',
    })),
    201,
  );
  const operationId = String(operation.id);
  expect((await craft.session.fetch('/operations', get())).status).toBe(200);
  for (const [label, response] of [
    ['建工序', await craft.session.fetch('/operations', write({
      code: unique('OP'),
      name: '冒名工序',
    }))],
    ['改工序', await craft.session.fetch(
      `/operations/${operationId}`,
      write({ name: '冒名改名' }, 'PATCH'),
    )],
  ] as const) {
    expect(response.status, `craft ${label} 应被拒绝`).toBe(403);
  }
});
