// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 复刻补齐 第 6 条（R-023）：报工列表回工作中心、设备、质检状态三列。
 * 质检状态默认未质检；端点不接受手工写入（schema 不收该键）。数据全部编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
const get = (): RequestInit => ({ method: 'GET' });
const jsonOf = async (response: Response): Promise<Row> => await response.json() as Row;

test('R-023 复刻补齐：报工记录的工作中心/设备/质检状态列', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const centerId = randomUUID();
  const now = new Date().toISOString();
  await connection.query.insertInto('work_centers').values({
    id: centerId,
    code: `WC-${randomUUID().slice(0, 6).toUpperCase()}`,
    name: '编造的工作中心',
    workerCount: 3,
    active: true,
    createdById: 'r023-columns-test',
    createdAt: now,
    updatedAt: now,
  }).execute();

  await connection.query.insertInto('work_reports').values({
    id: randomUUID(),
    docNo: `BG-${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
    workOrderId: `wo-${randomUUID().slice(0, 8)}`,
    workOrderOperationId: `woop-${randomUUID().slice(0, 8)}`,
    shiftId: `shift-${randomUUID().slice(0, 8)}`,
    employeeUserId: `emp-${randomUUID().slice(0, 8)}`,
    goodQty: 8,
    badQty: 2,
    simultaneousComplete: false,
    status: 'posted',
    reportedAt: now,
    createdById: 'r023-columns-test',
    createdAt: now,
    updatedAt: now,
    workCenterId: centerId,
    equipment: 'DEV-001',
    note: '首件确认后报工',
    inspectionStatus: 'notInspected',
  }).execute();

  const listed = await jsonOf(await admin.fetch('/work-reports?pageSize=100', get()));
  const rows = (listed.items ?? []) as Row[];
  expect(rows.length).toBeGreaterThan(0);
  const row = rows.find((candidate) => candidate.equipment === 'DEV-001');
  expect(row).toBeDefined();
  expect(row?.workCenter).toMatchObject({ id: centerId, name: '编造的工作中心' });
  expect(row?.equipment).toBe('DEV-001');
  expect(row?.note).toBe('首件确认后报工');
  expect(row?.inspectionStatus).toBe('notInspected');

  const detail = await jsonOf(await admin.fetch(`/work-reports/${String(row?.id)}`, get()));
  expect(detail).toMatchObject({
    equipment: 'DEV-001',
    note: '首件确认后报工',
    inspectionStatus: 'notInspected',
  });
});
