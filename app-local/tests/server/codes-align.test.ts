// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import type { Application } from '@nocobase/app-server/application';
import { bindAppCommand, runAppCommand } from '@nocobase/app-testing/cli';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import CodesAlign from '../../cli/codes/align.js';
import {
  alignCodeSequences,
  CODE_NUMBER_SOURCES,
  type CodeAlignResult,
} from '../../cli/codes/align-run.js';
import cliPlugins from '../../cli/plugins.js';
import {
  businessPeriod,
  codeServiceToken,
} from '../../server/providers/codes.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createItem } from '../helpers/inventory.js';
import { createAppTest } from '../helpers/test-app.js';
import { createOrder, createPartner, jsonOf, write } from '../helpers/orders.js';

/**
 * R-068 冻结日：发号序列对齐。
 *
 * 导入工具直接写业务表、不写 code_sequences；冻结日当天在旧系统已开的单迁入后，
 * 新系统按同一前缀发号会领到同一个号。`codes align` 从业务表回填序列，只增不减。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
  scope: 'test',
});

const appRoot = fileURLToPath(new URL('../../', import.meta.url));
const TEST_TIMEOUT = 120_000;

async function knexOf(connection: DatabaseConnection): Promise<Knex> {
  return await connection.client<Knex>();
}

async function insertPurchaseOrder(
  connection: DatabaseConnection,
  orderNo: string,
): Promise<string> {
  const knex = await knexOf(connection);
  const id = randomUUID();
  const now = new Date();
  await knex('purchase_orders').insert({
    id,
    order_no: orderNo,
    supplier_id: randomUUID(),
    order_date: '2026-12-17',
    status: 'draft',
    remark: '',
    created_by_id: randomUUID(),
    created_at: now,
    updated_at: now,
  });
  return id;
}

async function insertSalesOrder(
  connection: DatabaseConnection,
  orderNo: string,
): Promise<string> {
  const knex = await knexOf(connection);
  const id = randomUUID();
  const now = new Date();
  await knex('sales_orders').insert({
    id,
    order_no: orderNo,
    customer_id: randomUUID(),
    order_date: '2026-12-17',
    status: 'draft',
    remark: '',
    created_by_id: randomUUID(),
    created_at: now,
    updated_at: now,
  });
  return id;
}

async function sequenceOf(
  connection: DatabaseConnection,
  prefix: string,
  period: string,
): Promise<number | undefined> {
  const knex = await knexOf(connection);
  const row = await knex<{ last_no: string | number }>('code_sequences')
    .where({ prefix, period })
    .first('last_no');
  return row === undefined ? undefined : Number(row.last_no);
}

/** 不改被测行为：把测试 app 钉在命令上，命令结束时不要真的关掉它。 */
function pinApplication(app: Application): Application {
  return new Proxy(app, {
    get(target, property) {
      if (property === 'shutdown') return async () => undefined;
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

async function runAlign(
  app: Application,
  argv: readonly string[],
): Promise<{ result(): CodeAlignResult; exitCode: number }> {
  const Bound = bindAppCommand(CodesAlign, {
    rootDir: appRoot,
    id: 'codes:align',
    loadRuntime: async () =>
      ({ env: {}, scope: { destroy: async () => undefined } }) as never,
    createApp: () => pinApplication(app),
  });
  const run = await runAppCommand(Bound, argv);
  expect(run.error, `${run.stderr}`).toBeUndefined();
  expect(run.exitCode ?? 0, `${run.stderr}`).toBe(0);
  return {
    result: () => run.result as CodeAlignResult,
    exitCode: run.exitCode ?? 0,
  };
}

test('命令登记在 codes 主题下，且盘点表覆盖四类单据', () => {
  const plugin = cliPlugins.plugins.find((entry) => entry.topic === 'codes');
  expect(plugin).toBeDefined();
  expect(Object.keys(plugin!.commands)).toEqual(['align']);
  for (const source of [
    ['CG', 'purchase_orders', 'order_no'],
    ['XS', 'sales_orders', 'order_no'],
    ['RK', 'stock_docs', 'doc_no'],
    ['CK', 'stock_docs', 'doc_no'],
  ]) {
    expect(CODE_NUMBER_SOURCES).toContainEqual({
      prefix: source[0],
      table: source[1],
      column: source[2],
    });
  }
});

test('迁移前的 0001 至 0005 会把新号顶到 0006；重复执行幂等', async ({
  app,
  connection,
}) => {
  const period = businessPeriod(new Date());
  for (const serial of ['0001', '0002', '0003', '0004', '0005']) {
    await insertPurchaseOrder(connection, `CG-${period}-${serial}`);
  }
  expect(await sequenceOf(connection, 'CG', period)).toBeUndefined();

  const first = await alignCodeSequences(connection);
  expect(first.dryRun).toBe(false);
  expect(first.adjustments).toContainEqual({
    prefix: 'CG',
    period,
    previous: 0,
    next: 5,
  });
  expect(await sequenceOf(connection, 'CG', period)).toBe(5);

  const codes = app.container.resolve(codeServiceToken);
  expect(await codes.nextCode(connection, 'CG', { now: new Date() }))
    .toBe(`CG-${period}-0006`);

  const second = await alignCodeSequences(connection);
  expect(second.adjustments).toEqual([]);
  expect(await sequenceOf(connection, 'CG', period)).toBe(6);
}, TEST_TIMEOUT);

test('现有序列大于业务最大值时不动；非标准形状被忽略', async ({ connection }) => {
  const period = businessPeriod(new Date());
  await insertPurchaseOrder(connection, `CG-${period}-0003`);
  await insertPurchaseOrder(connection, 'CG-OLD-0009');
  await insertPurchaseOrder(connection, `CG-${period}-0007A`);
  await insertPurchaseOrder(connection, `CG-${period}-`);
  const knex = await knexOf(connection);
  await knex('code_sequences').insert({
    prefix: 'CG',
    period,
    last_no: 10,
  });

  const result = await alignCodeSequences(connection);
  expect(result.adjustments).toEqual([]);
  expect(await sequenceOf(connection, 'CG', period)).toBe(10);
}, TEST_TIMEOUT);

test('--dry-run 只打印将调整的行，不写库', async ({ app, connection }) => {
  const period = businessPeriod(new Date());
  for (const serial of ['0001', '0002']) {
    await insertSalesOrder(connection, `XS-${period}-${serial}`);
  }

  const dry = await runAlign(app, ['--dry-run', '--json']);
  expect(dry.result()).toMatchObject({
    dryRun: true,
    adjustments: [{ prefix: 'XS', period, previous: 0, next: 2 }],
  });
  expect(await sequenceOf(connection, 'XS', period)).toBeUndefined();

  const applied = await runAlign(app, ['--json']);
  expect(applied.result()).toMatchObject({
    dryRun: false,
    adjustments: [{ prefix: 'XS', period, previous: 0, next: 2 }],
  });
  expect(await sequenceOf(connection, 'XS', period)).toBe(2);
}, TEST_TIMEOUT);

test('冻结日采购单：未对齐撞号回 409，对齐后新建回 201 且号是 0002', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const supplier = await createPartner(admin, { isSupplier: true });
  const item = await createItem(connection);
  const period = businessPeriod(new Date());

  const migrated = await createOrder(admin, 'purchase', {
    supplierId: supplier.id,
    lines: [{ itemId: item, qty: 1 }],
  });
  const knex = await knexOf(connection);
  await knex('code_sequences').where({ prefix: 'CG', period }).delete();
  await knex('purchase_orders')
    .where({ id: String(migrated.id) })
    .update({ order_no: `CG-${period}-0001` });

  const refused = await admin.fetch('/purchase-orders', write({
    supplierId: supplier.id,
    orderDate: '2026-12-17',
    lines: [{ itemId: item, qty: 1 }],
  }));
  expect(refused.status, `${await refused.clone().text()}`).toBe(409);
  expect((await jsonOf(refused)).error?.reason).toBe('PURCHASE_ORDER_NO_TAKEN');

  await alignCodeSequences(connection);
  const created = await admin.fetch('/purchase-orders', write({
    supplierId: supplier.id,
    orderDate: '2026-12-17',
    lines: [{ itemId: item, qty: 1 }],
  }));
  expect(created.status, `${await created.clone().text()}`).toBe(201);
  expect((await jsonOf(created)).orderNo).toBe(`CG-${period}-0002`);
}, TEST_TIMEOUT);

test('冻结日销售单：未对齐撞号回 409，对齐后新建回 201 且号是 0002', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createPartner(admin, { isCustomer: true });
  const item = await createItem(connection);
  const period = businessPeriod(new Date());

  const migrated = await createOrder(admin, 'sales', {
    customerId: customer.id,
    lines: [{ itemId: item, qty: 1 }],
  });
  const knex = await knexOf(connection);
  await knex('code_sequences').where({ prefix: 'XS', period }).delete();
  await knex('sales_orders')
    .where({ id: String(migrated.id) })
    .update({ order_no: `XS-${period}-0001` });

  const refused = await admin.fetch('/sales-orders', write({
    customerId: customer.id,
    orderDate: '2026-12-17',
    lines: [{ itemId: item, qty: 1 }],
  }));
  expect(refused.status, `${await refused.clone().text()}`).toBe(409);
  expect((await jsonOf(refused)).error?.reason).toBe('SALES_ORDER_NO_TAKEN');

  await alignCodeSequences(connection);
  const created = await admin.fetch('/sales-orders', write({
    customerId: customer.id,
    orderDate: '2026-12-17',
    lines: [{ itemId: item, qty: 1 }],
  }));
  expect(created.status, `${await created.clone().text()}`).toBe(201);
  expect((await jsonOf(created)).orderNo).toBe(`XS-${period}-0002`);
}, TEST_TIMEOUT);
