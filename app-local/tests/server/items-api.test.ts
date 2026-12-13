// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { makeRoleUser } from '../helpers/orders.js';
import { docFilesToken } from '../../server/providers/doc-files.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-019 MVP 验收 2–5：真 Postgres 上的发号、编码不可变、停用与单位被引用。
 *
 * 每条断言都从真库读回写入结果；所有请求带 Origin 与操作键（写端点的框架前置条件）。
 * 服务端就是被测的一半：这里不替接口回答。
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
type JsonBody = Row & {
  items?: Row[];
  error?: { reason?: string; message?: string };
};
const jsonOf = async (response: Response): Promise<JsonBody> =>
  (await response.json()) as JsonBody;

async function expectStatus(response: Response, status: number): Promise<void> {
  if (response.status !== status) {
    throw new Error(`期望 ${status}，实际 ${response.status}：${await response.text()}`);
  }
}

const createUnit = async (
  session: TestSession,
  code: string,
  decimals = 0,
): Promise<Row> => {
  const response = await session.fetch('/units', write({ code, name: `单位${code}`, decimals }));
  await expectStatus(response, 201);
  return await jsonOf(response);
};

const createCategory = async (
  session: TestSession,
  code: string,
): Promise<Row> => {
  const response = await session.fetch('/item-categories', write({
    id: randomUUID(),
    code,
    name: `分类${code}`,
    parentId: null,
  }));
  await expectStatus(response, 201);
  return await jsonOf(response);
};

const createItem = async (
  session: TestSession,
  unitCode: string,
  itemType: 'material' | 'product' = 'material',
  extra: Row = {},
): Promise<Row> => {
  const response = await session.fetch('/items', write({
    name: `物料${unique('N')}`,
    itemType,
    unitCode,
    ...extra,
  }));
  await expectStatus(response, 201);
  return await jsonOf(response);
};

test('R-019 验收2: 建物料与产品由发号服务自动发 M / P 号，编码全表唯一', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await createUnit(admin, unitCode);

  const material = await createItem(admin, unitCode, 'material');
  const product = await createItem(admin, unitCode, 'product');
  expect(material.itemType).toBe('material');
  expect(product.itemType).toBe('product');
  // 底座的格式是 前缀-yyyymmdd-四位序号（main 发号器），满位自动进位。
  expect(String(material.code)).toMatch(/^M-\d{8}-\d{4,}$/u);
  expect(String(product.code)).toMatch(/^P-\d{8}-\d{4,}$/u);
  expect(material.id).not.toBe(product.id);

  const stored = await connection
    .repository<Row>('items')
    .findOne({ filter: { id: String(material.id) } });
  expect(stored?.code).toBe(material.code);
  expect(stored?.status).toBe('active');
  expect(stored?.createdById).toBeDefined();

  // 请求体里带 code 也发号，不会用客户端给的码。
  const forced = await createItem(admin, unitCode, 'material', {
    code: 'HACKED',
  });
  expect(String(forced.code)).toMatch(/^M-\d{8}-\d{4,}$/u);
  expect(forced.code).not.toBe('HACKED');
});

