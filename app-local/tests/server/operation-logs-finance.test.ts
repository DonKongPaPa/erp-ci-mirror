// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createDictEntry,
  createPartner,
  createWarehouse,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-079 接入批次④（财务类）：28 个写端点每个在业务事务里多一条操作记录；
 * 金额存改前改后值但读取时按价格动作裁；收款账号等敏感字段只记「改过」；
 * 业务提交前失败则记录一起回滚。真 Postgres，数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 40_000;

const get = (): RequestInit => ({ method: 'GET' });
const del = (): RequestInit => ({
  method: 'DELETE',
  headers: {
    origin: 'http://localhost',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
});
const patch = (body: unknown): RequestInit => ({
  method: 'PATCH',
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});

type LogRow = Record<string, unknown> & {
  id: string; docId: string | null; docType: string; action: string;
  changeSummary: string | null; requestId: string;
};

async function allLogs(connection: DatabaseConnection): Promise<readonly LogRow[]> {
  return await connection.query.selectFrom('operationLogs').selectAll().execute() as readonly LogRow[];
}

async function logged(
  connection: DatabaseConnection,
  docId: string,
  action: string,
): Promise<LogRow> {
  const rows = await allLogs(connection);
  const row = rows.find((entry) => entry.docId === docId && entry.action === action);
  expect(row, `docId=${docId} action=${action} 应有一条操作记录`).toBeDefined();
  return row!;
}

function summaryOf(row: LogRow): {
  changed: { field: string; before?: unknown; after?: unknown; changed?: boolean }[];
} {
  expect(row.changeSummary, 'changeSummary 不应为空').not.toBeNull();
  return JSON.parse(String(row.changeSummary)) as ReturnType<typeof summaryOf>;
}

async function expectStatus(response: Response, status: number): Promise<Row> {
  const text = await response.clone().text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return await jsonOf(response);
}

/** 四类单据：建单 / 改单 / 确认 / 作废，各验「多一行且 action 与 docId 对得上」。 */
test('四类财务单据的建单、改单、确认、作废都各留一行', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const cases = [
    {
      base: '/expenses', docType: 'expenses', dateField: 'expenseDate',
      typeField: 'expenseTypeCode', dicts: ['expense_type', 'fund_account'] as const,
      extra: { fundAccountCode: unique('FUND') },
    },
    {
      base: '/invoice-receipts', docType: 'invoiceReceipts', dateField: 'invoiceDate',
      typeField: 'invoiceTypeCode', dicts: ['invoice_type'] as const, extra: {},
    },
    {
      base: '/income-records', docType: 'incomeRecords', dateField: 'incomeDate',
      typeField: 'incomeTypeCode', dicts: ['income_type', 'fund_account'] as const,
      extra: { fundAccountCode: unique('FUND') },
    },
    {
      base: '/sale-invoice-records', docType: 'saleInvoiceRecords', dateField: 'invoiceDate',
      typeField: 'invoiceTypeCode', dicts: ['invoice_type'] as const, extra: {},
    },
  ];
  for (const config of cases) {
    const typeCode = unique('TYPE');
    for (const dict of config.dicts) {
      await createDictEntry(connection, dict, dict === 'fund_account' ? String(config.extra.fundAccountCode) : typeCode);
    }
    const before = (await allLogs(connection)).length;
    const createBody = {
      [config.dateField]: '2026-11-28', bindMode: 'none',
      [config.typeField]: typeCode, amount: 123.45, remark: '建单备注',
      ...config.extra,
    };
    const created = await admin.fetch(config.base, write(createBody));
    const record = await expectStatus(created, 201);
    const id = String(record.id);

    const updated = await admin.fetch(`${config.base}/${id}`, patch({ amount: 130, remark: '改单备注' }));
    await expectStatus(updated, 200);
    const confirmed = await admin.fetch(`${config.base}/${id}/confirm`, write());
    await expectStatus(confirmed, 200);
    const voided = await admin.fetch(`${config.base}/${id}/void`, write({ reason: 'R080 测试作废原因' }));
    await expectStatus(voided, 200);

    for (const action of ['create', 'update', 'confirm', 'void']) {
      const row = await logged(connection, id, action);
      expect(row.docType).toBe(config.docType);
    }
    expect((await allLogs(connection)).length, `${config.base} 应恰好多四行`).toBe(before + 4);
  }
}, TIMEOUT);

