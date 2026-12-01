// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createOrder,
  get,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-021 加片「单据附件」的授权与风险：先授权后读请求体；越权取内容；
 * 绑定别人的文件、超过 10 个、文件不存在三类规则码；响应不回内部列。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;

const upload = (session: TestSession, name = 'doc.pdf'): Promise<Response> => {
  const form = new FormData();
  form.append('file', new File([Buffer.from('%PDF-1.4\n附件内容')], name, { type: 'application/pdf' }));
  return session.fetch('/doc-files', {
    method: 'POST', headers: { origin: 'http://localhost' }, body: form,
  });
};

/** 物品图片位真实上传的是一张图；魔数与 items-api 的夹具一致。 */
const uploadImage = (session: TestSession, name = 'item.png'): Promise<Response> => {
  const form = new FormData();
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  form.append('file', new File([png], name, { type: 'image/png' }));
  return session.fetch('/doc-files', {
    method: 'POST', headers: { origin: 'http://localhost' }, body: form,
  });
};

test('没有任何写动作的会话上传得 403，而且坏请求体不会先拿到 400', async ({ testApp, app }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { id, session: nobody } = await makeRoleUser(
    admin, testApp, 'r021noupload', [
      { resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'view' }] },
    ],
  );
  // R-021 请购单与 R-066 请款单都给 staff 补了建/改，也就补了附件上传入口；
  // 撤掉基线 staff，才是真正「没有任何写动作」的会话。
  await app.container.resolve(authorizationToken).permissionSets.revoke(`user:${id}:staff`);
  for (const init of [
    { method: 'POST', headers: { origin: 'http://localhost' }, body: 'not multipart' },
    { method: 'POST', headers: { origin: 'http://localhost' }, body: new FormData() },
  ] as RequestInit[]) {
    const response = await nobody.fetch('/doc-files', init);
    expect(response.status, '先授权后读内容').toBe(403);
  }
  // 不存在的文件是 404；已存在的未绑定文件只有上传人能取（见 api 测试）。
  expect((await nobody.fetch('/doc-files/missing/content', get())).status).toBe(404);
}, TIMEOUT);

test('RS-ITM-011：物品图片上传要 items.manage，只有 items.view 的会话 403', async ({
  testApp, app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const manager = await makeRoleUser(admin, testApp, 'r019itemupload', [
    { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'manage' }] },
  ]);
  // 撤掉基线 staff：manager 唯一的写动作就是 items.manage，上传才真的在验这一条。
  await app.container
    .resolve(authorizationToken)
    .permissionSets.revoke(`user:${manager.id}:staff`);
  expect((await uploadImage(manager.session)).status).toBe(201);

  // 基线 staff 可能带别的单据写动作；撤掉它，才是「只有 items.view」的会话。
  const viewer = await makeRoleUser(admin, testApp, 'r019itemview', [
    { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] },
  ]);
  await app.container
    .resolve(authorizationToken)
    .permissionSets.revoke(`user:${viewer.id}:staff`);
  expect((await uploadImage(viewer.session, 'viewer.png')).status).toBe(403);
}, TIMEOUT);

test('绑定到出入库草稿：持 stockView 可取内容，没stockView 的会话 403', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const warehouse = await jsonOf(await admin.fetch('/warehouses', write({
    code: unique('DOC-WH'), name: '附件仓',
  })));
  const file = await jsonOf(await upload(admin));
  const created = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt', fileIds: [String(file.id)],
    lines: [{ itemId: item, warehouseId: warehouse.id, qty: 2 }],
  }));
  expect(created.status, `建带附件单据失败：${await created.clone().text()}`).toBe(201);
  const doc = await jsonOf(created);
  expect(doc.files).toHaveLength(1);
  const stored = await connection.repository<Row>('docFiles').findOne({ filter: { id: file.id } });
  expect(stored?.ownerType).toBe('stock_doc');
  expect((await admin.fetch(`/doc-files/${String(file.id)}/content`, get())).status).toBe(200);
  const { session: outsider } = await makeRoleUser(
    admin, testApp, 'r021stockoutsider', [
      { resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'warehouseView' }] },
    ],
  );
  expect((await outsider.fetch(`/doc-files/${String(file.id)}/content`, get())).status).toBe(403);
}, TIMEOUT);

