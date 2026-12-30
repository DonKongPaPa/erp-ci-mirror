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
  createPartner,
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

const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n附件内容');
const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);

const uploadBytes = async (
  session: TestSession,
  bytes: Uint8Array,
  name: string,
  contentType: string,
): Promise<Row> => {
  const form = new FormData();
  form.append('file', new File([bytes], name, { type: contentType }));
  const response = await session.fetch('/doc-files', {
    method: 'POST', headers: { origin: 'http://localhost' }, body: form,
  });
  expect(response.status, `上传 ${name} 失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
};

const expectContent = async (
  session: TestSession,
  id: unknown,
  expected: Uint8Array,
): Promise<void> => {
  const response = await session.fetch(`/doc-files/${String(id)}/content`, get());
  expect(
    response.status,
    `取附件 ${String(id)} 内容失败：${await response.clone().text()}`,
  ).toBe(200);
  expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(expected));
};

const ownerTypeOf = async (
  connection: Parameters<typeof createItem>[0],
  id: unknown,
): Promise<unknown> => {
  const row = await connection.repository<Row>('docFiles').findOne({ filter: { id } });
  return row?.ownerType;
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
    expect(Object.keys(file).sort()).toEqual(['category', 'contentType', 'id', 'name', 'size']);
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

test('R-022 附件读授权：报价单按 quotations.view、报价公式按 quotationConfigs.view 放行', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const customer = await createPartner(admin, { isCustomer: true });

  // 有报价单查看与建单权限的会话上传并绑定到报价单；上传过 WRITE_CHECKS（这里借 salesOrders.create）。
  const quoteUser = await makeRoleUser(admin, testApp, 'r22qread', [
    {
      resource: { type: 'composite', id: 'quotations' },
      actions: [{ action: 'view' }, { action: 'create' }],
    },
    { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'create' }] },
  ]);
  const quoteFile = await uploadBytes(
    quoteUser.session, PDF_BYTES, 'quote-read.pdf', 'application/pdf',
  );
  const quoteResponse = await quoteUser.session.fetch('/quotations', write({
    customerId: customer.id,
    quoteDate: '2026-11-27',
    lines: [{ itemId: item, qty: 1 }],
    fileIds: [String(quoteFile.id)],
  }));
  expect(
    quoteResponse.status,
    `建报价单失败：${await quoteResponse.clone().text()}`,
  ).toBe(201);
  const quote = await jsonOf(quoteResponse);
  expect(quote.files).toHaveLength(1);
  expect(await ownerTypeOf(connection, quoteFile.id)).toBe('quotation');
  await expectContent(quoteUser.session, quoteFile.id, PDF_BYTES);

  // 没有 quotations.view 的会话取内容仍 403；别的资源上的 view 不放行。
  const quoteWriter = await makeRoleUser(admin, testApp, 'r22qwrite', [
    {
      resource: { type: 'composite', id: 'quotations' },
      actions: [{ action: 'create' }, { action: 'update' }, { action: 'confirm' }],
    },
  ]);
  expect(
    (await quoteWriter.session.fetch(`/doc-files/${String(quoteFile.id)}/content`, get())).status,
    '没有 quotations.view 不应放行报价单附件',
  ).toBe(403);
  const configViewer = await makeRoleUser(admin, testApp, 'r22qcross', [
    { resource: { type: 'composite', id: 'quotationConfigs' }, actions: [{ action: 'view' }] },
  ]);
  expect(
    (await configViewer.session.fetch(`/doc-files/${String(quoteFile.id)}/content`, get())).status,
    'quotationConfigs.view 不应放行报价单附件',
  ).toBe(403);

  // 报价公式：quotationConfigs.view 放行，整条链路同样先上传、再随公式绑定。
  const formulaUser = await makeRoleUser(admin, testApp, 'r22fread', [
    {
      resource: { type: 'composite', id: 'quotationConfigs' },
      actions: [{ action: 'view' }, { action: 'create' }],
    },
    { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'create' }] },
  ]);
  const formulaFile = await uploadBytes(
    formulaUser.session, PDF_BYTES, 'formula-read.pdf', 'application/pdf',
  );
  const formulaResponse = await formulaUser.session.fetch('/quotation-formulas', write({
    name: unique('附件公式'),
    resultCode: 'total',
    decimalPlaces: '2',
    fileIds: [String(formulaFile.id)],
  }));
  expect(
    formulaResponse.status,
    `建报价公式失败：${await formulaResponse.clone().text()}`,
  ).toBe(201);
  const formula = await jsonOf(formulaResponse);
  expect(formula.files).toHaveLength(1);
  expect(await ownerTypeOf(connection, formulaFile.id)).toBe('quotation_formula');
  await expectContent(formulaUser.session, formulaFile.id, PDF_BYTES);

  const formulaWriter = await makeRoleUser(admin, testApp, 'r22fwrite', [
    {
      resource: { type: 'composite', id: 'quotationConfigs' },
      actions: [{ action: 'create' }, { action: 'update' }],
    },
  ]);
  expect(
    (await formulaWriter.session.fetch(
      `/doc-files/${String(formulaFile.id)}/content`, get(),
    )).status,
    '没有 quotationConfigs.view 不应放行报价公式附件',
  ).toBe(403);
  const quotationViewer = await makeRoleUser(admin, testApp, 'r22fcross', [
    { resource: { type: 'composite', id: 'quotations' }, actions: [{ action: 'view' }] },
  ]);
  expect(
    (await quotationViewer.session.fetch(
      `/doc-files/${String(formulaFile.id)}/content`, get(),
    )).status,
    'quotations.view 不应放行报价公式附件',
  ).toBe(403);
}, 60_000);

test('R-019 附件读授权：BOM 表头与工序行附件都按 boms.view 放行', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  const unitResponse = await admin.fetch('/units', write({ code: unitCode, name: '附件单位' }));
  expect(unitResponse.status, `建单位失败：${await unitResponse.clone().text()}`).toBe(201);
  const product = await jsonOf(await admin.fetch('/items', write({
    name: unique('附件成品'), itemType: 'product', unitCode,
  })));
  const material = await jsonOf(await admin.fetch('/items', write({
    name: unique('附件配件'), itemType: 'material', unitCode,
  })));

  // 有 BOM 查看与建单权限的会话上传并绑表头与工序行附件（上传借 salesOrders.create）。
  const bomUser = await makeRoleUser(admin, testApp, 'r19bread', [
    {
      resource: { type: 'composite', id: 'boms' },
      actions: [{ action: 'view' }, { action: 'create' }],
    },
    { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'create' }] },
  ]);
  const headerFile = await uploadBytes(
    bomUser.session, PDF_BYTES, 'bom-header.pdf', 'application/pdf',
  );
  const operationFile = await uploadBytes(
    bomUser.session, PDF_BYTES, 'bom-operation.pdf', 'application/pdf',
  );
  const bomResponse = await bomUser.session.fetch('/boms', write({
    version: '1',
    productId: product.id,
    effectiveFrom: '2026-01-01',
    lines: [{ itemId: material.id, qty: 2 }],
    fileIds: [String(headerFile.id)],
    operations: [{
      stepNo: 1,
      operationCode: 'OP-MANUAL',
      name: '手工工序',
      fileIds: [String(operationFile.id)],
    }],
  }));
  expect(bomResponse.status, `建 BOM 失败：${await bomResponse.clone().text()}`).toBe(201);
  const bom = await jsonOf(bomResponse);
  expect(bom.files).toHaveLength(1);
  const operation = (bom.operations as Row[])[0];
  expect(operation?.files).toHaveLength(1);
  expect(await ownerTypeOf(connection, headerFile.id)).toBe('bom');
  expect(await ownerTypeOf(connection, operationFile.id)).toBe('bom_operation');
  await expectContent(bomUser.session, headerFile.id, PDF_BYTES);
  await expectContent(bomUser.session, operationFile.id, PDF_BYTES);

  // 只有 boms.view 的会话两个都取得到；没有 view（建 / 改 / 展开）取不到，别的资源也不放行。
  const viewer = await makeRoleUser(admin, testApp, 'r19bview', [
    { resource: { type: 'composite', id: 'boms' }, actions: [{ action: 'view' }] },
  ]);
  await expectContent(viewer.session, headerFile.id, PDF_BYTES);
  await expectContent(viewer.session, operationFile.id, PDF_BYTES);

  const nonViewer = await makeRoleUser(admin, testApp, 'r19bneg', [
    {
      resource: { type: 'composite', id: 'boms' },
      actions: [{ action: 'create' }, { action: 'update' }, { action: 'explode' }],
    },
  ]);
  const itemViewer = await makeRoleUser(admin, testApp, 'r19bcross', [
    { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] },
  ]);
  for (const fileId of [headerFile.id, operationFile.id]) {
    expect(
      (await nonViewer.session.fetch(`/doc-files/${String(fileId)}/content`, get())).status,
      '没有 boms.view 不应放行 BOM 附件',
    ).toBe(403);
    expect(
      (await itemViewer.session.fetch(`/doc-files/${String(fileId)}/content`, get())).status,
      'items.view 不应放行 BOM 附件',
    ).toBe(403);
  }
}, 60_000);

test('既有读授权未变：销售订单、客户、物料（附件与商品图）取内容行为逐条不变', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);

  // 销售订单：salesOrders.view 与既有的 ship 放行，只有建动作不放行。
  const item = await createItem(connection);
  const orderFile = await uploadBytes(admin, PDF_BYTES, 'order.pdf', 'application/pdf');
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 1 }],
    fileIds: [String(orderFile.id)],
  });
  expect(order.files).toHaveLength(1);
  expect(await ownerTypeOf(connection, orderFile.id)).toBe('sales_order');
  for (const check of [
    { action: 'view', expected: 200 },
    { action: 'ship', expected: 200 },
    { action: 'create', expected: 403 },
  ] as const) {
    const user = await makeRoleUser(admin, testApp, `r21ord${check.action}`, [
      {
        resource: { type: 'composite', id: 'salesOrders' },
        actions: [{ action: check.action }],
      },
    ]);
    if (check.expected === 200) {
      await expectContent(user.session, orderFile.id, PDF_BYTES);
    } else {
      expect(
        (await user.session.fetch(`/doc-files/${String(orderFile.id)}/content`, get())).status,
        `salesOrders.${check.action} 不应放行销售订单附件`,
      ).toBe(403);
    }
  }

  // 客户：customers.view 放行，只有建动作不放行。
  const customerFile = await uploadBytes(admin, PDF_BYTES, 'customer.pdf', 'application/pdf');
  const customerResponse = await admin.fetch('/customers', write({
    name: unique('附件客户'),
    taxId: unique('TAX'),
    fileIds: [String(customerFile.id)],
  }));
  expect(
    customerResponse.status,
    `建客户失败：${await customerResponse.clone().text()}`,
  ).toBe(201);
  const customer = await jsonOf(customerResponse);
  expect(customer.files).toHaveLength(1);
  expect(await ownerTypeOf(connection, customerFile.id)).toBe('customer');
  const customerViewer = await makeRoleUser(admin, testApp, 'r14cusview', [
    { resource: { type: 'composite', id: 'customers' }, actions: [{ action: 'view' }] },
  ]);
  await expectContent(customerViewer.session, customerFile.id, PDF_BYTES);
  const customerCreator = await makeRoleUser(admin, testApp, 'r14cuscreate', [
    { resource: { type: 'composite', id: 'customers' }, actions: [{ action: 'create' }] },
  ]);
  expect(
    (await customerCreator.session.fetch(
      `/doc-files/${String(customerFile.id)}/content`, get(),
    )).status,
    'customers.create 不应放行客户附件',
  ).toBe(403);

  // 物料：item 与 item_image 都按 items.view 放行，只有 items.manage 不放行。
  const unitCode = unique('U');
  const unitResponse = await admin.fetch('/units', write({ code: unitCode, name: '附件单位' }));
  expect(unitResponse.status).toBe(201);
  const itemFile = await uploadBytes(admin, PDF_BYTES, 'item.pdf', 'application/pdf');
  const itemImage = await uploadBytes(admin, PNG_BYTES, 'item.png', 'image/png');
  const itemResponse = await admin.fetch('/items', write({
    name: unique('附件物料'),
    itemType: 'material',
    unitCode,
    fileIds: [String(itemFile.id)],
    imageFileIds: [String(itemImage.id)],
  }));
  expect(
    itemResponse.status,
    `建物料失败：${await itemResponse.clone().text()}`,
  ).toBe(201);
  expect(await ownerTypeOf(connection, itemFile.id)).toBe('item');
  expect(await ownerTypeOf(connection, itemImage.id)).toBe('item_image');
  const itemViewer = await makeRoleUser(admin, testApp, 'r19itemview', [
    { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] },
  ]);
  await expectContent(itemViewer.session, itemFile.id, PDF_BYTES);
  await expectContent(itemViewer.session, itemImage.id, PNG_BYTES);
  const itemManager = await makeRoleUser(admin, testApp, 'r19itemmng', [
    { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'manage' }] },
  ]);
  for (const fileId of [itemFile.id, itemImage.id]) {
    expect(
      (await itemManager.session.fetch(`/doc-files/${String(fileId)}/content`, get())).status,
      'items.manage 不应放行物料附件与商品图',
    ).toBe(403);
  }
}, 60_000);
