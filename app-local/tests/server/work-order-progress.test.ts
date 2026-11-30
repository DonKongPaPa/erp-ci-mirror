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
 * 复刻补齐 第 5 条（R-023）：工单良品数 / 不良数 / 良品率 / 良品进度读时汇总，
 * 分母为 0 回 0（页面显示 —）；名称、计划起止、负责人、优先级随详情回包。
 * 数据全部编造，良品率 = 良品 ÷（良品 + 不良）。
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

async function seedWorkOrder(
  connection: { query: { insertInto(t: string): { values(v: Row): { execute(): Promise<unknown> } } } },
  extra: Row = {},
): Promise<string> {
  const id = randomUUID();
  const now = new Date().toISOString();
  await connection.query.insertInto('work_orders').values({
    id,
    docNo: `GD-${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
    productId: `product-${randomUUID().slice(0, 8)}`,
    planQty: 100,
    lockedBomId: `bom-${randomUUID().slice(0, 8)}`,
    lockedBomVersion: 'V1',
    priority: 'urgent',
    status: 'issued',
    remark: '',
    createdById: 'r023-progress-test',
    createdAt: now,
    updatedAt: now,
    ...extra,
  }).execute();
  return id;
}

async function seedOperation(
  connection: { query: { insertInto(t: string): { values(v: Row): { execute(): Promise<unknown> } } } },
  workOrderId: string,
  stepNo: number,
  planQty: number,
  goodQty: number,
  badQty: number,
): Promise<void> {
  await connection.query.insertInto('work_order_operations').values({
    id: randomUUID(),
    workOrderId,
    operationId: `op-${randomUUID().slice(0, 8)}`,
    stepNo,
    planQty,
    goodQty,
    badQty,
    reopenCount: 0,
    status: 'issued',
  }).execute();
}

test('R-023 复刻补齐：良品进度/良品数/不良数/良品率读时算，分母 0 回 0', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  // 不查真实员工通讯录：负责人账号用虚构标识，摘要只回标识与姓名（查不到时姓名回标识）。
  const ownerId = `wo-owner-${randomUUID().slice(0, 8)}`;

  const withReports = await seedWorkOrder(connection, {
    name: '编造的工单名称',
    plannedStartAt: new Date('2026-11-30T01:00:00.000Z').toISOString(),
    plannedEndAt: new Date('2026-12-01T01:00:00.000Z').toISOString(),
    ownerUserId: ownerId,
  });
  await seedOperation(connection, withReports, 1, 100, 80, 20);
  await seedOperation(connection, withReports, 2, 100, 0, 0);
  await seedOperation(connection, withReports, 3, 100, 40, 10);
  const empty = await seedWorkOrder(connection, {});

  const listed = await jsonOf(await admin.fetch('/work-orders?pageSize=100', get()));
  const rows = (listed.items ?? []) as Row[];
  const byId = new Map(rows.map((row) => [String(row.id), row]));
  const reported = byId.get(withReports);
  expect(reported).toMatchObject({
    name: '编造的工单名称',
    goodQty: 120,
    badQty: 30,
    goodRate: 0.8,
  });
  expect(reported?.owner).toEqual({ userId: ownerId, name: ownerId });
  const progress = reported?.goodProgress as Row[];
  expect(progress).toHaveLength(3);
  expect(progress[0]).toMatchObject({ stepNo: 1, percent: 0.8 });
  expect(progress[1]).toMatchObject({ stepNo: 2, percent: null });
  expect(progress[2]).toMatchObject({ stepNo: 3, percent: 0.4 });
  expect(byId.get(empty)).toMatchObject({ goodQty: 0, badQty: 0, goodRate: 0 });
  expect((byId.get(empty)?.goodProgress as Row[])).toHaveLength(0);

  const detail = await jsonOf(await admin.fetch(`/work-orders/${withReports}`, get()));
  expect(detail).toMatchObject({
    name: '编造的工单名称',
    plannedStartAt: '2026-11-30T01:00:00.000Z',
    plannedEndAt: '2026-12-01T01:00:00.000Z',
    priority: 'urgent',
    goodRate: 0.8,
  });
});
