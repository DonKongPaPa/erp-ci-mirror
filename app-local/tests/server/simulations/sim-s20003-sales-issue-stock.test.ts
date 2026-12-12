// @vitest-environment node
/**
 * S-20-003（销售员 / 销售主管）：作为销售员，我要从销售订单生成出库单并由仓管过账，以便库存只在真正发货时减少。
 * 按岗位走：销售员建单并提交、生成出库草稿；仓管过账；回查订单已出库数量与库存余额；再出库不得超过剩余数量。
 * 发现见合并请求正文『模拟发现』。
 */
import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import {
  userManagementServiceToken,
  type UserManagementService,
} from '@nocobase/app-plugin-users/server/tokens';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createStandaloneServer } from '../../../server/standalone.js';
import { createItem } from '../../helpers/inventory.js';
import {
  createOrder,
  createWarehouse,
  get,
  jsonOf,
  write,
  type Row,
} from '../../helpers/orders.js';
import { createAppTest } from '../../helpers/test-app.js';

vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R097-SIM-A-123!';
type TestApp = Parameters<typeof signIn>[0];

const createPerson = async (
  users: UserManagementService,
  name: string,
  roles?: readonly string[],
): Promise<{ id: string; username: string }> => {
  const username = `${name}${randomUUID().replaceAll('-', '').slice(0, 10)}`;
  const created = await users.create({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    ...(roles === undefined ? {} : { roleScopes: { app: [...roles] } }),
  });
  return { id: String(created.id), username };
};

const personSession = async (
  testApp: TestApp,
  users: UserManagementService,
  name: string,
  roles?: readonly string[],
): Promise<{ id: string; session: TestSession }> => {
  const person = await createPerson(users, name, roles);
  return { id: person.id, session: await signIn(testApp, { username: person.username, password: PASSWORD }) };
};

async function expectStatus(response: Response, status: number, label: string): Promise<Row> {
  expect(response.status, `${label}：期望 ${status}，实际 ${response.status}：${await response.clone().text()}`).toBe(status);
  return await jsonOf(response);
}

interface Ctx {
  readonly root: TestSession;
  readonly sales: TestSession;
  readonly salesId: string;
  readonly keeper: TestSession;
  readonly keeperId: string;
  readonly staff: TestSession;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly order: Row;
  readonly lineId: string;
}

async function setup(
  testApp: TestApp,
  application: Application,
  connection: DatabaseConnection,
): Promise<Ctx> {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const users = application.container.resolve(userManagementServiceToken);
  const seller = await personSession(testApp, users, 'simseller', ['sales']);
  const storekeeper = await personSession(testApp, users, 'simkeeper', ['warehouse']);
  const nobody = await personSession(testApp, users, 'simstaff', ['staff']);
  const itemId = await createItem(connection);
  const warehouseId = String((await createWarehouse(root)).id ?? '');
  expect(warehouseId, '建仓库要有 id').not.toBe('');
  const order = await createOrder(seller.session, 'sales', {
    orderDate: '2026-11-01',
    lines: [{ itemId, qty: 10, price: 100, taxRate: 13 }],
  });
  expect((await seller.session.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status).toBe(200);

  // 先把库存铺到 10 件以上，才能观察出库后的减少。
  const seeded = await expectStatus(
    await storekeeper.session.fetch('/stock-docs', write({
      docType: 'in', reason: 'other_in',
      lines: [{ itemId, warehouseId, qty: 100 }],
    })),
    201, '铺初始库存',
  );
  expect((await storekeeper.session.fetch(`/stock-docs/${String(seeded.id)}/post`, write())).status).toBe(200);

  return {
    root,
    sales: seller.session,
    salesId: seller.id,
    keeper: storekeeper.session,
    keeperId: storekeeper.id,
    staff: nobody.session,
    itemId,
    warehouseId,
    order,
    lineId: String((order.lines as Row[])[0]!.id),
  };
}

async function issueDraft(ctx: Ctx, qty?: number): Promise<Row> {
  const body = qty === undefined
    ? { warehouseId: ctx.warehouseId }
    : { warehouseId: ctx.warehouseId, lines: [{ lineId: ctx.lineId, qty }] };
  return await expectStatus(
    await ctx.sales.fetch(`/sales-orders/${String(ctx.order.id)}/create-issue`, write(body)),
    201, '生成销售出库草稿',
  );
}

async function balanceOf(session: TestSession, itemId: string, warehouseId: string): Promise<number> {
  const body = await jsonOf(await session.fetch(
    `/stock/balances?itemId=${encodeURIComponent(itemId)}&warehouseId=${encodeURIComponent(warehouseId)}`,
    get(),
  ));
  const rows = (body.items ?? []) as Row[];
  return rows.length === 0 ? 0 : Number(rows[0]!.qty);
}

async function logsOf(session: TestSession, docType: string, docId: string): Promise<Row[]> {
  const body = await expectStatus(
    await session.fetch(`/operation-logs/doc/${docType}/${encodeURIComponent(docId)}`, get()),
    200, '读单据操作记录',
  );
  return (body.items ?? []) as Row[];
}

test('第1步：销售员从已提交订单生成出库草稿，生成动作进操作记录', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const draft = await issueDraft(ctx);

  expect(draft.status, '新单是草稿').toBe('draft');
  expect(draft.sourceType, '带销售订单来源').toBe('sales_order');
  expect(draft.sourceId, '来源指向该订单').toBe(String(ctx.order.id));
  expect((draft.lines as Row[])[0]!.qty, '按剩余全量生成').toBe(10);

  const logs = await logsOf(ctx.root, 'salesOrders', String(ctx.order.id));
  expect(String(draft.docNo ?? ''), '草稿要带单号').not.toBe('');
  // 84aea6fd 起 changeSummary 记可读单号（field=stockDocId 的 after），不再记草稿的 UUID。
  const issueLog = logs.find((row) => row.action === 'create' &&
    String(((row.changeSummary as Row)?.changed as Row[] | undefined)
      ?.find((change) => change.field === 'stockDocId')?.after ?? '') === String(draft.docNo));
  expect(issueLog, '生成草稿在订单上留痕').toBeDefined();
  expect((issueLog!.actor as Row).actorId, '操作人是销售员').toBe(ctx.salesId);
});