test('R-019 验收3: 改字段不改编码；PATCH 带 code 被 422 拒且库里的行不变', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  const categoryCode = unique('C');
  await createUnit(admin, unitCode);
  const category = await createCategory(admin, categoryCode);
  const item = await createItem(admin, unitCode);
  const id = String(item.id);
  const before = await connection
    .repository<Row>('items')
    .findOne({ filter: { id } });
  expect(before).toBeDefined();

  const patched = await admin.fetch(
    `/items/${id}`,
    write({
      name: '新名称',
      spec: '规格A',
      categoryCode,
      note: '备注',
    }, 'PATCH'),
  );
  await expectStatus(patched, 200);
  const row = await jsonOf(patched);
  expect(row).toMatchObject({
    id,
    code: item.code,
    name: '新名称',
    spec: '规格A',
    categoryCode,
    note: '备注',
  });
  expect(String(category.id)).not.toBe('');

  const immutable = await admin.fetch(
    `/items/${id}`,
    write({ name: '试图改码', code: unique('X') }, 'PATCH'),
  );
  await expectStatus(immutable, 422);
  expect((await jsonOf(immutable)).error?.reason).toBe('ITEM_CODE_IMMUTABLE');

  const empty = await admin.fetch(`/items/${id}`, write({}, 'PATCH'));
  await expectStatus(empty, 422);
  expect((await jsonOf(empty)).error?.reason).toBe('ITEM_EMPTY_PATCH');

  const after = await connection
    .repository<Row>('items')
    .findOne({ filter: { id } });
  expect(after?.name).toBe('新名称');
  expect(after?.code).toBe(item.code);
  // 被 422 拒的请求没有把编码写进库。
  expect(after?.code).not.toBe('HACKED');
});

test('R-019 验收4: 停用后不在在用列表，详情仍读得到；已停用物料先启用才能改', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await createUnit(admin, unitCode);
  const item = await createItem(admin, unitCode);
  const id = String(item.id);

  const deactivated = await admin.fetch(
    `/items/${id}`,
    write({ status: 'inactive' }, 'PATCH'),
  );
  await expectStatus(deactivated, 200);
  expect((await jsonOf(deactivated)).status).toBe('inactive');

  const activeList = await jsonOf(
    await admin.fetch('/items?status=active', get()),
  );
  expect(activeList.items?.map((row) => String(row.id))).not.toContain(id);
  const detail = await admin.fetch(`/items/${id}`, get());
  await expectStatus(detail, 200);
  expect((await jsonOf(detail)).status).toBe('inactive');

  const forbidden = await admin.fetch(
    `/items/${id}`,
    write({ name: '停用后改名' }, 'PATCH'),
  );
  await expectStatus(forbidden, 422);
  expect((await jsonOf(forbidden)).error?.reason).toBe('ITEM_INACTIVE');

  const reactivated = await admin.fetch(
    `/items/${id}`,
    write({ status: 'active' }, 'PATCH'),
  );
  await expectStatus(reactivated, 200);
  expect((await jsonOf(reactivated)).status).toBe('active');
});

test('R-019 验收5: 单位被物料引用时不能停用，改用别的单位后才停用成功', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const usedUnit = unique('U');
  const spareUnit = unique('U');
  await createUnit(admin, usedUnit);
  await createUnit(admin, spareUnit);
  const item = await createItem(admin, usedUnit);
  const id = String(item.id);

  const blocked = await admin.fetch(
    `/units/${usedUnit}`,
    write({ status: 'inactive' }, 'PATCH'),
  );
  await expectStatus(blocked, 422);
  expect((await jsonOf(blocked)).error?.reason).toBe('UNIT_IN_USE');
  const stillActive = await connection
    .repository<Row>('units')
    .findOne({ filter: { code: usedUnit } });
  expect(stillActive?.status).toBe('active');

  const moved = await admin.fetch(
    `/items/${id}`,
    write({ unitCode: spareUnit }, 'PATCH'),
  );
  await expectStatus(moved, 200);
  const released = await admin.fetch(
    `/units/${usedUnit}`,
    write({ status: 'inactive' }, 'PATCH'),
  );
  await expectStatus(released, 200);
  expect((await jsonOf(released)).status).toBe('inactive');

  // 停用单位不能再被新物料引用。
  const rejected = await admin.fetch('/items', write({
    name: '用停用单位',
    itemType: 'material',
    unitCode: usedUnit,
  }));
  await expectStatus(rejected, 422);
  expect((await jsonOf(rejected)).error?.reason).toBe('UNIT_INACTIVE');
});

