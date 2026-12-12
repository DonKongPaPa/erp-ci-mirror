// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createPartner, createWarehouse, unique, type Row } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-SAL-007 / RS-PUR-017 / RS-INV-006 / RS-SAL-032：
 * 解析行预览（物料编码 → id、仓库编码 → id）与报价单整单导入。
 * 真 Postgres、root 会话；数据全部编造，模板内容按样例文件的口径写。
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
const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const upload = (text: string, name = 'rows.csv'): RequestInit => {
  const form = new FormData();
  form.append('file', new Blob([text], { type: 'text/csv' }), name);
  return { method: 'POST', headers: { origin: ORIGIN }, body: form };
};
const csv = (
  headers: readonly string[],
  rows: readonly (readonly (string | number | null)[])[],
): string => {
  const cell = (value: string | number | null): string => {
    const text = value === null ? '' : String(value);
    return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return [headers.map(cell).join(','), ...rows.map((row) => row.map(cell).join(','))].join('\r\n');
};

interface Issue {
  row: number;
  code: string;
  message: string;
}
interface PreviewRow {
  row: number;
  values: Record<string, string>;
  ids: Record<string, string>;
  issues: Issue[];
}
interface Parsed {
  token?: string;
  rowCount?: number;
  headers?: string[];
  issues?: Issue[];
  preview?: {
    rows: PreviewRow[];
    items: { id: string; code: string; name: string; spec: string | null; unitCode: string; status: string }[];
    warehouses: { id: string; code: string; name: string; status: string }[];
  };
  error?: { reason?: string; metadata?: Record<string, unknown> };
  wouldCreate?: number;
  errorCount?: number;
}
const bodyOf = async (response: Response): Promise<Parsed> =>
  (await response.json()) as Parsed;

const ORDER_LINE_HEADERS = ['itemCode', 'qty', 'price', 'taxRate', 'deliveryDate', 'note'] as const;
const STOCK_LINE_HEADERS = ['itemCode', 'warehouseCode', 'qty', 'batchNo', 'taxRate', 'note'] as const;
const QUOTATION_HEADERS = [
  'docNo', 'customerCode', 'quoteDate', 'validUntil', 'warehouseCode',
  'itemCode', 'qty', 'price', 'taxRate', 'deliveryDate', 'note',
] as const;

interface Fixture {
  readonly itemId: string;
  readonly itemCode: string;
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly customerId: string;
  readonly customerCode: string;
}

async function fixture(
  admin: TestSession,
  connection: DatabaseConnection,
): Promise<Fixture> {
  const warehouse = await createWarehouse(admin);
  const customer = await createPartner(admin, { isCustomer: true });
  const itemId = await createItem(connection);
  const item = (await connection.repository<Row>('items').findOne({
    filter: { id: itemId },
  })) as Row;
  expect(item.code).toBeTruthy();
  return {
    itemId,
    itemCode: String(item.code),
    warehouseId: String(warehouse.id),
    warehouseCode: String(warehouse.code),
    customerId: String(customer.id),
    customerCode: String(customer.code),
  };
}

async function parsePreview(
  admin: TestSession,
  kind: string,
  text: string,
): Promise<{ response: Response; body: Parsed }> {
  const response = await admin.fetch(
    `/imports/${kind}/parse?preview=true`,
    upload(text, `${kind}.csv`),
  );
  return { response, body: await bodyOf(response) };
}

test('RS-SAL-007 / RS-PUR-017: 订单明细预览回行号、值、解析后的物料 id', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const data = await fixture(admin, connection);

  const { response, body } = await parsePreview(admin, 'salesOrderLines', csv(ORDER_LINE_HEADERS, [
    [data.itemCode, '5', '12.5', '13', '2026-12-10', '样例备注'],
  ]));
  expect(response.status).toBe(201);
  expect(body.token).toEqual(expect.any(String));
  expect(body.headers).toEqual([...ORDER_LINE_HEADERS]);
  expect(body.rowCount).toBe(1);
  const preview = body.preview;
  expect(preview).toBeTruthy();
  expect(preview!.rows).toHaveLength(1);
  expect(preview!.rows[0]).toMatchObject({
    row: 2,
    values: {
      itemCode: data.itemCode,
      qty: '5',
      price: '12.5',
      taxRate: '13',
      deliveryDate: '2026-12-10',
      note: '样例备注',
    },
    ids: { itemId: data.itemId },
    issues: [],
  });
  expect(preview!.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: data.itemId, code: data.itemCode }),
  ]));
  // 只解析、不落库：订单与报价单都没有新增。
  const orders = await connection.repository<Row>('salesOrders').findMany({});
  const purchases = await connection.repository<Row>('purchaseOrders').findMany({});
  expect(orders.some((row) => row.remark === '样例备注')).toBe(false);
  expect(purchases.some((row) => row.remark === '样例备注')).toBe(false);
});

