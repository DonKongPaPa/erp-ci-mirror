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
 * R019-05：同一成品、状态在用的 BOM 版本，生效区间两两不得重叠。
 * 两端都含当天；前版结束日的次日是后版开始日不算重叠；结束日为空表示此后一直生效。
 * 存量重叠不迁移、读取不报错，下一次保存撞上才拒绝；并发写入之间不加锁。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;

interface Seed {
  readonly productId: string;
  readonly materialId: string;
}

async function expectStatus(response: Response, status: number): Promise<void> {
  if (response.status !== status) {
    throw new Error(`期望 ${status}，实际 ${response.status}：${await response.text()}`);
  }
}

async function seed(admin: TestSession): Promise<Seed> {
  const unit = unique('U');
  await expectStatus(await admin.fetch('/units', write({ code: unit, name: '单位' })), 201);
  const product = await jsonOf(await admin.fetch('/items', write({
    name: unique('成品'), itemType: 'product', unitCode: unit,
  })));
  const material = await jsonOf(await admin.fetch('/items', write({
    name: unique('物料'), itemType: 'material', unitCode: unit,
  })));
  return { productId: String(product.id), materialId: String(material.id) };
}

async function createBom(
  session: TestSession,
  body: Row,
): Promise<Row> {
  const response = await session.fetch('/boms', write(body));
  await expectStatus(response, 201);
  return await jsonOf(response);
}

async function patchBom(
  session: TestSession,
  id: string,
  body: Row,
): Promise<Response> {
  return await session.fetch(`/boms/${id}`, write(body, 'PATCH'));
}

function messageOf(body: Row): string {
  const error = body.error as Row | undefined;
  const localized = error?.localizedMessage as Row | undefined;
  return String(localized?.message ?? '');
}

function expectOverlap(body: Row, version: string, from: string): void {
  expect(body.error?.reason).toBe('BOM_EFFECTIVE_OVERLAP');
  const message = messageOf(body);
  expect(message).toContain(version);
  expect(message).toContain(from);
  expect(message).toContain('同一成品同一天只能有一版生效');
  // metadata.reason 是给人读的一句，结构化信息在 conflict 里。
  const error = body.error as Row | undefined;
  const metadata = error?.metadata as Row | undefined;
  expect(String(metadata?.reason ?? '')).toBe(message);
  expect(metadata?.conflict).toMatchObject({ version, from });
}

test('R019-05：新区间包住旧区间、首部重叠、尾部重叠都拒绝并报出冲突版本', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { productId, materialId } = await seed(admin);
  const lines = [{ itemId: materialId, qty: 1 }];
  await createBom(admin, {
    version: 'V1', productId,
    effectiveFrom: '2026-11-01', effectiveTo: '2026-11-30', lines,
  });

  for (const [name, from, to] of [
    ['包住', '2026-10-01', '2026-12-31'],
    ['首部', '2026-10-15', '2026-11-10'],
    ['尾部', '2026-11-20', '2026-12-15'],
  ] as const) {
    const response = await admin.fetch('/boms', write({
      version: unique('V'), productId, effectiveFrom: from, effectiveTo: to, lines,
    }));
    expect(response.status, `${name}重叠应被拒：${await response.clone().text()}`).toBe(422);
    expectOverlap(await jsonOf(response), 'V1', '2026-11-01');
  }

  // 同日首尾相接算重叠。
  const sameDay = await admin.fetch('/boms', write({
    version: unique('V'), productId,
    effectiveFrom: '2026-11-30', effectiveTo: '2026-12-31', lines,
  }));
  expect(sameDay.status).toBe(422);
  // 冲突报的是被撞的旧版 V1（11-01 至 11-30），不是请求的 11-30。
  expectOverlap(await jsonOf(sameDay), 'V1', '2026-11-01');

  // 次日开始允许；再撞新版仍拒绝。
  const nextDay = await createBom(admin, {
    version: 'V2', productId,
    effectiveFrom: '2026-12-01', effectiveTo: '2026-12-31', lines,
  });
  expect(nextDay).toMatchObject({
    effectiveFrom: '2026-12-01', effectiveTo: '2026-12-31',
  });
  const tail = await admin.fetch('/boms', write({
    version: unique('V'), productId,
    effectiveFrom: '2026-12-31', effectiveTo: '2027-01-31', lines,
  }));
  expect(tail.status).toBe(422);
  expectOverlap(await jsonOf(tail), 'V2', '2026-12-01');
}, TIMEOUT);

