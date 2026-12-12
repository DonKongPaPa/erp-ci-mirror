// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createPartner,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 2026-12-04 权限漏洞（A 方案）：建单时经办人只能是当前登录人，指定别人必须 422；
 * 已有单据的「更改经办人」保留，但要单独持有 proxyEntry 授权，且操作记录里同时留下
 * 「实际执行人」与「新经办人」两条身份。这里钉住的就是这两条边界。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
const PATH = '/purchase-orders';
type App = Parameters<typeof signIn>[0];
type Connection = Parameters<typeof createItem>[0];

interface LogRow {
  id: string;
  docType: string;
  docId: string | null;
  docNo: string | null;
  action: string;
  changeSummary: string | null;
  actorId: string;
  actorName: string;
}

async function logRows(connection: Connection): Promise<LogRow[]> {
  return (await connection.query.selectFrom('operationLogs').selectAll().execute()) as unknown as LogRow[];
}

function logsOf(before: LogRow[], after: LogRow[], orderId: string): LogRow[] {
  const seen = new Set(before.map((row) => String(row.id)));
  return after.filter((row) =>
    !seen.has(String(row.id)) &&
    row.docType === 'purchaseOrders' &&
    String(row.docId) === String(orderId));
}

function proxyEntry(log: LogRow): Row | undefined {
  const summary = JSON.parse(String(log.changeSummary)) as { changed: Row[] };
  return summary.changed.find((entry) => entry.field === 'handlerProxy');
}

async function orderIds(connection: Connection): Promise<Set<string>> {
  const rows = (await connection.query
    .selectFrom('purchaseOrders').select('id').execute()) as unknown as { id: string }[];
  return new Set(rows.map((row) => String(row.id)));
}

async function makeEmployeeUser(
  admin: TestSession,
  testApp: App,
  connection: Connection,
  prefix: string,
): Promise<{ id: string; name: string; session: TestSession }> {
  const name = unique(prefix);
  const password = 'Handler-proxy-test-123!';
  const created = await admin.fetch('/users', write({
    name, username: name, email: `${name.toLowerCase()}@example.test`,
    password, roleScopes: { app: ['purchase'] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).data?.id);
  expect(id, '前置：用户 id').toBeTruthy();
  await createEmployee(connection, id);
  return { id, name, session: await signIn(testApp, { username: name, password }) };
}

test('A：建单时指定别人当经办人必须 422，不静默改成本人，也不落任何单据或日志', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const supplier = await createPartner(admin, { isSupplier: true });
  const item = await createItem(connection);
  const actor = await makeEmployeeUser(admin, testApp, connection, 'rpbactor');
  const nominee = await makeEmployeeUser(admin, testApp, connection, 'rpbnominee');
  const ordersBefore = await orderIds(connection);
  const logsBefore = await logRows(connection);

  const response = await actor.session.fetch(PATH, write({
    supplierId: supplier.id, orderDate: '2026-12-04',
    handlerUserId: nominee.id,
    lines: [{ itemId: item, qty: 1 }],
  }));
  expect(response.status, `指定他人建单必须失败：${await response.clone().text()}`).toBe(422);
  expect((await jsonOf(response)).error?.reason).toBe('ORDER_HANDLER_NOT_SELF');

  // 明确拒绝而不是「收下请求、悄悄换成登录人」：库里不该多出单据，也不该多出日志。
  expect(await orderIds(connection)).toEqual(ordersBefore);
  expect(await logRows(connection)).toHaveLength(logsBefore.length);
}, TIMEOUT);

test('A：新建不送经办人时服务端固定为当前登录人；显式送登录人本人也允许，都不产生代录条目', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const supplier = await createPartner(admin, { isSupplier: true });
  const item = await createItem(connection);
  const actor = await makeEmployeeUser(admin, testApp, connection, 'rpbselfer');
  const base = {
    supplierId: supplier.id, orderDate: '2026-12-04',
    lines: [{ itemId: item, qty: 1 }],
  };

  const before = await logRows(connection);
  const defaulted = await actor.session.fetch(PATH, write(base));
  expect(defaulted.status, `默认建单失败：${await defaulted.clone().text()}`).toBe(201);
  const order = await jsonOf(defaulted);
  expect(order.handler, '经办人固定为当前登录人').toMatchObject({ userId: actor.id });
  expect(order.createdBy, '实际录入人也是当前登录人').toMatchObject({ userId: actor.id });
  const stored = await connection.repository<Row>('purchaseOrders').findOne({
    filter: { id: order.id },
  });
  expect(stored?.handlerUserId).toBe(actor.id);
  expect(stored?.createdById).toBe(actor.id);

  const logs = logsOf(before, await logRows(connection), String(order.id));
  const created = logs.find((row) => row.action === 'create');
  expect(created, '建单必须有一条日志，否则「没有代录条目」是真空断言').toBeDefined();
  expect(created!.actorId, '日志操作人来自会话').toBe(actor.id);
  expect(proxyEntry(created!), '本人建单不该被记成代录').toBeUndefined();

  // 显式把登录人自己写进 POST 与缺省等价；不是「只要带了 handlerUserId 就拒」。
  const explicit = await actor.session.fetch(PATH, write({
    ...base, handlerUserId: actor.id,
  }));
  expect(explicit.status, `显式登录人建单失败：${await explicit.clone().text()}`).toBe(201);
  const explicitOrder = await jsonOf(explicit);
  expect(explicitOrder.handler).toMatchObject({ userId: actor.id });
  expect(explicitOrder.createdBy).toMatchObject({ userId: actor.id });
}, TIMEOUT);

