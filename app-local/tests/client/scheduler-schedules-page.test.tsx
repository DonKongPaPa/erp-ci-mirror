import { randomUUID } from 'node:crypto';

import type { TestApp } from '@nocobase/app-testing/server';
import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';

import SchedulerSchedulesPage from '../../client/pages/settings/scheduler-schedules.js';
import { renderAuthenticatedClient } from '../helpers/authenticated-client.js';

/**
 * R034-01 验收 5：定时任务页从插件的只读接口列出任务、下次与上次运行、结果和
 * 最近运行记录；页面没有任何启停、编辑、触发入口，也不发写请求。
 *
 * 运行记录用一条真实写入 `schedule_occurrences` 的成功运行来验；任务本身由
 * 测试应用启动时同步进插件表。
 */
async function seedSucceededOccurrence(server: TestApp): Promise<void> {
  const schedule = await server.connection.query
    .selectFrom('schedule_definitions')
    .select(['id', 'definitionHash', 'targetType'])
    .where('key', '=', 'app.feedback-reminder')
    .executeTakeFirst();
  if (!schedule) throw new Error('测试应用没有同步出反馈七天提醒的定义');
  const now = new Date();
  await server.connection.query
    .insertInto('schedule_occurrences')
    .values({
      id: randomUUID(),
      scheduleId: String(schedule.id),
      definitionHash: String(schedule.definitionHash),
      status: 'succeeded',
      targetType: String(schedule.targetType),
      executionCount: 1,
      startedAt: now,
      lastStartedAt: now,
      finishedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  // 真实运行时由调度器的事件回写这两个字段；这里一并补上，页面才有「上次运行」。
  await server.connection.query
    .updateTable('schedule_definitions')
    .set({ lastRunAt: now, runCount: 1, updatedAt: now })
    .where('id', '=', String(schedule.id))
    .execute();
}

it('lists declared tasks and recent runs read-only, with no write entry points', async () => {
  const requests: { method: string; path: string }[] = [];
  await renderAuthenticatedClient(<SchedulerSchedulesPage />, {
    route: '/settings/notifications/schedules',
    locale: 'zh-CN',
    prepare: seedSucceededOccurrence,
    beforeRequest: (request) =>
      requests.push({
        method: request.method,
        path: new URL(request.url).pathname,
      }),
  });

  // 五个声明逐个出现，标题与调度规则来自插件表。标题在两个表里都有，
  // 所以先等它出现，再断言至少一处可见。
  for (const title of [
    '反馈七天提醒',
    '审批超时提醒',
    '反馈附件清理',
    '单据附件清理',
    '变更回执清理',
  ]) {
    expect((await screen.findAllByText(title)).length).toBeGreaterThan(0);
  }
  expect(screen.getAllByText('0 2 * * * · Asia/Shanghai').length).toBe(2);
  expect(screen.getByText('30 2 * * * · Asia/Shanghai')).toBeVisible();
  expect(screen.getAllByText('0 * * * * · Asia/Shanghai').length).toBe(2);

  // 表头与结果、运行记录。
  for (const header of [
    '任务',
    '调度规则',
    '下次运行',
    '上次运行',
    '上次结果',
    '运行次数',
    '状态',
    '最近运行记录',
    '开始时间',
    '结束时间',
    '结果',
    '说明',
  ])
    expect(screen.getAllByText(header).length).toBeGreaterThan(0);
  expect(screen.getAllByText('成功').length).toBeGreaterThan(0);
  expect(screen.getAllByText('尚未运行').length).toBe(4);
  expect(screen.getAllByText('运行中').length).toBeGreaterThan(0);

  // 只读：没有任何启停、编辑、触发入口。
  for (const name of [
    /启用/u,
    /停用/u,
    /编辑/u,
    /删除/u,
    /触发/u,
    /立即运行/u,
    /运行一次/u,
  ]) {
    expect(
      screen.queryAllByRole('button', { name, hidden: true }),
      `${name} 不该有按钮入口`,
    ).toEqual([]);
    expect(
      screen.queryAllByRole('menuitem', { name, hidden: true }),
      `${name} 不该有菜单入口`,
    ).toEqual([]);
  }

  // 页面只对调度插件发只读请求，路径不碰 enable / disable。
  const schedulerRequests = requests.filter((request) =>
    request.path.includes('/api/scheduler/schedules'),
  );
  expect(schedulerRequests.length).toBeGreaterThan(0);
  for (const request of schedulerRequests)
    expect(request.method, `${request.path} 用了写方法`).toBe('GET');
  expect(
    requests.filter((request) =>
      /\/api\/scheduler\/schedules\/[^/]+\/(?:enable|disable)$/u.test(
        request.path,
      ),
    ),
  ).toEqual([]);

  // 最近运行记录里能找到这条成功运行（任务列 + 结果列）。
  const heading = screen.getByRole('heading', { name: '最近运行记录' });
  const recent = heading.parentElement;
  if (!recent) throw new Error('最近运行记录区没有渲染');
  expect(within(recent).getAllByText('反馈七天提醒').length).toBeGreaterThan(0);
  expect(within(recent).getAllByText('成功').length).toBeGreaterThan(0);
});