test('R-019 验收1/接口契约: 单位与分类的建改、重复码、列表筛选与 404', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  const categoryCode = unique('C');
  const unit = await createUnit(admin, unitCode, 2);
  expect(unit).toMatchObject({ code: unitCode, decimals: 2, status: 'active' });
  const category = await createCategory(admin, categoryCode);
  expect(category).toMatchObject({ code: categoryCode, status: 'active' });

  const dupUnit = await admin.fetch('/units', write({
    code: unitCode,
    name: '重复',
  }));
  await expectStatus(dupUnit, 409);
  expect((await jsonOf(dupUnit)).error?.reason).toBe('UNIT_CODE_TAKEN');
  const dupCategory = await admin.fetch('/item-categories', write({
    id: randomUUID(),
    code: categoryCode,
    name: '重复',
  }));
  await expectStatus(dupCategory, 409);
  expect((await jsonOf(dupCategory)).error?.reason).toBe('CATEGORY_CODE_TAKEN');

  const renamed = await admin.fetch(
    `/units/${unitCode}`,
    write({ name: '新单位名' }, 'PATCH'),
  );
  await expectStatus(renamed, 200);
  expect((await jsonOf(renamed)).name).toBe('新单位名');
  const stored = await connection
    .repository<Row>('units')
    .findOne({ filter: { code: unitCode } });
  expect(stored?.name).toBe('新单位名');

  const selfParent = await admin.fetch(
    `/item-categories/${category.id}`,
    write({ parentId: category.id }, 'PATCH'),
  );
  await expectStatus(selfParent, 422);
  expect((await jsonOf(selfParent)).error?.reason).toBe('CATEGORY_INVALID_PARENT');

  const missing = await admin.fetch(`/items/${randomUUID()}`, get());
  await expectStatus(missing, 404);
  expect((await jsonOf(missing)).error?.reason).toBe('ITEM_NOT_FOUND');

  const unitList = await jsonOf(
    await admin.fetch(`/units?q=${encodeURIComponent('新单位名')}`, get()),
  );
  expect(unitList.items?.some((row) => row.code === unitCode)).toBe(true);
  const categoryList = await jsonOf(
    await admin.fetch(`/item-categories?status=active`, get()),
  );
  expect(categoryList.items?.some((row) => row.code === categoryCode)).toBe(true);
});

test('R-019 接口契约: 物料列表按类型、分类、状态与 q 筛选并分页', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  const categoryCode = unique('C');
  await createUnit(admin, unitCode);
  const category = await createCategory(admin, categoryCode);
  const material = await createItem(admin, unitCode, 'material', {
    categoryCode,
    spec: 'UniqueSpec-42',
  });
  const product = await createItem(admin, unitCode, 'product');

  const byType = await jsonOf(
    await admin.fetch('/items?itemType=product', get()),
  );
  expect(byType.items?.map((row) => String(row.id))).toContain(String(product.id));
  expect(byType.items?.map((row) => String(row.id))).not.toContain(String(material.id));

  const byCategory = await jsonOf(
    await admin.fetch(`/items?categoryCode=${categoryCode}`, get()),
  );
  expect(byCategory.items?.map((row) => String(row.id))).toContain(String(material.id));
  expect(byCategory.items?.map((row) => String(row.id))).not.toContain(String(product.id));
  expect(String(category.code)).toBe(categoryCode);

  const byQuery = await jsonOf(
    await admin.fetch('/items?q=uniquespec-42', get()),
  );
  expect(byQuery.items?.map((row) => String(row.id))).toEqual([String(material.id)]);

  const paged = await jsonOf(
    await admin.fetch('/items?page=1&pageSize=1', get()),
  );
  expect(paged.items).toHaveLength(1);
  expect(paged).toMatchObject({ page: 1, pageSize: 1 });
  expect(paged.total).toBeGreaterThanOrEqual(2);
});

