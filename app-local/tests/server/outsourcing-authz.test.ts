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
import {
  createPartner,
  createWarehouse,
  get,
  jsonOf,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import type { DatabaseConnection } from '@nocobase/db';

/**
 * R-094 第一片的授权反向断言：先授权、后读内容。采购只读、仓管只作废与过账、
 * 计划建单与完成、财务只读加工费、车间与质量不能建单；没有 feeView 拿不到键，
 * 显式索取回 403。人员信息只按 { userId, name } 暴露，这里只验收窄后的响应。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R094-outsource-authz-123!';

async function userWithRole(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  name: string,
  role: string,
): Promise<TestSession> {
  // 用户名有长度上限：短前缀 + 短随机串，不用完整角色名拼。
  const username = `r094${name.slice(0, 3)}${randomUUID().replaceAll('-', '').slice(0, 8)}`;
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

interface Fix {
  partner: Row; sourceWarehouse: Row; targetWarehouse: Row;
  materialItem: string; productItem: string;
}
async function fixOf(admin: TestSession, connection: DatabaseConnection): Promise<Fix> {
  const fix: Fix = {
    partner: await createPartner(admin, { isSupplier: true }),
    sourceWarehouse: await createWarehouse(admin),
    targetWarehouse: await createWarehouse(admin),
    materialItem: await createItem(connection),
    productItem: await createItem(connection),
  };
  const stocked = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'other_in',
    lines: [{ itemId: fix.materialItem, warehouseId: fix.sourceWarehouse.id, qty: 100 }],
  }));
  expect(stocked.status).toBe(201);
  expect((await admin.fetch(`/stock-docs/${String((await jsonOf(stocked)).id)}/post`, write())).status).toBe(200);
  return fix;
}
const bodyOf = (fix: Fix): Row => ({
  recordDate: '2026-11-29',
  sourceWarehouseId: fix.sourceWarehouse.id,
  targetWarehouseId: fix.targetWarehouse.id,
  partnerId: fix.partner.id,
  processingFee: 888,
  productLines: [{ itemId: fix.productItem, qty: 10 }],
  materialLines: [{ itemId: fix.materialItem, qty: 10 }],
});

async function assertDenied(response: Response, reason = ''): Promise<void> {
  expect(response.status).toBe(403);
  const body = await jsonOf(response);
  expect(body.items, '拒绝响应不该带 items').toBeUndefined();
  if (reason !== '') expect(body.error?.reason).toBe(reason);
}

test('R-094: 采购/车间/质量/财务不能建单，仓管也不能建单或点完成', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixOf(admin, connection);
  const roles = ['purchase', 'production', 'quality_inspector', 'finance', 'warehouse'];
  const sessions = new Map<string, TestSession>();
  for (const role of roles) sessions.set(role, await userWithRole(admin, testApp, role, role));

  for (const role of roles) {
    const session = sessions.get(role)!;
    await assertDenied(await session.fetch('/outsourcing-orders', write(bodyOf(fix))));
  }

  // 给计划建一张单，过账到 issued，再验各角色对 complete / void 的动作边界。
  const created = await jsonOf(await admin.fetch('/outsourcing-orders', write(bodyOf(fix))));
  const orderId = String(created.id);
  const stockList = await jsonOf(await admin.fetch('/stock-docs?pageSize=100', get()));
  const issue = (stockList.items as Row[]).find((doc) => doc.outsourcingOrderId === orderId);
  expect(await admin.fetch(`/stock-docs/${String(issue?.id)}/post`, write())).toBeDefined();

  await assertDenied(await sessions.get('purchase')!.fetch(`/outsourcing-orders/${orderId}/complete`, write()));
  await assertDenied(await sessions.get('purchase')!.fetch(`/outsourcing-orders/${orderId}/void`, write()));
  await assertDenied(await sessions.get('warehouse')!.fetch(`/outsourcing-orders/${orderId}/complete`, write()));
  await assertDenied(await sessions.get('production')!.fetch(`/outsourcing-orders/${orderId}/complete`, write()));
  expect((await admin.fetch(`/outsourcing-orders/${orderId}`, get())).status).toBe(200);
});

test('R-094: 只有 feeView 能看到 processingFee；无授权索取回 403', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixOf(admin, connection);
  const created = await jsonOf(await admin.fetch('/outsourcing-orders', write(bodyOf(fix))));
  const orderId = String(created.id);
  expect(Object.keys(created)).toContain('processingFee'); // root 持 feeView。

  for (const role of ['purchase', 'planning', 'warehouse', 'quality_inspector']) {
    const session = await userWithRole(admin, testApp, `fee${role}`, role);
    const detail = await jsonOf(await session.fetch(`/outsourcing-orders/${orderId}`, get()));
    expect(Object.keys(detail)).not.toContain('processingFee');
    await assertDenied(
      await session.fetch(`/outsourcing-orders/${orderId}?includeFee=true`, get()),
      'OUTSOURCE_FEE_FORBIDDEN',
    );
  }
  const finance = await userWithRole(admin, testApp, 'feeFinance', 'finance');
  const financeDetail = await jsonOf(await finance.fetch(`/outsourcing-orders/${orderId}`, get()));
  expect(financeDetail.processingFee).toBe(888);
  expect((await finance.fetch(`/outsourcing-orders/${orderId}?includeFee=true`, get())).status).toBe(200);
});

test('R-094: 计划能建单与完成，仓管能作废草稿', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixOf(admin, connection);
  const planning = await userWithRole(admin, testApp, 'plan', 'planning');
  const warehouse = await userWithRole(admin, testApp, 'wh', 'warehouse');

  const created = await jsonOf(await planning.fetch('/outsourcing-orders', write(bodyOf(fix))));
  expect(Object.keys(created)).not.toContain('processingFee'); // planning 无 feeView。
  const orderId = String(created.id);
  const issued = await planning.fetch(`/outsourcing-orders/${orderId}`, write({
    remark: '计划改草稿',
  }, 'PATCH'));
  expect(issued.status).toBe(200);

  const stockList = await jsonOf(await admin.fetch('/stock-docs?pageSize=100', get()));
  const issue = (stockList.items as Row[]).find((doc) => doc.outsourcingOrderId === orderId);
  expect((await admin.fetch(`/stock-docs/${String(issue?.id)}/post`, write())).status).toBe(200);
  const completed = await planning.fetch(`/outsourcing-orders/${orderId}/complete`, write());
  expect(completed.status).toBe(200);

  const draft = await jsonOf(await planning.fetch('/outsourcing-orders', write(bodyOf(fix))));
  const voided = await warehouse.fetch(`/outsourcing-orders/${String(draft.id)}/void`, write({ reason: 'R080 录错了重复单' }));
  expect(voided.status).toBe(200);
  expect((await jsonOf(voided)).status).toBe('void');
});
