// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { get, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-019 复刻补齐 第 3 条：BOM 工序区的建改查、来源键幂等、附件绑定与两个规则码。
 * 真 Postgres、真端点；夹具只建本用例需要的单位、物料、工序、工作中心与附件行。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
type Row = Record<string, unknown>;

async function expectStatus(response: Response, status: number): Promise<Row> {
  const body = await jsonOf(response);
  if (response.status !== status) {
    throw new Error(`期望 ${status}，实际 ${response.status}：${JSON.stringify(body)}`);
  }
  return body;
}

async function createItem(
  admin: TestSession,
  unitCode: string,
  itemType: 'material' | 'product',
): Promise<Row> {
  return await expectStatus(
    await admin.fetch('/items', write({
      name: unique('物料'),
      itemType,
      unitCode,
    })),
    201,
  );
}

async function createOperation(admin: TestSession): Promise<Row> {
  return await expectStatus(
    await admin.fetch('/operations', write({
      code: unique('OP'),
      name: '目录工序',
      sortOrder: 1,
    })),
    201,
  );
}

async function createWorkCenter(admin: TestSession): Promise<Row> {
  return await expectStatus(
    await admin.fetch('/work-centers', write({
      code: unique('WC'),
      name: '测试工作中心',
      workerCount: 4,
    })),
    201,
  );
}

