// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createWarehouse } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-SET-027 的模板端点（真 Postgres）：三张内置模板列表、可设默认、默认映射落
 * appSettings；打印视图按默认模板的 maxLines（旧系统事实 20）截断明细；
 * 列表页与写入先授权后读内容，staff 一律 403。数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'Templates-test-123!';
const TIMEOUT = 60_000;
const write = (body: unknown = {}, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const get = (): RequestInit => ({ method: 'GET' });
const jsonOf = async (response: Response): Promise<any> => await response.json();

async function makeStaff(admin: TestSession, testApp: Parameters<typeof signIn>[0]) {
  const username = `tmplstaff${randomUUID().replaceAll('-', '').slice(0, 10)}`;
  const created = await admin.fetch('/users', write({
    name: username, username, email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD, roleScopes: { app: ['staff'] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

test('RS-SET-027：三张内置模板列表、可设默认并读回；staff 读写 403', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeStaff(admin, testApp);

  const listed = await admin.fetch('/doc-print/templates', get());
  expect(listed.status, `列表失败：${await listed.clone().text()}`).toBe(200);
  const body = await jsonOf(listed);
  expect(body.items).toHaveLength(3);
  expect(body.items.map((one: any) => one.docType).sort()).toEqual([
    'internal-use', 'purchase-receipt', 'sales-issue',
  ]);
  for (const one of body.items) {
    expect(one).toMatchObject({
      code: expect.any(String), name: expect.any(String),
      docType: expect.any(String), maxLines: 20,
    });
  }
  // 没有设计器入口：列表只回名称与编码等元信息，不回模板内容或文件路径。
  expect(JSON.stringify(body)).not.toMatch(/designer|filePath|templateContent/u);

  const target = body.items.find((one: any) => one.docType === 'sales-issue');
  const saved = await admin.fetch(
    '/doc-print/templates/default',
    write({ docType: 'sales-issue', templateCode: target.code }, 'PATCH'),
  );
  expect(saved.status, `设默认失败：${await saved.clone().text()}`).toBe(200);
  expect((await jsonOf(saved)).defaultTemplates).toMatchObject({ 'sales-issue': target.code });
  const reread = await jsonOf(await admin.fetch('/doc-print/templates', get()));
  expect(reread.defaults).toMatchObject({ 'sales-issue': target.code });
  expect(reread.defaults['internal-use']).toBeUndefined();

  // 模板编码与单据类型不匹配要拒绝，且不落库。
  const wrong = await admin.fetch(
    '/doc-print/templates/default',
    write({ docType: 'internal-use', templateCode: target.code }, 'PATCH'),
  );
  expect(wrong.status).toBe(400);
  expect((await jsonOf(await admin.fetch('/doc-print/templates', get()))).defaults['internal-use'])
    .toBeUndefined();

  // 先授权后读内容：staff 读写 403。
  expect((await staff.fetch('/doc-print/templates', get())).status).toBe(403);
  expect((await staff.fetch(
    '/doc-print/templates/default',
    write({ docType: 'sales-issue', templateCode: target.code }, 'PATCH'),
  )).status).toBe(403);
}, TIMEOUT);

test('RS-SET-027：打印视图按默认模板 maxLines=20 截断明细，未设默认也用第一张', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemIds = await Promise.all(Array.from({ length: 21 }, () => createItem(connection)));
  const warehouse = await createWarehouse(admin);
  const warehouseId = String(warehouse.id);

  const created = await admin.fetch('/stock-docs', write({
    docType: 'out',
    reason: 'internal_use',
    lines: itemIds.map((itemId) => ({
      itemId, warehouseId, batchNo: 'B1', qty: 1, taxIncludedPrice: 10, taxRate: 13,
    })),
  }));
  expect(created.status, `建单据失败：${await created.clone().text()}`).toBe(201);
  const docNo = String((await jsonOf(created)).docNo);
  expect(docNo).not.toBe('');

  const printed = await admin.fetch(
    `/doc-print/internal-use/${encodeURIComponent(docNo)}`,
    get(),
  );
  expect(printed.status, `打印数据失败：${await printed.clone().text()}`).toBe(200);
  const data = await jsonOf(printed);
  expect(data.lines).toHaveLength(20);
  // 合计仍来自全部 21 行，截断只影响明细版式。
  expect(Number(data.totals.totalQty)).toBe(21);

  // 设了默认再印一次：三张内置模板 maxLines 相同，行数不变。
  const templates = await jsonOf(await admin.fetch('/doc-print/templates', get()));
  const target = templates.items.find((one: any) => one.docType === 'internal-use');
  const saved = await admin.fetch(
    '/doc-print/templates/default',
    write({ docType: 'internal-use', templateCode: target.code }, 'PATCH'),
  );
  expect(saved.status).toBe(200);
  const printedAgain = await jsonOf(await admin.fetch(
    `/doc-print/internal-use/${encodeURIComponent(docNo)}`,
    get(),
  ));
  expect(printedAgain.lines).toHaveLength(20);
}, TIMEOUT);
