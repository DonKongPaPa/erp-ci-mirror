// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { Knex } from 'knex';
import { expect, test } from 'vitest';

import { loadLegacyDocExport, runLegacyDocImport } from '../../server/legacy-doc-import.js';
import { loadLegacyExport, runLegacyImport } from '../../server/legacy-import.js';
import {
  formatReconcileReport,
  reconcileLegacyImport,
  type ReconcileReport,
} from '../../server/legacy-reconcile.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-068 验收第 10 条：导入后按域对账。
 * 只断言行数、单号与差异码；金额只比合计，报告里不出现金额与客户名。
 */
const TIMEOUT = 180_000;
const ACTOR = 'reconcile-test-actor';
const NOW = '2026-01-01T00:00:00.000Z';
const MS = Date.parse('2026-06-01T02:00:00.000Z');

const test = createAppTest({
  createServer: createStandaloneServer,
  scope: 'test',
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

async function seed(db: Knex): Promise<void> {
  await db('units').insert({
    code: 'PCS', name: '件', decimals: 3, status: 'active', created_at: NOW, updated_at: NOW,
  }).onConflict('code').ignore();
  await db('item_categories').insert({
    id: 'cat-reconcile', code: 'CAT1', name: '类目', parent_id: null, status: 'active',
    created_at: NOW, updated_at: NOW, sort: 0,
  }).onConflict('code').ignore();
  await db('warehouses').insert({
    id: 'wh-reconcile', code: 'WH1', name: '主仓', status: 'active', note: '',
    created_at: NOW, updated_at: NOW,
  }).onConflict('code').ignore();
  await db('business_entities').insert({
    id: 'entity-reconcile', name: '测试供应商', entity_type: 'company', created_at: NOW, updated_at: NOW,
  }).onConflict('id').ignore();
  await db('suppliers').insert({
    id: 'sup-reconcile', entity_id: 'entity-reconcile', code: 'S1', status: 'active',
    created_at: NOW, updated_at: NOW,
  }).onConflict('code').ignore();
  await db('legacy_value_maps').insert({
    id: 'map-unit-reconcile', map_type: 'unit', legacy_value: '件', new_value: 'PCS',
  }).onConflict(['map_type', 'legacy_value']).ignore();
  await db('legacy_value_maps').insert({
    id: 'map-currency-reconcile', map_type: 'currency', legacy_value: 'RMB', new_value: 'CNY',
  }).onConflict(['map_type', 'legacy_value']).ignore();
}

async function writeList(root: string, slug: string, rows: readonly Row[]): Promise<void> {
  const dir = path.join(root, slug);
  await mkdir(dir, { recursive: true });
  const text = `${JSON.stringify({ list: rows })}\n`;
  await writeFile(path.join(dir, 'page-0001.json'), text, 'utf8');
  await writeFile(path.join(dir, 'manifest.json'), `${JSON.stringify({
    domain: slug,
    rowCount: rows.length,
    startedAt: '2026-12-01T00:00:00.000Z',
    pages: [{ page: 1, file: 'page-0001.json', rows: rows.length, sha256: sha256(text) }],
    response: { listKey: 'list' },
  }, null, 2)}\n`, 'utf8');
}

async function writeDetails(
  root: string,
  slug: string,
  details: readonly (readonly Row[])[],
): Promise<void> {
  const dir = path.join(root, slug);
  await mkdir(path.join(dir, 'raw'), { recursive: true });
  const index: string[] = [];
  for (const [parentIndex, lines] of details.entries()) {
    const keyHash = `p${parentIndex}`;
    index.push(JSON.stringify({ parentIndex, keyHash, status: 'ok', lines: lines.length }));
    await writeFile(
      path.join(dir, 'raw', `${keyHash}.json`),
      `${JSON.stringify({ data: { prodList: lines } })}\n`,
      'utf8',
    );
  }
  await writeFile(path.join(dir, 'index.jsonl'), `${index.join('\n')}\n`, 'utf8');
  await writeFile(path.join(dir, 'manifest.json'), `${JSON.stringify({
    domain: slug,
    parentDomain: slug.replace(/明细$/u, ''),
    fetched: details.length,
    errors: 0,
    skipped: 0,
    startedAt: '2026-12-01T00:00:00.000Z',
  }, null, 2)}\n`, 'utf8');
}

const ITEM_ROWS: Row[] = [{
  id: 'L1', code: 'I1', name: '物料一', unit: '件', categoryCode: 'CAT1',
}];

async function writeMasterFixture(root: string, withExtraItem = false): Promise<void> {
  await writeList(root, '物品', withExtraItem
    ? [...ITEM_ROWS, { id: 'L2', code: 'I2', name: '物料二', unit: '件', categoryCode: 'CAT1' }]
    : ITEM_ROWS);
  await writeList(root, '期初', [{
    sourceKey: 'I1|WH1', itemCode: 'I1', warehouseCode: 'WH1', qty: 5,
    openingCost: 12.34, currency: 'RMB',
  }]);
}

async function writeDocFixture(root: string): Promise<void> {
  const purchases: Row[] = [
    {
      key: 'PO-1', billNo: 'PO-1', supplierCode: 'S1', purchaseOrderDate: MS, state: 1,
      warehouseName: 'WH1', aggregateAmount: 987.65, taxAllAmount: 113.65, discountAmount: 0,
      payAmount: 0, invoiceAmount: 0, prodAbstract: '采购单', approvedTime: MS, updatedTime: MS,
    },
    {
      key: 'PO-2', billNo: 'PO-2', supplierCode: 'S1', purchaseOrderDate: MS, state: 0,
      warehouseName: 'WH1', aggregateAmount: 100, taxAllAmount: 11.5, discountAmount: 0,
      payAmount: 0, invoiceAmount: 0, prodAbstract: '采购单二', approvedTime: MS, updatedTime: MS,
    },
  ];
  const line = (id: string): Row => ({
    id, productCode: 'I1', quantity: 5, orderPrice: 20, amount: 100, taxRate: 13, tax: 11.5,
    untaxedAmount: 88.5, untaxedPrice: 17.7, quantityDelivered: 0, recQuantity: 0,
    deliveryDeadlineDate: MS, remarks: '行备注',
  });
  const stockIn: Row[] = [{
    key: 'IN-1', billNo: 'IN-1', supplierCode: 'S1', enterDate: MS, warehouseName: 'WH1',
    aggregateAmount: 20, taxAllAmount: 2.3, discountAmount: 0, prodAbstract: '入库一',
    approvedTime: MS, updatedTime: MS,
  }];
  await writeList(root, '采购订单', purchases);
  await writeList(root, '入库单', stockIn);
  await writeDetails(root, '采购订单明细', [[line('L-P1')], [line('L-P2')]]);
  await writeDetails(root, '入库单明细', [[{
    id: 'IN-L1', prodNo: 'I1', quantity: 1, unitPrice: 20, amount: 20,
    taxRate: 13, tax: 2.3, untaxedAmount: 17.7, untaxedPrice: 17.7, recQuantity: 1, remarks: '行备注',
  }]]);
}

async function importAll(db: Knex, root: string): Promise<void> {
  await runLegacyImport(db, loadLegacyExport({ dir: root }), {
    mode: 'apply', actorId: ACTOR, frozenDate: '2026-12-15',
  });
  await runLegacyDocImport(db, loadLegacyDocExport({
    dir: root, domains: ['purchase_order', 'stock_in'],
  }), { mode: 'apply', actorId: ACTOR });
}

async function reconcile(db: Knex, root: string): Promise<ReconcileReport> {
  return await reconcileLegacyImport(db, {
    master: loadLegacyExport({ dir: root }),
    docs: loadLegacyDocExport({ dir: root, domains: ['purchase_order', 'stock_in'] }),
  });
}

test('导入后对账：行数、单号集合与金额合计一致；差异只回条数与码', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const root = await mkdtemp(path.join(os.tmpdir(), 'r068-reconcile-'));
  try {
    await writeMasterFixture(root);
    await writeDocFixture(root);
    await importAll(db, root);

    const report = await reconcile(db, root);
    expect(report.domains.map((domain) => domain.domain).sort()).toEqual([
      'item', 'purchase_order', 'stock_in', 'stock_opening',
    ]);
    for (const domain of report.domains) {
      expect(domain.codes, `${domain.domain} 的差异码`).toEqual([]);
      expect(domain.oldRows).toBe(domain.newRows);
      expect(domain.rowDiff).toBe(0);
      expect(domain.amount === 'mismatch').toBe(false);
    }
    expect(report.domains.find((domain) => domain.domain === 'purchase_order')?.docNos).toEqual({
      old: 2, new: 2, missing: [], extra: [],
    });
    expect(report.domains.find((domain) => domain.domain === 'stock_opening')?.amount).toBe('match');
    expect(report.batches.length).toBeGreaterThanOrEqual(4);

    const text = `${JSON.stringify(report)}\n${formatReconcileReport(report)}`;
    expect(text).not.toContain('测试供应商');
    expect(text).not.toContain('物料一');
    expect(text).not.toContain('987.65');

    const batchId = report.batches[0]?.id;
    expect(batchId).toBeDefined();
    const scoped = await reconcileLegacyImport(db, {
      master: loadLegacyExport({ dir: root }),
      docs: loadLegacyDocExport({ dir: root, domains: ['purchase_order', 'stock_in'] }),
    }, { batch: batchId });
    expect(scoped.batches).toHaveLength(1);
    expect(scoped.batches[0]?.id).toBe(batchId);

    // 单号被改：旧单号缺失、新单号多出。
    await db('purchase_orders').where({ order_no: 'PO-2' }).update({ order_no: 'PO-EXTRA' });
    const renamed = await reconcile(db, root);
    const purchase = renamed.domains.find((domain) => domain.domain === 'purchase_order');
    expect(purchase?.docNos?.missing).toEqual(['PO-2']);
    expect(purchase?.docNos?.extra).toEqual(['PO-EXTRA']);
    expect(purchase?.codes).toEqual(expect.arrayContaining(['DOC_NO_MISSING', 'DOC_NO_EXTRA']));
    expect(purchase?.codes).not.toContain('ROW_COUNT_MISMATCH');
    await db('purchase_orders').where({ order_no: 'PO-EXTRA' }).update({ order_no: 'PO-2' });

    // 对照表少一行：行数与单号都少。
    await db('legacy_code_mappings')
      .where({ domain: 'doc', legacy_key: 'purchase_order:PO-2' })
      .del();
    const missing = await reconcile(db, root);
    const purchaseMissing = missing.domains.find((domain) => domain.domain === 'purchase_order');
    expect(purchaseMissing?.newRows).toBe(1);
    expect(purchaseMissing?.docNos?.missing).toEqual(['PO-2']);
    expect(purchaseMissing?.codes).toEqual(expect.arrayContaining(['ROW_COUNT_MISMATCH', 'DOC_NO_MISSING']));

    // 金额合计被改：只回差异码，不回数值。
    await db('purchase_orders').where({ order_no: 'PO-1' }).update({ tax_included_total: 999 });
    const amount = await reconcile(db, root);
    const purchaseAmount = amount.domains.find((domain) => domain.domain === 'purchase_order');
    expect(purchaseAmount?.amount).toBe('mismatch');
    expect(purchaseAmount?.codes).toContain('AMOUNT_MISMATCH');
    // 只查 domains 里的数值泄漏：整份报告含随机批次 UUID，UUID 里出现 999 会让本断言偶发假红（2026-12-04 实测）。
    expect(JSON.stringify(amount.domains)).not.toContain('999');

    // 主数据行与期初成本也走同一张对照表。
    await db('legacy_code_mappings').where({ domain: 'item', legacy_key: 'L1' }).del();
    const item = await db('items').where({ code: 'I1' }).first<{ id: string }>('id');
    expect(item).toBeDefined();
    await db('stock_balances')
      .where({ item_id: item?.id, warehouse_id: 'wh-reconcile', batch_no: '' })
      .update({ opening_cost: 99 });
    const master = await reconcile(db, root);
    expect(master.domains.find((domain) => domain.domain === 'item')?.codes).toContain('ROW_COUNT_MISMATCH');
    expect(master.domains.find((domain) => domain.domain === 'stock_opening')?.amount).toBe('mismatch');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, TIMEOUT);
