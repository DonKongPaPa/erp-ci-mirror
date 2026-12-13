// @vitest-environment node
import { defineSchedule } from '@nocobase/app-plugin-scheduler/server';
import { ScheduleStore } from '../../node_modules/@nocobase/app-plugin-scheduler/dist/server/store.js';
import {
  ScheduleReceiptCode,
  type ScheduleExecutor,
  type ScheduleJob,
} from '@nocobase/jobs';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R034-01 验收 4：定义变了（改 cron）再同步，插件表里的记录跟着更新，不会多出一条。
 *
 * 用应用自己的数据库与插件真实的 `ScheduleStore`，只是把执行器换成假件：
 * 同步做的事（按 key 的稳定 id 查到同一行、写新 cron 与 definitionHash）
 * 是插件代码在跑，不是另写一份等价逻辑。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'schedules-sync-test-secret-at-least-32-characters' },
  },
});

const KEY = 'app.test-definition-update';

function fakeExecutor() {
  const jobs = new Map<string, ScheduleJob>();
  const api: ScheduleExecutor = {
    async addJob(job) {
      jobs.set(job.name, job);
      return {
        jobName: job.name,
        code: ScheduleReceiptCode.Upserted,
        message: 'Job upserted',
      };
    },
    async removeJob(name) {
      jobs.delete(name);
      return {
        jobName: name,
        code: ScheduleReceiptCode.Removed,
        message: 'Job removed',
      };
    },
    async countJob() {
      return jobs.size;
    },
    async listJob() {
      return [];
    },
    async getJob(name) {
      const job = jobs.get(name);
      return job
        ? { jobName: name, options: job.options, payload: job.payload }
        : undefined;
    },
    subscribe: () => () => {},
    async setup() {},
    async shutdown() {},
  };
  return { api, jobs };
}

function definition(cron: string) {
  return defineSchedule({
    key: KEY,
    title: '测试用同步任务',
    schedule: { cron, timezone: 'Asia/Shanghai' },
    target: { type: KEY, config: {} },
  });
}

test('R034-01 4: 改 cron 再同步，同一行更新而不是多一条', async ({
  testApp,
}) => {
  const executor = fakeExecutor();
  const store = new ScheduleStore(
    testApp.database,
    testApp.application.appName,
    executor.api,
    (spec) => ({
      name: spec.id,
      options: { cron: spec.cron, tz: spec.timezone },
      payload: {},
      execute: async () => {},
    }),
  );

  const first = definition('0 2 * * *');
  await store.reconcile([{ definition: first }]);
  const rowsAfterFirst = await testApp.connection.query
    .selectFrom('schedule_definitions')
    .selectAll()
    .where('appName', '=', testApp.application.appName)
    .where('key', '=', KEY)
    .execute();
  expect(rowsAfterFirst).toHaveLength(1);
  expect(rowsAfterFirst[0]).toMatchObject({
    cron: '0 2 * * *',
    definitionHash: first.definitionHash,
  });

  const second = definition('0 3 * * *');
  expect(second.definitionHash).not.toBe(first.definitionHash);
  await store.reconcile([{ definition: second }]);
  const rowsAfterSecond = await testApp.connection.query
    .selectFrom('schedule_definitions')
    .selectAll()
    .where('appName', '=', testApp.application.appName)
    .where('key', '=', KEY)
    .execute();

  expect(rowsAfterSecond).toHaveLength(1);
  expect(rowsAfterSecond[0].id).toBe(rowsAfterFirst[0].id);
  expect(rowsAfterSecond[0]).toMatchObject({
    cron: '0 3 * * *',
    definitionHash: second.definitionHash,
  });
});