/** 加片验收 2：11 个新键写进去、读回来；辅助单位按「1 箱 = 24 件」成对给。 */
test('R-019 加片验收2: 带 11 个新键建物料，详情与列表读回同样的值', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const basicUnit = unique('U');
  const auxUnit = unique('U');
  await createUnit(admin, basicUnit);
  await createUnit(admin, auxUnit);

  const extra: Row = {
    englishName: 'Steel Plate',
    stockMin: 1.5,
    stockMax: 99.25,
    basePurchasePrice: 12.3456,
    baseSalesPrice: 18.5,
    barcode: 'BC-12345',
    brand: 'ACME',
    manufacturerModel: 'M-42',
    auxUnitCode: auxUnit,
    unitRatio: 24,
    purchaseLeadDays: 7,
  };
  const created = await createItem(admin, basicUnit, 'material', extra);
  expect(created).toMatchObject(extra);

  const detail = await jsonOf(await admin.fetch(`/items/${created.id}`, get()));
  expect(detail).toMatchObject(extra);
  const list = await jsonOf(await admin.fetch('/items?pageSize=100', get()));
  const row = list.items?.find((entry) => entry.id === created.id);
  expect(row).toMatchObject(extra);
});

/** 加片验收 3：上下限倒挂、辅助单位不成对、提前期为负都被 422 拒且库里没有这一行。 */
test('R-019 加片验收3: 四个新规则码各拒一次，被拒的行不入库', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  const auxUnit = unique('U');
  await createUnit(admin, unitCode);
  await createUnit(admin, auxUnit);

  const cases = [
    [
      { stockMin: 10, stockMax: 1 },
      'ITEM_LIMIT_INVALID',
    ],
    [{ auxUnitCode: auxUnit }, 'ITEM_AUX_UNIT_INVALID'],
    [{ unitRatio: 24 }, 'ITEM_AUX_UNIT_INVALID'],
    [{ purchaseLeadDays: -1 }, 'ITEM_NUMBER_INVALID'],
    [{ basePurchasePrice: -1 }, 'ITEM_NUMBER_INVALID'],
    [{ auxUnitCode: auxUnit, unitRatio: 0 }, 'ITEM_AUX_UNIT_INVALID'],
  ] as const;
  for (const [extra, reason] of cases) {
    const name = unique('BAD');
    const response = await admin.fetch('/items', write({
      name,
      itemType: 'material',
      unitCode,
      ...extra,
    }));
    await expectStatus(response, 422);
    expect((await jsonOf(response)).error?.reason).toBe(reason);
    expect(
      await connection.repository<Row>('items').count({ filter: { name } }),
    ).toBe(0);
  }
});

/** 加片验收 4：三层类目、第四层拒绝、parentId=root、子孙筛选与 path。 */
test('R-019 加片验收4: 类目三层与深度拒绝，根类目连子孙筛物料', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await createUnit(admin, unitCode);
  const category = async (parentId: string | null, sort: number): Promise<Row> => {
    const code = unique('C');
    const response = await admin.fetch('/item-categories', write({
      id: randomUUID(),
      code,
      name: `分类${code}`,
      parentId,
      sort,
    }));
    await expectStatus(response, 201);
    return await jsonOf(response);
  };

  const root = await category(null, 1);
  const middle = await category(String(root.id), 2);
  const leaf = await category(String(middle.id), 3);
  expect(root.path).toHaveLength(1);
  expect(leaf.path).toEqual([
    { code: root.code, name: root.name },
    { code: middle.code, name: middle.name },
    { code: leaf.code, name: leaf.name },
  ]);
  expect(leaf.sort).toBe(3);

  const tooDeep = await admin.fetch('/item-categories', write({
    id: randomUUID(),
    code: unique('C'),
    name: '第四层',
    parentId: leaf.id,
  }));
  await expectStatus(tooDeep, 422);
  expect((await jsonOf(tooDeep)).error?.reason).toBe('CATEGORY_TOO_DEEP');

  const roots = await jsonOf(await admin.fetch('/item-categories?parentId=root', get()));
  const codes = roots.items?.map((row) => String(row.code)) ?? [];
  expect(codes).toContain(root.code);
  expect(codes).not.toContain(middle.code);
  expect(codes).not.toContain(leaf.code);

  const onRoot = await createItem(admin, unitCode, 'material', {
    categoryCode: root.code,
    brand: 'BRAND-X',
  });
  const onLeaf = await createItem(admin, unitCode, 'material', {
    categoryCode: leaf.code,
  });

  const withSub = await jsonOf(
    await admin.fetch(`/items?categoryCode=${String(root.code)}&includeSubcategories=1`, get()),
  );
  const ids = withSub.items?.map((row) => String(row.id)) ?? [];
  expect(ids).toContain(String(onRoot.id));
  expect(ids).toContain(String(onLeaf.id));

  const exact = await jsonOf(
    await admin.fetch(`/items?categoryCode=${String(root.code)}`, get()),
  );
  const exactIds = exact.items?.map((row) => String(row.id)) ?? [];
  expect(exactIds).toContain(String(onRoot.id));
  expect(exactIds).not.toContain(String(onLeaf.id));

  const byBrand = await jsonOf(await admin.fetch('/items?brand=BRAND-X', get()));
  expect(byBrand.items?.map((row) => String(row.id))).toEqual([String(onRoot.id)]);
});

