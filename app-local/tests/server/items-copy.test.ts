// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { get, jsonOf, makeRoleUser, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-ITM-006 验收 3：行末「复制」生成一条新编码、字段一致的物品；
 * 停用物品也能复制但新物品默认 active；没有写动作的会话先得 403。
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

/** 上传一张编造的假图片，返回 docFiles 的 id。 */
async function uploadImage(session: TestSession, name: string): Promise<string> {
  const form = new FormData();
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  form.append('file', new File([png], name, { type: 'image/png' }));
  const response = await session.fetch('/doc-files', {
    method: 'POST', headers: { origin: 'http://localhost' }, body: form,
  });
  if (response.status !== 201) {
    throw new Error(`上传失败：${response.status} ${await response.text()}`);
  }
  return String((await jsonOf(response)).id);
}

async function createItem(
  admin: TestSession,
  unitCode: string,
  overrides: Row,
): Promise<Row> {
  return await expectStatus(
    await admin.fetch('/items', write({
      name: unique('物料'),
      itemType: 'material',
      unitCode,
      ...overrides,
    })),
    201,
  );
}

test('RS-ITM-006：复制重发编码、字段一致、停用源也能复制', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unit = unique('U');
  await expectStatus(
    await admin.fetch('/units', write({ code: unit, name: '单位' })),
    201,
  );
  const source = await createItem(admin, unit, {
    spec: '规格甲',
    legacyCode: 'L-1',
    description: '第一行\n第二行',
    brand: '虚构品牌',
  });
  const copied = await expectStatus(
    await admin.fetch(`/items/${String(source.id)}/copy`, write({})),
    201,
  );

  expect(String(copied.code)).not.toBe(String(source.code));
  expect(String(copied.code)).toMatch(/^M-/u);
  expect(copied.id).not.toBe(source.id);
  for (const field of [
    'name', 'spec', 'itemType', 'categoryCode', 'unitCode',
    'legacyCode', 'description', 'brand',
  ]) {
    expect(copied[field], `字段 ${field} 应与源一致`).toBe(source[field]);
  }
  expect(copied.status).toBe('active');

  // 停用源物品：复制仍成功，新物品不为停用状态。
  await expectStatus(
    await admin.fetch(`/items/${String(source.id)}`, write({ status: 'inactive' }, 'PATCH')),
    200,
  );
  const copiedInactive = await expectStatus(
    await admin.fetch(`/items/${String(source.id)}/copy`, write({})),
    201,
  );
  expect(copiedInactive.status).toBe('active');
  expect(String(copiedInactive.code)).not.toBe(String(source.code));

  // 源不存在回 404。
  const missing = await admin.fetch(`/items/${unique('MISSING')}/copy`, write({}));
  expect(missing.status).toBe(404);
  expect((await jsonOf(missing) as Row).error?.reason).toBe('ITEM_NOT_FOUND');
}, 60_000);

test('RS-ITM-006：只读会话复制先得 403，且不泄露源是否存在', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unit = unique('U');
  await expectStatus(
    await admin.fetch('/units', write({ code: unit, name: '单位' })),
    201,
  );
  const source = await createItem(admin, unit, {});
  const viewer = await makeRoleUser(admin, testApp, 'r019copy', [
    { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] },
  ]);

  const denied = await viewer.session.fetch(
    `/items/${String(source.id)}/copy`, write({}),
  );
  expect(denied.status).toBe(403);
  const unknown = await viewer.session.fetch(
    `/items/${unique('MISSING')}/copy`, write({}),
  );
  expect(unknown.status).toBe(403);
  expect((await jsonOf(unknown) as Row).items).toBeUndefined();
  // GET 详情只读会话仍可用（授权口径不变）。
  expect((await viewer.session.fetch(`/items/${String(source.id)}`, get())).status).toBe(200);
}, 60_000);

/**
 * 2026-12-02 裁决：复制不复制图片与附件引用（doc_files 是单 owner）。
 * 复制后新物品从 null 开始；再编辑图片不报错。
 */
test('RS-ITM-006 / RS-ITM-011：复制不复制图片与附件引用，复制后加图成功', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unit = unique('U');
  await expectStatus(
    await admin.fetch('/units', write({ code: unit, name: '单位' })),
    201,
  );
  const first = await uploadImage(admin, 'copy-first.png');
  const second = await uploadImage(admin, 'copy-second.png');
  const attachment = await uploadImage(admin, 'copy-note.png');
  const source = await createItem(admin, unit, {
    imageFileIds: [first, second],
    fileIds: [attachment],
  });
  const copied = await expectStatus(
    await admin.fetch(`/items/${String(source.id)}/copy`, write({})),
    201,
  );
  expect(copied.imageFileIds).toBeNull();
  const copiedDetail = await expectStatus(
    await admin.fetch(`/items/${String(copied.id)}`, get()),
    200,
  );
  expect(copiedDetail.images).toEqual([]);
  expect(copiedDetail.files).toEqual([]);

  // 复制品再编辑图片：只带新图（复制品自己的 imageFileIds 是 null），不碰源物品的文件。
  const added = await uploadImage(admin, 'copy-added.png');
  const copiedIds = (copied.imageFileIds as readonly string[] | null) ?? [];
  const patched = await expectStatus(
    await admin.fetch(`/items/${String(copied.id)}`, write({
      imageFileIds: [...copiedIds, added],
    }, 'PATCH')),
    200,
  );
  expect(patched.imageFileIds).toEqual([added]);
}, 60_000);
