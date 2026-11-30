// @vitest-environment node
/**
 * S-40-005（仓管）：作为仓管，我要按月度盘点日录实盘数量并在结束时自动生成盘盈入库与盘亏出库，以便账实差异凭单调整。
 * 按岗位走：仓管建盘点单并暂存、可继续修改；结束盘点生成差异出入库单；作废 / 修正盘点单核对差异单是否同步。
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
import { expect, it, vi } from 'vitest';

import { createStandaloneServer } from '../../../server/standalone.js';
import { createItem } from '../../helpers/inventory.js';
import {
  createEmployee,
  createWarehouse,
  get,
  jsonOf,
  write,
  type Row,
} from '../../helpers/orders.js';
import { createAppTest, createTestApp } from '../../helpers/test-app.js';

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
  readonly keeper: TestSession;
  readonly keeperId: string;
  readonly finance: TestSession;
  readonly financeId: string;
  readonly sales: TestSession;
  readonly itemA: string;
  readonly itemB: string;
  readonly warehouseId: string;
}

async function setup(
  testApp: TestApp,
  application: Application,
  connection: DatabaseConnection,
): Promise<Ctx> {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const users = application.container.resolve(userManagementServiceToken);
  const storekeeper = await personSession(testApp, users, 'simkeeper', ['warehouse']);
  const fin = await personSession(testApp, users, 'simfinance', ['finance']);
  const seller = await personSession(testApp, users, 'simseller', ['sales']);
  await createEmployee(connection, storekeeper.id);
  await createEmployee(connection, fin.id);
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const warehouseId = String((await createWarehouse(root)).id ?? '');
  expect(warehouseId, '建仓库要有 id').not.toBe('');

  for (const itemId of [itemA, itemB]) {
    const seeded = await expectStatus(
      await storekeeper.session.fetch('/stock-docs', write({
        docType: 'in', reason: 'other_in',
        lines: [{ itemId, warehouseId, qty: 100 }],
      })),
      201, '铺账面现存量',
    );
    expect((await storekeeper.session.fetch(`/stock-docs/${String(seeded.id)}/post`, write())).status).toBe(200);
  }
  return {
    root,
    keeper: storekeeper.session,
    keeperId: storekeeper.id,
    finance: fin.session,
    financeId: fin.id,
    sales: seller.session,
    itemA,
    itemB,
    warehouseId,
  };
}

async function createStocktaking(ctx: Ctx, actualA: number, actualB: number): Promise<Row> {
  return await expectStatus(
    await ctx.keeper.fetch('/stocktakings', write({
      warehouseId: ctx.warehouseId,
      handlerUserId: ctx.keeperId,
      lines: [
        { itemId: ctx.itemA, actualQty: actualA },
        { itemId: ctx.itemB, actualQty: actualB },
      ],
    })),
    201, '建盘点单',
  );
}

async function balanceOf(session: TestSession, ctx: Ctx, itemId: string): Promise<number> {
  const body = await jsonOf(await session.fetch(
    `/stock/balances?itemId=${encodeURIComponent(itemId)}&warehouseId=${encodeURIComponent(ctx.warehouseId)}`,
    get(),
  ));
  const rows = (body.items ?? []) as Row[];
  return rows.length === 0 ? 0 : Number(rows[0]!.qty);
}

test('第1步：仓管建盘点单，系统数量取现存量快照，实盘数量落库且状态为暂存', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const doc = await createStocktaking(ctx, 110, 90);
  expect(doc.status, '新建为暂存').toBe('staging');

  const detail = await expectStatus(
    await ctx.keeper.fetch(`/stocktakings/${String(doc.id)}`, get()), 200, '回读盘点单',
  );
  const lines = (detail.lines ?? []) as Row[];
  expect(lines.length, '两条明细').toBe(2);
  expect(lines.find((row) => row.itemId === ctx.itemA)!.systemQty, 'A 系统数量取现存量').toBe(100);
  expect(lines.find((row) => row.itemId === ctx.itemA)!.actualQty, 'A 实盘数量').toBe(110);
  expect(lines.find((row) => row.itemId === ctx.itemB)!.actualQty, 'B 实盘数量').toBe(90);
  expect(lines[0]!.deltaQty, '未结束前没有差异结论').toBeNull();
});

test('第1步边界：没有盘点建单动作的岗位不能新建盘点单', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const response = await ctx.sales.fetch('/stocktakings', write({
    warehouseId: ctx.warehouseId,
    lines: [{ itemId: ctx.itemA, actualQty: 110 }],
  }));
  expect(response.status, `销售员建盘点单应 403：${await response.clone().text()}`).toBe(403);
});

test('第2步：暂存盘点单再次打开可继续修改实盘数量', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const doc = await createStocktaking(ctx, 110, 90);
  const docId = String(doc.id);
  await expectStatus(
    await ctx.keeper.fetch(`/stocktakings/${docId}`, write({
      lines: [
        { itemId: ctx.itemA, actualQty: 115 },
        { itemId: ctx.itemB, actualQty: 85 },
      ],
    }, 'PATCH')),
    200, '修改暂存单',
  );
  const detail = await expectStatus(
    await ctx.keeper.fetch(`/stocktakings/${docId}`, get()), 200, '再次打开',
  );
  const lines = (detail.lines ?? []) as Row[];
  expect(lines.find((row) => row.itemId === ctx.itemA)!.actualQty, 'A 实盘已改').toBe(115);
  expect(lines.find((row) => row.itemId === ctx.itemB)!.actualQty, 'B 实盘已改').toBe(85);
});

// SIM-F04：见合并请求正文『模拟发现』。没有盘点单导出或打印清单端点。
test.todo('第2步：暂存盘点单导出初盘打印清单');

// R-020 把 stocktakings.finish 只给财务监盘、仓管没有这个动作，所以 403 是设计如此而非缺陷。
test('第3步：财务能结束盘点并生成两张差异单；仓管来结束回 403 且数据不变', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const doc = await createStocktaking(ctx, 110, 90);
  const result = await expectStatus(
    await ctx.finance.fetch(`/stocktakings/${String(doc.id)}/finish`, write({
      supervisorUserId: ctx.financeId,
    })),
    200, '财务监盘结束',
  );
  expect(result.profitDocId, '生成盘盈入库单').not.toBeNull();
  expect(result.lossDocId, '生成盘亏出库单').not.toBeNull();
  const profit = await expectStatus(
    await ctx.keeper.fetch(`/stock-docs/${String(result.profitDocId)}`, get()), 200, '读盘盈单',
  );
  const loss = await expectStatus(
    await ctx.keeper.fetch(`/stock-docs/${String(result.lossDocId)}`, get()), 200, '读盘亏单',
  );
  expect(profit.status, '盘盈单已过账').toBe('posted');
  expect(loss.status, '盘亏单已过账').toBe('posted');
  expect(await balanceOf(ctx.keeper, ctx, ctx.itemA), 'A 库存与实盘一致').toBe(110);
  expect(await balanceOf(ctx.keeper, ctx, ctx.itemB), 'B 库存与实盘一致').toBe(90);

  // 仓管越权结束必须停在授权层：单据仍是暂存、没有差异单，库存也不动。
  const other = await createStocktaking(ctx, 120, 80);
  const denied = await ctx.keeper.fetch(`/stocktakings/${String(other.id)}/finish`, write({
    supervisorUserId: ctx.financeId,
  }));
  expect(denied.status, `仓管结束盘点应 403：${await denied.clone().text()}`).toBe(403);
  const after = await expectStatus(
    await ctx.keeper.fetch(`/stocktakings/${String(other.id)}`, get()), 200, '回读被拒的盘点单',
  );
  expect(after.status, '仍是暂存').toBe('staging');
  expect(after.profitDocId ?? null, '没有生成盘盈单').toBeNull();
  expect(after.lossDocId ?? null, '没有生成盘亏单').toBeNull();
  expect(await balanceOf(ctx.keeper, ctx, ctx.itemA), 'A 库存未被越权请求改动').toBe(110);
  expect(await balanceOf(ctx.keeper, ctx, ctx.itemB), 'B 库存未被越权请求改动').toBe(90);
});

test('第3步对照：持监盘结束动作的财务能生成两张差异单', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const doc = await createStocktaking(ctx, 110, 90);
  const result = await expectStatus(
    await ctx.finance.fetch(`/stocktakings/${String(doc.id)}/finish`, write({
      supervisorUserId: ctx.financeId,
    })),
    200, '财务监盘结束',
  );
  expect(result.profitDocId).not.toBeNull();
  expect(result.lossDocId).not.toBeNull();
  expect(await balanceOf(ctx.keeper, ctx, ctx.itemA), 'A 库存调增').toBe(110);
  expect(await balanceOf(ctx.keeper, ctx, ctx.itemB), 'B 库存调减').toBe(90);
});

// SIM-F03：见合并请求正文『模拟发现』。已结束盘点单作废回 422 STOCKTAKE_NOT_STAGING，差异单无同步处理路径。
it.fails('第4步：修正 / 作废已生成差异单的盘点单，差异出入库单同步处理', async () => {
  const testApp = await createTestApp({
    createServer: createStandaloneServer,
    config: {
      app: { publicOrigin: 'http://localhost' },
      auth: { secret: 'test-auth-secret-at-least-32-characters' },
    },
  });
  try {
    const ctx = await setup(testApp, testApp.application as Application, testApp.connection);
    const doc = await createStocktaking(ctx, 110, 90);
    const docId = String(doc.id);
    // 用有结束动作的角色先把差异单生成出来，再回到仓管会话走作废这一步。
    const finished = await expectStatus(
      await ctx.finance.fetch(`/stocktakings/${docId}/finish`, write({ supervisorUserId: ctx.financeId })),
      200, '先把差异单生成出来',
    );
    const voided = await ctx.keeper.fetch(`/stocktakings/${docId}/void`, write({ reason: '复盘发现实盘录错' }));
    expect(voided.status, `作废已结束盘点单：${await voided.clone().text()}`).toBe(200);
    expect(await balanceOf(ctx.keeper, ctx, ctx.itemA), 'A 库存回到账面').toBe(100);
    expect(await balanceOf(ctx.keeper, ctx, ctx.itemB), 'B 库存回到账面').toBe(100);
    expect(String(finished.profitDocId ?? '')).not.toBe('');
  } finally {
    await testApp.close();
  }
});