test('R019-05：结束日为空（此后一直生效）的旧版拒绝任何新在用区间', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { productId, materialId } = await seed(admin);
  const lines = [{ itemId: materialId, qty: 1 }];
  await createBom(admin, {
    version: 'V-OPEN', productId, effectiveFrom: '2026-01-01', lines,
  });

  const response = await admin.fetch('/boms', write({
    version: unique('V'), productId,
    effectiveFrom: '2027-01-01', effectiveTo: '2027-12-31', lines,
  }));
  expect(response.status).toBe(422);
  const body = await jsonOf(response);
  expect(body.error?.reason).toBe('BOM_EFFECTIVE_OVERLAP');
  expect(messageOf(body)).toContain('V-OPEN');
  expect(messageOf(body)).toContain('2026-01-01');
}, TIMEOUT);

test('R019-05：更新只改备注不校验失败；改区间撞上别的版本被拒；停用版本不参与', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { productId, materialId } = await seed(admin);
  const lines = [{ itemId: materialId, qty: 1 }];
  const first = await createBom(admin, {
    version: 'A', productId,
    effectiveFrom: '2026-01-01', effectiveTo: '2026-06-30', lines,
  });
  await createBom(admin, {
    version: 'B', productId,
    effectiveFrom: '2026-07-01', effectiveTo: '2026-12-31', lines,
  });
  const inactive = await createBom(admin, {
    version: 'I', productId,
    effectiveFrom: '2027-01-01', effectiveTo: '2027-03-31', lines,
  });
  await expectStatus(
    await admin.fetch(`/boms/${String(inactive.id)}/void`, write({ reason: '测试停用' })),
    200,
  );

  // 只改备注（与区间无关）通过，且自身不算冲突。
  const remarkOnly = await patchBom(admin, String(first.id), { remark: '只改备注' });
  await expectStatus(remarkOnly, 200);
  expect(await jsonOf(remarkOnly)).toMatchObject({
    remark: '只改备注',
    effectiveFrom: '2026-01-01',
    effectiveTo: '2026-06-30',
  });

  // 改区间撞上 B（7-01 起）被拒，且什么都没写进去。
  const overlap = await patchBom(admin, String(first.id), {
    effectiveFrom: '2026-06-01', effectiveTo: '2026-07-01', remark: '不该落库',
  });
  expect(overlap.status).toBe(422);
  expectOverlap(await jsonOf(overlap), 'B', '2026-07-01');
  const unchanged = await jsonOf(await admin.fetch(`/boms/${String(first.id)}`, get()));
  expect(unchanged).toMatchObject({
    remark: '只改备注',
    effectiveFrom: '2026-01-01',
    effectiveTo: '2026-06-30',
  });

  // 停用的 I 与 A 区间重叠但仍在停用态：改它不报错。
  const inactiveOverlap = await patchBom(admin, String(inactive.id), {
    effectiveFrom: '2026-03-01', effectiveTo: '2026-05-31', remark: '停用可重叠',
  });
  await expectStatus(inactiveOverlap, 200);
  expect(await jsonOf(inactiveOverlap)).toMatchObject({
    status: 'inactive',
    effectiveFrom: '2026-03-01',
    effectiveTo: '2026-05-31',
  });

  // 在用版本改到只与停用版本重叠：停用不参与比较，允许。
  const activeOverInactive = await patchBom(admin, String(first.id), {
    effectiveFrom: '2026-02-01',
  });
  await expectStatus(activeOverInactive, 200);
  expect(await jsonOf(activeOverInactive)).toMatchObject({
    status: 'active',
    effectiveFrom: '2026-02-01',
    effectiveTo: '2026-06-30',
  });

  // 把停用的 I 改回在用：必须过重叠校验。
  const reactivate = await patchBom(admin, String(inactive.id), { status: 'active' });
  expect(reactivate.status).toBe(422);
  const reactivateMessage = messageOf(await jsonOf(reactivate));
  expect(reactivateMessage).toContain('同一成品同一天只能有一版生效');
  expect(reactivateMessage).toContain('A');
}, TIMEOUT);

