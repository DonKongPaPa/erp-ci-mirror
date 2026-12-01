// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect, test } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-068 验收 4/5 的读端点：单据详情回来源标记与 legacyLinks，列表回来源标记。
 * 关联边按旧单号两端写；对端 id 从 doc 对照表取。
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

async function seed(db: Knex): Promise<void> {
  await db('purchase_orders').insert({
    id: 'po-link', order_no: 'PO-L', supplier_id: 'sup-x', order_date: '2026-06-01',
    status: 'received', remark: '', created_by_id: 'tester', created_at: NOW, updated_at: NOW,
    discount_amount: 0, paid_amount: 0, invoiced_amount: 0,
    source_system: 'legacy', source_key: 'PO-L',
  });
  await db('stock_docs').insert({
    id: 'sd-link', doc_no: 'IN-L', doc_type: 'in', reason: 'purchase_receipt', status: 'posted',
    remark: '', created_by_id: 'tester', created_at: NOW, updated_at: NOW,
    discount_amount: 0, print_count: 0, doc_date: '2026-06-01',
    source_system: 'legacy', source_key: 'IN-L',
  });
  await db('legacy_code_mappings').insert([
    { id: 'map-po', domain: 'doc', legacy_key: 'purchase_order:PO-L', new_code: 'PO-L', new_table: 'purchase_orders', new_id: 'po-link' },
    { id: 'map-in', domain: 'doc', legacy_key: 'stock_in:IN-L', new_code: 'IN-L', new_table: 'stock_docs', new_id: 'sd-link' },
  ]);
  await db('legacy_doc_links').insert({
    id: 'edge-1', from_domain: 'purchase_order', from_source_key: 'PO-L',
    to_domain: 'stock_in', to_source_key: 'IN-L', relation: 'order_to_inbound',
  });
}

test('采购单详情回来源标记与下游入库边，入库详情回上游采购边', async ({ connection, testApp }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);

  const purchase = await admin.fetch('/purchase-orders/po-link', { method: 'GET' });
  expect(purchase.status).toBe(200);
  const purchaseBody = await purchase.json() as {
    sourceSystem: string | null;
    legacyLinks: { relation: string; domain: string; docNo: string; id: string | null }[];
  };
  expect(purchaseBody.sourceSystem).toBe('legacy');
  expect(purchaseBody.legacyLinks).toEqual([
    { relation: 'order_to_inbound', domain: 'stock_in', docNo: 'IN-L', id: 'sd-link' },
  ]);

  const stock = await admin.fetch('/stock-docs/sd-link', { method: 'GET' });
  expect(stock.status).toBe(200);
  const stockBody = await stock.json() as {
    sourceSystem: string | null;
    legacyLinks: { relation: string; domain: string; docNo: string; id: string | null }[];
  };
  expect(stockBody.sourceSystem).toBe('legacy');
  expect(stockBody.legacyLinks).toEqual([
    { relation: 'order_to_inbound', domain: 'purchase_order', docNo: 'PO-L', id: 'po-link' },
  ]);

  const list = await admin.fetch('/purchase-orders?page=1&pageSize=20', { method: 'GET' });
  const listBody = await list.json() as { items: { sourceSystem: string | null }[] };
  expect(listBody.items[0]?.sourceSystem).toBe('legacy');
}, TIMEOUT);