/** 上传一张编造的假图片，返回 docFiles 的 id。 */
async function uploadFile(session: TestSession, name: string): Promise<string> {
  const form = new FormData();
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  form.append('file', new File([png], name, { type: 'image/png' }));
  const response = await session.fetch('/doc-files', {
    method: 'POST',
    headers: { origin: 'http://localhost' },
    body: form,
  });
  await expectStatus(response, 201);
  return String((await jsonOf(response)).id);
}

/**
 * RS-ITM-011 验收 4：描述换行原样回读、六张图片按数组顺序显示、附件随物品读写；
 * 第七张 422；图片内容按 items.view 放行，没有该动作 403。
 */
test('RS-ITM-011：图片、描述与附件随物品读写，图片内容按 items.view 裁', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await expectStatus(
    await admin.fetch('/units', write({ code: unitCode, name: '单位' })),
    201,
  );
  const first = await uploadFile(admin, 'first.png');
  const second = await uploadFile(admin, 'second.png');
  const attachment = await uploadFile(admin, 'note.png');

  const createdResponse = await admin.fetch('/items', write({
    name: `物料${unique('N')}`,
    itemType: 'material',
    unitCode: unitCode,
    description: '第一行\n第二行',
    imageFileIds: [first, second],
    fileIds: [attachment],
  }));
  await expectStatus(createdResponse, 201);
  const created = await jsonOf(createdResponse);
  const id = String(created.id);
  expect(created.description).toBe('第一行\n第二行');
  expect(created.imageFileIds).toEqual([first, second]);

  const detail = await jsonOf(await admin.fetch(`/items/${id}`, get()));
  expect(detail.description).toBe('第一行\n第二行');
  expect((detail.images as Row[] | undefined)?.map((row) => String(row.id)))
    .toEqual([first, second]);
  expect((detail.files as Row[] | undefined)?.map((row) => String(row.id)))
    .toContain(attachment);

  // 第七张被拒：422，库里的物品没有被改。
  const seven = await Promise.all(
    Array.from({ length: 7 }, (_, index) => uploadFile(admin, `extra${index}.png`)),
  );
  const tooMany = await admin.fetch(`/items/${id}`, write({
    imageFileIds: seven,
  }, 'PATCH'));
  expect(tooMany.status).toBe(422);
  expect((await jsonOf(tooMany)).error?.reason).toBe('ITEM_IMAGE_TOO_MANY');
  const afterReject = await jsonOf(await admin.fetch(`/items/${id}`, get()));
  expect(afterReject.imageFileIds).toEqual([first, second]);

  // 图片内容按 items.view 放行：先在图片仍绑定在物品上时验，避免清空后变成无主文件。
  const viewer = await makeRoleUser(admin, testApp, 'r019media', [
    { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] },
  ]);
  expect((await viewer.session.fetch(`/doc-files/${first}/content`, get())).status)
    .toBe(200);
  const outsider = await makeRoleUser(admin, testApp, 'r019mediaout', []);
  const denied = await outsider.session.fetch(`/doc-files/${first}/content`, get());
  expect(denied.status).toBe(403);

  // 描述与图片都能清空。
  const cleared = await jsonOf(await admin.fetch(`/items/${id}`, write({
    description: null,
    imageFileIds: null,
  }, 'PATCH')));
  expect(cleared.description).toBeNull();
  expect(cleared.imageFileIds).toBeNull();
}, 60_000);

