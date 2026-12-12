// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect, test } from 'vitest';

import { loadLegacyExport, runLegacyImport } from '../../server/legacy-import.js';
import { inventory } from '../../server/inventory-resources.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { makeRoleUser } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R068-08 未答前的期初成本写入通道：给定成本值能落 stock_balances.opening_cost，
 * 并能在现存量接口回读；取数口径等用户答。
 */
const TIMEOUT = 60_000;
const NOW = '2026-01-01T00:00:00.000Z';

const test = createAppTest({
  createServer: createStandaloneServer,
  scope: 'test',
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

async function seed(db: Knex): Promise<void> {
  await db('units').insert({
    code: 'PCS', name: '件', decimals: 3, status: 'active', created_at: NOW, updated_at: NOW,
  }).onConflict('code').ignore();
  await db('item_categories').insert({
    id: 'cat-cost', code: 'CAT1', name: '类目', parent_id: null, status: 'active',
    created_at: NOW, updated_at: NOW, sort: 0,
  }).onConflict('code').ignore();
  await db('warehouses').insert({
    id: 'wh-cost', code: 'WH1', name: '主仓', status: 'active', note: '',
    created_at: NOW, updated_at: NOW,
  }).onConflict('code').ignore();
  await db('items').insert({
    id: 'item-cost', code: 'I1', name: '成本物料', item_type: 'material', unit_code: 'PCS',
    category_code: 'CAT1', status: 'active', created_by_id: 'tester',
    created_at: NOW, updated_at: NOW,
  }).onConflict('code').ignore();
  await db('items').insert({
    id: 'item-cost-2', code: 'I2', name: '成本物料二', item_type: 'material', unit_code: 'PCS',
    category_code: 'CAT1', status: 'active', created_by_id: 'tester',
    created_at: NOW, updated_at: NOW,
  }).onConflict('code').ignore();
  await db('warehouses').insert({
    id: 'wh-cost-2', code: 'WH2', name: '二号仓', status: 'active', note: '',
    created_at: NOW, updated_at: NOW,
  }).onConflict('code').ignore();
  await db('legacy_value_maps').insert({
    id: 'map-unit-cost', map_type: 'unit', legacy_value: '件', new_value: 'PCS',
  }).onConflict(['map_type', 'legacy_value']).ignore();
  await db('legacy_value_maps').insert({
    id: 'map-currency-cost', map_type: 'currency', legacy_value: 'RMB', new_value: 'CNY',
  }).onConflict(['map_type', 'legacy_value']).ignore();
}

async function fixture(options: {
  readonly qty?: number;
  readonly openingCost?: number | null;
  readonly currency?: string;
  readonly itemCode?: string;
  readonly warehouseCode?: string;
} = {}): Promise<{ dir: string; manifest: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'r068-cost-'));
  const itemCode = options.itemCode ?? 'I1';
  const warehouseCode = options.warehouseCode ?? 'WH1';
  const rows = [{
    sourceKey: `${itemCode}|${warehouseCode}`,
    itemCode,
    warehouseCode,
    qty: options.qty ?? 5,
    ...(options.openingCost === undefined || options.openingCost === null
      ? {}
      : { openingCost: options.openingCost }),
    ...(options.currency === undefined ? {} : { currency: options.currency }),
  }];
  const text = `${JSON.stringify(rows, null, 2)}\n`;
  await writeFile(path.join(root, 'opening.json'), text, 'utf8');
  const manifest = path.join(root, 'manifest.json');
  await writeFile(manifest, `${JSON.stringify({
    version: 1,
    exportBatch: 'cost-batch',
    startedAt: '2026-12-01T00:00:00.000Z',
    domains: [{
      domain: 'stock_opening', file: 'opening.json', sha256: sha256(text), rows: 1, sourceKeyField: 'sourceKey',
    }],
  }, null, 2)}\n`, 'utf8');
  return { dir: root, manifest };
}

