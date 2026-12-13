// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-SET-025 通知规则的读取面（真 Postgres）：规则可以指定收件人，列清单会补收件人姓名，
 * 人员姓名只给能维护设置的人（`bizDict.manage`，只有 root）。采购、销售、仓管、财务四个
 * 业务角色读规则一律 403；提醒天数与数据精度仍按 `bizDict.view` 可读（开单与首页要用默认值）。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'Notification-authz-123!';
const TIMEOUT = 60_000;
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10)}`;
const write = (body: unknown, method = 'POST'): RequestInit => ({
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

type TestApp = Parameters<typeof signIn>[0];

async function makeUser(
  admin: TestSession,
  testApp: TestApp,
  prefix: string,
  roles: readonly string[],
): Promise<{ session: TestSession; userId: string; name: string }> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [...roles] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  return {
    userId: String(body.data?.id ?? ''),
    name: username,
    session: await signIn(testApp, { username, password: PASSWORD }),
  };
}

test('RS-SET-025：通知规则只给能维护设置的人读；四个业务角色 403，提醒天数与精度不受影响', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  // 指定人的规则才有姓名可看：root 读得到，业务角色连规则都读不到。
  const recipient = await makeUser(admin, testApp, 'nrrecipient', ['staff']);

  const created = await admin.fetch('/settings/notification-rules', write({
    docType: 'financeRequestDocs',
    trigger: 'submit',
    recipient: { type: 'user', userId: recipient.userId },
  }));
  expect(created.status, `建规则失败：${await created.clone().text()}`).toBe(201);

  const asRoot = await admin.fetch('/settings/notification-rules', get());
  expect(asRoot.status).toBe(200);
  expect(await jsonOf(asRoot)).toMatchObject({
    items: [{
      recipient: { type: 'user', userId: recipient.userId },
      recipientName: recipient.name,
    }],
  });

  for (const role of ['purchase', 'sales', 'warehouse', 'finance'] as const) {
    const user = await makeUser(admin, testApp, `nr${role}`, [role]);

    const denied = await user.session.fetch('/settings/notification-rules', get());
    expect(denied.status, `${role} 不该读到通知规则`).toBe(403);
    expect(await denied.text()).not.toContain(recipient.name);

    // 提醒天数与数据精度仍可读：开单与首页要用默认值，本片不动它们。
    const reminderDays = await user.session.fetch('/settings/reminder-days', get());
    expect(reminderDays.status, `${role} 读提醒天数应 200`).toBe(200);
    expect(await jsonOf(reminderDays)).toEqual({
      salesDelivery: 2, purchaseDelivery: 2, productionDelivery: 2, workOrder: 0, operation: 0,
    });

    const precision = await user.session.fetch('/settings/precision', get());
    expect(precision.status, `${role} 读数据精度应 200`).toBe(200);
    expect(await jsonOf(precision)).toEqual({ qty: 3, price: 3 });
  }
}, TIMEOUT);
