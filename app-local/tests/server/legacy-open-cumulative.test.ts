// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect, test } from 'vitest';

import { loadLegacyDocExport, runLegacyDocImport } from '../../server/legacy-doc-import.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-068 验收 7：未结迁入单的起始累计 + 本次及之后的新单据。
 * 迁入 3/10，新建到货 2 → 累计 5；再入库 5 → 10、转 received、自动只读。
 */
const TIMEOUT = 60_000;
const MS = Date.parse('2026-06-01T02:00:00.000Z');
const ORIGIN = 'http://localhost';

const test = createAppTest({
  createServer: createStandaloneServer,
  scope: 'test',
  config: {
    app: { publicOrigin: ORIGIN },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function write(body?: unknown): RequestInit {
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'Idempotency-Key': `${Date.now()}.${Math.random()}`,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

async function seed(db: Knex): Promise<void> {
  const now = new Date('2026-01-01T00:00:00.000Z');
  await db('units').insert({
    code: 'PCS', name: '件', decimals: 3, status: 'active', created_at: now, updated_at: now,
  }).onConflict('code').ignore();
  await db('warehouses').insert({
    id: 'wh-cum', code: 'WH1', name: '主仓', status: 'active', note: '', created_at: now, updated_at: now,
  }).onConflict('code').ignore();
  await db('items').insert({
    id: 'item-cum', code: 'I1', name: '累计物料', item_type: 'material', unit_code: 'PCS',
    status: 'active', created_by_id: 'tester', created_at: now, updated_at: now,
  }).onConflict('code').ignore();
  await db('business_entities').insert({
    id: 'entity-cum', name: '累计供应商', entity_type: 'company', created_at: now, updated_at: now,
  }).onConflict('id').ignore();
  await db('suppliers').insert({
    id: 'sup-cum', entity_id: 'entity-cum', code: 'S1', status: 'active',
    created_at: now, updated_at: now,
  }).onConflict('code').ignore();
}

async function importOpenOrder(db: Knex): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'r068-cum-'));
  try {
    const listDir = path.join(root, '采购订单');
    await mkdir(listDir, { recursive: true });
    const pageText = `${JSON.stringify({
      list: [{
        key: 'PO-CUM', billNo: 'PO-CUM', supplierCode: 'S1', purchaseOrderDate: MS,
        state: 0, warehouseName: 'WH1', aggregateAmount: 100, taxAllAmount: 13,
        discountAmount: 0, payAmount: 0, invoiceAmount: 0, prodAbstract: '未结累计单',
        approvedTime: MS, updatedTime: MS,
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
      id: 'L-CUM', productCode: 'I1', quantity: 10, orderPrice: 10, amount: 100,
      taxRate: 13, tax: 11.5, untaxedAmount: 88.5, untaxedPrice: 8.85,
      quantityDelivered: 3, recQuantity: 3, remarks: '行',
    }] } })}\n`;
    await writeFile(path.join(detailDir, 'raw', 'p0.json'), rawText, 'utf8');
    await writeFile(path.join(detailDir, 'index.jsonl'), `${JSON.stringify({ parentIndex: 0, keyHash: 'p0', status: 'ok', lines: 1 })}\n`, 'utf8');
    await writeFile(path.join(detailDir, 'manifest.json'), `${JSON.stringify({
      domain: '采购订单明细', parentDomain: '采购订单', fetched: 1, errors: 0, skipped: 0,
      startedAt: '2026-06-01T02:00:00.000Z',
    })}\n`, 'utf8');

    const data = loadLegacyDocExport({ dir: root, domains: ['purchase_order'] });
    await runLegacyDocImport(db, data, { mode: 'apply', actorId: 'tester' });
    const row = await db('purchase_orders').where({ order_no: 'PO-CUM' }).first<{ id: string }>('id');
    return row!.id;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('迁入 3/10 + 新到货 2 = 5；到齐转 received 并自动只读', async ({ connection, testApp }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const id = await importOpenOrder(db);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);

  const first = await admin.fetch(`/purchase-orders/${id}`, { method: 'GET' });
  const detail = await first.json() as { lines: { id: string; receivedQty: number }[] };
  expect(detail.lines[0]?.receivedQty).toBe(3);
  const lineId = detail.lines[0]!.id;

  const receipt = await admin.fetch(`/purchase-orders/${id}/create-receipt`, write({
    warehouseId: 'wh-cum',
    lines: [{ lineId, qty: 2 }],
  }));
  expect(receipt.status).toBe(201);
  const doc = await receipt.json() as { id: string };
  expect((await admin.fetch(`/stock-docs/${doc.id}/post`, write())).status).toBe(200);

  const afterFirst = await (await admin.fetch(`/purchase-orders/${id}`, { method: 'GET' })).json() as {
    status: string;
    lines: { receivedQty: number; remainingQty: number }[];
  };
  expect(afterFirst.status).toBe('partially_received');
  expect(afterFirst.lines[0]?.receivedQty).toBe(5);
  expect(afterFirst.lines[0]?.remainingQty).toBe(5);

  const rest = await admin.fetch(`/purchase-orders/${id}/create-receipt`, write({
    warehouseId: 'wh-cum',
  }));
  expect(rest.status).toBe(201);
  const restDoc = await rest.json() as { id: string };
  expect((await admin.fetch(`/stock-docs/${restDoc.id}/post`, write())).status).toBe(200);

  const done = await (await admin.fetch(`/purchase-orders/${id}`, { method: 'GET' })).json() as {
    status: string;
    lines: { receivedQty: number; remainingQty: number }[];
  };
  expect(done.status).toBe('received');
  expect(done.lines[0]?.receivedQty).toBe(10);
  expect(done.lines[0]?.remainingQty).toBe(0);

  const patch = await admin.fetch(`/purchase-orders/${id}`, {
    ...write({ remark: 'x' }),
    method: 'PATCH',
  });
  expect(patch.status).toBe(403);
  expect(((await patch.json()) as { error?: { reason?: string } }).error?.reason).toBe('LEGACY_DOCUMENT_READONLY');
}, TIMEOUT);