async function apply(db: Knex, options: Parameters<typeof fixture>[0] = {}): Promise<Awaited<ReturnType<typeof fixture>>> {
  const loaded = await fixture(options);
  const data = loadLegacyExport({ dir: loaded.dir, manifest: loaded.manifest });
  await runLegacyImport(db, data, {
    mode: 'apply', actorId: 'tester', frozenDate: '2026-12-15',
  });
  return loaded;
}

test('给定期初成本值：落 stock_balances.opening_cost，并能在现存量回读', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const loaded = await apply(db, { openingCost: 12.34, currency: 'RMB' });
  try {
    const balance = await db('stock_balances')
      .where({ item_id: 'item-cost', warehouse_id: 'wh-cost', batch_no: '' })
      .first<{ qty: string; opening_cost: string | null; opening_cost_currency: string | null }>(
        'qty', 'opening_cost', 'opening_cost_currency',
      );
    expect(balance).toEqual({
      qty: '5.0000',
      opening_cost: '12.3400',
      opening_cost_currency: 'CNY',
    });
  } finally {
    await rm(loaded.dir, { recursive: true, force: true });
  }
}, TIMEOUT);

test('省略成本：整批阻塞，旧余额保留，issue 列出物料|仓库', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const read = async (): Promise<{ qty: string; opening_cost: string | null; opening_cost_currency: string | null } | undefined> =>
    await db('stock_balances')
      .where({ item_id: 'item-cost', warehouse_id: 'wh-cost', batch_no: '' })
      .first('qty', 'opening_cost', 'opening_cost_currency');
  const first = await apply(db, { openingCost: 12.34, currency: 'RMB' });
  expect(await read()).toEqual({ qty: '5.0000', opening_cost: '12.3400', opening_cost_currency: 'CNY' });
  const missing = await apply(db, { openingCost: null });
  try {
    const [balance] = await db('stock_balances')
      .where({ item_id: 'item-cost', warehouse_id: 'wh-cost' })
      .select('qty');
    expect(balance).toEqual({ qty: '5.0000' });
    const issues = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_OPENING_COST_MISSING', field: 'costAmount' })
      .select<{ source_key: string }[]>('source_key');
    expect(issues).toEqual([{ source_key: 'I1|WH1' }]);
  } finally {
    await rm(first.dir, { recursive: true, force: true });
    await rm(missing.dir, { recursive: true, force: true });
  }
}, TIMEOUT);

test('显式新值覆盖；归零行清掉成本', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const read = async (): Promise<{ qty: string; opening_cost: string | null; opening_cost_currency: string | null } | undefined> =>
    await db('stock_balances')
      .where({ item_id: 'item-cost', warehouse_id: 'wh-cost', batch_no: '' })
      .first('qty', 'opening_cost', 'opening_cost_currency');
  const first = await apply(db, { openingCost: 12.34, currency: 'RMB' });
  expect(await read()).toEqual({ qty: '5.0000', opening_cost: '12.3400', opening_cost_currency: 'CNY' });
  const second = await apply(db, { openingCost: 20, currency: 'RMB' });
  expect(await read()).toEqual({ qty: '5.0000', opening_cost: '20.0000', opening_cost_currency: 'CNY' });
  const third = await apply(db, { qty: 0, openingCost: 20 });
  try {
    expect(await read()).toEqual({ qty: '0.0000', opening_cost: null, opening_cost_currency: null });
  } finally {
    await rm(first.dir, { recursive: true, force: true });
    await rm(second.dir, { recursive: true, force: true });
    await rm(third.dir, { recursive: true, force: true });
  }
}, TIMEOUT);

