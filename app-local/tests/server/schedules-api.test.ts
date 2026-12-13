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
 * R034-01 验收 1、5：五个周期任务都在调度插件的 `GET /schedules` 里，标题与
 * cron 跟声明一致；应用启动后插件表里对应记录已经建立。页面调用的就是这条
 * 只读接口，没有页面授权的角色拿 403、响应里没有任务数据，匿名仍是 401。
 *
 * 关键期望值逐字写死：它们是被声明的东西本身，不是从实现里读来的常量。
 */

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'schedules-api-test-secret-at-least-32-characters' },
  },
});

interface ScheduleRow {
  id: string;
  key: string;
  title: string;
  cron: string;
  timezone: string;
  targetType: string;
  targetState: string;
  nextRunAt?: string;
  lastRunAt?: string;
  scheduleStatus: string;
}

const EXPECTED = [
  {
    key: 'app.feedback-reminder',
    title: '反馈七天提醒',
    cron: '0 2 * * *',
    timezone: 'Asia/Shanghai',
  },
  {
    key: 'app.approval-reminder',
    title: '审批超时提醒',
    cron: '0 * * * *',
    timezone: 'Asia/Shanghai',
  },
  {
    key: 'app.feedback-file-cleanup',
    title: '反馈附件清理',
    cron: '0 2 * * *',
    timezone: 'Asia/Shanghai',
  },
  {
    key: 'app.doc-file-cleanup',
    title: '单据附件清理',
    cron: '30 2 * * *',
    timezone: 'Asia/Shanghai',
  },
  {
    key: 'app.mutation-receipts',
    title: '变更回执清理',
    cron: '0 * * * *',
    timezone: 'Asia/Shanghai',
  },
] as const;

async function listSchedules(session: TestSession): Promise<ScheduleRow[]> {
  const response = await session.fetch('/scheduler/schedules?pageSize=100');
  const text = await response.text();
  expect(response.status).toBe(200);
  const body = JSON.parse(text) as {
    data: ScheduleRow[];
    meta: { total: number };
  };
  expect(body.meta.total).toBe(EXPECTED.length);
  return body.data;
}

for (const expected of EXPECTED) {
  test(`R034-01 1: ${expected.key} 在 GET /schedules 里`, async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const schedules = await listSchedules(admin);
    const row = schedules.find((item) => item.key === expected.key);

    expect(row, `${expected.key} 没有出现在 GET /schedules 里`).toBeDefined();
    expect(row).toMatchObject({
      title: expected.title,
      cron: expected.cron,
      timezone: expected.timezone,
      targetType: expected.key,
      targetState: 'ready',
    });
    // 应用启动后插件表里对应的记录已建立。
    const stored = await testApp.connection.query
      .selectFrom('schedule_definitions')
      .select(['id', 'key', 'title', 'cron', 'timezone'])
      .where('appName', '=', testApp.application.appName)
      .where('key', '=', expected.key)
      .execute();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      title: expected.title,
      cron: expected.cron,
      timezone: expected.timezone,
    });
  });
}

test('R034-01 5: 没有页面授权的角色拿 403，响应里没有任务数据；匿名是 401', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  expect(
    (await admin.fetch('/scheduler/schedules')).status,
    'root 能读定时任务',
  ).toBe(200);

  const tag = randomUUID().slice(0, 8);
  const restrictedMember = {
    username: `r034schedules_${tag}`,
    email: `r034schedules_${tag}@example.invalid`,
    password: 'Synthetic-schedules-access-941!',
  };
  const created = await admin.fetch('/users', {
    method: 'POST',
    headers: {
      origin: 'http://localhost',
      'content-type': 'application/json',
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify({
      ...restrictedMember,
      name: 'Synthetic restricted schedules viewer',
      roleScopes: { app: [] },
    }),
  });
  expect(created.status, `${await created.text()}`).toBe(201);
  const restricted = await signIn(testApp, restrictedMember);

  for (const path of [
    '/scheduler/schedules',
    `/scheduler/schedules/${encodeURIComponent('00000000-0000-4000-8000-000000000000')}/occurrences`,
  ]) {
    const response = await restricted.fetch(path);
    const text = await response.text();
    expect(response.status, `${path}: ${text}`).toBe(403);
    const error = (JSON.parse(text) as {
      error: { status: string; reason: string; domain: string };
    }).error;
    expect(error.status, `${path} 的状态`).toBe('PERMISSION_DENIED');
    expect(error.reason, `${path} 的原因码`).toBe('SCHEDULE_ACCESS_REQUIRED');
    expect(error.domain, `${path} 的 domain`).toBe('scheduler');
    // 权限检查先于任何 Schedule 查询：拒绝的响应里一个任务都不出现。
    for (const expected of EXPECTED)
      expect(text, `${path} 泄露了 ${expected.key}`).not.toContain(
        expected.key,
      );
  }

  const anonymous = await testApp.request('/scheduler/schedules');
  const anonymousText = await anonymous.text();
  expect(anonymous.status).toBe(401);
  expect(
    (JSON.parse(anonymousText) as { error: { reason: string } }).error.reason,
  ).toBe('AUTHENTICATION_REQUIRED');
});