test('RS-SAL-007 / RS-PUR-017: 订单明细预览逐行报出物料编码、数量、税率、交期与备注的错误', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const data = await fixture(admin, connection);

  const { response, body } = await parsePreview(admin, 'salesOrderLines', csv(ORDER_LINE_HEADERS, [
    ['NO-SUCH-ITEM', '2', '', '', '', ''],
    [data.itemCode, '0', '', '', '', ''],
    [data.itemCode, '2', 'abc', '', '', ''],
    [data.itemCode, '2', '', '101', '', ''],
    [data.itemCode, '2', '', '', '2026-13-40', ''],
    [data.itemCode, '2', '', '', '', 'x'.repeat(501)],
  ]));
  expect(response.status).toBe(201);
  const rows = body.preview!.rows;
  expect(rows.map((row) => row.row)).toEqual([2, 3, 4, 5, 6, 7]);
  const messagesOf = (index: number): string[] =>
    rows[index]!.issues.map((entry) => entry.message);
  expect(rows[0]?.issues.map((entry) => entry.code)).toEqual(['IMPORT_VALUE_INVALID']);
  expect(messagesOf(0).some((message) => message.includes('itemCode'))).toBe(true);
  expect(rows[0]?.ids).toEqual({});
  expect(messagesOf(1).some((message) => message.includes('qty'))).toBe(true);
  expect(messagesOf(2).some((message) => message.includes('price'))).toBe(true);
  expect(messagesOf(3).some((message) => message.includes('taxRate'))).toBe(true);
  expect(messagesOf(4).some((message) => message.includes('deliveryDate'))).toBe(true);
  expect(messagesOf(5).some((message) => message.includes('note'))).toBe(true);
  // 编码解析不出来时没有 id，客户端不能拿半成品去填明细。
  expect(rows[0]?.ids).toEqual({});
});

test('RS-INV-006: 入库明细预览把物料编码与仓库编码都解析成 id', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const data = await fixture(admin, connection);

  const { response, body } = await parsePreview(admin, 'stockDocLines', csv(STOCK_LINE_HEADERS, [
    [data.itemCode, data.warehouseCode, '3', 'B-1', '13', '入库备注'],
    [data.itemCode, 'NO-SUCH-WH', '3', '', '', ''],
    [data.itemCode, data.warehouseCode, '0', '', '', ''],
  ]));
  expect(response.status).toBe(201);
  const rows = body.preview!.rows;
  expect(rows[0]).toMatchObject({
    row: 2,
    ids: { itemId: data.itemId, warehouseId: data.warehouseId },
    issues: [],
  });
  expect(rows[0]?.values).toMatchObject({ batchNo: 'B-1', note: '入库备注' });
  expect(rows[1]?.issues[0]?.message).toContain('warehouseCode');
  expect(rows[1]?.ids).toEqual({ itemId: data.itemId });
  expect(rows[2]?.issues[0]?.message).toContain('qty');
  expect(body.preview!.warehouses).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: data.warehouseId, code: data.warehouseCode }),
  ]));
});

test('预览种类只能走 preview=true；整单种类不接受 preview，行种类不走整单通道', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  // 行种类没有 token 可提交，整单通道一律 404。
  const noPreview = await admin.fetch('/imports/salesOrderLines/parse', upload(
    csv(ORDER_LINE_HEADERS, [['X', '1', '', '', '', '']]),
  ));
  expect(noPreview.status).toBe(404);
  expect((await bodyOf(noPreview)).error?.reason).toBe('IMPORT_KIND_INVALID');
  const dryRun = await admin.fetch('/imports/salesOrderLines/dry-run', json({ token: randomUUID() }));
  expect(dryRun.status).toBe(404);
  // preview 只对行种类有意义：整单种类带 preview 也按种类不许。
  const wrongKind = await admin.fetch(
    '/imports/items/parse?preview=true',
    upload(csv(['name', 'unitCode'], [['样例', 'PCS']])),
  );
  expect(wrongKind.status).toBe(404);
  expect((await bodyOf(wrongKind)).error?.reason).toBe('IMPORT_KIND_INVALID');
});

