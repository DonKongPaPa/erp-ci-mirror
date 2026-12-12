// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createAppTest } from '../../helpers/test-app.js';
import { createItem } from '../../helpers/inventory.js';
import {
  createOrder,
  createWarehouse,
  get,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../../helpers/orders.js';
import { createStandaloneServer } from '../../../server/standalone.js';

/**
 * S-30-003 | 采购员 / 采购主管 | 按采购订单分次到货入库并看到未入库数量，以便跟催剩余交期。
 * 发现见合并请求正文『模拟发现』
 */
vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'S30003-sim-123!';
type App = Parameters<typeof signIn>[0];
type Conn = DatabaseConnection;

async function roleSession(
  admin: TestSession, app: App, prefix: string, role: string,
): Promise<{ session: TestSession; id: string }> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: '编造的采购姓名',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const id = String(((await jsonOf(created)).data as Row | undefined)?.id ?? '');
  return { session: await signIn(app, { username, password: PASSWORD }), id };
}

async function expectStatus(response: Response, status: number): Promise<Row> {
  const text = await response.clone().text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return await jsonOf(response);
}

interface Fixture {
  readonly purchaser: TestSession;
  readonly purchaserId: string;
  readonly keeper: TestSession;
  readonly outsider: TestSession;
  readonly orderId: string;
  readonly itemA: string;
  readonly itemB: string;
  readonly warehouseId: string;
}

async function fixture(admin: TestSession, app: App, connection: Conn): Promise<Fixture> {
  const purchaser = await roleSession(admin, app, 's30003buy', 'purchase');
  const keeper = await roleSession(admin, app, 's30003keep', 'warehouse');
  const purchaserId = purchaser.id;
  const outsider = (await makeRoleUser(admin, app, 's30003out', [])).session;
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const warehouseId = String((await createWarehouse(admin)).id);
  const order = await createOrder(purchaser.session, 'purchase', {
    lines: [{ itemId: itemA, qty: 10 }, { itemId: itemB, qty: 5 }],
  });
  expect(
    (await purchaser.session.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status,
    '前置：采购订单应可提交',
  ).toBe(200);
  return {
    purchaser: purchaser.session, purchaserId, keeper: keeper.session, outsider,
    orderId: String(order.id), itemA, itemB, warehouseId,
  };
}

async function lineIdOf(session: TestSession, orderId: string, itemId: string): Promise<string> {
  const body = await jsonOf(await session.fetch(`/purchase-orders/${orderId}`, get()));
  const line = (body.lines as Row[]).find((item) => item.itemId === itemId);
  expect(line, '前置：订单里应当有该物料行').toBeDefined();
  return String(line!.id);
}

const qtyOf = (body: Row, field: string, itemId: string): number =>
  Number((body.lines as Row[]).find((line) => line.itemId === itemId)?.[field]);

async function balanceOf(connection: Conn, itemId: string, warehouseId: string): Promise<number> {
  const row = await connection.repository<Row>('stockBalances').findOne({
    filter: { itemId, warehouseId, batchNo: '' },
  });
  return row === undefined ? 0 : Number(row.qty);
}

async function logRows(connection: Conn): Promise<Row[]> {
  return (await connection.query.selectFrom('operationLogs').selectAll().execute()) as unknown as Row[];
}

/** changeSummary 在库里是 text(JSON)，读端点才解析成对象；按原样解析后取 stockDocId 的改后值。 */
function stockDocNoOf(entry: Row): string {
  if (typeof entry.changeSummary !== 'string') return '';
  try {
    const parsed = JSON.parse(entry.changeSummary) as { changed?: Row[] };
    return String(
      parsed.changed?.find((change) => change.field === 'stockDocId')?.after ??
        '',
    );
  } catch {
    return '';
  }
}

function expectLog(rows: Row[], docId: string, action: string): Row {
  const row = rows.find((entry) => String(entry.docId) === docId && entry.action === action);
  expect(
    row,
    `应有 ${action} 的留痕；实际 ${JSON.stringify(rows.map((entry) => ({ docId: entry.docId, action: entry.action })))}`,
  ).toBeDefined();
  return row!;
}

test('第1步 采购员按订单生成入库草稿，采购行带出，动作留痕到采购员', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const before = await logRows(connection);
  const f = await fixture(admin, testApp, connection);
  const lineId = await lineIdOf(f.purchaser, f.orderId, f.itemA);

  const created = await expectStatus(
    await f.purchaser.fetch(`/purchase-orders/${f.orderId}/create-receipt`, write({
      warehouseId: f.warehouseId,
      lines: [{ lineId, qty: 4 }],
    })),
    201,
  );
  expect(created.status).toBe('draft');
  expect(created.docType).toBe('in');
  expect(created.reason).toBe('purchase_receipt');
  expect((created.lines as Row[])[0]).toMatchObject({ itemId: f.itemA, qty: 4 });

  const added = (await logRows(connection)).filter(
    (entry) => !before.some((row) => String(row.id) === String(entry.id)),
  );
  expectLog(added, f.orderId, 'submit');
  expect(String(created.docNo ?? ''), '草稿要带单号').not.toBe('');
  // 84aea6fd 起 changeSummary 记可读单号（field=stockDocId 的 after），不再记草稿的 UUID。
  const receiptLogs = added.filter((entry) =>
    String(entry.docId) === f.orderId && entry.action === 'create' &&
    stockDocNoOf(entry) === String(created.docNo));
  expect(receiptLogs, '入库草稿生成应有一条可追到单据号的留痕').toHaveLength(1);
  expect(String(receiptLogs[0]!.actorId)).toBe(f.purchaserId);
  expect(String(receiptLogs[0]!.actorName ?? '')).not.toBe('');

  // 边界：没有仓管/采购动作的外部岗位不能代下入库单。
  const denied = await f.outsider.fetch(`/purchase-orders/${f.orderId}/create-receipt`, write({
    warehouseId: f.warehouseId, lines: [{ lineId, qty: 1 }],
  }));
  expect([403, 404]).toContain(denied.status);
});