test('消失行：同一冻结日全量纠正时把旧行成本一起清掉', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const read = async (itemId: string, warehouseId: string): Promise<{ qty: string; opening_cost: string | null; opening_cost_currency: string | null } | undefined> =>
    await db('stock_balances')
      .where({ item_id: itemId, warehouse_id: warehouseId, batch_no: '' })
      .first('qty', 'opening_cost', 'opening_cost_currency');
  const first = await apply(db, { openingCost: 12.34, currency: 'RMB' });
  const second = await apply(db, {
    itemCode: 'I2', warehouseCode: 'WH2', openingCost: 7, currency: 'RMB',
  });
  try {
    expect(await read('item-cost', 'wh-cost')).toEqual({
      qty: '0.0000', opening_cost: null, opening_cost_currency: null,
    });
    expect(await read('item-cost-2', 'wh-cost-2')).toEqual({
      qty: '5.0000', opening_cost: '7.0000', opening_cost_currency: 'CNY',
    });
  } finally {
    await rm(first.dir, { recursive: true, force: true });
    await rm(second.dir, { recursive: true, force: true });
  }
}, TIMEOUT);

test('币种映射不上：行被挡下、记 issue，不落原文也不写余额', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const loaded = await apply(db, { openingCost: 12.34, currency: 'USD' });
  try {
    const balance = await db('stock_balances').where({ item_id: 'item-cost', warehouse_id: 'wh-cost' }).first('qty');
    expect(balance).toBeUndefined();
    const issues = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_VALUE_UNMAPPED', field: 'currency' })
      .select<{ source_key: string; legacy_value: string | null }[]>('source_key', 'legacy_value');
    expect(issues).toEqual([{ source_key: 'I1|WH1', legacy_value: null }]);
  } finally {
    await rm(loaded.dir, { recursive: true, force: true });
  }
}, TIMEOUT);

test('成本动作的列授权含成本两列；stockView 的列授权不含', () => {
  const actions = inventory.build().actions;
  const grantOf = (actionName: string): readonly string[] => {
    const action = actions.find((entry) => entry.name === actionName);
    const grant = action?.grants.find((entry) => entry.resource.id === 'stockBalances');
    const read = grant?.actions.find((entry) => entry.action === 'read');
    const policy = read?.policy as { fields?: readonly string[] } | undefined;
    return policy?.fields ?? [];
  };
  expect(grantOf('costView')).toEqual(expect.arrayContaining(['openingCost', 'openingCostCurrency']));
  expect(grantOf('stockView')).not.toContain('openingCost');
  expect(grantOf('stockView')).not.toContain('openingCostCurrency');
});

test('只有 stockView 的仓管不回成本；finance 的 costView 回成本', async ({ connection, testApp }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const loaded = await apply(db, { openingCost: 12.34, currency: 'RMB' });
  try {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const createUser = async (role: 'warehouse' | 'finance'): Promise<TestSession> => {
      const grants = role === 'warehouse'
        ? [{ resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'stockView' }] }]
        : [{ resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'costView' }] }];
      const { session } = await makeRoleUser(admin, testApp, `cost${role}`, grants);
      return session;
    };
    const warehouse = await createUser('warehouse');
    const warehouseResponse = await warehouse.fetch('/stock/balances?itemId=item-cost&page=1&pageSize=20', { method: 'GET' });
    expect(warehouseResponse.status).toBe(200);
    const warehouseBody = await warehouseResponse.json() as { items: Record<string, unknown>[] };
    expect(warehouseBody.items[0]).toBeDefined();
    expect(warehouseBody.items[0]).not.toHaveProperty('openingCost');
    expect(warehouseBody.items[0]).not.toHaveProperty('openingCostCurrency');

    const finance = await createUser('finance');
    const financeResponse = await finance.fetch('/stock/balances?itemId=item-cost&page=1&pageSize=20', { method: 'GET' });
    expect(financeResponse.status).toBe(200);
    const financeBody = await financeResponse.json() as { items: Record<string, unknown>[] };
    expect(financeBody.items[0]).toEqual(expect.objectContaining({
      openingCost: 12.34,
      openingCostCurrency: 'CNY',
    }));
  } finally {
    await rm(loaded.dir, { recursive: true, force: true });
  }
}, TIMEOUT);