test('A：没有 proxyEntry 授权的人改经办人 403，单据不变；普通编辑仍照常成功且不送经办人', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const supplier = await createPartner(admin, { isSupplier: true });
  const item = await createItem(connection);
  const actor = await makeEmployeeUser(admin, testApp, connection, 'rpbeditor');
  const next = await makeEmployeeUser(admin, testApp, connection, 'rpbnext');
  const createdOrder = await jsonOf(await actor.session.fetch(PATH, write({
    supplierId: supplier.id, orderDate: '2026-12-04',
    lines: [{ itemId: item, qty: 1 }],
  })));
  const before = await logRows(connection);

  const denied = await actor.session.fetch(`${PATH}/${String(createdOrder.id)}`, write({
    handlerUserId: next.id,
  }, 'PATCH'));
  expect(denied.status, `无授权改经办人必须失败：${await denied.clone().text()}`).toBe(403);

  const afterDenied = await connection.repository<Row>('purchaseOrders').findOne({
    filter: { id: createdOrder.id },
  });
  expect(afterDenied?.handlerUserId, '被拒的请求不改单据').toBe(actor.id);

  // 对照：同一个没有 proxyEntry 的人改备注可以成功；日志里没有 handlerProxy 条目。
  const edited = await actor.session.fetch(`${PATH}/${String(createdOrder.id)}`, write({
    remark: '普通编辑不碰经办人',
  }, 'PATCH'));
  expect(edited.status, `普通编辑失败：${await edited.clone().text()}`).toBe(200);
  const logs = logsOf(before, await logRows(connection), String(createdOrder.id));
  expect(logs.filter((row) => row.action === 'update')).toHaveLength(1);
  expect(proxyEntry(logs[0]!), '没改经办人就不该有代录痕迹').toBeUndefined();
}, TIMEOUT);

test('A：持有 proxyEntry 授权的人改经办人成功，操作记录同时记实际执行人与前后经办人', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const supplier = await createPartner(admin, { isSupplier: true });
  const item = await createItem(connection);
  const next = await makeEmployeeUser(admin, testApp, connection, 'rpbnext');
  const { id: managerId, session: manager } = await makeRoleUser(
    admin, testApp, 'rpbproxy', [
      {
        resource: { type: 'composite', id: 'purchaseOrders' },
        actions: [
          { action: 'view' },
          { action: 'create' },
          { action: 'update' },
          { action: 'proxyEntry' },
        ],
      },
    ],
  );
  await createEmployee(connection, managerId);
  const createdOrder = await jsonOf(await manager.fetch(PATH, write({
    supplierId: supplier.id, orderDate: '2026-12-04',
    lines: [{ itemId: item, qty: 1 }],
  })));
  expect(createdOrder.handler, '建单时经办人仍是操作人').toMatchObject({ userId: managerId });
  expect(createdOrder.createdBy).toMatchObject({ userId: managerId });
  const before = await logRows(connection);

  const response = await manager.fetch(`${PATH}/${String(createdOrder.id)}`, write({
    handlerUserId: next.id,
  }, 'PATCH'));
  expect(response.status, `有授权改经办人失败：${await response.clone().text()}`).toBe(200);
  const order = await jsonOf(response);
  expect(order.handler, '业务经办人确实改了').toMatchObject({ userId: next.id });
  expect(order.createdBy, '实际录入人仍是建单人').toMatchObject({ userId: managerId });
  const stored = await connection.repository<Row>('purchaseOrders').findOne({
    filter: { id: order.id },
  });
  expect(stored?.handlerUserId).toBe(next.id);
  expect(stored?.createdById).toBe(managerId);

  const logs = logsOf(before, await logRows(connection), String(order.id));
  const updated = logs.find((row) => row.action === 'update');
  expect(updated, '改经办人必须有一条日志').toBeDefined();
  expect(updated!.actorId, '日志操作人是实际执行人').toBe(managerId);
  expect(proxyEntry(updated!), '改人必须记下前后经办人与操作人').toMatchObject({
    field: 'handlerProxy',
    before: { userId: managerId },
    after: {
      mode: 'handler-change',
      actor: { actorId: managerId },
      handler: { userId: next.id, name: next.name },
    },
  });
}, TIMEOUT);

test('审计痕迹不可伪造：请求体里的 createdById 不生效，日志仍记会话人', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const supplier = await createPartner(admin, { isSupplier: true });
  const item = await createItem(connection);
  const actor = await makeEmployeeUser(admin, testApp, connection, 'rpbreal');
  const forged = unique('rpbforged');
  const before = await logRows(connection);

  const response = await actor.session.fetch(PATH, write({
    supplierId: supplier.id, orderDate: '2026-12-04',
    createdById: forged,
    createdBy: { userId: forged, name: forged },
    lines: [{ itemId: item, qty: 1 }],
  }));
  expect(response.status, `建单失败：${await response.clone().text()}`).toBe(201);
  const order = await jsonOf(response);
  expect(order.createdBy).toMatchObject({ userId: actor.id, name: actor.name });
  expect(order.createdBy).not.toMatchObject({ userId: forged });

  const logs = logsOf(before, await logRows(connection), String(order.id));
  const created = logs.find((row) => row.action === 'create');
  expect(created, '建单必须有一条日志').toBeDefined();
  expect(created!.actorId).toBe(actor.id);
  expect(proxyEntry(created!), '本人建单没有代录条目，伪造的实际录入人也不生效').toBeUndefined();
  expect(JSON.stringify(created)).not.toContain(forged);
}, TIMEOUT);
