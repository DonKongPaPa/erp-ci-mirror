// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { get, jsonOf, makeRoleUser, unique, write, type Row } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-ITM-023：BOM 详情复制。新端点 `POST /boms/:id/copy`：
 * 重发单号、版本名换成 `<原版本>-copy`（重复复制顺延 `-copy2`），成品照抄，
 * 生效区间不照抄（源结束日的次日开始、结束日为空），配件行含损耗率一起复制；
 * 默认位、工序区与附件不复制。源单不变。
 * 授权只要 boms.create（它已含 BOM 两张表的读授权），没有 create 的会话 403。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;

async function createBom(session: TestSession, body: Row): Promise<Row> {
  const response = await session.fetch('/boms', write(body));
  expect(response.status, `建 BOM 失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

async function createItem(
  session: TestSession,
  unitCode: string,
  itemType: 'material' | 'product',
): Promise<Row> {
  const response = await session.fetch('/items', write({
    name: unique('物料'),
    itemType,
    unitCode,
  }));
  expect(response.status, `建物品失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

const copyPath = (id: unknown): string => `/boms/${String(id)}/copy`;

test('RS-ITM-023：复制生成新单号与新版本，行与损耗率照抄，源单不变', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unit = unique('U');
  expect((await admin.fetch('/units', write({ code: unit, name: '单位' }))).status)
    .toBe(201);
  const product = await createItem(admin, unit, 'product');
  const steel = await createItem(admin, unit, 'material');
  const bolt = await createItem(admin, unit, 'material');
  const version = unique('C').slice(0, 6);
  const source = await createBom(admin, {
    version,
    productId: product.id,
    isDefault: true,
    effectiveFrom: '2026-03-01',
    effectiveTo: '2026-09-30',
    dailyOutput: 12,
    remark: '要复制的 BOM',
    lines: [
      { itemId: steel.id, qty: 2, lossRate: 0.25, note: '钢板' },
      { itemId: bolt.id, qty: 4, lossRate: 0 },
    ],
  });
  const sourceId = String(source.id);
  const sourceBefore = await jsonOf(await admin.fetch(`/boms/${sourceId}`, get()));

  const first = await admin.fetch(copyPath(sourceId), write({}, 'POST'));
  expect(first.status, `复制失败：${await first.clone().text()}`).toBe(201);
  const copied = await jsonOf(first);
  expect(String(copied.id)).not.toBe(sourceId);
  expect(String(copied.docNo)).not.toBe(String(source.docNo));
  expect(copied).toMatchObject({
    version: `${version}-copy`,
    product: { id: product.id },
    effectiveFrom: '2026-10-01',
    effectiveTo: null,
    dailyOutput: 12,
    remark: '要复制的 BOM',
    isDefault: false,
    status: 'active',
  });
  const copiedLines = copied.lines as Row[];
  expect(copiedLines).toHaveLength(2);
  expect(copiedLines.map((line) => ({
    itemId: line.itemId,
    qty: line.qty,
    lossRate: line.lossRate,
    note: line.note,
  }))).toEqual([
    { itemId: steel.id, qty: 2, lossRate: 0.25, note: '钢板' },
    { itemId: bolt.id, qty: 4, lossRate: 0, note: null },
  ]);
  // 工序与附件不复制；新版本不抢原版的默认位。
  expect(copied.operations).toEqual([]);
  expect(copied.files).toEqual([]);

  // R019-05：新版本从源结束日次日起、此后一直生效，再复制一份会重叠。
  const overlapping = await admin.fetch(copyPath(sourceId), write({}, 'POST'));
  expect(overlapping.status).toBe(422);
  expect((await jsonOf(overlapping)).error?.reason).toBe('BOM_EFFECTIVE_OVERLAP');

  // 停用第一份后它不再参与比较，版本名顺延 -copy2。
  expect((await admin.fetch(`/boms/${String(copied.id)}/void`, write({
    reason: '让出区间做第二次复制',
  }))).status).toBe(200);
  const second = await jsonOf(await admin.fetch(copyPath(sourceId), write({}, 'POST')));
  expect(second).toMatchObject({
    version: `${version}-copy2`,
    effectiveFrom: '2026-10-01',
    effectiveTo: null,
  });

  // 源单一个字节都不变，默认位还在它身上。
  const sourceAfter = await jsonOf(await admin.fetch(`/boms/${sourceId}`, get()));
  expect(sourceAfter).toEqual(sourceBefore);
}, TIMEOUT);

test('RS-ITM-023：源单不存在 404；没有 boms.create 的会话 403', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const missing = await admin.fetch(
    `/boms/${randomUUID()}/copy`,
    write({}, 'POST'),
  );
  expect(missing.status).toBe(404);
  expect((await jsonOf(missing)).error?.reason).toBe('BOM_NOT_FOUND');

  const unit = unique('U');
  await admin.fetch('/units', write({ code: unit, name: '单位' }));
  const product = await createItem(admin, unit, 'product');
  const material = await createItem(admin, unit, 'material');
  const source = await createBom(admin, {
    version: unique('C'),
    productId: product.id,
    effectiveFrom: '2026-01-01',
    lines: [{ itemId: material.id, qty: 1 }],
  });

  const reader = await makeRoleUser(admin, testApp, 'bomcopy', [
    { resource: { type: 'composite', id: 'boms' }, actions: [{ action: 'view' }, { action: 'explode' }] },
    { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] },
  ]);
  const denied = await reader.session.fetch(copyPath(source.id), write({}, 'POST'));
  expect(denied.status).toBe(403);
}, TIMEOUT);