test('第2、3步 仓管过账部分数量，订单已入库/未入库数量随每次过账更新', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const lineId = await lineIdOf(f.purchaser, f.orderId, f.itemA);
  const draft = await expectStatus(
    await f.purchaser.fetch(`/purchase-orders/${f.orderId}/create-receipt`, write({
      warehouseId: f.warehouseId, lines: [{ lineId, qty: 4 }],
    })),
    201,
  );
  const docId = String(draft.id);

  // 边界：采购员没有过账动作，越权过账被拒且单据仍是草稿。
  const denied = await f.purchaser.fetch(`/stock-docs/${docId}/post`, write());
  expect([403, 404]).toContain(denied.status);
  expect(String((await jsonOf(await f.keeper.fetch(`/stock-docs/${docId}`, get()))).status)).toBe('draft');

  const before = await logRows(connection);
  const posted = await expectStatus(await f.keeper.fetch(`/stock-docs/${docId}/post`, write()), 200);
  expect(posted.status).toBe('posted');

  const partial = await jsonOf(await f.purchaser.fetch(`/purchase-orders/${f.orderId}`, get()));
  expect(partial.status).toBe('partially_received');
  expect(qtyOf(partial, 'receivedQty', f.itemA)).toBe(4);
  expect(qtyOf(partial, 'remainingQty', f.itemA)).toBe(6);
  expect(qtyOf(partial, 'receivedQty', f.itemB)).toBe(0);
  expect(qtyOf(partial, 'remainingQty', f.itemB)).toBe(5);
  expect(await balanceOf(connection, f.itemA, f.warehouseId)).toBe(4);

  const added = (await logRows(connection)).filter(
    (entry) => !before.some((row) => String(row.id) === String(entry.id)),
  );
  expectLog(added, docId, 'post');
});

test('第4步 第二次入库走完余量，累计不超订单量且订单转为已到货', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const lineId = await lineIdOf(f.purchaser, f.orderId, f.itemA);

  const first = await expectStatus(
    await f.purchaser.fetch(`/purchase-orders/${f.orderId}/create-receipt`, write({
      warehouseId: f.warehouseId, lines: [{ lineId, qty: 4 }],
    })),
    201,
  );
  expect((await f.keeper.fetch(`/stock-docs/${String(first.id)}/post`, write())).status).toBe(200);

  // 第二次不指定行：按剩余量生成（余 6 + 余 5）。
  const rest = await expectStatus(
    await f.purchaser.fetch(`/purchase-orders/${f.orderId}/create-receipt`, write({
      warehouseId: f.warehouseId,
    })),
    201,
  );
  expect((await f.keeper.fetch(`/stock-docs/${String(rest.id)}/post`, write())).status).toBe(200);

  const done = await jsonOf(await f.purchaser.fetch(`/purchase-orders/${f.orderId}`, get()));
  expect(done.status).toBe('received');
  expect(qtyOf(done, 'receivedQty', f.itemA)).toBe(10);
  expect(qtyOf(done, 'receivedQty', f.itemB)).toBe(5);
  expect(qtyOf(done, 'remainingQty', f.itemA)).toBe(0);
  expect(await balanceOf(connection, f.itemA, f.warehouseId)).toBe(10);

  // 边界：累计入库超过订单数量被拒，库存与订单数据不变。
  const excess = await f.purchaser.fetch(`/purchase-orders/${f.orderId}/create-receipt`, write({
    warehouseId: f.warehouseId, lines: [{ lineId, qty: 1 }],
  }));
  expect([400, 422]).toContain(excess.status);
  expect(await balanceOf(connection, f.itemA, f.warehouseId)).toBe(10);
});