test('风险反向：不存在的文件 404，超过 10 个 400，任何响应里都没有内部列', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const supplierId = String((await jsonOf(await admin.fetch('/suppliers', write({
    name: unique('附件供应商'),
  })))).id);
  const base = {
    supplierId, orderDate: '2026-11-28', lines: [{ itemId: item, qty: 1 }],
  };
  const missing = await admin.fetch('/purchase-orders', write({
    ...base, fileIds: [unique('NO-FILE')],
  }));
  expect(missing.status).toBe(404);
  expect((await jsonOf(missing)).error?.reason).toBe('FILE_NOT_FOUND');

  const ids: string[] = [];
  for (let index = 0; index < 11; index += 1) {
    const response = await upload(admin, `f${index}.pdf`);
    expect(response.status).toBe(201);
    const file = await jsonOf(response);
    expect(Object.keys(file).sort()).toEqual(['contentType', 'id', 'name', 'size']);
    ids.push(String(file.id));
  }
  const tooMany = await admin.fetch('/purchase-orders', write({ ...base, fileIds: ids }));
  expect(tooMany.status, `超过 10 个应被拒：${await tooMany.clone().text()}`).toBe(400);
  expect((await jsonOf(tooMany)).error?.reason).toBe('FILE_TOO_MANY');

  const order = await createOrder(admin, 'purchase', { lines: [{ itemId: item, qty: 1 }] });
  for (const response of [
    await admin.fetch(`/purchase-orders/${String(order.id)}`, get()),
    await admin.fetch(`/doc-files/${ids[0]}/content`, get()),
  ]) {
    const text = await response.clone().text();
    expect(text).not.toContain('storageKey');
    expect(text).not.toContain('createdById');
  }
}, TIMEOUT);

/**
 * R-070 第三批复刻（RS-IQC-008）：检验单附件上传过建/改动作，取内容过 inspectionOrders.view。
 * 只有建动作的人能上传并绑定，但取不到内容；只有窄读的仓管也取不到。
 */
test('绑定到检验单：建/改动作可上传，内容按 inspectionOrders.view 读', async ({
  testApp, app, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'purchase', { lines: [{ itemId: item, qty: 2 }] });
  expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status)
    .toBe(200);

  const creator = await makeRoleUser(admin, testApp, 'r070filecreator', [
    { resource: { type: 'composite', id: 'inspectionOrders' }, actions: [{ action: 'create' }] },
  ]);
  // 撤掉基线 staff：staff 自带别的单据写动作，留着会让 WRITE_CHECKS 的检验单条目
  // 失去判别性（删掉 inspectionOrders 写检查，上传照样绿）。撤掉后只剩 create。
  await app.container.resolve(authorizationToken)
    .permissionSets.revoke(`user:${creator.id}:staff`);
  await createEmployee(connection, creator.id);
  const uploaded = await upload(creator.session, 'inspection.pdf');
  expect(uploaded.status, `上传失败：${await uploaded.clone().text()}`).toBe(201);
  const file = await jsonOf(uploaded);
  const created = await creator.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    fileIds: [String(file.id)],
    lines: [{
      itemId: item, inspectionTypeCode: 'full', receivedQty: 2, inspectionQty: 2,
      qualifiedQty: 2, samplingQty: 0, samplingQualifiedQty: 0,
    }],
  }));
  expect(created.status, `建带附件检验单失败：${await created.clone().text()}`).toBe(201);
  expect((await jsonOf(created)).files).toHaveLength(1);
  const stored = await connection.repository<Row>('docFiles')
    .findOne({ filter: { id: file.id } });
  expect(stored?.ownerType).toBe('inspection');

  // 上传人只有建动作：附件已绑定，读内容仍要 view。
  expect(
    (await creator.session.fetch(`/doc-files/${String(file.id)}/content`, get())).status,
    '没有 inspectionOrders.view 取不到内容',
  ).toBe(403);

  const viewer = await makeRoleUser(admin, testApp, 'r070fileviewer', [
    { resource: { type: 'composite', id: 'inspectionOrders' }, actions: [{ action: 'view' }] },
  ]);
  expect(
    (await viewer.session.fetch(`/doc-files/${String(file.id)}/content`, get())).status,
  ).toBe(200);

  const keeper = await makeRoleUser(admin, testApp, 'r070filekeeper', [
    {
      resource: { type: 'composite', id: 'inspectionOrders' },
      actions: [{ action: 'receiveView' }, { action: 'fqcReceiveView' }],
    },
  ]);
  expect(
    (await keeper.session.fetch(`/doc-files/${String(file.id)}/content`, get())).status,
    '仓管只有窄读，取不到整张检验单的附件',
  ).toBe(403);
}, TIMEOUT);
