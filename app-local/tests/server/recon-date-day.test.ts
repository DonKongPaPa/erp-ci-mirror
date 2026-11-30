// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { DEFAULT_ADMIN_CREDENTIALS, signIn } from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import { createPartner, get, jsonOf, write, type Row } from '../helpers/orders.js';

/**
 * 日期列回读：UTC+8 下不能因为 toISOString 少一天。
 * 造月末 / 年末日期，source-docs 的 docDate 与对账列表的 reconDate / expectedPayDate 都要等于源值。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;

test('date 列回读不少一天：source-docs.docDate 与对账单日期', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const docId = `doc-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('stock_docs').values({
    id: docId, docNo: `CK-${randomUUID().slice(0, 8)}`, docType: 'out', reason: 'sale_out',
    status: 'posted', docDate: '2026-02-28', remark: '', createdById: 'date-day-test',
    createdAt: now, updatedAt: now, postedAt: now,
  }).execute();
  // 没有物料时 source-docs 仍可列单据头；只断言 docDate。
  const source = await jsonOf(await admin.fetch('/reconciliation/source-docs?kind=out&pageSize=100', get()));
  const sourceRow = (source.items as Row[]).find((row) => row.id === docId)!;
  expect(sourceRow.docDate).toBe('2026-02-28');

  const customer = await createPartner(admin, { isCustomer: true });
  const recon = await jsonOf(await admin.fetch('/receivable-recons', write({
    reconDate: '2026-02-28', expectedPayDate: '2026-12-31',
    customerId: customer.id, periodAmount: 100, outStockDocIds: [docId],
  })));
  expect(recon.status).toBeDefined();
  const list = await jsonOf(await admin.fetch('/receivable-recons?pageSize=100', get()));
  const row = (list.items as Row[]).find((item) => item.id === recon.id)!;
  expect(row.reconDate).toBe('2026-02-28');
  expect(row.expectedPayDate).toBe('2026-12-31');
}, TIMEOUT);