/**
 * 验收退回 1：附件校验的三类失败（不存在 / 已挂到别的物品 / 别人上传的未绑定文件）
 * 都按设计收口成 422 ITEM_FILE_INVALID，不能落到 500。
 */
test('RS-ITM-011：附件校验失败回 422 ITEM_FILE_INVALID', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await createUnit(admin, unitCode);
  const bound = await uploadFile(admin, 'bound.png');
  await createItem(admin, unitCode, 'material', { imageFileIds: [bound] });
  const editor = await makeRoleUser(admin, testApp, 'r019fileerr', [
    { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'manage' }] },
  ]);
  const unownedByOther = await uploadFile(editor.session, 'other.png');

  const cases: readonly { readonly label: string; readonly body: Row }[] = [
    { label: '不存在的 id', body: { fileIds: [unique('NO-FILE')] } },
    { label: '已挂到别的物品', body: { imageFileIds: [bound] } },
    { label: '别人上传的未绑定文件', body: { imageFileIds: [unownedByOther] } },
  ];
  for (const one of cases) {
    const response = await admin.fetch('/items', write({
      name: `物料${unique('N')}`,
      itemType: 'material',
      unitCode,
      ...one.body,
    }));
    await expectStatus(response, 422);
    expect((await jsonOf(response)).error?.reason).toBe('ITEM_FILE_INVALID');
  }
}, 60_000);

/**
 * 验收退回 2：上传人取会话操作人，不是物品建单人；非建单人给已有物品加图是主路径。
 */
test('RS-ITM-011：非建单人给已有物品加图成功', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await createUnit(admin, unitCode);
  const item = await createItem(admin, unitCode);
  const editor = await makeRoleUser(admin, testApp, 'r019itemeditor', [
    { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'manage' }] },
  ]);
  const image = await uploadFile(editor.session, 'editor.png');

  const patched = await editor.session.fetch(
    `/items/${String(item.id)}`,
    write({ imageFileIds: [image] }, 'PATCH'),
  );
  await expectStatus(patched, 200);
  expect((await jsonOf(patched)).imageFileIds).toEqual([image]);

  const detail = await jsonOf(
    await admin.fetch(`/items/${String(item.id)}`, get()),
  );
  expect((detail.images as Row[] | undefined)?.map((row) => String(row.id)))
    .toEqual([image]);
}, 60_000);

/**
 * 主会话裁决：编辑只绑新增的 id，已在 imageFileIds 里的不重新 bind；
 * 移除的 id 走 release。这样将来即使允许共享引用，也不会因旧 id 再校验而失败。
 */
