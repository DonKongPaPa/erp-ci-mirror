// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { DEFAULT_ADMIN_CREDENTIALS, signIn } from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import { createPartner, get, jsonOf, makeRoleUser, write, type Row } from '../helpers/orders.js';

/**
 * 复刻补齐第 1 条：支出/到票绑定应付对账单，与上游单据的优惠后/已支出/请款金额列。
 * 测试数据一律编造；对账单由夹具直接写入真库，模拟 R-068 导入的历史单据。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;

const insertRecon = async (
  connection: { client<T>(): Promise<T> },
  supplierId: string,
  status: string,
  amounts: { periodAmount?: number; reconciledPaidAmount?: number } = {},
): Promise<string> => {
  const knex = await connection.client<Knex>();
  const id = `recon-${randomUUID()}`;
  const now = new Date();
  await knex('payable_recons').insert({
    id,
    doc_no: `YF-${randomUUID().slice(0, 8)}`,
    recon_date: '2026-11-28',
    expected_pay_date: null,
    supplier_id: supplierId,
    invoice_type_code: null,
    contact_name: null,
    phone: null,
    period_amount: amounts.periodAmount ?? 100,
    status,
    recon_status: 'unsettled',
    reconciled_paid_amount: amounts.reconciledPaidAmount ?? 0,
    reconciled_invoice_amount: 0,
    handler_user_id: null,
    project_code: null,
    remark: '',
    created_by_id: 'recon-binding-test',
    confirmed_at: status === 'confirmed' ? now : null,
    voided_at: null,
    created_at: now,
    updated_at: now,
  });
  return id;
};

test('支出绑定已确认应付对账单，按对账单带出供应商，明细回读到上游金额', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(admin, testApp, 'r071bind', [
    { resource: { type: 'composite', id: 'expenses' }, actions: [
      { action: 'view' }, { action: 'create' }, { action: 'update' },
      { action: 'confirm' }, { action: 'void' },
    ] },
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'financeView' }] },
  ]);
  const supplier = await createPartner(admin, { isSupplier: true });
  const recon = await insertRecon(connection, supplier.id, 'confirmed');

  const created = await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'payable_recon',
    lines: [{ payableReconId: recon, amount: 40 }],
  }));
  expect(created.status, `绑定对账单建单失败：${await created.clone().text()}`).toBe(201);
  const doc = await jsonOf(created);
  expect(doc.totalAmount).toBe(40);
  expect(doc.supplier?.id).toBe(supplier.id);
  expect(doc.bindMode).toBe('payable_recon');
  // 新建单据的请款三列都为空，服务端不替导入前的单据算数。
  expect(doc.lines?.[0]).toMatchObject({
    payableReconId: recon, amount: 40,
    requestAmount: null, requestPaidAmount: null, sourceRequestDocNo: null,
  });

  // 模拟 R-068 把旧系统的请款金额快照导入到明细行，详情必须原样回读。
  const knex = await connection.client<Knex>();
  await knex('expense_record_lines').where({ record_id: doc.id }).update({
    request_amount: 35,
    request_paid_amount: 30,
    source_request_doc_no: 'QK-OLD-1',
  });
  const detail = await jsonOf(await finance.fetch(`/expenses/${String(doc.id)}`, get()));
  const line = (detail.lines as Row[])[0]!;
  expect(Object.keys(line).sort()).toEqual(expect.arrayContaining([
    'requestAmount', 'requestPaidAmount', 'sourceRequestDocNo',
  ]));
  expect(line.requestAmount).toBe(35);
  expect(line.requestPaidAmount).toBe(30);
  expect(line.sourceRequestDocNo).toBe('QK-OLD-1');

  const rejected = await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'payable_recon',
    lines: [{ payableReconId: recon, amount: 5 }],
  }));
  expect(rejected.status).toBe(201); // 同一张对账单可以分两次登记，行内不重复即可
}, TIMEOUT);

test('绑定未确认的对账单被拒绝，且不落库', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(admin, testApp, 'r071bind2', [
    { resource: { type: 'composite', id: 'expenses' }, actions: [{ action: 'view' }, { action: 'create' }] },
  ]);
  const supplier = await createPartner(admin, { isSupplier: true });
  const recon = await insertRecon(connection, supplier.id, 'draft');
  const before = await jsonOf(await finance.fetch('/expenses', get()));
  const response = await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'payable_recon',
    lines: [{ payableReconId: recon, amount: 5 }],
  }));
  expect(response.status).toBe(422);
  expect((await jsonOf(response)).error?.reason).toBe('FINANCE_RECON_NOT_OPEN');
  const after = await jsonOf(await finance.fetch('/expenses', get()));
  expect((after.items as Row[]).length).toBe((before.items as Row[]).length);
}, TIMEOUT);

test('草稿逐单改绑应付对账单：PATCH 整单替换明细并回读', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(admin, testApp, 'r071bind3', [
    { resource: { type: 'composite', id: 'expenses' }, actions: [
      { action: 'view' }, { action: 'create' }, { action: 'update' },
    ] },
  ]);
  const supplier = await createPartner(admin, { isSupplier: true });
  const recon = await insertRecon(connection, supplier.id, 'confirmed');

  const created = await jsonOf(await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'payable_recon',
    lines: [{ payableReconId: recon, amount: 40 }],
  })));
  expect(created.lines?.[0]?.amount).toBe(40);

  const patched = await finance.fetch(`/expenses/${String(created.id)}`, write({
    lines: [{ payableReconId: recon, amount: 25 }],
  }, 'PATCH'));
  expect(patched.status, `改草稿失败：${await patched.clone().text()}`).toBe(200);
  const after = await jsonOf(patched);
  expect(after.totalAmount).toBe(25);
  expect(after.lines?.[0]).toMatchObject({ payableReconId: recon, amount: 25 });
}, TIMEOUT);

test('草稿可切换绑定方式为应付对账，非草稿切换被拒且不落库', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(admin, testApp, 'r071bind4', [
    { resource: { type: 'composite', id: 'expenses' }, actions: [
      { action: 'view' }, { action: 'create' }, { action: 'update' }, { action: 'confirm' },
    ] },
  ]);
  const supplier = await createPartner(admin, { isSupplier: true });
  const recon = await insertRecon(connection, supplier.id, 'confirmed');

  const draft = await jsonOf(await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'none', amount: 30, supplierId: supplier.id,
  })));
  expect(draft.bindMode).toBe('none');

  const switched = await finance.fetch(`/expenses/${String(draft.id)}`, write({
    bindMode: 'payable_recon',
    lines: [{ payableReconId: recon, amount: 40 }],
  }, 'PATCH'));
  expect(switched.status, `草稿切模式失败：${await switched.clone().text()}`).toBe(200);
  const after = await jsonOf(switched);
  expect(after.bindMode).toBe('payable_recon');
  expect(after.supplier?.id).toBe(supplier.id);
  expect(after.totalAmount).toBe(40);
  expect(after.lines?.[0]).toMatchObject({ payableReconId: recon, amount: 40 });

  const confirmed = await jsonOf(await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'none', amount: 30,
    supplierId: supplier.id, confirm: true,
  })));
  expect(confirmed.status).toBe('confirmed');
  const rejected = await finance.fetch(`/expenses/${String(confirmed.id)}`, write({
    bindMode: 'payable_recon',
    lines: [{ payableReconId: recon, amount: 5 }],
  }, 'PATCH'));
  expect(rejected.status).toBe(422);
  expect((await jsonOf(rejected)).error?.reason).toBe('FINANCE_NOT_DRAFT');
  const unchanged = await jsonOf(await finance.fetch(`/expenses/${String(confirmed.id)}`, get()));
  expect(unchanged.bindMode).toBe('none');
  expect(unchanged.totalAmount).toBe(30);
}, TIMEOUT);

test('绑定对账单后明细的上游快照等于对账单金额，不同对账单不同', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(admin, testApp, 'r071bind7', [
    { resource: { type: 'composite', id: 'expenses' }, actions: [
      { action: 'view' }, { action: 'create' },
    ] },
  ]);
  const supplier = await createPartner(admin, { isSupplier: true });
  const first = await insertRecon(connection, supplier.id, 'confirmed', {
    periodAmount: 100, reconciledPaidAmount: 30,
  });
  const second = await insertRecon(connection, supplier.id, 'confirmed', {
    periodAmount: 250, reconciledPaidAmount: 70,
  });

  const created = await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'payable_recon',
    lines: [
      { payableReconId: first, amount: 10 },
      { payableReconId: second, amount: 20 },
    ],
  }));
  expect(created.status, `绑定两张对账单建单失败：${await created.clone().text()}`).toBe(201);
  const lines = ((await jsonOf(created)).lines as Row[]);
  expect(lines).toHaveLength(2);
  const byRecon = new Map(lines.map((line) => [String(line.payableReconId), line]));
  expect(byRecon.get(first)).toMatchObject({ orderPayableAmount: 100, paidBefore: 30 });
  expect(byRecon.get(second)).toMatchObject({ orderPayableAmount: 250, paidBefore: 70 });
  expect(byRecon.get(first)!.orderPayableAmount).not.toBe(1);
  expect(byRecon.get(second)!.orderPayableAmount).not.toBe(1);
}, TIMEOUT);

test('请款三列按行原样回读，不同行不是常量', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(admin, testApp, 'r071bind5', [
    { resource: { type: 'composite', id: 'expenses' }, actions: [
      { action: 'view' }, { action: 'create' },
    ] },
  ]);
  const supplier = await createPartner(admin, { isSupplier: true });
  const recon = await insertRecon(connection, supplier.id, 'confirmed');
  const knex = await connection.client<Knex>();
  const imported = [
    { requestAmount: 7.25, requestPaidAmount: 1.5, sourceRequestDocNo: 'QK-OLD-A' },
    { requestAmount: 35, requestPaidAmount: 30, sourceRequestDocNo: 'QK-OLD-B' },
  ];
  for (const [index, snapshot] of imported.entries()) {
    const doc = await jsonOf(await finance.fetch('/expenses', write({
      expenseDate: '2026-11-28', bindMode: 'payable_recon',
      lines: [{ payableReconId: recon, amount: 10 + index }],
    })));
    await knex('expense_record_lines').where({ record_id: doc.id }).update({
      request_amount: snapshot.requestAmount,
      request_paid_amount: snapshot.requestPaidAmount,
      source_request_doc_no: snapshot.sourceRequestDocNo,
    });
    const line = ((await jsonOf(await finance.fetch(`/expenses/${String(doc.id)}`, get()))).lines as Row[])[0]!;
    expect(line.requestAmount).toBe(snapshot.requestAmount);
    expect(line.requestPaidAmount).toBe(snapshot.requestPaidAmount);
    expect(line.sourceRequestDocNo).toBe(snapshot.sourceRequestDocNo);
    expect(line.requestAmount).not.toBe(1);
  }
}, TIMEOUT);

test('不带 lines 切绑定方式：422 且库里的模式与明细不变', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(admin, testApp, 'r071bind6', [
    { resource: { type: 'composite', id: 'expenses' }, actions: [
      { action: 'view' }, { action: 'create' }, { action: 'update' },
    ] },
  ]);
  const supplier = await createPartner(admin, { isSupplier: true });
  await insertRecon(connection, supplier.id, 'confirmed');
  const draft = await jsonOf(await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'none', amount: 30, supplierId: supplier.id,
  })));

  const rejected = await finance.fetch(`/expenses/${String(draft.id)}`, write({
    bindMode: 'payable_recon',
  }, 'PATCH'));
  expect(rejected.status).toBe(422);
  expect((await jsonOf(rejected)).error?.reason).toBe('FINANCE_LINE_INVALID');
  const unchanged = await jsonOf(await finance.fetch(`/expenses/${String(draft.id)}`, get()));
  expect(unchanged.bindMode).toBe('none');
  expect(unchanged.totalAmount).toBe(30);
  expect(unchanged.lines).toEqual([]);
}, TIMEOUT);