test('R-019 复刻补齐 第 3 条：BOM 工序区建改查、来源键幂等与规则码', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unit = unique('U');
  await expectStatus(await admin.fetch('/units', write({ code: unit, name: '单位' })), 201);
  const product = await createItem(admin, unit, 'product');
  const material = await createItem(admin, unit, 'material');
  const operation = await createOperation(admin);
  const center = await createWorkCenter(admin);
  const ownerId = String(admin.user.id);
  const ownerName = String(admin.user.name ?? admin.user.id);

  // 附件行直接写库：本用例验绑定，不验上传端点（上传另有测试）。
  const fileId = randomUUID();
  await connection.query
    .insertInto('docFiles')
    .values({
      id: fileId,
      ownerType: '',
      ownerId: null,
      name: '工序附件.txt',
      contentType: 'text/plain',
      size: 16,
      storageKey: `bom-operations-test/${fileId}.txt`,
      disk: 'local',
      createdById: ownerId,
      createdAt: new Date(),
    })
    .execute();

  const created = await expectStatus(
    await admin.fetch('/boms', write({
      version: 'A',
      productId: String(product.id),
      effectiveFrom: '2026-01-01',
      lines: [{ itemId: String(material.id), qty: 2 }],
      operations: [
        {
          stepNo: 2,
          operationId: String(operation.id),
          operationCode: String(operation.code),
          name: '目录工序快照',
          unitWorkload: 1.25,
          workCenterId: String(center.id),
          ownerUserId: ownerId,
          unitPrice: 12.5,
          note: '首道备注',
          sourceKey: 'SRC-A',
          fileIds: [fileId],
          createdById: 'should-be-stripped',
        },
        { stepNo: 1, operationCode: 'OP-MANUAL', name: '手工工序' },
      ],
    })),
    201,
  );
  const bomId = String(created.id);
  const operationsOf = (row: Row): Row[] =>
    Array.isArray(row.operations) ? (row.operations as Row[]) : [];
  const firstWrite = operationsOf(created);
  expect(firstWrite.map((op) => op.stepNo)).toEqual([1, 2]);
  expect(firstWrite[0]).toMatchObject({
    operationId: null,
    operationCode: 'OP-MANUAL',
    name: '手工工序',
    unitWorkload: null,
    workCenterId: null,
    owner: null,
    unitPrice: null,
    sourceKey: null,
  });
  const srcOperation = firstWrite[1]!;
  expect(srcOperation).toMatchObject({
    stepNo: 2,
    operationId: String(operation.id),
    operationCode: String(operation.code),
    name: '目录工序快照',
    unitWorkload: 1.25,
    workCenterId: String(center.id),
    owner: { userId: ownerId, name: ownerName },
    unitPrice: 12.5,
    note: '首道备注',
    sourceKey: 'SRC-A',
  });
  expect(srcOperation.files).toEqual([
    expect.objectContaining({ id: fileId, name: '工序附件.txt', size: 16 }),
  ]);
  // 设计只回 owner 摘要：顶层不回负责人账号 id；工作中心回 id / 编号 / 名称三键。
  expect(srcOperation).not.toHaveProperty('ownerUserId');
  expect(srcOperation).not.toHaveProperty('createdById');
  expect(srcOperation.workCenter).toEqual({
    id: String(center.id),
    code: String(center.code),
    name: String(center.name),
  });
  const srcOperationId = String(srcOperation.id);

  // 同一 sourceKey 的第二次写入是更新：主键不变、行数不增；不传 fileIds 时附件保留。
  const updated = await expectStatus(
    await admin.fetch(`/boms/${bomId}`, write({
      operations: [
        {
          stepNo: 2,
          operationId: String(operation.id),
          operationCode: String(operation.code),
          name: '改过的快照',
          unitWorkload: 2,
          workCenterId: String(center.id),
          ownerUserId: ownerId,
          unitPrice: 99,
          sourceKey: 'SRC-A',
        },
      ],
    }, 'PATCH')),
    200,
  );
  const afterUpdate = operationsOf(updated);
  expect(afterUpdate).toHaveLength(1);
  expect(afterUpdate[0]).toMatchObject({
    id: srcOperationId,
    name: '改过的快照',
    unitWorkload: 2,
    unitPrice: 99,
  });
  expect(afterUpdate[0]?.files).toEqual([
    expect.objectContaining({ id: fileId }),
  ]);
  const rowsOf = async (): Promise<number> =>
    (
      await connection.query
        .selectFrom('bomOperations')
        .select('id')
        .where('bomId', '=', bomId)
        .execute()
    ).length;
  expect(await rowsOf()).toBe(1);

  // 不传 operations 的 PATCH 不碰工序区。
  await expectStatus(
    await admin.fetch(`/boms/${bomId}`, write({ remark: '只改表头' }, 'PATCH')),
    200,
  );
  expect(await rowsOf()).toBe(1);

  // 重复 stepNo：422 规则码，整次写入回滚。
  const duplicateStep = await admin.fetch(`/boms/${bomId}`, write({
    operations: [
      { stepNo: 7, operationCode: 'OP-DUP-A', name: '重复 A', sourceKey: 'SRC-DUP-A' },
      { stepNo: 7, operationCode: 'OP-DUP-B', name: '重复 B', sourceKey: 'SRC-DUP-B' },
    ],
  }, 'PATCH'));
  expect(duplicateStep.status).toBe(422);
  expect((await jsonOf(duplicateStep)).error?.reason).toBe('BOM_OPERATION_STEP_TAKEN');
  expect(await rowsOf()).toBe(1);

  // 不存在的工序：422 BOM_OPERATION_INVALID，整次写入回滚。
  const missing = await admin.fetch(`/boms/${bomId}`, write({
    operations: [{
      stepNo: 1,
      operationId: randomUUID(),
      operationCode: 'OP-MISSING',
      name: '不存在的工序',
    }],
  }, 'PATCH'));
  expect(missing.status).toBe(422);
  expect((await jsonOf(missing)).error?.reason).toBe('BOM_OPERATION_INVALID');
  expect(await rowsOf()).toBe(1);

  // 已停用的工序同样不算「在用」。
  const inactive = await createOperation(admin);
  await expectStatus(
    await admin.fetch(`/operations/${String(inactive.id)}`, write({ active: false }, 'PATCH')),
    200,
  );
  const inactiveUse = await admin.fetch(`/boms/${bomId}`, write({
    operations: [{
      stepNo: 1,
      operationId: String(inactive.id),
      operationCode: String(inactive.code),
      name: '停用工序',
    }],
  }, 'PATCH'));
  expect(inactiveUse.status).toBe(422);
  expect((await jsonOf(inactiveUse)).error?.reason).toBe('BOM_OPERATION_INVALID');
  expect(await rowsOf()).toBe(1);

  // 详情端点按 stepNo 回工序区。
  const detail = await expectStatus(await admin.fetch(`/boms/${bomId}`, get()), 200);
  expect(operationsOf(detail).map((op) => op.id)).toEqual([srcOperationId]);

  // 顺序号留空：路由的 body schema 先拒，工序区不动。
  const noStep = await admin.fetch(`/boms/${bomId}`, write({
    operations: [{ operationCode: 'OP-NO-STEP', name: '没有顺序号' }],
  }, 'PATCH'));
  expect(noStep.status).toBe(400);
  expect(await rowsOf()).toBe(1);

  // 删掉工序行时解除附件绑定，doc_files 不再指向不存在的 owner。
  const cleared = await expectStatus(
    await admin.fetch(`/boms/${bomId}`, write({ operations: [] }, 'PATCH')),
    200,
  );
  expect(operationsOf(cleared)).toEqual([]);
  expect(await rowsOf()).toBe(0);
  const fileRow = await connection.query
    .selectFrom('docFiles')
    .select(['ownerId'])
    .where('id', '=', fileId)
    .executeTakeFirstOrThrow();
  expect(fileRow.ownerId).toBeNull();
});
