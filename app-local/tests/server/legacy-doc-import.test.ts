// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect, test } from 'vitest';

import {
  loadLegacyDocExport,
  runLegacyDocImport,
  type DocImportReport,
} from '../../server/legacy-doc-import.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-068 工具片二第三片：四类单据头 + 明细行在真 Postgres 上的导入验收。
 * 导出件按 trial-02 的实际形态自造：列表域 + 明细域（index.jsonl + raw/*.json，
 * 行表在 data.prodList）；行身份按父单 + 行序，入库两个父单共享行 id 不误判。
 */
const TIMEOUT = 180_000;
const ACTOR = 'legacy-doc-test-actor';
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

function localDate(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dbDate(value: unknown): string {
  if (value instanceof Date) return localDate(value.getTime());
  return String(value).slice(0, 10);
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const DOC_TABLES = [
  'purchase_orders',
  'purchase_order_lines',
  'sales_orders',
  'sales_order_lines',
  'stock_docs',
  'stock_doc_lines',
] as const;
const ARCHIVE_TABLES = [
  'legacy_code_mappings',
  'legacy_import_batches',
  'legacy_import_issues',
] as const;

async function seedReferences(db: Knex): Promise<void> {
  const now = new Date('2026-01-01T00:00:00.000Z');
  await db('units').insert({
    code: 'PCS', name: '件', decimals: 3, status: 'active', created_at: now, updated_at: now,
  }).onConflict('code').ignore();
  await db('warehouses').insert({
    id: 'wh-doc', code: 'WH1', name: '主仓', status: 'active', note: '', created_at: now, updated_at: now,
  }).onConflict('code').ignore();
  await db('warehouses').insert({
    id: 'wh-doc-2', code: 'WH2', name: '二号仓', status: 'active', note: '', created_at: now, updated_at: now,
  }).onConflict('code').ignore();
  for (const [code, name] of [['I1', '测试物料一'], ['I2', '测试物料二']] as const) {
    await db('items').insert({
      id: `item-${code}`, code, name, item_type: 'material', unit_code: 'PCS',
      status: 'active', created_by_id: ACTOR, created_at: now, updated_at: now,
    }).onConflict('code').ignore();
  }
  await db('business_entities').insert({
    id: 'entity-s1', name: '测试供应商', entity_type: 'company', created_at: now, updated_at: now,
  }).onConflict('id').ignore();
  await db('suppliers').insert({
    id: 'sup-s1', entity_id: 'entity-s1', code: 'S1', status: 'active',
    created_at: now, updated_at: now,
  }).onConflict('code').ignore();
  await db('business_entities').insert({
    id: 'entity-c1', name: '测试客户', entity_type: 'company', created_at: now, updated_at: now,
  }).onConflict('id').ignore();
  await db('customers').insert({
    id: 'cus-c1', entity_id: 'entity-c1', code: 'C1', created_at: now, updated_at: now,
  }).onConflict('code').ignore();
}

async function writeList(
  root: string,
  slug: string,
  rows: readonly Row[],
): Promise<void> {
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
  details: readonly (readonly Row[] | null)[],
  head: Row = {},
): Promise<void> {
  const dir = path.join(root, slug);
  await mkdir(path.join(dir, 'raw'), { recursive: true });
  const index: string[] = [];
  details.forEach((lines, parentIndex) => {
    if (lines === null) return;
    const keyHash = `p${parentIndex}`;
    index.push(JSON.stringify({ parentIndex, keyHash, status: 'ok', lines: lines.length }));
  });
  for (const [parentIndex, lines] of details.entries()) {
    if (lines === null) continue;
    const keyHash = `p${parentIndex}`;
    await writeFile(path.join(dir, 'raw', `${keyHash}.json`), `${JSON.stringify({ data: { ...head, prodList: lines } })}\n`, 'utf8');
  }
  await writeFile(path.join(dir, 'index.jsonl'), `${index.join('\n')}\n`, 'utf8');
  await writeFile(path.join(dir, 'manifest.json'), `${JSON.stringify({
    domain: slug,
    parentDomain: slug.replace(/明细$/u, ''),
    fetched: details.filter((lines) => lines !== null).length,
    errors: 0,
    skipped: 0,
    startedAt: '2026-12-01T00:00:00.000Z',
  }, null, 2)}\n`, 'utf8');
}

interface Fixture {
  readonly root: string;
}

async function writeFixture(options: {
  readonly missingDetail?: boolean;
  readonly missingStockInDetail?: boolean;
  readonly badItem?: boolean;
  readonly badLink?: boolean;
  readonly stockInLineExtra?: Row;
  readonly stockOutLineExtra?: Row;
  readonly stockInPartner?: 'supplier' | 'customer' | 'both' | 'none';
  readonly stockInType?: { readonly billType?: string | number; readonly enterType?: string };
  readonly stockOutPartner?: 'customer' | 'supplier' | 'none';
  readonly stockOutType?: { readonly billType?: string | number; readonly outType?: string };
  readonly stockInDetailHead?: Row;
  readonly supplierFields?: {
    readonly purchaseOrder?: Row;
    readonly stockIn?: Row;
    readonly stockOut?: Row;
  };
} = {}): Promise<Fixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'r068-docs-'));
  const purchaseRows: Row[] = [
    {
      key: 'PO-1', billNo: 'PO-1', ...(options.supplierFields?.purchaseOrder ?? { supplierCode: 'S1' }), purchaseOrderDate: MS, state: 1,
      warehouseName: 'WH1', aggregateAmount: 100, taxAllAmount: 13, discountAmount: 0,
      payAmount: 50, invoiceAmount: 40, prodAbstract: '采购单', approvedTime: MS, updatedTime: MS,
    },
    {
      key: 'PO-2', billNo: 'PO-2', ...(options.supplierFields?.purchaseOrder ?? { supplierCode: 'S1' }), purchaseOrderDate: MS, state: 0,
      warehouseName: 'WH1', aggregateAmount: 200, taxAllAmount: 26, discountAmount: 0,
      payAmount: 0, invoiceAmount: 0, prodAbstract: '采购单二', approvedTime: MS, updatedTime: MS,
    },
  ];
  const purchaseLine = (id: string, quantity: number, delivered: number, note = '行备注'): Row => ({
    id, productCode: options.badItem === true ? 'NOPE' : 'I1', quantity,
    orderPrice: 20, amount: 100, taxRate: 13, tax: 11.5, untaxedAmount: 88.5, untaxedPrice: 17.7,
    quantityDelivered: delivered, recQuantity: delivered, deliveryDeadlineDate: MS, remarks: note,
  });
  const salesRows: Row[] = [
    {
      key: 'SO-1', billNo: 'SO-1', customerNo: 'C1', saleOrderDate: MS, state: 1,
      warehouseName: 'WH1', aggregateAmount: 40, taxAllAmount: 5.2, discountAmount: 0,
      payAmount: 40, invoiceAmount: 40, prodAbstract: '销售单', approvedTime: MS, updatedTime: MS,
    },
    {
      key: 'SO-2', billNo: 'SO-2', customerNo: 'C1', saleOrderDate: MS, state: 0,
      warehouseName: 'WH1', aggregateAmount: 80, taxAllAmount: 10.4, discountAmount: 0,
      payAmount: 0, invoiceAmount: 0, prodAbstract: '销售单二', approvedTime: MS, updatedTime: MS,
    },
  ];
  const salesLines = (out: number): Row[] => [{
    id: 'L-S1', productCode: 'I1', quantity: out === 2 ? 2 : 4, unitPrice: 20, amount: 40,
    taxRate: 13, tax: 4.6, untaxedAmount: 35.4, untaxedPrice: 17.7, actualNum: out, outNum: out,
    recQuantity: out, deliveryDeadlineDate: MS, remarks: '行备注',
  }];
  const stockInPartner = (): Row => {
    if (options.supplierFields?.stockIn !== undefined) return options.supplierFields.stockIn;
    if (options.stockInPartner === 'customer') return { customerCode: 'C1' };
    if (options.stockInPartner === 'both') return { supplierCode: 'S1', customerCode: 'C1' };
    if (options.stockInPartner === 'none') return {};
    return { supplierCode: 'S1' };
  };
  const inRows: Row[] = [
    {
      key: 'IN-1', billNo: 'IN-1', ...stockInPartner(), fkPurchaseOrderBillNo: 'PO-1',
      enterDate: MS, warehouseName: 'WH1', aggregateAmount: 20, taxAllAmount: 2.3, discountAmount: 0,
      prodAbstract: '入库一', approvedTime: MS, updatedTime: MS, ...options.stockInType,
    },
    {
      key: 'IN-2', billNo: 'IN-2', ...stockInPartner(), enterDate: MS, warehouseName: 'WH1',
      aggregateAmount: 20, taxAllAmount: 2.3, discountAmount: 0, prodAbstract: '入库二',
      approvedTime: MS, updatedTime: MS, ...options.stockInType,
      ...(options.badLink === true ? { fkPurchaseOrderBillNo: 'PO-MISSING' } : {}),
    },
  ];
  const stockLine = (id: string, extra: Row = {}): Row => ({
    id, prodNo: 'I1', quantity: 1, unitPrice: 20, amount: 20, taxRate: 13, tax: 2.3,
    untaxedAmount: 17.7, untaxedPrice: 17.7, recQuantity: 1, remarks: '行备注', ...extra,
  });
  const outPartner = options.supplierFields?.stockOut !== undefined
    ? options.supplierFields.stockOut
    : options.stockOutPartner === 'supplier'
      ? { supplierCode: 'S1' }
      : options.stockOutPartner === 'none'
        ? {}
        : { fkCustomerNo: 'C1' };
  const outRows: Row[] = [{
    key: 'OUT-1', billNo: 'OUT-1', ...outPartner, fkSaleOrderBillNo: 'SO-1', outDate: MS,
    warehouseName: 'WH1', aggregateAmount: 20, taxAllAmount: 2.3, discountAmount: 0,
    prodAbstract: '出库一', approvedTime: MS, updatedTime: MS, ...options.stockOutType,
  }];
  await writeList(root, '采购订单', purchaseRows);
  await writeList(root, '销售订单', salesRows);
  await writeList(root, '入库单', inRows);
  await writeList(root, '出库单', outRows);
  await writeDetails(root, '采购订单明细', [
    [purchaseLine('L-P1', 5, 7, '行备注'.repeat(200))],
    options.missingDetail === true
      ? null
      : [purchaseLine('L-P2A', 5, 5), purchaseLine('L-P2B', 5, 0)],
  ]);
  await writeDetails(root, '销售订单明细', [salesLines(2), salesLines(1)]);
  // 入库两个父单共享同一个旧行 id，必须按父单 + 行序各落一行。
  await writeDetails(root, '入库单明细', options.missingStockInDetail === true
    ? [null, null]
    : [
        [stockLine('SHARED-LINE', options.stockInLineExtra)],
        [stockLine('SHARED-LINE', options.stockInLineExtra)],
      ], options.stockInDetailHead);
  await writeDetails(root, '出库单明细', [[
    stockLine('OUT-LINE', { productCode: 'I1', prodNo: undefined, ...options.stockOutLineExtra }),
  ]]);
  return { root };
}

