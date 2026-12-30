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
 * 两个窄读选项端点（往来单位 / 物料）：真 Postgres 上的形状与授权。
 * 只回约定的几列 —— 回包全文里不出现电话、邮箱、地址、价格；
 * 读动作照旧（customers/suppliers.view、items.view），无授权先 403。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const ORIGIN = 'http://localhost';
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
const write = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const get = (): RequestInit => ({ method: 'GET' });

interface Row {
  [key: string]: unknown;
}
type JsonBody = Row & { items?: Row[] };
const jsonOf = async (response: Response): Promise<JsonBody> =>
  (await response.json()) as JsonBody;

const makeOutsider = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
): Promise<TestSession> => {
  const username = unique('outsider');
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: 'Options-api-123!',
    roleScopes: { app: ['staff'] },
  }));
  expect(created.status).toBe(201);
  return await signIn(testApp, { username, password: 'Options-api-123!' });
};

const expectCreated = async (response: Response): Promise<Row> => {
  if (response.status !== 201) {
    throw new Error(`建数据失败：${response.status} ${await response.text()}`);
  }
  return await jsonOf(response);
};

/** 上传一张编造的假图片，返回 docFiles 的 id。 */
async function uploadFile(session: TestSession, name: string): Promise<string> {
  const form = new FormData();
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  form.append('file', new File([png], name, { type: 'image/png' }));
  const response = await session.fetch('/doc-files', {
    method: 'POST',
    headers: { origin: ORIGIN },
    body: form,
  });
  expect(response.status).toBe(201);
  return String((await jsonOf(response)).id);
}

// R-096 第五片之二：旧适配层的窄选项端点已下线；等价断言在 customers-api /
// suppliers-api 的 options 测试里（只回 id/code/name、无读动作 403）。

test('物料选项：回 id/code/name/spec/unit 与五个明细属性，q 搜编码、名称、规格与条码，无读动作 403', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const outsider = await makeOutsider(admin, testApp);
  const unitCode = unique('U');
  await expectCreated(await admin.fetch('/units', write({
    code: unitCode,
    name: `单位${unitCode}`,
    decimals: 0,
  })));
  const tag = unique('ITEM');
  const price = 987654.32;
  const brand = `品牌${tag}`;
  const manufacturerModel = `型号${tag}`;
  const englishName = `English ${tag}`;
  // 规格与条码各自一个独立关键字：既不在名称里也不在编码里，删掉规格 / 条码搜索就会查不到。
  const specTag = unique('SPEC');
  const barcodeTag = unique('BC');
  const spec = `规格${specTag}`;
  const barcode = `条码${barcodeTag}`;
  const image = await uploadFile(admin, 'tag-grid.png');
  const item = await expectCreated(await admin.fetch('/items', write({
    name: `物料${tag}`,
    itemType: 'material',
    unitCode,
    spec,
    basePurchasePrice: price,
    brand,
    manufacturerModel,
    englishName,
    barcode,
    imageFileIds: [image],
  })));
  const otherName = `物料${unique('OTHER')}`;
  await expectCreated(await admin.fetch('/items', write({
    name: otherName,
    itemType: 'material',
    unitCode,
  })));

  const byName = await admin.fetch(
    `/items/options?q=${encodeURIComponent(tag)}`,
    get(),
  );
  expect(byName.status).toBe(200);
  const body = await jsonOf(byName);
  expect(body.items?.map((row) => String(row.id))).toEqual([String(item.id)]);
  for (const row of body.items ?? []) {
    expect(Object.keys(row).sort()).toEqual([
      'barcode',
      'brand',
      'categoryCode',
      'code',
      'englishName',
      'id',
      'itemImageFileId',
      'manufacturerModel',
      'name',
      'spec',
      'unit',
    ]);
    expect(String(row.unit)).toBe(`单位${unitCode}`);
    expect(row.brand).toBe(brand);
    expect(row.manufacturerModel).toBe(manufacturerModel);
    expect(row.englishName).toBe(englishName);
    expect(row.barcode).toBe(barcode);
    expect(row.categoryCode).toBeNull();
    // RS-SAL-005：明细图片列只带首图 id（物品 imageFileIds 的第一个）。
    expect(row.itemImageFileId).toBe(image);
  }
  // 价格不能出现在窄读回包里。
  expect(JSON.stringify(body).includes(String(price))).toBe(false);

  // 没有图片的物品：同一个键回 null，不是缺键。
  const bareOptions = await jsonOf(await admin.fetch(
    `/items/options?q=${encodeURIComponent(otherName)}`,
    get(),
  ));
  expect(bareOptions.items?.map((row) => row.itemImageFileId)).toEqual([null]);

  const byCode = await jsonOf(await admin.fetch(
    `/items/options?q=${encodeURIComponent(String(item.code))}`,
    get(),
  ));
  expect(byCode.items?.map((row) => String(row.id))).toEqual([String(item.id)]);

  // R-120：q 也匹配规格与条码（大小写不敏感）。
  const bySpec = await jsonOf(await admin.fetch(
    `/items/options?q=${encodeURIComponent(specTag.toLowerCase())}`,
    get(),
  ));
  expect(bySpec.items?.map((row) => String(row.id))).toEqual([String(item.id)]);
  const byBarcode = await jsonOf(await admin.fetch(
    `/items/options?q=${encodeURIComponent(barcodeTag.toLowerCase())}`,
    get(),
  ));
  expect(byBarcode.items?.map((row) => String(row.id))).toEqual([String(item.id)]);
  // 对照组：不匹配的规格 / 条码关键字查不到这条物料。
  const byNothing = await jsonOf(await admin.fetch(
    `/items/options?q=${encodeURIComponent(unique('NOPE'))}`,
    get(),
  ));
  expect(byNothing.items).toEqual([]);

  expect((await outsider.fetch('/items/options', get())).status).toBe(403);
  expect((await admin.fetch('/items/options?pageSize=101', get())).status).toBe(400);
});