test('R019-05：存量重叠仍可改备注；只有改区间或改回在用才校验', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { productId: firstProductId } = await seed(admin);
  const { productId: secondProductId } = await seed(admin);
  const now = new Date();
  const insertActive = async (
    productId: string,
    version: string,
    effectiveFrom: string,
    effectiveTo: string,
  ): Promise<string> => {
    const id = randomUUID();
    await connection.query.insertInto('boms').values({
      id,
      docNo: unique('BOM'),
      version,
      productId,
      isDefault: false,
      effectiveFrom,
      effectiveTo,
      status: 'active',
      remark: '',
      createdById: 'root',
      createdAt: now,
      updatedAt: now,
    }).execute();
    return id;
  };
  const a = await insertActive(firstProductId, 'A', '2026-01-01', '2026-06-30');
  await insertActive(firstProductId, 'B', '2026-03-01', '2026-12-31');

  // 区间与状态都没变：只改备注、只改版本名都通过。
  await expectStatus(await patchBom(admin, a, { remark: '存量重叠也能改备注' }), 200);
  await expectStatus(await patchBom(admin, a, { version: 'A2' }), 200);

  // 改成仍然重叠的新区间：被拒，且什么都没落库。
  const rejected = await patchBom(admin, a, {
    effectiveFrom: '2026-05-01', effectiveTo: '2026-07-31', remark: '不该落库',
  });
  expect(rejected.status).toBe(422);
  expectOverlap(await jsonOf(rejected), 'B', '2026-03-01');
  expect(await jsonOf(await admin.fetch(`/boms/${a}`, get()))).toMatchObject({
    version: 'A2',
    remark: '存量重叠也能改备注',
    effectiveFrom: '2026-01-01',
    effectiveTo: '2026-06-30',
  });

  // 改到不与在用版本重叠：通过。
  const moved = await patchBom(admin, a, {
    effectiveFrom: '2025-01-01', effectiveTo: '2025-12-31',
  });
  await expectStatus(moved, 200);
  expect(await jsonOf(moved)).toMatchObject({
    effectiveFrom: '2025-01-01',
    effectiveTo: '2025-12-31',
  });

  // 两条存量重叠，停用其中一条不查区间。
  const c = await insertActive(secondProductId, 'C', '2026-01-01', '2026-12-31');
  await insertActive(secondProductId, 'D', '2026-06-01', '2026-06-30');
  await expectStatus(
    await admin.fetch(`/boms/${c}/void`, write({ reason: '存量重叠先停用' })),
    200,
  );
}, TIMEOUT);

