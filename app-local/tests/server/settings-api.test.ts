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
 * RS-SET-025 / RS-SET-026 的设置端点（真 Postgres）：
 * 026 五组旧系统默认值、PATCH 改写、越界拒绝；025 规则 CRUD 与停用、按单据类型与触发条件匹配。
 * 两个端点都先授权后读内容；写只有 root，staff 一律 403。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'Settings-test-123!';
const TIMEOUT = 60_000;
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

async function makeStaff(admin: TestSession, testApp: Parameters<typeof signIn>[0]) {
  const username = `settingsstaff${randomUUID().replaceAll('-', '').slice(0, 10)}`;
  const created = await admin.fetch('/users', write({
    name: username, username, email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD, roleScopes: { app: ['staff'] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  return {
    id: String(body.data?.id ?? ''),
    name: username,
    session: await signIn(testApp, { username, password: PASSWORD }),
  };
}

test('RS-SET-026：五组默认 2/2/2/0/0；PATCH 可改；越界与无权都拒绝', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeStaff(admin, testApp);

  const initial = await admin.fetch('/settings/reminder-days', get());
  expect(initial.status).toBe(200);
  expect(await jsonOf(initial)).toEqual({
    salesDelivery: 2, purchaseDelivery: 2, productionDelivery: 2, workOrder: 0, operation: 0,
  });

  const saved = await admin.fetch('/settings/reminder-days', write({
    salesDelivery: 5, purchaseDelivery: 0, productionDelivery: 99, workOrder: 1, operation: 3,
  }, 'PATCH'));
  expect(saved.status, `保存失败：${await saved.clone().text()}`).toBe(200);
  expect(await jsonOf(saved)).toEqual({
    salesDelivery: 5, purchaseDelivery: 0, productionDelivery: 99, workOrder: 1, operation: 3,
  });
  expect(await jsonOf(await admin.fetch('/settings/reminder-days', get()))).toEqual({
    salesDelivery: 5, purchaseDelivery: 0, productionDelivery: 99, workOrder: 1, operation: 3,
  });

  // 越界 400；PATCH 一项不改全部。
  const tooBig = await admin.fetch('/settings/reminder-days', write({ salesDelivery: 100 }, 'PATCH'));
  expect(tooBig.status).toBe(400);
  expect(await jsonOf(await admin.fetch('/settings/reminder-days', get()))).toMatchObject({ salesDelivery: 5 });

  // 先授权后读内容：staff 读与写都 403，写请求体合法也不读。
  expect((await staff.session.fetch('/settings/reminder-days', get())).status).toBe(403);
  expect((await staff.session.fetch('/settings/reminder-days', write({ salesDelivery: 1 }, 'PATCH'))).status).toBe(403);
}, TIMEOUT);

test('RS-SET-025：规则可建可停用；通知对象可选审批人/角色/人；按单据与触发匹配', async ({
  testApp, app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeStaff(admin, testApp);
  const { appSettingsToken, NOTIFICATION_RULES_CODE } = await import(
    '../../server/providers/app-settings.js'
  );
  const settings = app.container.resolve(appSettingsToken);

  expect((await jsonOf(await admin.fetch('/settings/notification-rules', get()))).items).toEqual([]);

  // 不传通知对象：保留旧口径「审批人」。
  const created = await admin.fetch('/settings/notification-rules', write({
    docType: 'financeRequestDocs', trigger: 'submit',
  }));
  expect(created.status, `建规则失败：${await created.clone().text()}`).toBe(201);
  const rule = await jsonOf(created);
  expect(rule).toMatchObject({
    docType: 'financeRequestDocs',
    trigger: 'submit',
    recipient: { type: 'approver' },
    active: true,
  });

  // 指定角色与指定人。
  const roleRule = await admin.fetch('/settings/notification-rules', write({
    docType: 'purchaseRequests',
    trigger: 'approve',
    recipient: { type: 'role', key: 'finance' },
  }));
  expect(roleRule.status, `建角色规则失败：${await roleRule.clone().text()}`).toBe(201);
  expect((await jsonOf(roleRule)).recipient).toEqual({ type: 'role', key: 'finance' });

  const userRule = await admin.fetch('/settings/notification-rules', write({
    docType: 'documentCorrections',
    trigger: 'reject',
    recipient: { type: 'user', userId: staff.id },
  }));
  expect(userRule.status, `建人员规则失败：${await userRule.clone().text()}`).toBe(201);
  expect((await jsonOf(userRule)).recipient).toEqual({ type: 'user', userId: staff.id });

  // 列清单补指定人的当前姓名；不包含邮箱。
  const listed = await jsonOf(await admin.fetch('/settings/notification-rules', get()));
  const listedUser = (listed.items as any[]).find(
    (one) => one.recipient?.type === 'user',
  );
  expect(listedUser?.recipientName).toBe(staff.name);
  expect(JSON.stringify(listed)).not.toContain('@example.test');

  // 对照行：同单据不同触发、同触发不同单据都建了，筛选必须只回目标那一条。
  expect(await settings.matchingRules('financeRequestDocs', 'submit')).toHaveLength(1);
  expect(await settings.matchingRules('financeRequestDocs', 'approve')).toHaveLength(0);
  expect(await settings.matchingRules('purchaseRequests', 'submit')).toHaveLength(0);
  expect(await settings.matchingRules('purchaseRequests', 'approve')).toHaveLength(1);

  // PATCH 既能停用，也能改通知对象。
  const stopped = await admin.fetch(
    `/settings/notification-rules/${rule.id}`,
    write({ active: false, recipient: { type: 'role', key: 'purchase' } }, 'PATCH'),
  );
  expect(stopped.status).toBe(200);
  expect(await jsonOf(stopped)).toMatchObject({
    active: false,
    recipient: { type: 'role', key: 'purchase' },
  });
  expect(await settings.matchingRules('financeRequestDocs', 'submit')).toHaveLength(0);
  expect((await jsonOf(await admin.fetch('/settings/notification-rules', get()))).items)
    .toHaveLength(3);

  // 旧存量规则只有 notifier:'approver'：读的时候补成 approver，不要求先迁移。
  const { databaseManagerToken } = await import('@nocobase/db');
  const database = app.container.resolve(databaseManagerToken);
  const repo = database.repository<{ code: string; value: unknown }>('appSettings');
  const stored = await repo.findOne({ filter: { code: NOTIFICATION_RULES_CODE } });
  const legacyValue = (stored?.value as readonly Record<string, unknown>[]).map(
    (one, index) =>
      index === 0
        ? {
            id: one.id,
            docType: one.docType,
            trigger: one.trigger,
            notifier: 'approver',
            active: one.active,
          }
        : one,
  );
  await repo.updateOne({
    filter: { code: NOTIFICATION_RULES_CODE },
    values: { value: legacyValue },
  });
  const afterLegacy = await jsonOf(await admin.fetch('/settings/notification-rules', get()));
  expect((afterLegacy.items as any[])[0]?.recipient).toEqual({ type: 'approver' });

  // 规则页没有 DELETE 入口，端点也不存在。
  expect((await admin.fetch(`/settings/notification-rules/${rule.id}`, { method: 'DELETE' })).status)
    .toBeGreaterThanOrEqual(400);

  // 通知对象形状与无效单据类型由 body schema 先挡住，400；staff 读写 403。
  for (const body of [
    { docType: 'notADoc', trigger: 'submit' },
    { docType: 'financeRequestDocs', trigger: 'submit', recipient: { type: 'team', id: 'x' } },
    { docType: 'financeRequestDocs', trigger: 'submit', recipient: { type: 'role', key: '' } },
    { docType: 'financeRequestDocs', trigger: 'submit', recipient: { type: 'user', userId: '' } },
  ]) {
    expect((await admin.fetch('/settings/notification-rules', write(body))).status).toBe(400);
  }
  expect((await admin.fetch(
    `/settings/notification-rules/${rule.id}`,
    write({}, 'PATCH'),
  )).status).toBe(400);
  expect((await staff.session.fetch('/settings/notification-rules', get())).status).toBe(403);
  expect((await staff.session.fetch('/settings/notification-rules', write({
    docType: 'financeRequestDocs', trigger: 'submit',
  }))).status).toBe(403);
}, TIMEOUT);