test('RS-SAL-032: quotations 一行一张草稿报价单，模板内容落库一致', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const data = await fixture(admin, connection);
  const docNo = unique('QT-LEGACY');
  const remark = unique('导入报价');

  const parsed = await admin.fetch('/imports/quotations/parse', upload(csv(QUOTATION_HEADERS, [[
    docNo, data.customerCode, '2026-12-01', '2026-12-31', data.warehouseCode,
    data.itemCode, '3', '113', '13', '2026-12-20', remark,
  ]]), 'quotations.csv'));
  const parsedBody = await bodyOf(parsed);
  expect(parsed.status).toBe(201);
  const token = String(parsedBody.token);

  const tried = await admin.fetch('/imports/quotations/dry-run', json({ token }));
  const triedBody = await bodyOf(tried);
  expect(tried.status).toBe(200);
  expect(triedBody.wouldCreate).toBe(1);
  expect(triedBody.errorCount).toBe(0);
  const before = (await connection.repository<Row>('quotations').findMany({})).length;

  const done = await admin.fetch('/imports/quotations/commit', json({ token, mode: 'skip' }));
  const doneBody = await bodyOf(done);
  expect(done.status).toBe(201);
  expect(doneBody.wouldCreate).toBe(1);
  const after = (await connection.repository<Row>('quotations').findMany({})).length;
  expect(after).toBe(before + 1);

  const header = (await connection.repository<Row>('quotations').findMany({}))
    .find((row) => String(row.remark ?? '').includes(remark));
  expect(header).toBeTruthy();
  // 模板字段逐项落库；docNo 只作文件内判重与备注回查，单号仍走发号器。
  expect(header).toMatchObject({
    status: 'draft',
    customerId: data.customerId,
    warehouseId: data.warehouseId,
    remark: expect.stringContaining(docNo),
  });
  const dayOf = (value: unknown): string =>
    value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  expect(dayOf(header!.quoteDate)).toBe('2026-12-01');
  expect(dayOf(header!.validUntil)).toBe('2026-12-31');
  expect(String(header!.docNo)).not.toBe(docNo);
  const lines = await connection.repository<Row>('quotationLines').findMany({
    filter: { quotationId: header!.id },
  });
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    itemId: data.itemId,
    deliveryDate: '2026-12-20',
  });
  // 库里的 decimal 列按字符串读回；逐个换算再比，避免把 '3.0000' 当数字。
  expect(Number(lines[0]!.qty)).toBe(3);
  expect(Number(lines[0]!.price)).toBe(113);
  expect(Number(lines[0]!.taxRate)).toBe(13);
  expect(Number(header!.taxIncludedTotal)).toBe(339);
  expect(Number(header!.taxExcludedTotal)).toBe(300);
});

test('RS-SAL-032: 往来单位或物料编码不存在时整批拒绝，库里不留半张报价单', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const data = await fixture(admin, connection);
  const remark = unique('坏行报价');
  const before = (await connection.repository<Row>('quotations').findMany({})).length;

  const parsed = await admin.fetch('/imports/quotations/parse', upload(csv(QUOTATION_HEADERS, [
    [unique('QT'), data.customerCode, '2026-12-01', '2026-12-31', '', data.itemCode, '1', '10', '', '', `${remark}甲`],
    [unique('QT'), 'NO-SUCH-CUSTOMER', '2026-12-01', '', '', data.itemCode, '1', '10', '', '', `${remark}乙`],
    [unique('QT'), data.customerCode, '2026-12-01', '', '', 'NO-SUCH-ITEM', '1', '10', '', '', `${remark}丙`],
  ]), 'quotations.csv'));
  const token = String((await bodyOf(parsed)).token);

  const tried = await admin.fetch('/imports/quotations/dry-run', json({ token }));
  const triedBody = await bodyOf(tried);
  expect(tried.status).toBe(200);
  expect(triedBody.wouldCreate).toBe(1);
  expect(triedBody.errorCount).toBe(2);
  expect(triedBody.issues?.map((entry) => entry.row)).toEqual(expect.arrayContaining([3, 4]));

  const done = await admin.fetch('/imports/quotations/commit', json({ token, mode: 'skip' }));
  expect(done.status).toBe(422);
  expect((await bodyOf(done)).error?.reason).toBe('IMPORT_VALIDATION_FAILED');
  const after = (await connection.repository<Row>('quotations').findMany({})).length;
  expect(after).toBe(before);
  const leaked = (await connection.repository<Row>('quotations').findMany({}))
    .some((row) => String(row.remark ?? '').includes(remark));
  expect(leaked).toBe(false);
});

test('三份模板的表头与解析端点认的列一致，样例行不缺列', () => {
  const read = (name: string): { headers: string[]; widths: number[] } => {
    const lines = readFileSync(
      new URL(`../../public/import-samples/${name}`, import.meta.url),
      'utf8',
    ).trim().split(/\r?\n/u);
    const [header = '', ...rows] = lines;
    return {
      headers: header.split(','),
      widths: rows.map((row) => row.split(',').length),
    };
  };
  const orderLines = read('orderLines.csv');
  expect(orderLines.headers).toEqual(['itemCode', 'qty', 'price', 'taxRate', 'deliveryDate', 'note']);
  expect(new Set(orderLines.widths)).toEqual(new Set([6]));

  const stockDocLines = read('stockDocLines.csv');
  expect(stockDocLines.headers).toEqual([
    'itemCode', 'warehouseCode', 'qty', 'batchNo', 'taxRate', 'note',
  ]);
  expect(new Set(stockDocLines.widths)).toEqual(new Set([6]));

  const quotations = read('quotations.csv');
  expect(quotations.headers).toEqual([
    'docNo', 'customerCode', 'quoteDate', 'validUntil', 'warehouseCode',
    'itemCode', 'qty', 'price', 'taxRate', 'deliveryDate', 'note',
  ]);
  expect(new Set(quotations.widths)).toEqual(new Set([11]));
});