/** 已过账的出/入库单据，给对账单建单用；数据编造。 */
async function postedDoc(
  connection: DatabaseConnection,
  admin: TestSession,
  docType: 'out' | 'in',
): Promise<string> {
  const item = await createItem(connection);
  await createWarehouse(admin);
  const id = `doc-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('stock_docs').values({
    id, docNo: unique(docType === 'out' ? 'CK' : 'RK'),
    docType, reason: docType === 'out' ? 'sale_out' : 'purchase_in',
    status: 'posted', remark: '', createdById: 'r079-finance-test',
    createdAt: now, updatedAt: now, postedAt: now,
  }).execute();
  const warehouse = await connection.query
    .selectFrom('warehouses').select('id').limit(1).executeTakeFirstOrThrow();
  await connection.query.insertInto('stock_doc_lines').values({
    id: `dl-${randomUUID()}`, docId: id, itemId: item,
    warehouseId: warehouse.id, batchNo: '', qty: 5,
    taxIncludedPrice: 20, taxRate: 13, taxIncludedAmount: 100, note: null,
  }).execute();
  return id;
}

test('两张对账单的建单、改单、对账确认、作废都各留一行', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const cases = [
    { base: '/receivable-recons', docType: 'receivableRecons', side: 'out' as const },
    { base: '/payable-recons', docType: 'payableRecons', side: 'in' as const },
  ];
  for (const config of cases) {
    const partner = await createPartner(admin, { isCustomer: config.side === 'out', isSupplier: config.side === 'in' });
    const docId = await postedDoc(connection, admin, config.side);
    const before = (await allLogs(connection)).length;
    const createBody = {
      reconDate: '2026-11-28', periodAmount: 100,
      ...(config.side === 'out'
        ? { customerId: partner.id, outStockDocIds: [docId] }
        : { supplierId: partner.id, purchaseStockDocIds: [docId] }),
      remark: '对账单建单',
    };
    const created = await admin.fetch(config.base, write(createBody));
    const record = await expectStatus(created, 201);
    const id = String(record.id);

    await expectStatus(await admin.fetch(`${config.base}/${id}`, patch({ remark: '对账单改单' })), 200);
    await expectStatus(await admin.fetch(`${config.base}/${id}/confirm`, write()), 200);
    await expectStatus(await admin.fetch(`${config.base}/${id}/void`, write({ reason: 'R080 测试作废原因' })), 200);

    for (const action of ['create', 'update', 'confirm', 'void']) {
      const row = await logged(connection, id, action);
      expect(row.docType).toBe(config.docType);
    }
    expect((await allLogs(connection)).length, `${config.base} 应恰好多四行`).toBe(before + 4);
  }
}, TIMEOUT);

test('报表运行、导出、收藏、取消收藏各留一行；导出留痕仍是另一张表', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const key = 'income_expense_detail';
  const body = { filters: {}, dimensions: [], measures: ['receivedAmount'] };
  const before = (await allLogs(connection)).length;
  const tracesBefore = await connection.query.selectFrom('reportExportTraces').selectAll().execute();

  await expectStatus(await admin.fetch(`/reports/${key}/run`, write(body)), 200);
  const exported = await admin.fetch(`/reports/${key}/export`, write(body));
  expect(exported.status, `导出失败：${await exported.clone().text()}`).toBe(200);
  await expectStatus(await admin.fetch(`/reports/${key}/favorite`, write()), 200);
  await expectStatus(await admin.fetch(`/reports/${key}/favorite`, del()), 200);

  for (const action of ['run', 'export', 'favorite', 'unfavorite']) {
    const row = await logged(connection, key, action);
    expect(row.docType).toBe('reports');
  }
  expect((await allLogs(connection)).length).toBe(before + 4);
  const tracesAfter = await connection.query.selectFrom('reportExportTraces').selectAll().execute();
  expect(tracesAfter.length, 'R-078 导出留痕仍单独落一行').toBe(tracesBefore.length + 1);
}, TIMEOUT);

test('金额改前改后落在记录里，但没有价格动作的会话读到的是「改过」', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const dict = unique('EXP');
  await createDictEntry(connection, 'expense_type', dict);
  const created = await expectStatus(await admin.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'none', expenseTypeCode: dict,
    amount: 100, remark: '旧备注',
  })), 201);
  const id = String(created.id);
  await expectStatus(await admin.fetch(`/expenses/${id}`, patch({ amount: 250, remark: '新备注' })), 200);

  const row = await logged(connection, id, 'update');
  const raw = summaryOf(row);
  expect(raw.changed.find((entry) => entry.field === 'totalAmount')).toEqual({
    field: 'totalAmount', before: 100, after: 250,
  });
  expect(raw.changed.find((entry) => entry.field === 'remark')).toEqual({
    field: 'remark', before: '旧备注', after: '新备注',
  });
  expect(JSON.stringify(raw), '库里确实存了金额改前改后值').toContain('250');

  const { session: queryOnly } = await makeRoleUser(admin, testApp, 'r079finquery', [
    { resource: { type: 'composite', id: 'operationLogs' }, actions: [{ action: 'query' }] },
  ]);
  // 按这条记录的单据类型、动作与操作人过滤：共享测试库里同时还有别的测试在写记录，
  // 只翻第一页会把自己刚写的这行挤出去（2026-11-29 通道里因此假红过）。
  const listed = await expectStatus(await queryOnly.fetch(
    `/operation-logs/query?docType=${encodeURIComponent(String(row.docType))}&action=${encodeURIComponent(String(row.action))}` +
    `&actorId=${encodeURIComponent(String(row.actorId))}&pageSize=100`,
    get(),
  ), 200);
  const read = (listed.items as Row[]).find((entry) => entry.id === row.id);
  expect(read, '全局查询查到这条记录').toBeDefined();
  const redacted = (read as Row).changeSummary as ReturnType<typeof summaryOf>;
  expect(redacted.changed.find((entry) => entry.field === 'totalAmount')).toEqual({
    field: 'totalAmount', changed: true,
  });
  expect(JSON.stringify(redacted), '裁后没有金额值').not.toContain('250');
  expect(redacted.changed.find((entry) => entry.field === 'remark')).toEqual({
    field: 'remark', before: '旧备注', after: '新备注',
  });
}, TIMEOUT);

test('收款账号、开户行与联行号只记「改过」，值不进操作记录', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const dict = unique('EXP');
  const fund = unique('FUND');
  await createDictEntry(connection, 'expense_type', dict);
  await createDictEntry(connection, 'fund_account', fund);
  const secretAccount = `SECRET_ACCOUNT_${randomUUID()}`;
  const secretBank = `SECRET_BANK_${randomUUID()}`;
  const secretBankCode = `BANKCODE-${randomUUID().slice(0, 8)}`;
  const created = await expectStatus(await admin.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'none', expenseTypeCode: dict,
    fundAccountCode: fund, amount: 66,
    payeeAccountNo: secretAccount, payeeBankName: secretBank, payeeBankCode: secretBankCode,
  })), 201);
  const id = String(created.id);
  await expectStatus(await admin.fetch(`/expenses/${id}`, patch({
    amount: 66, payeeAccountNo: secretAccount, payeeBankName: secretBank,
    payeeBankCode: secretBankCode, remark: '改了收款信息',
  })), 200);

  for (const action of ['create', 'update']) {
    const row = await logged(connection, id, action);
    const changed = summaryOf(row).changed;
    expect(changed.find((entry) => entry.field === 'payeeAccountNo')).toEqual({
      field: 'payeeAccountNo', changed: true,
    });
    expect(changed.find((entry) => entry.field === 'payeeBankName')).toEqual({
      field: 'payeeBankName', changed: true,
    });
    expect(changed.find((entry) => entry.field === 'payeeBankCode')).toEqual({
      field: 'payeeBankCode', changed: true,
    });
  }
  const dump = JSON.stringify(await allLogs(connection));
  expect(dump).not.toContain(secretAccount);
  expect(dump).not.toContain(secretBank);
  expect(dump).not.toContain(secretBankCode);
}, TIMEOUT);

test('业务写入在提交前失败时，操作记录跟着回滚', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const dict = unique('EXP');
  const fund = unique('FUND');
  await createDictEntry(connection, 'expense_type', dict);
  await createDictEntry(connection, 'fund_account', fund);
  const before = (await allLogs(connection)).length;
  const failed = await admin.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'none', expenseTypeCode: dict,
    fundAccountCode: fund, amount: 88, fileIds: [randomUUID()],
  }));
  expect(failed.status, `不存在的附件应让建单失败：${await failed.clone().text()}`).toBe(404);
  expect((await allLogs(connection)).length, '业务失败一行都不留').toBe(before);
}, TIMEOUT);

test('一步登记（confirm:true）写新建与登记两条记录，登记行与分步登记同形', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const cases = [
    {
      base: '/expenses', docType: 'expenses', dateField: 'expenseDate',
      typeField: 'expenseTypeCode', dicts: ['expense_type', 'fund_account'] as const,
      extra: { fundAccountCode: unique('FUND') },
    },
    {
      base: '/invoice-receipts', docType: 'invoiceReceipts', dateField: 'invoiceDate',
      typeField: 'invoiceTypeCode', dicts: ['invoice_type'] as const, extra: {},
    },
    {
      base: '/income-records', docType: 'incomeRecords', dateField: 'incomeDate',
      typeField: 'incomeTypeCode', dicts: ['income_type', 'fund_account'] as const,
      extra: { fundAccountCode: unique('FUND') },
    },
    {
      base: '/sale-invoice-records', docType: 'saleInvoiceRecords', dateField: 'invoiceDate',
      typeField: 'invoiceTypeCode', dicts: ['invoice_type'] as const, extra: {},
    },
  ];
  const shape = (row: LogRow): Record<string, unknown> => ({
    docType: row.docType, action: row.action, docNo: row.docNo,
    changeSummary: row.changeSummary, reason: row.reason,
  });
  for (const config of cases) {
    const typeCode = unique('TYPE');
    for (const dict of config.dicts) {
      await createDictEntry(
        connection, dict,
        dict === 'fund_account' ? String(config.extra.fundAccountCode) : typeCode,
      );
    }
    const createBody = {
      [config.dateField]: '2026-11-28', bindMode: 'none',
      [config.typeField]: typeCode, amount: 123.45, remark: '一步登记',
      ...config.extra,
    };
    const oneStep = await expectStatus(await admin.fetch(config.base, write({
      ...createBody, confirm: true,
    })), 201);
    expect(oneStep.status, `${config.base} 一步登记后应为已登记`).toBe('confirmed');
    const oneRows = (await allLogs(connection)).filter((row) => row.docId === oneStep.id);
    expect(
      oneRows.map((row) => String(row.action)).sort(),
      `${config.base} 一步登记应有新建与登记两条记录`,
    ).toEqual(['confirm', 'create']);
    const oneConfirm = oneRows.find((row) => row.action === 'confirm')!;
    expect(oneConfirm.docType).toBe(config.docType);
    expect(summaryOf(oneConfirm)).toEqual({
      changed: [{ field: 'status', before: 'draft', after: 'confirmed' }],
    });

    const twoStep = await expectStatus(await admin.fetch(config.base, write(createBody)), 201);
    await expectStatus(
      await admin.fetch(`${config.base}/${String(twoStep.id)}/confirm`, write()), 200,
    );
    const twoRows = (await allLogs(connection)).filter((row) => row.docId === twoStep.id);
    const twoConfirm = twoRows.find((row) => row.action === 'confirm')!;
    expect(shape(oneConfirm), `${config.base} 一步与分步的登记行同形`).toEqual(shape(twoConfirm));
  }
}, TIMEOUT);
