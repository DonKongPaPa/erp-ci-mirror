// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * RS-ITM-004③：物品导入按同编号覆盖，带数量时同一事务生成并过账期初入库单。
 * 数据全部编造，真 Postgres；库存写服务照线上走，不替接口回答。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
  scope: 'test',
});

const ORIGIN = 'http://localhost';
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const upload = (text: string): RequestInit => {
  const form = new FormData();
  form.append('file', new Blob([text], { type: 'text/csv' }), 'items.csv');
  return { method: 'POST', headers: { origin: ORIGIN }, body: form };
};
const csvOf = (
  headers: readonly string[],
  rows: readonly (readonly (string | number | null)[])[],
): string => [headers, ...rows]
  .map((row) => row.map((cell) => {
    const text = cell === null ? '' : String(cell);
    return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }).join(','))
  .join('\r\n');
const HEADERS = [
  'code', 'legacyCode', 'name', 'spec', 'unitCode', 'categoryCode',
  'category2Code', 'category3Code', 'purchasePrice', 'salesPrice',
  'stockMin', 'stockMax', 'barcode', 'brand', 'manufacturerModel',
  'leadTimeDays', 'note', 'warehouseCode', 'qty', 'batchNo',
  'productionDate', 'expiryDate',
];
const knexOf = async (connection: DatabaseConnection): Promise<Knex> =>
  await connection.client<Knex>();

test('RS-ITM-004③：同编号覆盖并生成期初入库单；不带数量只更新档案', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unit = unique('U');
  const warehouse = unique('WH');
  expect((await admin.fetch('/units', json({ code: unit, name: '样例单位' }))).status).toBe(201);
  expect((await admin.fetch('/warehouses', json({ code: warehouse, name: '样例仓库' }))).status).toBe(201);
  const created = await admin.fetch('/items', json({
    name: '原始名称', itemType: 'material', unitCode: unit, spec: '旧规格',
  }));
  expect(created.status).toBe(201);
  const item = (await created.json()) as { id: string; code: string };

  const row: Readonly<Record<string, string>> = {
    code: item.code,
    name: '覆盖后名称',
    spec: '新规格',
    unitCode: unit,
    purchasePrice: '12.5',
    salesPrice: '20',
    warehouseCode: warehouse,
    qty: '7',
    batchNo: 'B-004',
    productionDate: '2026-01-01',
    expiryDate: '2027-01-01',
  };
  const text = csvOf(HEADERS, [HEADERS.map((header) => row[header] ?? '')]);
  const parsed = await (await admin.fetch('/imports/items/parse', upload(text))).json() as {
    token: string;
  };
  expect(parsed.token).toBeTruthy();
  const dry = await admin.fetch('/imports/items/dry-run', json({ token: parsed.token }));
  expect(dry.status).toBe(200);
  const done = await admin.fetch('/imports/items/commit',
    json({ token: parsed.token, mode: 'update' }));
  expect(done.status).toBe(201);
  const report = (await done.json()) as { wouldUpdate?: number; errorCount?: number };
  expect(report.wouldUpdate).toBe(1);
  expect(report.errorCount).toBe(0);

  const knex = await knexOf(connection);
  const updated = await knex('items').where({ id: item.id }).first<{
    name: string; spec: string;
  }>();
  expect(updated?.name).toBe('覆盖后名称');
  expect(updated?.spec).toBe('新规格');

  const docs = await knex('stock_docs')
    .where({ remark: '期初入库' })
    .select<{ id: string; status: string }[]>('id', 'status');
  expect(docs).toHaveLength(1);
  const lines = await knex('stock_doc_lines')
    .where({ doc_id: docs[0].id, item_id: item.id })
    .select<{ qty: string | number }[]>('qty');
  expect(lines).toHaveLength(1);
  expect(Number(lines[0].qty)).toBe(7);
  const balances = await knex('stock_balances')
    .where({ item_id: item.id, warehouse_id: (await knex('warehouses')
      .where({ code: warehouse }).first<{ id: string }>())?.id, batch_no: 'B-004' })
    .select<{ qty: string | number }[]>('qty');
  expect(balances).toHaveLength(1);
  expect(Number(balances[0].qty)).toBe(7);
}, 60_000);
