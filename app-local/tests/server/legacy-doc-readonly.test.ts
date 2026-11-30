// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect, test } from 'vitest';

import {
  loadLegacyDocExport,
  runLegacyDocImport,
} from '../../server/legacy-doc-import.js';
import { syncOrderProgress } from '../../server/providers/order-progress.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-068 工具片二第三片：完结的迁移档案只读。
 * 11 张单据表的来源标记与状态正交；source_system='legacy' 且已完结时，
 * PATCH / 作废 / 更正请求回 403 LEGACY_DOCUMENT_READONLY；未结迁入单不冻结。
 */
const TIMEOUT = 180_000;
const ORIGIN = 'http://localhost';
const NOW = '2026-01-01T00:00:00.000Z';

const test = createAppTest({
  createServer: createStandaloneServer,
  scope: 'test',
  config: {
    app: { publicOrigin: ORIGIN },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

function write(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify(body),
  };
}

function patch(body: unknown): RequestInit {
  return { ...write(body), method: 'PATCH' };
}

async function seed(db: Knex): Promise<void> {
  const base = {
    remark: '', created_by_id: 'tester', created_at: NOW, updated_at: NOW,
    discount_amount: 0, source_system: 'legacy',
  };
  await db('purchase_orders').insert([
    {
      ...base, id: 'po-done', order_no: 'PO-LEGACY-DONE', supplier_id: 'sup-x',
      order_date: '2026-06-01', status: 'received', paid_amount: 0, invoiced_amount: 0,
      source_key: 'PO-LEGACY-DONE',
    },
    {
      ...base, id: 'po-open', order_no: 'PO-LEGACY-OPEN', supplier_id: 'sup-x',
      order_date: '2026-06-01', status: 'ordered', paid_amount: 0, invoiced_amount: 0,
      source_key: 'PO-LEGACY-OPEN',
    },
  ]);
  await db('sales_orders').insert({
    ...base, id: 'so-done', order_no: 'SO-LEGACY-DONE', customer_id: 'cus-x',
    order_date: '2026-06-01', status: 'shipped', received_amount: 0, invoiced_amount: 0,
    source_key: 'SO-LEGACY-DONE',
  });
  await db('stock_docs').insert({
    ...base, id: 'sd-done', doc_no: 'IN-LEGACY-DONE', doc_type: 'in', reason: 'other_in',
    status: 'posted', doc_date: '2026-06-01', print_count: 0, source_key: 'IN-LEGACY-DONE',
  });
  await db('purchase_order_lines').insert({
    id: 'pol-done', order_id: 'po-done', item_id: 'item-x', qty: 5, received_qty: 5,
  });
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

async function importCompletedOrder(db: Knex): Promise<string> {
  const now = new Date('2026-01-01T00:00:00.000Z');
  await db('units').insert({
    code: 'PCS', name: '件', decimals: 3, status: 'active', created_at: now, updated_at: now,
  }).onConflict('code').ignore();
  await db('warehouses').insert({
    id: 'wh-seam', code: 'WH1', name: '主仓', status: 'active', note: '', created_at: now, updated_at: now,
  }).onConflict('code').ignore();
  await db('items').insert({
    id: 'item-seam', code: 'I1', name: '接缝物料', item_type: 'material', unit_code: 'PCS',
    status: 'active', created_by_id: 'tester', created_at: now, updated_at: now,
  }).onConflict('code').ignore();
  await db('business_entities').insert({
    id: 'entity-seam', name: '接缝供应商', entity_type: 'company', created_at: now, updated_at: now,
  }).onConflict('id').ignore();
  await db('suppliers').insert({
    id: 'sup-seam', entity_id: 'entity-seam', code: 'S1', status: 'active',
    created_at: now, updated_at: now,
  }).onConflict('code').ignore();

  const root = await mkdtemp(path.join(os.tmpdir(), 'r068-seam-'));
  try {
    const listDir = path.join(root, '采购订单');
    await mkdir(listDir, { recursive: true });
    const pageText = `${JSON.stringify({
      list: [{
        key: 'PO-SEAM', billNo: 'PO-SEAM', supplierCode: 'S1', purchaseOrderDate: Date.parse('2026-06-01T02:00:00.000Z'),
        state: 1, warehouseName: 'WH1', aggregateAmount: 20, taxAllAmount: 2.3,
        discountAmount: 0, payAmount: 0, invoiceAmount: 0, prodAbstract: '接缝单',
        approvedTime: Date.parse('2026-06-01T02:00:00.000Z'), updatedTime: Date.parse('2026-06-01T02:00:00.000Z'),
      }],
    })}\n`;
    await writeFile(path.join(listDir, 'page-0001.json'), pageText, 'utf8');
    await writeFile(path.join(listDir, 'manifest.json'), `${JSON.stringify({
      domain: '采购订单', rowCount: 1, startedAt: '2026-06-01T02:00:00.000Z',
      pages: [{ page: 1, file: 'page-0001.json', rows: 1, sha256: sha256(pageText) }],
      response: { listKey: 'list' },
    })}\n`, 'utf8');

    const detailDir = path.join(root, '采购订单明细');
    await mkdir(path.join(detailDir, 'raw'), { recursive: true });
    const rawText = `${JSON.stringify({ data: { prodList: [{
      id: 'L-SEAM', productCode: 'I1', quantity: 1, orderPrice: 20, amount: 20,
      taxRate: 13, tax: 2.3, untaxedAmount: 17.7, untaxedPrice: 17.7,
      quantityDelivered: 1, recQuantity: 1, remarks: '行',
    }] } })}\n`;
    await writeFile(path.join(detailDir, 'raw', 'p0.json'), rawText, 'utf8');
    await writeFile(path.join(detailDir, 'index.jsonl'), `${JSON.stringify({ parentIndex: 0, keyHash: 'p0', status: 'ok', lines: 1 })}\n`, 'utf8');
    await writeFile(path.join(detailDir, 'manifest.json'), `${JSON.stringify({
      domain: '采购订单明细', parentDomain: '采购订单', fetched: 1, errors: 0, skipped: 0,
      startedAt: '2026-06-01T02:00:00.000Z',
    })}\n`, 'utf8');

    const data = loadLegacyDocExport({ dir: root, domains: ['purchase_order'] });
    await runLegacyDocImport(db, data, { mode: 'apply', actorId: 'tester' });
    const row = await db('purchase_orders').where({ order_no: 'PO-SEAM' }).first<{ id: string }>('id');
    return row!.id;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function expectReadonly(response: Response): Promise<void> {
  expect(response.status).toBe(403);
  return response.json().then((body: { error?: { reason?: string } }) => {
    expect(body.error?.reason).toBe('LEGACY_DOCUMENT_READONLY');
  });
}

test('完结的迁移采购 / 销售单：PATCH 与作废回 403', async ({ connection, testApp }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const admin: TestSession = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);

  await expectReadonly(await admin.fetch('/purchase-orders/po-done', patch({ remark: 'x' })));
  await expectReadonly(await admin.fetch('/purchase-orders/po-done/cancel', write({ reason: 'x' })));
  await expectReadonly(await admin.fetch('/purchase-orders/po-done/submit', write({})));
  await expectReadonly(await admin.fetch('/sales-orders/so-done', patch({ remark: 'x' })));
  await expectReadonly(await admin.fetch('/sales-orders/so-done/cancel', write({ reason: 'x' })));
}, TIMEOUT);

test('完结的迁移入库单：PATCH 与作废回 403', async ({ connection, testApp }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await expectReadonly(await admin.fetch('/stock-docs/sd-done', patch({ remark: 'x' })));
  await expectReadonly(await admin.fetch('/stock-docs/sd-done/void', write({ reason: 'x' })));
  await expectReadonly(await admin.fetch('/stock-docs/sd-done/post', write({})));
}, TIMEOUT);

test('完结的迁移单据：更正请求回 403', async ({ connection, testApp }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await expectReadonly(await admin.fetch('/document-corrections', write({
    docType: 'purchaseOrders',
    docId: 'po-done',
    reason: 'x',
    details: [{ field: 'remark', before: 'a', after: 'b' }],
  })));
}, TIMEOUT);

test('未结迁入单不因来源标记被冻结：PATCH 不是 403', async ({ connection, testApp }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const response = await admin.fetch('/purchase-orders/po-open', patch({ remark: 'x' }));
  expect(response.status).not.toBe(403);
}, TIMEOUT);

test('完结迁移单不得作为退货来源；syncOrderProgress 跳过该类订单', async ({ connection, testApp }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await expectReadonly(await admin.fetch('/purchase-returns', write({
    sourceType: 'order', sourceId: 'po-done', lines: [],
  })));

  await syncOrderProgress(db, { source_type: 'purchase_order', source_id: 'po-done' });
  const order = await db('purchase_orders').where({ id: 'po-done' }).first<{ status: string }>('status');
  expect(order?.status).toBe('received');
  const line = await db('purchase_order_lines').where({ id: 'pol-done' }).first<{ received_qty: string }>('received_qty');
  expect(line?.received_qty).toBe('5.0000');
}, TIMEOUT);

test('导入夹具落库后 PATCH 回 403（守卫与导入接上）', async ({ connection, testApp }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const importedId = await importCompletedOrder(db);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await expectReadonly(await admin.fetch(`/purchase-orders/${importedId}`, patch({ remark: 'x' })));
}, TIMEOUT);

test('非迁移的完结单不被只读守卫拦（不是 403）', async ({ connection, testApp }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  await db('purchase_orders').insert({
    id: 'po-native', order_no: 'PO-NATIVE', supplier_id: 'sup-x', order_date: '2026-06-01',
    status: 'received', remark: '', created_by_id: 'tester', created_at: NOW, updated_at: NOW,
    discount_amount: 0, paid_amount: 0, invoiced_amount: 0, source_system: '',
  });
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const response = await admin.fetch('/purchase-orders/po-native', patch({ remark: 'x' }));
  expect(response.status).not.toBe(403);
}, TIMEOUT);