test('R019-05：复制原版有结束日时从次日起、无结束日时必须给区间或先停掉原版', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { productId, materialId } = await seed(admin);
  const lines = [{ itemId: materialId, qty: 1 }];
  const closed = await createBom(admin, {
    version: 'CLOSED', productId,
    effectiveFrom: '2026-03-01', effectiveTo: '2026-09-30', lines,
  });

  const copiedResponse = await admin.fetch(
    `/boms/${String(closed.id)}/copy`, write({}, 'POST'),
  );
  await expectStatus(copiedResponse, 201);
  expect(await jsonOf(copiedResponse)).toMatchObject({
    product: { id: productId },
    effectiveFrom: '2026-10-01',
    effectiveTo: null,
  });

  // 源版本有结束日，但请求带了区间：按请求建，不再从其次日起算。
  const rangedSeed = await seed(admin);
  const ranged = await createBom(admin, {
    version: 'RANGED', productId: rangedSeed.productId,
    effectiveFrom: '2026-03-01', effectiveTo: '2026-09-30', lines,
  });
  const byRequest = await admin.fetch(`/boms/${String(ranged.id)}/copy`, write({
    effectiveFrom: '2026-11-01', effectiveTo: '2026-12-31',
  }, 'POST'));
  await expectStatus(byRequest, 201);
  expect(await jsonOf(byRequest)).toMatchObject({
    product: { id: rangedSeed.productId },
    effectiveFrom: '2026-11-01',
    effectiveTo: '2026-12-31',
  });
  const requestOverlap = await admin.fetch(`/boms/${String(ranged.id)}/copy`, write({
    effectiveFrom: '2026-09-30', effectiveTo: '2026-10-31',
  }, 'POST'));
  expect(requestOverlap.status).toBe(422);
  expectOverlap(await jsonOf(requestOverlap), 'RANGED', '2026-03-01');

  const openSeed = await seed(admin);
  const open = await createBom(admin, {
    version: 'OPEN', productId: openSeed.productId,
    effectiveFrom: '2027-01-01', lines,
  });
  const missing = await admin.fetch(`/boms/${String(open.id)}/copy`, write({}, 'POST'));
  expect(missing.status).toBe(422);
  const missingBody = await jsonOf(missing);
  expect(missingBody.error?.reason).toBe('BOM_EFFECTIVE_OVERLAP');
  expect(messageOf(missingBody)).toContain('先给原版本设置结束日期');
  const missingMetadata = (missingBody.error as Row).metadata as Row;
  expect(String(missingMetadata.reason)).toBe(messageOf(missingBody));
  expect(missingMetadata.conflict).toMatchObject({ version: 'OPEN', open: true });

  // 请求显式给了区间：照请求建（放在原版开始日之前，不与原版重叠）。
  const explicit = await admin.fetch(`/boms/${String(open.id)}/copy`, write({
    effectiveFrom: '2026-06-01', effectiveTo: '2026-12-31',
  }, 'POST'));
  await expectStatus(explicit, 201);
  expect(await jsonOf(explicit)).toMatchObject({
    product: { id: openSeed.productId },
    effectiveFrom: '2026-06-01',
    effectiveTo: '2026-12-31',
  });

  // 显式区间与原版重叠：同样拒绝，并报出原版。
  const overlappingExplicit = await admin.fetch(
    `/boms/${String(open.id)}/copy`,
    write({ effectiveFrom: '2027-06-01', effectiveTo: '2027-12-31' }, 'POST'),
  );
  expect(overlappingExplicit.status).toBe(422);
  expectOverlap(await jsonOf(overlappingExplicit), 'OPEN', '2027-01-01');
}, TIMEOUT);

test('R019-05：存量重叠不迁移，选版与读取路径照旧', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { productId } = await seed(admin);
  const now = new Date();
  const insert = async (id: string, version: string, isDefault: boolean): Promise<void> => {
    await connection.query.insertInto('boms').values({
      id,
      docNo: unique('BOM'),
      version,
      productId,
      isDefault,
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      status: 'active',
      remark: '',
      createdById: 'root',
      createdAt: now,
      updatedAt: now,
    }).execute();
  };
  const firstId = randomUUID();
  const secondId = randomUUID();
  await insert(firstId, 'V1', true);
  await insert(secondId, 'V2', false);

  const effective = await admin.fetch(
    `/boms/effective?productId=${productId}&asOf=2026-07-01`,
    get(),
  );
  await expectStatus(effective, 200);
  // 选版算法不变：先默认位、再版本号最大。
  expect(String(((await jsonOf(effective)).bom as Row).version)).toBe('V1');

  const detail = await admin.fetch(`/boms/${secondId}`, get());
  await expectStatus(detail, 200);
  expect(String((await jsonOf(detail)).version)).toBe('V2');

  const list = await admin.fetch(`/boms?productId=${productId}`, get());
  await expectStatus(list, 200);
  expect(Number((await jsonOf(list)).total)).toBe(2);
}, TIMEOUT);

test('R019-05：没有 boms.create 的会话仍被 403 拒，挡在内容校验之前', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { productId, materialId } = await seed(admin);
  await createBom(admin, {
    version: 'V1', productId,
    effectiveFrom: '2026-01-01', lines: [{ itemId: materialId, qty: 1 }],
  });

  const reader = await makeRoleUser(admin, testApp, 'bomoverlap', [
    { resource: { type: 'composite', id: 'boms' }, actions: [{ action: 'view' }, { action: 'explode' }] },
    { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] },
  ]);
  const denied = await reader.session.fetch('/boms', write({
    version: 'V2', productId,
    effectiveFrom: '2026-01-01', lines: [{ itemId: materialId, qty: 1 }],
  }));
  expect(denied.status).toBe(403);
  expect(await jsonOf(denied)).not.toHaveProperty('error.reason', 'BOM_EFFECTIVE_OVERLAP');
}, TIMEOUT);