test('第1步边界：没有 createIssue / ship 的岗位不能按订单生成出库草稿', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const response = await ctx.staff.fetch(
    `/sales-orders/${String(ctx.order.id)}/create-issue`,
    write({ warehouseId: ctx.warehouseId }),
  );
  expect(response.status, `普通员工生成草稿应 403：${await response.clone().text()}`).toBe(403);
});

test('第2步：仓管过账后库存减少、单据已过账，销售员不能代替过账', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const draft = await issueDraft(ctx, 4);
  const docId = String(draft.id);
  const before = await balanceOf(ctx.keeper, ctx.itemId, ctx.warehouseId);
  expect(before).toBe(100);

  const denied = await ctx.sales.fetch(`/stock-docs/${docId}/post`, write());
  expect(denied.status, `销售员无权过账：${await denied.clone().text()}`).toBe(403);

  const posted = await expectStatus(
    await ctx.keeper.fetch(`/stock-docs/${docId}/post`, write()), 200, '仓管过账',
  );
  expect(posted.status, '单据已过账').toBe('posted');
  expect(posted.postedById, '过账人是仓管').toBe(ctx.keeperId);
  const after = await balanceOf(ctx.keeper, ctx.itemId, ctx.warehouseId);
  expect(after, '库存按出库数量减少').toBe(before - 4);

  const logs = await logsOf(ctx.root, 'stockDocs', docId);
  const postLog = logs.find((row) => row.action === 'post');
  expect(postLog, '过账有操作记录').toBeDefined();
  expect((postLog!.actor as Row).actorId, '过账留痕到仓管').toBe(ctx.keeperId);
});

test('第3步：过账后销售订单的已出库与未出库数量更新', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const draft = await issueDraft(ctx, 4);
  await expectStatus(await ctx.keeper.fetch(`/stock-docs/${String(draft.id)}/post`, write()), 200, '过账');

  const detail = await expectStatus(
    await ctx.sales.fetch(`/sales-orders/${String(ctx.order.id)}`, get()), 200, '回查订单',
  );
  const line = (detail.lines as Row[])[0]!;
  expect(line.shippedQty, '已出库数量回写').toBe(4);
  expect(line.remainingQty, '未出库数量为订单量减已出库').toBe(6);
  expect(detail.status, '状态改为部分出库').toBe('partially_shipped');
});

test('第4步：超过订单剩余数量再生成出库单被拦，库存与已出库数量不变', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const first = await issueDraft(ctx);
  await expectStatus(await ctx.keeper.fetch(`/stock-docs/${String(first.id)}/post`, write()), 200, '第一次过账');
  const balanceBefore = await balanceOf(ctx.keeper, ctx.itemId, ctx.warehouseId);

  const over = await ctx.sales.fetch(
    `/sales-orders/${String(ctx.order.id)}/create-issue`,
    write({ warehouseId: ctx.warehouseId, lines: [{ lineId: ctx.lineId, qty: 1 }] }),
  );
  expect([400, 422], `超剩余数量应 4xx：${await over.clone().text()}`).toContain(over.status);
  expect(await balanceOf(ctx.keeper, ctx.itemId, ctx.warehouseId), '库存不变').toBe(balanceBefore);

  const detail = await expectStatus(
    await ctx.sales.fetch(`/sales-orders/${String(ctx.order.id)}`, get()), 200, '回查订单',
  );
  expect((detail.lines as Row[])[0]!.shippedQty, '已出库数量不变').toBe(10);
});

test('边界：手工新建无来源的销售出库单不得过账', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const doc = await expectStatus(
    await ctx.keeper.fetch('/stock-docs', write({
      docType: 'out', reason: 'sales_issue',
      lines: [{ itemId: ctx.itemId, warehouseId: ctx.warehouseId, qty: 1 }],
    })),
    201, '手工建无来源出库单',
  );
  const before = await balanceOf(ctx.keeper, ctx.itemId, ctx.warehouseId);
  const posted = await ctx.keeper.fetch(`/stock-docs/${String(doc.id)}/post`, write());
  expect([400, 422], `无来源不得过账：${await posted.clone().text()}`).toContain(posted.status);
  expect(await balanceOf(ctx.keeper, ctx.itemId, ctx.warehouseId), '库存不变').toBe(before);
});