test('RS-ITM-011：编辑只绑新增图片 id，已在组里的不重新 bind', async ({
  testApp, app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await createUnit(admin, unitCode);
  const first = await uploadFile(admin, 'keep.png');
  const item = await createItem(admin, unitCode, 'material', {
    imageFileIds: [first],
  });
  const second = await uploadFile(admin, 'add.png');
  const docFiles = app.container.resolve(docFilesToken);
  const bindAdded = vi.spyOn(docFiles, 'bindAdded');
  const release = vi.spyOn(docFiles, 'release');
  try {
    // 新增：只把 second 交给 bindAdded；first 已在组里，不重新绑。
    const added = await admin.fetch(`/items/${String(item.id)}`, write({
      imageFileIds: [first, second],
    }, 'PATCH'));
    await expectStatus(added, 200);
    expect(bindAdded).toHaveBeenCalledTimes(1);
    expect(bindAdded.mock.calls[0]?.[3]).toEqual([second]);
    expect(release).not.toHaveBeenCalled();

    // 移除：只把 first 交给 release，不再 bind 任何 id。
    bindAdded.mockClear();
    const removed = await admin.fetch(`/items/${String(item.id)}`, write({
      imageFileIds: [second],
    }, 'PATCH'));
    await expectStatus(removed, 200);
    expect(bindAdded).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(release.mock.calls[0]?.[3]).toEqual([first]);
  } finally {
    bindAdded.mockRestore();
    release.mockRestore();
  }
}, 60_000);

/**
 * RS-SAL-005：订单明细的图片列只带首图 id，不落行快照。物品读行（列表 / 详情 / 选项）
 * 每行多回一个可空 `itemImageFileId` = `imageFileIds` 的第一个；没有图片是 null。
 * 写入 schema 不接受这个键：请求体里带的值被剥掉，响应永远从库里的 imageFileIds 派生。
 */
test('RS-SAL-005：物品读行带首图 id（有图 / 无图），写入 schema 不接受 itemImageFileId', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await createUnit(admin, unitCode);
  const first = await uploadFile(admin, 'first.png');
  const second = await uploadFile(admin, 'second.png');

  const name = `物料${unique('N')}`;
  const createdResponse = await admin.fetch('/items', write({
    name,
    itemType: 'material',
    unitCode,
    imageFileIds: [first, second],
    // 写 schema 没有这个键：它不该被收下，回包从 imageFileIds 派生。
    itemImageFileId: 'not-a-real-file',
  }));
  await expectStatus(createdResponse, 201);
  const created = await jsonOf(createdResponse);
  const id = String(created.id);
  expect(created.itemImageFileId).toBe(first);

  // 读行（列表）带同一个派生值。
  const listed = await jsonOf(
    await admin.fetch(`/items?q=${encodeURIComponent(name)}`, get()),
  );
  const listRow = listed.items?.find((row) => String(row.id) === id);
  expect(listRow?.itemImageFileId).toBe(first);

  // 详情行与选项行也一样。
  expect((await jsonOf(await admin.fetch(`/items/${id}`, get()))).itemImageFileId)
    .toBe(first);
  const options = await jsonOf(
    await admin.fetch(`/items/options?q=${encodeURIComponent(name)}`, get()),
  );
  expect(options.items?.find((row) => String(row.id) === id)?.itemImageFileId)
    .toBe(first);

  // PATCH 带这个键也不改任何东西：值仍从 imageFileIds 派生。
  const patched = await admin.fetch(
    `/items/${id}`,
    write({ itemImageFileId: second }, 'PATCH'),
  );
  await expectStatus(patched, 200);
  expect((await jsonOf(patched)).itemImageFileId).toBe(first);

  // 库里的物品表没有这一列：它只是读时派生的键。
  const stored = await connection.repository<Row>('items').findOne({
    filter: { id },
  });
  expect(stored).toBeDefined();
  expect(Object.keys(stored ?? {})).not.toContain('itemImageFileId');

  // 没有图片：null；清空图片后也是 null。
  const bareName = `物料${unique('N')}`;
  const bareResponse = await admin.fetch('/items', write({
    name: bareName,
    itemType: 'material',
    unitCode,
    itemImageFileId: first,
  }));
  await expectStatus(bareResponse, 201);
  const bare = await jsonOf(bareResponse);
  expect(bare.itemImageFileId).toBeNull();

  const cleared = await admin.fetch(
    `/items/${id}`,
    write({ imageFileIds: null }, 'PATCH'),
  );
  await expectStatus(cleared, 200);
  expect((await jsonOf(cleared)).itemImageFileId).toBeNull();
}, 60_000);
