// @vitest-environment node
/**
 * S-90-003（系统管理员）：作为管理员，我要在作废单据时填真实原因并让库存与订单回退，以便不留无因作废和虚假库存。
 * 按岗位走：管理员作废草稿入库单（先不填原因、再带原因）；作废已过账单据核对反向流水与库存；查备注与操作记录。
 * 发现见合并请求正文『模拟发现』。
 */
import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { userManagementServiceToken } from '@nocobase/app-plugin-users/server/tokens';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, it, vi } from 'vitest';

import { createStandaloneServer } from '../../../server/standalone.js';
import { createItem } from '../../helpers/inventory.js';
import { createWarehouse, get, jsonOf, write, type Row } from '../../helpers/orders.js';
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
const REASON = '模拟发现录错数量，作废后重录';
type TestApp = Parameters<typeof signIn>[0];

async function expectStatus(response: Response, status: number, label: string): Promise<Row> {
  expect(response.status, `${label}：期望 ${status}，实际 ${response.status}：${await response.clone().text()}`).toBe(status);
  return await jsonOf(response);
}

interface Ctx {
  readonly root: TestSession;
  readonly rootId: string;
  readonly keeper: TestSession;
  readonly itemId: string;
  readonly warehouseId: string;
}

async function setup(
  testApp: TestApp,
  application: Application,
  connection: DatabaseConnection,
): Promise<Ctx> {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const users = application.container.resolve(userManagementServiceToken);
  const username = `simkeeper${randomUUID().replaceAll('-', '').slice(0, 10)}`;
  await users.create({
    name: username, username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: ['warehouse'] },
  });
  const keeper = await signIn(testApp, { username, password: PASSWORD });
  const itemId = await createItem(connection);
  const warehouseId = String((await createWarehouse(root)).id ?? '');
  expect(warehouseId, '建仓库要有 id').not.toBe('');
  return { root, rootId: String(root.user.id), keeper, itemId, warehouseId };
}

async function createInbound(ctx: Ctx, qty: number, remark?: string): Promise<Row> {
  return await expectStatus(
    await ctx.root.fetch('/stock-docs', write({
      docType: 'in', reason: 'other_in',
      ...(remark === undefined ? {} : { remark }),
      lines: [{ itemId: ctx.itemId, warehouseId: ctx.warehouseId, qty }],
    })),
    201, '建入库单',
  );
}

async function balanceOf(session: TestSession, ctx: Ctx): Promise<number> {
  const body = await jsonOf(await session.fetch(
    `/stock/balances?itemId=${encodeURIComponent(ctx.itemId)}&warehouseId=${encodeURIComponent(ctx.warehouseId)}`,
    get(),
  ));
  const rows = (body.items ?? []) as Row[];
  return rows.length === 0 ? 0 : Number(rows[0]!.qty);
}

async function logsOf(session: TestSession, docId: string): Promise<Row[]> {
  const body = await expectStatus(
    await session.fetch(`/operation-logs/doc/stockDocs/${encodeURIComponent(docId)}`, get()), 200, '读出入库单操作记录',
  );
  return (body.items ?? []) as Row[];
}

test('第1步：草稿入库单不带原因作废被拦，单据仍是草稿', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const doc = await createInbound(ctx, 5);
  const docId = String(doc.id);

  const noReason = await ctx.root.fetch(`/stock-docs/${docId}/void`, write({}));
  expect(noReason.status, `不带原因作废应 4xx：${await noReason.clone().text()}`).toBe(400);

  const still = await expectStatus(
    await ctx.root.fetch(`/stock-docs/${docId}`, get()), 200, '回查单据',
  );
  expect(still.status, '被拦后仍是草稿').toBe('draft');
});

test('第1步：带真实原因作废草稿，状态变为作废且原因进操作记录', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const doc = await createInbound(ctx, 5);
  const docId = String(doc.id);
  const voided = await expectStatus(
    await ctx.root.fetch(`/stock-docs/${docId}/void`, write({ reason: REASON })), 200, '带原因作废',
  );
  expect(voided.status).toBe('void');

  const voidLog = (await logsOf(ctx.root, docId)).find((row) => row.action === 'void');
  expect(voidLog, '作废有操作记录').toBeDefined();
  expect(voidLog!.reason, '原因按原样进操作记录').toBe(REASON);
  expect((voidLog!.actor as Row).actorId, '作废人是管理员').toBe(ctx.rootId);
});

// SIM-F01：见合并请求正文『模拟发现』。已过账单据作废被 422 STOCK_DOC_NOT_DRAFT 拦住，红冲能力缺失。
it.fails('第2步：已过账入库单作废应生成相反流水、库存回到正确值', async () => {
  // it.fails 用的是 vitest 原生 API，没有 createAppTest 的夹具，应用在这里自建并收尾。
  const testApp = await createTestApp({
    createServer: createStandaloneServer,
    config: {
      app: { publicOrigin: 'http://localhost' },
      auth: { secret: 'test-auth-secret-at-least-32-characters' },
    },
  });
  try {
    const ctx = await setup(testApp, testApp.application as Application, testApp.connection);
    const doc = await createInbound(ctx, 5);
    const docId = String(doc.id);
    expect((await ctx.keeper.fetch(`/stock-docs/${docId}/post`, write())).status, '先过账').toBe(200);
    expect(await balanceOf(ctx.keeper, ctx), '过账后库存 +5').toBe(5);

    const voided = await ctx.root.fetch(`/stock-docs/${docId}/void`, write({ reason: REASON }));
    expect(voided.status, `已过账作废：${await voided.clone().text()}`).toBe(200);
    expect(await balanceOf(ctx.keeper, ctx), '作废后库存回到 0').toBe(0);
    const tx = await expectStatus(
      await ctx.keeper.fetch(
        `/stock/transactions?itemId=${encodeURIComponent(ctx.itemId)}&warehouseId=${encodeURIComponent(ctx.warehouseId)}`,
        get(),
      ),
      200, '查库存流水',
    );
    expect(((tx.items ?? []) as Row[]).some((row) => Number(row.qtyDelta) === -5), '生成相反流水').toBe(true);
  } finally {
    await testApp.close();
  }
});

test('第3步：带原因作废后备注里没有机器拼接的原因串', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const remark = '模拟原始备注，不作废理由';
  const doc = await createInbound(ctx, 5, remark);
  const docId = String(doc.id);
  await expectStatus(
    await ctx.root.fetch(`/stock-docs/${docId}/void`, write({ reason: REASON })), 200, '作废',
  );
  const after = await expectStatus(
    await ctx.root.fetch(`/stock-docs/${docId}`, get()), 200, '回查备注',
  );
  expect(after.remark, '备注保持原样').toBe(remark);
  expect(String(after.remark ?? ''), '备注不混入作废原因').not.toContain(REASON);
});

test('第4步：按单据查到作废人、时间与原因', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const doc = await createInbound(ctx, 5);
  const docId = String(doc.id);
  await expectStatus(
    await ctx.root.fetch(`/stock-docs/${docId}/void`, write({ reason: REASON })), 200, '作废',
  );
  const voidLog = (await logsOf(ctx.root, docId)).find((row) => row.action === 'void')!;
  expect(voidLog, '查得到作废记录').toBeDefined();
  expect((voidLog.actor as Row).actorId, '作废人').toBe(ctx.rootId);
  expect(voidLog.reason, '原因').toBe(REASON);
  expect(typeof voidLog.at, '有作废时间').toBe('string');
});