async function removeFixture(fixture: Fixture): Promise<void> {
  await rm(fixture.root, { recursive: true, force: true });
}

async function run(
  db: Knex | null,
  fixture: Fixture,
  mode: 'plan' | 'dry-run' | 'apply',
  domains?: readonly string[],
): Promise<DocImportReport> {
  const data = loadLegacyDocExport({ dir: fixture.root, domains });
  return await runLegacyDocImport(db, data, { mode, actorId: ACTOR });
}

async function counts(db: Knex, tables: readonly string[]): Promise<Record<string, number>> {
  const result: Record<string, number> = {};
  for (const table of tables) {
    const row = await db(table).count<{ count: string }>('* as count').first();
    result[table] = Number(row?.count ?? 0);
  }
  return result;
}

function patchRequest(body: unknown): RequestInit {
  return {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost',
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify(body),
  };
}

test('plan 与 dry-run 不写任何单据表', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture();
  try {
    const before = await counts(db, [...DOC_TABLES, ...ARCHIVE_TABLES]);
    const plan = await run(null, fixture, 'plan');
    expect(plan.domains).toHaveLength(4);
    expect(plan.domains.find((domain) => domain.domain === 'purchase_order')?.readDocs).toBe(2);
    expect(await counts(db, [...DOC_TABLES, ...ARCHIVE_TABLES])).toEqual(before);
    const dry = await run(db, fixture, 'dry-run');
    expect(dry.domains.find((domain) => domain.domain === 'stock_in')?.lineCount).toBe(2);
    expect(await counts(db, [...DOC_TABLES, ...ARCHIVE_TABLES])).toEqual(before);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('apply：四类单据头 + 明细、旧号、来源列、状态与 doc 对照表', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture();
  try {
    const before = await counts(db, [...DOC_TABLES, ...ARCHIVE_TABLES]);
    const report = await run(db, fixture, 'apply');
    const after = await counts(db, [...DOC_TABLES, ...ARCHIVE_TABLES]);
    expect(after.purchase_orders).toBe(before.purchase_orders + 2);
    expect(after.purchase_order_lines).toBe(before.purchase_order_lines + 3);
    expect(after.sales_orders).toBe(before.sales_orders + 2);
    expect(after.sales_order_lines).toBe(before.sales_order_lines + 2);
    expect(after.stock_docs).toBe(before.stock_docs + 3);
    expect(after.stock_doc_lines).toBe(before.stock_doc_lines + 3);

    const purchases = await db('purchase_orders').select<{ order_no: string; status: string; source_system: string; source_key: string }[]>(
      'order_no', 'status', 'source_system', 'source_key',
    );
    expect(purchases.sort((a, b) => a.order_no.localeCompare(b.order_no))).toEqual([
      { order_no: 'PO-1', status: 'received', source_system: 'legacy', source_key: 'PO-1' },
      { order_no: 'PO-2', status: 'partially_received', source_system: 'legacy', source_key: 'PO-2' },
    ]);
    const purchase = await db('purchase_orders')
      .where({ order_no: 'PO-1' })
      .first<{
        order_date: string;
        supplier_id: string;
        warehouse_id: string;
        tax_included_total: string;
        tax_total: string;
        tax_excluded_total: string;
        discount_amount: string;
        paid_amount: string;
        invoiced_amount: string;
      }>('order_date', 'supplier_id', 'warehouse_id', 'tax_included_total', 'tax_total',
        'tax_excluded_total', 'discount_amount', 'paid_amount', 'invoiced_amount');
    expect(dbDate(purchase?.order_date)).toBe(localDate(MS));
    expect(purchase).toEqual(expect.objectContaining({
      order_date: expect.anything(),
      supplier_id: 'sup-s1',
      warehouse_id: 'wh-doc',
      tax_included_total: '100.0000',
      tax_total: '13.0000',
      tax_excluded_total: '87.0000',
      discount_amount: '0.0000',
      paid_amount: '50.00',
      invoiced_amount: '40.00',
    }));
    const purchaseLine = await db('purchase_order_lines')
      .where({ order_id: (await db('purchase_orders').where({ order_no: 'PO-1' }).first<{ id: string }>('id'))!.id })
      .first<{
        price: string; tax_rate: string; tax_excluded_price: string; tax_excluded_amount: string;
        tax_amount: string; tax_included_amount: string; received_qty: string; note: string;
      }>('price', 'tax_rate', 'tax_excluded_price', 'tax_excluded_amount', 'tax_amount',
        'tax_included_amount', 'received_qty', 'note');
    expect(purchaseLine).toEqual(expect.objectContaining({
      price: '20.0000',
      tax_rate: '13.00',
      tax_excluded_price: '17.7000',
      tax_excluded_amount: '88.5000',
      tax_amount: '11.5000',
      tax_included_amount: '100.0000',
      received_qty: '7.0000',
      note: expect.stringMatching(/^行备注/u),
    }));
    expect((purchaseLine?.note ?? '').length).toBe(500);

    const sales = await db('sales_orders').select<{ order_no: string; status: string; tax_included_total: string; tax_total: string; tax_excluded_total: string }[]>(
      'order_no', 'status', 'tax_included_total', 'tax_total', 'tax_excluded_total',
    );
    expect(sales.sort((a, b) => a.order_no.localeCompare(b.order_no))).toEqual([
      { order_no: 'SO-1', status: 'shipped', tax_included_total: '40.0000', tax_total: '5.2000', tax_excluded_total: '34.8000' },
      { order_no: 'SO-2', status: 'partially_shipped', tax_included_total: '80.0000', tax_total: '10.4000', tax_excluded_total: '69.6000' },
    ]);
    const docs = await db('stock_docs').select<{ doc_no: string; doc_type: string; reason: string; status: string; source_key: string; partner_id: string | null; doc_date: string }[]>(
      'doc_no', 'doc_type', 'reason', 'status', 'source_key', 'partner_id', 'doc_date',
    );
    expect(docs.sort((a, b) => a.doc_no.localeCompare(b.doc_no))).toEqual([
      { doc_no: 'IN-1', doc_type: 'in', reason: 'purchase_receipt', status: 'posted', source_key: 'IN-1', partner_id: 'sup-s1', doc_date: expect.anything() },
      { doc_no: 'IN-2', doc_type: 'in', reason: 'other_in', status: 'posted', source_key: 'IN-2', partner_id: 'sup-s1', doc_date: expect.anything() },
      { doc_no: 'OUT-1', doc_type: 'out', reason: 'sales_issue', status: 'posted', source_key: 'OUT-1', partner_id: 'cus-c1', doc_date: expect.anything() },
    ]);
    const lineWarehouses = await db('stock_doc_lines').select<{ warehouse_id: string }[]>('warehouse_id');
    expect(new Set(lineWarehouses.map((line) => line.warehouse_id))).toEqual(new Set(['wh-doc']));

    for (const doc of docs) expect(dbDate(doc.doc_date)).toBe(localDate(MS));

    // 入库两个父单共享旧行 id：两行都要在，按父单 + 行序。
    const inDocs = await db('stock_docs').where({ doc_type: 'in' }).select<{ id: string }[]>('id');
    const inLines = await db('stock_doc_lines').whereIn('doc_id', inDocs.map((doc) => doc.id));
    expect(inLines).toHaveLength(2);
    expect(new Set(inLines.map((line) => (line as { item_id: string }).item_id)).size).toBe(1);

    const mappings = await db('legacy_code_mappings').where({ domain: 'doc' }).select<{ legacy_key: string; new_code: string }[]>(
      'legacy_key', 'new_code',
    );
    expect(mappings).toHaveLength(7);
    expect(mappings.map((row) => row.legacy_key).sort()).toEqual([
      'purchase_order:PO-1', 'purchase_order:PO-2',
      'sales_order:SO-1', 'sales_order:SO-2',
      'stock_in:IN-1', 'stock_in:IN-2', 'stock_out:OUT-1',
    ]);
    expect(report.domains.every((domain) => domain.errorCount === 0)).toBe(true);
    const warnings = await db('legacy_import_issues')
      .whereIn('reason', ['LEGACY_QTY_OVERFLOW', 'LEGACY_VALUE_TRUNCATED'])
      .select<{ reason: string }[]>('reason');
    expect(warnings.map((row) => row.reason).sort()).toEqual(['LEGACY_QTY_OVERFLOW', 'LEGACY_VALUE_TRUNCATED']);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('apply 两遍：第二遍不新增单据与行', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture();
  try {
    await run(db, fixture, 'apply');
    const afterFirst = await counts(db, [...DOC_TABLES, ...ARCHIVE_TABLES]);
    const linksFirst = await db('legacy_doc_links').count<{ count: string }>('* as count').first();
    const second = await run(db, fixture, 'apply');
    expect(await counts(db, [...DOC_TABLES, ...ARCHIVE_TABLES])).toEqual(afterFirst);
    const linksSecond = await db('legacy_doc_links').count<{ count: string }>('* as count').first();
    expect(linksSecond).toEqual(linksFirst);
    expect(Number(linksFirst?.count ?? 0)).toBe(2);
    expect(second.domains.every((domain) => domain.wouldCreate === 0)).toBe(true);
    expect(second.domains.every((domain) => domain.errorCount === 0)).toBe(true);
    const phases = await db('legacy_import_batches').select<{ phase: string }[]>('phase');
    expect(phases.every((batch) => batch.phase === 'completed')).toBe(true);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('明细未导出：单据头照迁、行进 issues；再导带明细的批时补行、头不重建', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const firstFixture = await writeFixture({ missingDetail: true });
  const secondFixture = await writeFixture();
  try {
    const first = await run(db, firstFixture, 'apply', ['purchase_order']);
    const orders = await db('purchase_orders').select<{ id: string; order_no: string }[]>('id', 'order_no');
    expect(orders.map((order) => order.order_no).sort()).toEqual(['PO-1', 'PO-2']);
    expect(await db('purchase_order_lines').count<{ count: string }>('* as count').first()).toEqual({ count: '1' });
    const issues = await db('legacy_import_issues').where({ reason: 'LEGACY_DOC_LINES_MISSING' }).select<{ source_key: string }[]>('source_key');
    expect(issues).toHaveLength(1);
    expect(first.domains[0]?.errorCount).toBe(0);
    const headId = orders.find((order) => order.order_no === 'PO-2')!.id;

    const second = await run(db, secondFixture, 'apply', ['purchase_order']);
    const afterOrders = await db('purchase_orders').select<{ id: string; order_no: string }[]>('id', 'order_no');
    expect(afterOrders).toHaveLength(2);
    expect(afterOrders.find((order) => order.order_no === 'PO-2')!.id).toBe(headId);
    expect(await db('purchase_order_lines').count<{ count: string }>('* as count').first()).toEqual({ count: '3' });
    const remaining = await db('legacy_import_issues').where({ reason: 'LEGACY_DOC_LINES_MISSING' }).select('id');
    expect(remaining).toHaveLength(0);
    expect(second.domains[0]?.errorCount).toBe(0);
  } finally {
    await removeFixture(firstFixture);
    await removeFixture(secondFixture);
  }
}, TIMEOUT);

test('行仓库解析不到回退单头；解析得到用行仓库', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({
    stockInLineExtra: { enterWarehouseCode: 'RK-20261201-0001' },
    stockOutLineExtra: { outWarehouseCode: 'WH2' },
  });
  try {
    const report = await run(db, fixture, 'apply', ['stock_in', 'stock_out']);
    expect(report.domains.every((domain) => domain.errorCount === 0)).toBe(true);

    const lines = await db('stock_doc_lines as l')
      .join('stock_docs as d', 'd.id', 'l.doc_id')
      .orderBy('d.doc_no', 'asc')
      .select<{ doc_no: string; warehouse_id: string | null }[]>('d.doc_no', 'l.warehouse_id');
    expect(lines.filter((line) => line.doc_no.startsWith('IN-'))).toEqual([
      { doc_no: 'IN-1', warehouse_id: 'wh-doc' },
      { doc_no: 'IN-2', warehouse_id: 'wh-doc' },
    ]);
    expect(lines.filter((line) => line.doc_no === 'OUT-1')).toEqual([
      { doc_no: 'OUT-1', warehouse_id: 'wh-doc-2' },
    ]);

    const optional = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_OPTIONAL_REF_NOT_FOUND', field: 'warehouseCode' })
      .select<{ id: string; legacy_value: string | null }[]>('id', 'legacy_value');
    expect(optional).toHaveLength(2);
    expect(optional.every((issue) => issue.legacy_value === null)).toBe(true);
    const blocking = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_REF_NOT_FOUND', field: 'warehouseCode' })
      .select('id');
    expect(blocking).toHaveLength(0);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('补行路径同样回退单头仓库', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const firstFixture = await writeFixture({ missingStockInDetail: true });
  const secondFixture = await writeFixture({
    stockInLineExtra: { enterWarehouseCode: 'RK-20261201-0001' },
    stockInDetailHead: { warehouseName: 'WH2' },
  });
  try {
    await run(db, firstFixture, 'apply', ['stock_in']);
    expect(await db('stock_doc_lines').count<{ count: string }>('* as count').first()).toEqual({ count: '0' });
    const report = await run(db, secondFixture, 'apply', ['stock_in']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const lines = await db('stock_doc_lines as l')
      .join('stock_docs as d', 'd.id', 'l.doc_id')
      .orderBy('d.doc_no', 'asc')
      .select<{ doc_no: string; warehouse_id: string | null }[]>('d.doc_no', 'l.warehouse_id');
    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.warehouse_id === 'wh-doc-2')).toBe(true);
    const optional = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_OPTIONAL_REF_NOT_FOUND', field: 'warehouseCode' })
      .select<{ id: string; legacy_value: string | null }[]>('id', 'legacy_value');
    expect(optional).toHaveLength(2);
    expect(optional.every((issue) => issue.legacy_value === null)).toBe(true);
  } finally {
    await removeFixture(firstFixture);
    await removeFixture(secondFixture);
  }
}, TIMEOUT);

test('补行时行值是真仓库编码：用行仓库', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const firstFixture = await writeFixture({ missingStockInDetail: true });
  const secondFixture = await writeFixture({
    stockInLineExtra: { enterWarehouseCode: 'WH2' },
  });
  try {
    await run(db, firstFixture, 'apply', ['stock_in']);
    const report = await run(db, secondFixture, 'apply', ['stock_in']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const lines = await db('stock_doc_lines').select<{ warehouse_id: string | null }[]>('warehouse_id');
    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.warehouse_id === 'wh-doc-2')).toBe(true);
    const optional = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_OPTIONAL_REF_NOT_FOUND', field: 'warehouseCode' })
      .select('id');
    expect(optional).toHaveLength(0);
  } finally {
    await removeFixture(firstFixture);
    await removeFixture(secondFixture);
  }
}, TIMEOUT);

test('入库单只有 customerCode：按客户解析并落客户往来', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({
    stockInPartner: 'customer',
    stockInType: { billType: 1, enterType: '1' },
  });
  try {
    const report = await run(db, fixture, 'apply', ['stock_in']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const docs = await db('stock_docs')
      .orderBy('doc_no', 'asc')
      .select<{ doc_no: string; partner_id: string | null; reason: string }[]>('doc_no', 'partner_id', 'reason');
    expect(docs).toEqual([
      { doc_no: 'IN-1', partner_id: 'cus-c1', reason: 'sales_return' },
      { doc_no: 'IN-2', partner_id: 'cus-c1', reason: 'sales_return' },
    ]);
    const missing = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_REF_NOT_FOUND' })
      .select('id');
    expect(missing).toHaveLength(0);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('入库单两侧都有：按单据类型走供应商', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({
    stockInPartner: 'both',
    stockInType: { billType: 0, enterType: '0' },
  });
  try {
    const report = await run(db, fixture, 'apply', ['stock_in']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const docs = await db('stock_docs')
      .orderBy('doc_no', 'asc')
      .select<{ doc_no: string; partner_id: string | null; reason: string }[]>('doc_no', 'partner_id', 'reason');
    expect(docs).toEqual([
      { doc_no: 'IN-1', partner_id: 'sup-s1', reason: 'purchase_receipt' },
      { doc_no: 'IN-2', partner_id: 'sup-s1', reason: 'purchase_receipt' },
    ]);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('入库单两侧都没有：不阻塞，往来为空并按类型落 reason', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({
    stockInPartner: 'none',
    stockInType: { billType: 5, enterType: '5' },
  });
  try {
    const report = await run(db, fixture, 'apply', ['stock_in']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const docs = await db('stock_docs')
      .orderBy('doc_no', 'asc')
      .select<{ doc_no: string; partner_id: string | null; reason: string }[]>('doc_no', 'partner_id', 'reason');
    expect(docs).toEqual([
      { doc_no: 'IN-1', partner_id: null, reason: 'production_receipt' },
      { doc_no: 'IN-2', partner_id: null, reason: 'production_receipt' },
    ]);
    const blocking = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_REQUIRED_EMPTY' })
      .select('id');
    expect(blocking).toHaveLength(0);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('入库类型查不到：落 other_in 并记非阻塞 issue', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({
    stockInPartner: 'none',
    stockInType: { billType: 1, enterType: '1' },
  });
  try {
    const report = await run(db, fixture, 'apply', ['stock_in']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const docs = await db('stock_docs')
      .orderBy('doc_no', 'asc')
      .select<{ doc_no: string; partner_id: string | null; reason: string }[]>('doc_no', 'partner_id', 'reason');
    expect(docs).toEqual([
      { doc_no: 'IN-1', partner_id: null, reason: 'other_in' },
      { doc_no: 'IN-2', partner_id: null, reason: 'other_in' },
    ]);
    const issues = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_VALUE_UNMAPPED', field: 'enterType' })
      .select('id');
    expect(issues).toHaveLength(2);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('出库单 customerCode 为空：不阻塞，往来为空并按类型落 reason', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({
    stockOutPartner: 'none',
    stockOutType: { billType: 0, outType: 'node.inventory.out.outTypeOption1' },
  });
  try {
    const report = await run(db, fixture, 'apply', ['stock_out']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const doc = await db('stock_docs').first<{ partner_id: string | null; reason: string }>('partner_id', 'reason');
    expect(doc).toEqual({ partner_id: null, reason: 'internal_use' });
    const blocking = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_REQUIRED_EMPTY' })
      .select('id');
    expect(blocking).toHaveLength(0);
    const conflict = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_VALUE_CONFLICT' })
      .select('id');
    expect(conflict).toHaveLength(0);
    expect(report.issues.some((entry) => entry.code === 'LEGACY_VALUE_CONFLICT')).toBe(false);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('出库单只有 supplierCode：与迁移前一致，按供应商解析', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({ stockOutPartner: 'supplier' });
  try {
    const report = await run(db, fixture, 'apply', ['stock_out']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const doc = await db('stock_docs').first<{ partner_id: string | null; reason: string }>('partner_id', 'reason');
    expect(doc).toEqual({ partner_id: 'sup-s1', reason: 'purchase_return' });
    expect(report.issues.some((entry) => entry.code === 'LEGACY_VALUE_CONFLICT')).toBe(false);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('出库单只有 fkSupplierNo：按供应商解析并挂往来', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({
    stockOutPartner: 'none',
    stockOutType: { billType: 3, outType: 'node.inventory.out.outTypeOption4' },
    supplierFields: { stockOut: { fkSupplierNo: 'S1' } },
  });
  try {
    const report = await run(db, fixture, 'apply', ['stock_out']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const doc = await db('stock_docs').first<{ partner_id: string | null; reason: string }>('partner_id', 'reason');
    expect(doc).toEqual({ partner_id: 'sup-s1', reason: 'purchase_return' });
    expect(report.issues.some((entry) => entry.code === 'LEGACY_VALUE_CONFLICT')).toBe(false);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('出库单两个供应商字段一致：正常挂供应商，不记冲突', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({
    stockOutPartner: 'none',
    supplierFields: { stockOut: { supplierCode: 'S1', fkSupplierNo: 'S1' } },
  });
  try {
    const report = await run(db, fixture, 'apply', ['stock_out']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const doc = await db('stock_docs').first<{ partner_id: string | null; reason: string }>('partner_id', 'reason');
    expect(doc).toEqual({ partner_id: 'sup-s1', reason: 'purchase_return' });
    const conflict = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_VALUE_CONFLICT' })
      .select('id');
    expect(conflict).toHaveLength(0);
    expect(report.issues.some((entry) => entry.code === 'LEGACY_VALUE_CONFLICT')).toBe(false);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('出库单两个供应商字段不一致：以 supplierCode 为准，报告记冲突', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const now = new Date('2026-01-01T00:00:00.000Z');
  await db('business_entities').insert({
    id: 'entity-s2', name: '测试供应商二', entity_type: 'company', created_at: now, updated_at: now,
  }).onConflict('id').ignore();
  await db('suppliers').insert({
    id: 'sup-s2', entity_id: 'entity-s2', code: 'S2', status: 'active', created_at: now, updated_at: now,
  }).onConflict('code').ignore();
  const fixture = await writeFixture({
    stockOutPartner: 'none',
    stockOutType: { billType: 3, outType: 'node.inventory.out.outTypeOption4' },
    supplierFields: { stockOut: { supplierCode: 'S1', fkSupplierNo: 'S2' } },
  });
  try {
    const report = await run(db, fixture, 'apply', ['stock_out']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const doc = await db('stock_docs').first<{ partner_id: string | null; reason: string }>('partner_id', 'reason');
    expect(doc).toEqual({ partner_id: 'sup-s1', reason: 'purchase_return' });
    const conflicts = report.issues.filter((entry) => entry.code === 'LEGACY_VALUE_CONFLICT');
    expect(conflicts).toEqual([expect.objectContaining({ sourceKey: 'OUT-1', field: 'supplierCode' })]);
    const rows = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_VALUE_CONFLICT' })
      .select<{ source_key: string; field: string }[]>('source_key', 'field');
    expect(rows).toEqual([{ source_key: 'OUT-1', field: 'supplierCode' }]);
    // 冲突是非阻塞问题：单据照常落库，批次完成。
    const completed = await db('legacy_import_batches').where({ phase: 'completed' }).select('id');
    expect(completed.length).toBeGreaterThan(0);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('采购订单只有 fkSupplierNo：按供应商解析', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({ supplierFields: { purchaseOrder: { fkSupplierNo: 'S1' } } });
  try {
    const report = await run(db, fixture, 'apply', ['purchase_order']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const orders = await db('purchase_orders')
      .orderBy('order_no', 'asc')
      .select<{ order_no: string; supplier_id: string | null }[]>('order_no', 'supplier_id');
    expect(orders).toEqual([
      { order_no: 'PO-1', supplier_id: 'sup-s1' },
      { order_no: 'PO-2', supplier_id: 'sup-s1' },
    ]);
    expect(report.issues.some((entry) => entry.code === 'LEGACY_VALUE_CONFLICT')).toBe(false);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('入库单只有 fkSupplierNo：按供应商解析', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({
    supplierFields: { stockIn: { fkSupplierNo: 'S1' } },
    stockInType: { billType: 0, enterType: '0' },
  });
  try {
    const report = await run(db, fixture, 'apply', ['stock_in']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const docs = await db('stock_docs')
      .orderBy('doc_no', 'asc')
      .select<{ doc_no: string; partner_id: string | null; reason: string }[]>('doc_no', 'partner_id', 'reason');
    expect(docs).toEqual([
      { doc_no: 'IN-1', partner_id: 'sup-s1', reason: 'purchase_receipt' },
      { doc_no: 'IN-2', partner_id: 'sup-s1', reason: 'purchase_receipt' },
    ]);
    expect(report.issues.some((entry) => entry.code === 'LEGACY_VALUE_CONFLICT')).toBe(false);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('入库 option2（其他入库）：落 other_in，不再记 LEGACY_VALUE_UNMAPPED', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({
    stockInPartner: 'none',
    stockInType: { billType: 1, enterType: 'node.inventory.in.enterTypeOption2' },
  });
  try {
    const report = await run(db, fixture, 'apply', ['stock_in']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const docs = await db('stock_docs')
      .orderBy('doc_no', 'asc')
      .select<{ doc_no: string; partner_id: string | null; reason: string }[]>('doc_no', 'partner_id', 'reason');
    expect(docs).toEqual([
      { doc_no: 'IN-1', partner_id: null, reason: 'other_in' },
      { doc_no: 'IN-2', partner_id: null, reason: 'other_in' },
    ]);
    const issues = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_VALUE_UNMAPPED', field: 'enterType' })
      .select('id');
    expect(issues).toHaveLength(0);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('出库 option6（其他出库）：落 other_out，不再记 LEGACY_VALUE_UNMAPPED', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({
    stockOutPartner: 'none',
    stockOutType: { billType: 4, outType: 'node.inventory.out.outTypeOption6' },
  });
  try {
    const report = await run(db, fixture, 'apply', ['stock_out']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const doc = await db('stock_docs').first<{ partner_id: string | null; reason: string }>('partner_id', 'reason');
    expect(doc).toEqual({ partner_id: null, reason: 'other_out' });
    const issues = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_VALUE_UNMAPPED', field: 'outType' })
      .select('id');
    expect(issues).toHaveLength(0);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('出库 option4（采购退货）：落 purchase_return，直落档案不改库存，完结后只读', async ({ connection, testApp }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({
    stockOutPartner: 'none',
    stockOutType: { billType: 3, outType: 'node.inventory.out.outTypeOption4' },
  });
  try {
    const before = await counts(db, ['stock_balances', 'stock_transactions']);
    const report = await run(db, fixture, 'apply', ['stock_out']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const doc = await db('stock_docs').first<{
      id: string; reason: string; status: string; source_type: string | null; source_id: string | null;
    }>('id', 'reason', 'status', 'source_type', 'source_id');
    expect(doc).toEqual(expect.objectContaining({
      reason: 'purchase_return', status: 'posted', source_type: null, source_id: null,
    }));
    // 迁入的是历史档案：导入器直接写 stock_docs，不生成库存余额与流水。
    expect(await counts(db, ['stock_balances', 'stock_transactions'])).toEqual(before);
    const issues = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_VALUE_UNMAPPED', field: 'outType' })
      .select('id');
    expect(issues).toHaveLength(0);

    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const list = await admin.fetch('/stock-docs?q=OUT-1&page=1&pageSize=20', { method: 'GET' });
    expect(list.status).toBe(200);
    const listBody = await list.json() as { items: { docNo: string; reason: string }[] };
    expect(listBody.items).toContainEqual(expect.objectContaining({ docNo: 'OUT-1', reason: 'purchase_return' }));

    const detail = await admin.fetch(`/stock-docs/${doc!.id}`, { method: 'GET' });
    expect(detail.status).toBe(200);
    const detailBody = await detail.json() as {
      docNo: string; reason: string; sourceType: string | null; sourceId: string | null; lines: unknown[];
    };
    expect(detailBody).toEqual(expect.objectContaining({
      docNo: 'OUT-1', reason: 'purchase_return', sourceType: null, sourceId: null,
    }));
    expect(detailBody.lines).toHaveLength(1);

    const patched = await admin.fetch(`/stock-docs/${doc!.id}`, patchRequest({ remark: 'x' }));
    expect(patched.status).toBe(403);
    const patchBody = await patched.json() as { error?: { reason?: string } };
    expect(patchBody.error?.reason).toBe('LEGACY_DOCUMENT_READONLY');
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('出库类型查不到：落 other_out 并记非阻塞 issue', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({
    stockOutPartner: 'none',
    stockOutType: { billType: 9, outType: 'node.inventory.out.outTypeOption9' },
  });
  try {
    const report = await run(db, fixture, 'apply', ['stock_out']);
    expect(report.domains[0]?.errorCount).toBe(0);
    const doc = await db('stock_docs').first<{ partner_id: string | null; reason: string }>('partner_id', 'reason');
    expect(doc).toEqual({ partner_id: null, reason: 'other_out' });
    const issues = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_VALUE_UNMAPPED', field: 'outType' })
      .select('id');
    expect(issues).toHaveLength(1);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('物料引用对不上：该单据域整批回滚，issues 有旧键与原因码', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({ badItem: true });
  try {
    const before = await counts(db, DOC_TABLES);
    const report = await run(db, fixture, 'apply', ['purchase_order']);
    expect(await counts(db, DOC_TABLES)).toEqual(before);
    const mappings = await db('legacy_code_mappings').where({ domain: 'doc' }).count<{ count: string }>('* as count').first();
    expect(Number(mappings?.count ?? 0)).toBe(0);
    expect(report.domains[0]?.errorCount).toBeGreaterThan(0);
    const issues = await db('legacy_import_issues').where({ reason: 'LEGACY_REF_NOT_FOUND' }).select<{ source_key: string }[]>('source_key');
    expect(issues.length).toBeGreaterThan(0);
    const failed = await db('legacy_import_batches').where({ phase: 'failed' }).first('id');
    expect(failed).toBeDefined();
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('关联边：采购→入库、销售→出库按旧关联字段落 legacy_doc_links', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture();
  try {
    const report = await run(db, fixture, 'apply');
    expect(report.linkEdges).toBe(2);
    const links = await db('legacy_doc_links')
      .select<{ from_domain: string; from_source_key: string; to_domain: string; to_source_key: string; relation: string }[]>(
        'from_domain', 'from_source_key', 'to_domain', 'to_source_key', 'relation',
      );
    expect(links.sort((a, b) => a.to_source_key.localeCompare(b.to_source_key))).toEqual([
      { from_domain: 'purchase_order', from_source_key: 'PO-1', to_domain: 'stock_in', to_source_key: 'IN-1', relation: 'order_to_inbound' },
      { from_domain: 'sales_order', from_source_key: 'SO-1', to_domain: 'stock_out', to_source_key: 'OUT-1', relation: 'order_to_outbound' },
    ]);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('关联边一端找不到：边不落库、进 issues，单据照迁', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture({ badLink: true });
  try {
    const report = await run(db, fixture, 'apply');
    expect(report.linkEdges).toBe(2);
    const links = await db('legacy_doc_links').select('id');
    expect(links).toHaveLength(2);
    const issues = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_LINK_ENDPOINT_MISSING' })
      .select<{ source_key: string; field: string }[]>('source_key', 'field');
    expect(issues).toEqual([{ source_key: 'stock_in:IN-2', field: 'fkPurchaseOrderBillNo' }]);
    const docs = await db('stock_docs').count<{ count: string }>('* as count').first();
    expect(Number(docs?.count ?? 0)).toBe(3);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('旧单号可搜：采购列表与出入库列表的 q 命中旧号', async ({ connection, testApp }) => {
  const db = await connection.client<Knex>();
  await seedReferences(db);
  const fixture = await writeFixture();
  try {
    await run(db, fixture, 'apply');
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const purchases = await admin.fetch('/purchase-orders?q=PO-1&page=1&pageSize=20', { method: 'GET' });
    expect(purchases.status).toBe(200);
    const purchaseBody = await purchases.json() as { items: { orderNo: string }[] };
    expect(purchaseBody.items.some((row) => row.orderNo === 'PO-1')).toBe(true);

    const sales = await admin.fetch('/sales-orders?q=SO-1&page=1&pageSize=20', { method: 'GET' });
    expect(sales.status).toBe(200);
    const salesBody = await sales.json() as { items: { orderNo: string }[] };
    expect(salesBody.items.some((row) => row.orderNo === 'SO-1')).toBe(true);

    const stocks = await admin.fetch('/stock-docs?q=IN-1&page=1&pageSize=20', { method: 'GET' });
    expect(stocks.status).toBe(200);
    const stockBody = await stocks.json() as { items: { docNo: string }[] };
    expect(stockBody.items.some((row) => row.docNo === 'IN-1')).toBe(true);

    const outs = await admin.fetch('/stock-docs?q=OUT-1&page=1&pageSize=20', { method: 'GET' });
    expect(outs.status).toBe(200);
    const outBody = await outs.json() as { items: { docNo: string }[] };
    expect(outBody.items.some((row) => row.docNo === 'OUT-1')).toBe(true);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);
