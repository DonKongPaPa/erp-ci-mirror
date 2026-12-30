// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createDictEntry,
  createEmployee,
  createOrder,
  createPartner,
  createWarehouse,
  get,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-022 端点：建单自动取号、草稿整单替换、提交/取消、生成出库单的部分与全量，
 * 以及规则码。每条断言都从真库读回写入结果。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
const PATH = '/sales-orders';

test('建单自动取号：XS 前缀、客户摘要、明细整单写入，服务端列不收', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createPartner(admin, { isCustomer: true });
  const item = await createItem(connection);
  const response = await admin.fetch(PATH, write({
    customerId: customer.id,
    orderDate: '2026-11-26',
    remark: '首张销售单',
    orderNo: '伪造的号',
    status: 'shipped',
    lines: [{ itemId: item, qty: 8, price: 12, shippedQty: 999 }],
  }));
  expect(response.status, `建单失败：${await response.clone().text()}`).toBe(201);
  const order = await jsonOf(response);
  expect(String(order.orderNo)).toMatch(/^XS-\d{8}-\d{4,}$/u);
  expect(order).toMatchObject({
    customerId: customer.id, orderDate: '2026-11-26', status: 'draft',
    remark: '首张销售单', submittedAt: null,
  });
  expect(order.customer).toMatchObject({ id: customer.id, code: customer.code, name: customer.name });
  expect(Object.keys(order.customer ?? {})).not.toContain('email');
  expect(Object.keys(order)).not.toContain('createdById');
  expect(order.lines?.[0]).toMatchObject({
    itemId: item, qty: 8, price: 12, shippedQty: 0, remainingQty: 8,
  });
  const stored = await connection.repository<Row>('salesOrders').findOne({ filter: { id: order.id } });
  expect(stored?.orderNo).toBe(order.orderNo);
  expect(stored?.status).toBe('draft');
}, TIMEOUT);

test('草稿整单替换、提交写 submittedAt、取消与没有删除', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const order = await createOrder(admin, 'sales', { lines: [{ itemId: itemA, qty: 2 }] });
  const id = String(order.id);

  const patched = await admin.fetch(`${PATH}/${id}`, write({
    remark: '换掉明细',
    lines: [{ itemId: itemB, qty: 6, price: 9 }],
  }, 'PATCH'));
  expect(patched.status, `改草稿失败：${await patched.clone().text()}`).toBe(200);
  const body = await jsonOf(patched);
  expect(body.orderNo).toBe(order.orderNo);
  expect(body.lines?.[0]).toMatchObject({ itemId: itemB, qty: 6, remainingQty: 6 });
  expect(
    await connection.repository<Row>('salesOrderLines').findMany({ filter: { orderId: id } }),
  ).toHaveLength(1);

  const submitted = await admin.fetch(`${PATH}/${id}/submit`, write());
  expect(submitted.status).toBe(200);
  const submittedBody = await jsonOf(submitted);
  expect(submittedBody.status).toBe('ordered');
  expect(submittedBody.submittedAt).not.toBeNull();

  const refused = await admin.fetch(`${PATH}/${id}`, write({ remark: '还想改' }, 'PATCH'));
  expect(refused.status).toBe(422);
  expect((await jsonOf(refused)).error?.reason).toBe('ORDER_NOT_DRAFT');

  const cancelled = await admin.fetch(`${PATH}/${id}/cancel`, write({ reason: '已提交录错，取消重开' }));
  expect(cancelled.status, `取消失败：${await cancelled.clone().text()}`).toBe(200);
  expect((await jsonOf(cancelled)).status).toBe('cancelled');
  const removed = await admin.fetch(`${PATH}/${id}`, { method: 'DELETE', headers: { origin: 'http://localhost' } });
  expect([404, 405]).toContain(removed.status);
}, TIMEOUT);

test('规则码：往来单位与物料校验、重复物料、空明细、空 PATCH、不存在的订单', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const inactiveItem = await createItem(connection, 'inactive');
  const supplier = await createPartner(admin, { isSupplier: true });
  const customer = await createPartner(admin, { isCustomer: true });
  // 客户没有状态：旧适配层的「停用客户」夹具随这一片下线，订单其余规则不变。

  const reject = async (body: unknown, reason: string, status = 422): Promise<void> => {
    const response = await admin.fetch(PATH, write(body));
    expect(response.status, `${reason}: ${await response.clone().text()}`).toBe(status);
    expect((await jsonOf(response)).error?.reason).toBe(reason);
  };
  const base = (customerId: unknown, lines: unknown) => ({
    customerId, orderDate: '2026-11-27', lines,
  });
  await reject(base(unique('NO-CUSTOMER'), [{ itemId: item, qty: 1 }]), 'PARTNER_NOT_FOUND', 404);
  await reject(base(supplier.id, [{ itemId: item, qty: 1 }]), 'PARTNER_NOT_CUSTOMER');
  await reject(base(customer.id, [{ itemId: item, qty: -1 }]), 'ORDER_LINE_INVALID');
  await reject(base(customer.id, [{ itemId: item, qty: 1 }, { itemId: item, qty: 2 }]), 'ORDER_LINE_DUPLICATED');
  await reject(base(customer.id, [{ itemId: unique('NO-ITEM'), qty: 1 }]), 'ITEM_NOT_FOUND', 404);

  // 草稿放宽：空明细与停用物料都 201；拒绝移到提交。
  const draft = async (body: unknown): Promise<Row> => {
    const response = await admin.fetch(PATH, write(body));
    expect(response.status, `草稿应 201：${await response.clone().text()}`).toBe(201);
    return await jsonOf(response);
  };
  const drafts = [
    [await draft(base(customer.id, [])), 'ORDER_LINES_REQUIRED'],
    [await draft(base(customer.id, [{ itemId: inactiveItem, qty: 1 }])), 'ITEM_INACTIVE'],
  ] as const;
  for (const [row, reason] of drafts) {
    const submitted = await admin.fetch(`${PATH}/${String(row.id)}/submit`, write());
    expect(submitted.status, `提交应 422 ${reason}：${await submitted.clone().text()}`).toBe(422);
    expect((await jsonOf(submitted)).error?.reason).toBe(reason);
  }

  const order = await createOrder(admin, 'sales', { lines: [{ itemId: item, qty: 1 }] });
  const empty = await admin.fetch(`${PATH}/${String(order.id)}`, write({}, 'PATCH'));
  expect(empty.status).toBe(422);
  expect((await jsonOf(empty)).error?.reason).toBe('ORDER_EMPTY_PATCH');
  const missing = await admin.fetch(`${PATH}/${unique('NO-ORDER')}`, get());
  expect(missing.status).toBe(404);
  expect((await jsonOf(missing)).error?.reason).toBe('ORDER_NOT_FOUND');
}, TIMEOUT);

test('列表过滤与详情形状：列表不带明细但带客户三列，详情带客户四列', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const customer = await createPartner(admin, { isCustomer: true });
  const order = await createOrder(admin, 'sales', {
    customerId: customer.id, lines: [{ itemId: item, qty: 3 }],
  });
  const list = await jsonOf(await admin.fetch(
    `${PATH}?status=draft&customerId=${String(customer.id)}&q=订单测试&page=1&pageSize=5`
    + `&from=2020-01-01T00:00:00Z&to=2099-01-01T00:00:00Z`, get(),
  ));
  expect(list.items?.map((row) => String(row.id))).toContain(String(order.id));
  expect(list).toMatchObject({ page: 1, pageSize: 5 });
  expect(list.items?.some((row) => 'lines' in row)).toBe(false);
  // R-022 复刻补齐第 4 条：销售列表行带客户摘要，但只要三个键。
  expect(list.items?.every((row) =>
    Object.keys((row.customer ?? {}) as Row).sort().join(',') === 'code,id,name',
  )).toBe(true);
  const detail = await jsonOf(await admin.fetch(`${PATH}/${String(order.id)}`, get()));
  expect(detail.lines).toHaveLength(1);
  expect(detail.customer).toMatchObject({ id: customer.id });

  // 物品概要是数组、只含本单物品：再建一张含另一件物品的单，逐行比对编码。
  const otherItem = await createItem(connection);
  const otherCustomer = await createPartner(admin, { isCustomer: true });
  const otherOrder = await createOrder(admin, 'sales', {
    customerId: otherCustomer.id, lines: [{ itemId: otherItem, qty: 3 }],
  });
  const itemRows = await connection.repository<{ readonly id: string; readonly code: string }>(
    'items',
  ).findMany();
  const codeOf = new Map(itemRows.map((row) => [row.id, row.code]));
  const all = await jsonOf(await admin.fetch(`${PATH}?page=1&pageSize=100`, get()));
  const rowOf = (id: unknown) =>
    (all.items as Row[]).find((row) => String(row.id) === String(id))!;
  expect((rowOf(order.id).itemSummary as Row[]).map((row) => row.code))
    .toEqual([codeOf.get(item)]);
  expect((rowOf(otherOrder.id).itemSummary as Row[]).map((row) => row.code))
    .toEqual([codeOf.get(otherItem)]);
  expect((rowOf(order.id).itemSummary as Row[]).map((row) => row.code))
    .not.toContain(codeOf.get(otherItem));
}, TIMEOUT);

test('生成出库单：默认全量、指定行/部分行、超额与重复生成被拒，取消被单据挡住', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const warehouse = await createWarehouse(admin);
  const draft = await createOrder(admin, 'sales', {
    lines: [{ itemId: itemA, qty: 10 }, { itemId: itemB, qty: 5 }],
  });
  const beforeSubmit = await admin.fetch(`${PATH}/${String(draft.id)}/create-issue`, write({
    warehouseId: warehouse.id,
  }));
  expect(beforeSubmit.status).toBe(422);
  expect((await jsonOf(beforeSubmit)).error?.reason).toBe('ORDER_NOT_ISSUABLE');

  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: itemA, qty: 10 }, { itemId: itemB, qty: 5 }],
  });
  const id = String(order.id);
  expect((await admin.fetch(`${PATH}/${id}/submit`, write())).status).toBe(200);
  const orderLines = (await jsonOf(await admin.fetch(`${PATH}/${id}`, get()))).lines!;
  const lineA = orderLines.find((line) => line.itemId === itemA)!;
  expect(lineA, '测试前置：应当找得到 itemA 对应的订单行').toBeDefined();

  const partial = await admin.fetch(`${PATH}/${id}/create-issue`, write({
    warehouseId: warehouse.id,
    lines: [{ lineId: lineA.id, qty: 4 }],
  }));
  expect(partial.status, `生成出库单失败：${await partial.clone().text()}`).toBe(201);
  const doc = await jsonOf(partial);
  expect(doc).toMatchObject({
    docType: 'out',
    reason: 'sales_issue',
    status: 'draft',
    sourceType: 'sales_order',
    sourceId: id,
  });
  expect(doc.lines?.[0]).toMatchObject({
    itemId: itemA, warehouseId: warehouse.id, qty: 4, batchNo: '',
  });
  const afterPartial = await jsonOf(await admin.fetch(`${PATH}/${id}`, get()));
  expect(afterPartial.lines?.find((line) => line.itemId === itemA)).toMatchObject({
    shippedQty: 0, remainingQty: 6,
  });

  const tooMuch = await admin.fetch(`${PATH}/${id}/create-issue`, write({
    warehouseId: warehouse.id,
    lines: [{ lineId: lineA.id, qty: 7 }],
  }));
  expect(tooMuch.status).toBe(422);
  expect((await jsonOf(tooMuch)).error?.reason).toBe('ORDER_QTY_EXCEEDS_REMAINING');
  const cancel = await admin.fetch(`${PATH}/${id}/cancel`, write());
  expect(cancel.status).toBe(422);
  expect((await jsonOf(cancel)).error?.reason).toBe('ORDER_NOT_CANCELLABLE');

  const rest = await admin.fetch(`${PATH}/${id}/create-issue`, write({ warehouseId: warehouse.id }));
  expect(rest.status, `按剩余全量生成失败：${await rest.clone().text()}`).toBe(201);
  const restDoc = await jsonOf(rest);
  expect(restDoc.lines?.map((line) => Number(line.qty)).sort()).toEqual([5, 6]);
  const afterAll = await jsonOf(await admin.fetch(`${PATH}/${id}`, get()));
  expect(afterAll.lines?.every((line) => Number(line.remainingQty) === 0)).toBe(true);
  const again = await admin.fetch(`${PATH}/${id}/create-issue`, write({ warehouseId: warehouse.id }));
  expect(again.status).toBe(422);
  expect((await jsonOf(again)).error?.reason).toBe('ORDER_LINES_ALREADY_ISSUED');
  expect(
    await connection.repository<Row>('stockDocs').findMany({
      filter: { sourceType: 'sales_order', sourceId: id },
    }),
  ).toHaveLength(2);
}, TIMEOUT);


test('加片金额与经办人：两行含税单价 226、税率 13、数量 5，默认登录人', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createPartner(admin, { isCustomer: true });
  const warehouse = await createWarehouse(admin);
  const items = [await createItem(connection), await createItem(connection)];
  await createDictEntry(connection, 'project', 'SALES-PROJ');
  await createDictEntry(connection, 'settlement', 'SALES-SET');

  const username = unique('r022handler');
  const password = 'R022-handler-123!';
  const created = await admin.fetch('/users', write({
    name: username, username, email: `${username.toLowerCase()}@example.test`,
    password, roleScopes: { app: ['sales'] },
  }));
  expect(created.status).toBe(201);
  const userId = String((await jsonOf(created)).data?.id);
  expect(userId, '前置：用户 id').toBeTruthy();
  await createEmployee(connection, userId);
  const seller = await signIn(testApp, { username, password });

  const order = await jsonOf(await seller.fetch('/sales-orders', write({
    customerId: customer.id,
    orderDate: '2026-11-27',
    warehouseId: warehouse.id,
    contactName: '测试联系人',
    deliveryAddress: '测试交货地址',
    customerOrderNo: 'CUST-TEST-1',
    settlementCode: 'SALES-SET',
    projectCode: 'SALES-PROJ',
    lines: [
      { itemId: items[0], qty: 5, price: 226, taxRate: 13, deliveryDate: '2026-12-02' },
      { itemId: items[1], qty: 5, price: 226, taxRate: 13, deliveryDate: '2026-12-06' },
    ],
  })));
  expect(order.handler).toMatchObject({ userId });
  expect(Object.keys(order.handler as Row).sort()).toEqual(['name', 'userId']);
  expect(order).toMatchObject({
    customerOrderNo: 'CUST-TEST-1', totalQty: 10,
    taxIncludedTotal: 2260, taxExcludedTotal: 2000, taxTotal: 260, payableTotal: 2260,
    latestDeliveryDate: '2026-12-06',
  });
  for (const line of order.lines!) {
    expect(line).toMatchObject({
      taxExcludedPrice: 200, taxExcludedAmount: 1000, taxAmount: 130, taxIncludedAmount: 1130,
    });
  }
}, TIMEOUT);

test('加片拒绝路径与价格反向：仅 view 的会话读列表与详情都没有价格键', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createPartner(admin, { isCustomer: true });
  const item = await createItem(connection);
  await createDictEntry(connection, 'settlement', 'OFF-SET', 'inactive');
  const base = { customerId: customer.id, orderDate: '2026-11-27' };
  const reject = async (body: Row, reason: string): Promise<void> => {
    const response = await admin.fetch('/sales-orders', write({
      ...base, lines: [{ itemId: item, qty: 1 }], ...body,
    }));
    expect(response.status, `${reason}: ${await response.clone().text()}`).toBe(422);
    expect((await jsonOf(response)).error?.reason).toBe(reason);
  };
  await reject({ lines: [{ itemId: item, qty: 1, taxExcludedPrice: 10 }] }, 'ORDER_LINE_PRICE_INVALID');
  // A 方案下经办人只能写登录人本人；这里用 root 自己的 id 走到「不是在职员工」那条。
  await reject({ handlerUserId: admin.user.id }, 'ORDER_PERSON_INVALID');

  // 优惠超合计与停用字典码：草稿保存原值/允许停用引用，提交时才拦。
  const over = await admin.fetch('/sales-orders', write({
    ...base,
    lines: [{ itemId: item, qty: 1, price: 226, taxRate: 13 }],
    discountAmount: 500,
  }));
  expect(over.status, `优惠超合计草稿应 201：${await over.clone().text()}`).toBe(201);
  const overDraft = await jsonOf(over);
  expect(overDraft.discountAmount).toBe(500);
  const overSubmit = await admin.fetch(`/sales-orders/${String(overDraft.id)}/submit`, write());
  expect(overSubmit.status).toBe(422);
  expect((await jsonOf(overSubmit)).error?.reason).toBe('ORDER_DISCOUNT_INVALID');

  const off = await admin.fetch('/sales-orders', write({
    ...base,
    settlementCode: 'OFF-SET',
    lines: [{ itemId: item, qty: 1 }],
  }));
  expect(off.status, `停用字典码草稿应 201：${await off.clone().text()}`).toBe(201);
  const offDraft = await jsonOf(off);
  const offSubmit = await admin.fetch(`/sales-orders/${String(offDraft.id)}/submit`, write());
  expect(offSubmit.status).toBe(422);
  expect((await jsonOf(offSubmit)).error?.reason).toBe('ORDER_DICT_CODE_INVALID');

  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 5, price: 226, taxRate: 13 }],
  });
  const { session: viewer } = await makeRoleUser(
    admin, testApp, 'r022view', [
      { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'view' }] },
    ],
  );
  const headerPriceKeys = [
    'discountAmount', 'taxIncludedTotal', 'taxExcludedTotal', 'taxTotal', 'payableTotal',
  ];
  const linePriceKeys = [
    'price', 'taxExcludedPrice', 'taxExcludedAmount', 'taxAmount', 'taxIncludedAmount',
  ];
  for (const response of [
    await viewer.fetch('/sales-orders', get()),
    await viewer.fetch(`/sales-orders/${String(order.id)}`, get()),
  ]) {
    expect(response.status, `只持 view 应当能读：${await response.clone().text()}`).toBe(200);
    const body = await jsonOf(response);
    for (const row of (body.items ?? [body]) as Row[]) {
      for (const key of [...headerPriceKeys, ...linePriceKeys]) {
        expect(Object.keys(row)).not.toContain(key);
      }
      for (const line of (row.lines ?? []) as Row[]) {
        for (const key of linePriceKeys) expect(Object.keys(line)).not.toContain(key);
      }
    }
  }
  const priced = await jsonOf(await admin.fetch(`/sales-orders/${String(order.id)}`, get()));
  for (const key of headerPriceKeys) expect(Object.keys(priced)).toContain(key);
  for (const line of priced.lines!) {
    for (const key of linePriceKeys) expect(Object.keys(line)).toContain(key);
  }
}, TIMEOUT);

test('经办人缺省：非员工建单留空且能改草稿；在职员工取登录人；显式离职员工草稿可存、提交被拒', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createPartner(admin, { isCustomer: true });
  const item = await createItem(connection);
  const base = {
    customerId: customer.id, orderDate: '2026-11-28',
    lines: [{ itemId: item, qty: 1 }],
  };

  // root 没有员工档案：缺省经办人必须留空，否则编辑时回送这个标识会被拒。
  const rootCreated = await admin.fetch('/sales-orders', write(base));
  expect(rootCreated.status, `root 建单失败：${await rootCreated.clone().text()}`).toBe(201);
  const rootOrder = await jsonOf(rootCreated);
  expect(rootOrder.handler, 'root 建单的经办人应为空').toBeNull();
  expect(rootOrder.handlerUserId, 'root 建单的经办人标识应为空').toBeNull();
  expect(
    (await connection.repository<Row>('salesOrders').findOne({ filter: { id: rootOrder.id } }))?.handlerUserId,
    '库里的经办人列也应为空',
  ).toBeNull();
  const edited = await admin.fetch(`/sales-orders/${String(rootOrder.id)}`, write({
    remark: 'root 改草稿',
  }, 'PATCH'));
  expect(edited.status, `root 改草稿失败：${await edited.clone().text()}`).toBe(200);
  const returned = await jsonOf(edited);
  expect(returned.handlerUserId, '编辑后经办人仍为空').toBeNull();
  const echoed = await admin.fetch(`/sales-orders/${String(rootOrder.id)}`, write({
    remark: '回送经办人标识', handlerUserId: returned.handlerUserId,
  }, 'PATCH'));
  expect(echoed.status, `回送空经办人编辑失败：${await echoed.clone().text()}`).toBe(200);

  // 在职员工不传经办人：取登录人本人。
  const username = unique('r022default');
  const password = 'R022-default-123!';
  const createdUser = await admin.fetch('/users', write({
    name: username, username, email: `${username.toLowerCase()}@example.test`,
    password, roleScopes: { app: ['sales'] },
  }));
  expect(createdUser.status, `建用户失败：${await createdUser.clone().text()}`).toBe(201);
  const userId = String((await jsonOf(createdUser)).data?.id);
  expect(userId, '前置：用户 id').toBeTruthy();
  await createEmployee(connection, userId);
  const seller = await signIn(testApp, { username, password });
  const staffCreated = await seller.fetch('/sales-orders', write(base));
  expect(staffCreated.status, `在职员工建单失败：${await staffCreated.clone().text()}`).toBe(201);
  const staffOrder = await jsonOf(staffCreated);
  expect(staffOrder.handler).toMatchObject({ userId });
  expect(staffOrder.handlerUserId).toBe(userId);

  // 显式把自己的 id 写成经办人，但本人已离职：草稿可以存，提交才是 ORDER_PERSON_INVALID。
  const leftName = unique('r022left');
  const leftPassword = 'R022-left-123!';
  const leftCreated = await admin.fetch('/users', write({
    name: leftName, username: leftName, email: `${leftName.toLowerCase()}@example.test`,
    password: leftPassword, roleScopes: { app: ['sales'] },
  }));
  expect(leftCreated.status, `建离职用户失败：${await leftCreated.clone().text()}`).toBe(201);
  const leftId = String((await jsonOf(leftCreated)).data?.id);
  await createEmployee(connection, leftId, 'left');
  const leftSession = await signIn(testApp, { username: leftName, password: leftPassword });
  const saved = await leftSession.fetch('/sales-orders', write({ ...base, handlerUserId: leftId }));
  expect(saved.status, `离职员工把自己写成经办人的草稿应 201：${await saved.clone().text()}`).toBe(201);
  const savedBody = await jsonOf(saved);
  expect(savedBody.handlerUserId).toBe(leftId);
  const rejected = await leftSession.fetch(`/sales-orders/${String(savedBody.id)}/submit`, write());
  expect(rejected.status, `离职员工草稿提交应当被拒：${await rejected.clone().text()}`).toBe(422);
  expect((await jsonOf(rejected)).error?.reason).toBe('ORDER_PERSON_INVALID');
}, TIMEOUT);

test('R-022 第 4 条：列表补客户 / 金额 / 币种与两个窄状态，旧列不丢', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 2, price: 10, taxRate: 13 }],
  });
  const listed = await jsonOf(await admin.fetch(
    `${PATH}?q=${encodeURIComponent(String(order.orderNo))}`, get(),
  ));
  const row = (listed.items as Row[]).find((entry) => entry.id === order.id);
  expect(row, '列表里要找到刚建的订单').toBeDefined();
  expect(row).toMatchObject({
    orderNo: order.orderNo,
    orderDate: '2026-11-27',
    status: 'draft',
    // R-022 复刻补齐第 4 条：新列。
    currencyCode: 'CNY',
    receiptStatus: 'none',
    invoiceStatus: 'none',
    paidAmount: 0,
    invoicedAmount: 0,
  });
  expect(row?.taxIncludedTotal).toBe(20);
  expect(row?.payableTotal).toBe(20);
  expect(Object.keys((row?.customer ?? {}) as Row).sort()).toEqual(['code', 'id', 'name']);
  expect(row?.itemSummary).toEqual([
    { code: expect.any(String), name: '测试物料', spec: null, unitCode: 'PCS' },
  ]);
  expect(Object.keys(row ?? {})).not.toContain('createdById');
  expect(Object.keys(row ?? {})).not.toContain('lines');
  // 返工（契约：handler 只在详情回，列表不回）：列表行没有 handler 键，详情仍有。
  expect(Object.keys(row ?? {}), '列表行不该回 handler').not.toContain('handler');
  const detailRow = await jsonOf(await admin.fetch(`${PATH}/${String(order.id)}`, get()));
  expect(detailRow, '详情仍要回 handler').toHaveProperty('handler');
}, TIMEOUT);

test('R-022 第 4 条：六个筛选叠加生效，itemId 只看含该物品的订单', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const knex = await connection.client<import('knex').Knex>();
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const settlement = unique('SET');
  await createDictEntry(connection, 'settlement', settlement);
  const handlerId = unique('HANDLER');
  const a = await createOrder(admin, 'sales', {
    settlementCode: settlement,
    lines: [{ itemId: itemA, qty: 2, price: 10, taxRate: 13 }],
  });
  const b = await createOrder(admin, 'sales', {
    lines: [{ itemId: itemB, qty: 2, price: 10, taxRate: 13 }],
  });
  // 出库与开票直接改库：本片只读投影，不重跑库存与财务链路。
  await knex('sales_order_lines').where({ order_id: a.id }).update({ shipped_qty: 2 });
  await knex('sales_orders').where({ id: a.id }).update({
    invoiced_amount: a.payableTotal,
    handler_user_id: handlerId,
  });
  await knex('sales_order_lines').where({ order_id: b.id }).update({ shipped_qty: 1 });
  await knex('sales_orders').where({ id: b.id }).update({ invoiced_amount: 1 });

  const ids = async (query: string): Promise<string[]> => {
    const body = await jsonOf(await admin.fetch(`${PATH}?${query}&pageSize=100`, get()));
    return (body.items as Row[]).map((row) => String(row.id));
  };
  expect(await ids(`itemId=${itemA}`)).toEqual([String(a.id)]);
  expect(await ids(`itemId=${itemB}`)).toEqual([String(b.id)]);
  expect(await ids(`itemId=${itemA}&receiptStatus=done`)).toEqual([String(a.id)]);
  expect(await ids(`itemId=${itemB}&receiptStatus=partial`)).toEqual([String(b.id)]);
  expect(await ids(`itemId=${itemB}&receiptStatus=done`)).toEqual([]);
  expect(await ids(`itemId=${itemB}&receiptStatus=none`)).toEqual([]);
  expect(await ids(`itemId=${itemA}&invoiceStatus=done`)).toEqual([String(a.id)]);
  expect(await ids(`itemId=${itemB}&invoiceStatus=partial`)).toEqual([String(b.id)]);
  expect(await ids(`itemId=${itemA}&invoiceStatus=none`)).toEqual([]);
  expect(await ids(`itemId=${itemA}&settlementCode=${settlement}`)).toEqual([String(a.id)]);
  expect(await ids(`itemId=${itemB}&settlementCode=${settlement}`)).toEqual([]);
  expect(await ids(`itemId=${itemA}&currencyCode=CNY`)).toEqual([String(a.id)]);
  expect(await ids(`itemId=${itemA}&handlerUserId=${handlerId}`)).toEqual([String(a.id)]);
  expect(await ids(`itemId=${itemB}&handlerUserId=${handlerId}`)).toEqual([]);

  const listed = await jsonOf(await admin.fetch(
    `${PATH}?itemId=${itemA}&pageSize=100`, get(),
  ));
  expect((listed.items as Row[])[0]).toMatchObject({
    receiptStatus: 'done', invoiceStatus: 'done',
  });
}, TIMEOUT);

test('R-022 第 4 条：summary 按当前筛选回本页 / 全部合计与条数，采购侧没有这个端点', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const customer = await createPartner(admin, { isCustomer: true });
  const first = await createOrder(admin, 'sales', {
    customerId: customer.id,
    lines: [{ itemId: item, qty: 1, price: 10, taxRate: 0 }],
  });
  const second = await createOrder(admin, 'sales', {
    customerId: customer.id,
    lines: [{ itemId: item, qty: 1, price: 20, taxRate: 0 }],
  });
  expect(first.payableTotal).toBe(10);
  expect(second.payableTotal).toBe(20);

  const summary = await jsonOf(await admin.fetch(
    `${PATH}/summary?customerId=${customer.id}&pageSize=1`, get(),
  ));
  expect(summary).toMatchObject({ count: 2, allTotal: 30, pageTotal: 20 });

  const narrowed = await jsonOf(await admin.fetch(
    `${PATH}/summary?customerId=${customer.id}&receiptStatus=done`, get(),
  ));
  expect(narrowed).toMatchObject({ count: 0, allTotal: 0 });

  const purchaseSummary = await admin.fetch('/purchase-orders/summary', get());
  expect(purchaseSummary.status, '采购侧不提供 summary').toBe(404);
}, TIMEOUT);
test('R-071 条目 5：待发货窄读按单号、客户、物品与状态收敛，带物品概要', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customerA = await createPartner(admin, { isCustomer: true });
  const customerB = await createPartner(admin, { isCustomer: true });
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const itemCodeA = String(
    (await connection.repository<Row>('items').findOne({ filter: { id: itemA } }))?.code,
  );
  const orderA = await createOrder(admin, 'sales', {
    customerId: customerA.id, lines: [{ itemId: itemA, qty: 4 }],
  });
  const orderB = await createOrder(admin, 'sales', {
    customerId: customerB.id, lines: [{ itemId: itemB, qty: 6 }],
  });
  for (const order of [orderA, orderB]) {
    expect((await admin.fetch(`${PATH}/${String(order.id)}/submit`, write())).status).toBe(200);
  }

  const ids = async (query: string): Promise<string[]> => {
    const page = await jsonOf(await admin.fetch(`${PATH}/shippable?page=1&pageSize=50&${query}`, get()));
    return (page.items ?? []).map((row) => String(row.id));
  };

  expect(await ids(`orderNo=${encodeURIComponent(String(orderA.orderNo))}`)).toEqual([String(orderA.id)]);
  expect(await ids(`customerId=${encodeURIComponent(String(customerA.id))}`)).toEqual([String(orderA.id)]);
  expect(await ids(`itemCode=${encodeURIComponent(itemCodeA)}`)).toEqual([String(orderA.id)]);
  expect(await ids('spec=NO-SUCH-SPEC')).toEqual([]);
  expect(await ids('status=shipped')).toEqual([]);

  const page = await jsonOf(await admin.fetch(
    `${PATH}/shippable?itemCode=${encodeURIComponent(itemCodeA)}&page=1&pageSize=50`, get(),
  ));
  const row: Row = (page.items ?? [])[0]!;
  expect(row.customer).toMatchObject({ id: customerA.id, code: customerA.code, name: customerA.name });
  const summary = row.itemSummary as Row[];
  expect(summary).toHaveLength(1);
  expect(Object.keys(summary[0]!).sort()).toEqual(['code', 'name', 'spec', 'unitCode']);
  expect(summary[0]).toMatchObject({ code: itemCodeA });

  const { session: denied } = await makeRoleUser(admin, testApp, 'narrowshipdeny', []);
  expect((await denied.fetch(`${PATH}/shippable?page=1&pageSize=5`, get())).status).toBe(403);
}, TIMEOUT);


test('RS-SAL-004：销售方存字典码，详情与列表回名称，按码筛选，PATCH 可清空', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const suffix = unique('P');
  const codeA = `SP-${suffix}-A`;
  const codeB = `SP-${suffix}-B`;
  await createDictEntry(connection, 'sales_party', codeA);
  await createDictEntry(connection, 'sales_party', codeB);
  const customer = await createPartner(admin, { isCustomer: true });
  const item = await createItem(connection);

  const first = await createOrder(admin, 'sales', {
    customerId: customer.id,
    salesPartyCode: codeA,
    lines: [{ itemId: item, qty: 1 }],
  });
  expect(first.salesPartyCode).toBe(codeA);
  expect(first.salesParty).toEqual({ code: codeA, name: `测试${codeA}` });
  const stored = await connection.repository<Row>('salesOrders').findOne({
    filter: { id: first.id },
  });
  expect(stored?.salesPartyCode).toBe(codeA);

  const second = await createOrder(admin, 'sales', {
    customerId: customer.id,
    salesPartyCode: codeB,
    lines: [{ itemId: item, qty: 2 }],
  });

  const detail = await jsonOf(await admin.fetch(`${PATH}/${String(first.id)}`, get()));
  expect(detail).toMatchObject({
    salesPartyCode: codeA,
    salesParty: { code: codeA, name: `测试${codeA}` },
  });

  const page = await jsonOf(await admin.fetch(
    `${PATH}?salesPartyCode=${encodeURIComponent(codeA)}&page=1&pageSize=50`, get(),
  ));
  const ids = (page.items as Row[]).map((row) => String(row.id));
  expect(ids).toEqual([String(first.id)]);
  expect(ids).not.toContain(String(second.id));
  const listRow = (page.items as Row[])[0]!;
  expect(listRow).toMatchObject({
    salesPartyCode: codeA,
    salesParty: { code: codeA, name: `测试${codeA}` },
  });

  // PATCH 换成另一个码，再清成 null：两处都要从库里读回。
  const swapped = await jsonOf(await admin.fetch(
    `${PATH}/${String(first.id)}`, write({ salesPartyCode: codeB }, 'PATCH'),
  ));
  expect(swapped.salesParty).toEqual({ code: codeB, name: `测试${codeB}` });
  const cleared = await jsonOf(await admin.fetch(
    `${PATH}/${String(first.id)}`, write({ salesPartyCode: null }, 'PATCH'),
  ));
  expect(cleared.salesPartyCode).toBeNull();
  expect(cleared.salesParty).toBeNull();
  const afterClear = await connection.repository<Row>('salesOrders').findOne({
    filter: { id: first.id },
  });
  expect(afterClear?.salesPartyCode).toBeNull();

  // 采购侧 schema 不收这个键：请求体带上也写不进、响应里也没有这两个键。
  const purchase = await createOrder(admin, 'purchase', {
    salesPartyCode: codeA,
    lines: [{ itemId: item, qty: 1 }],
  });
  expect(Object.keys(purchase)).not.toContain('salesPartyCode');
  expect(Object.keys(purchase)).not.toContain('salesParty');
  const purchaseStored = await connection.repository<Row>('purchaseOrders').findOne({
    filter: { id: purchase.id },
  });
  expect(purchaseStored).not.toHaveProperty('salesPartyCode');
}, TIMEOUT);

test('RS-SAL-004：字典里没有或已停用的销售方码草稿放行停用、提交被拒（422），字段落回 ORDER_DICT_CODE_INVALID', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const suffix = unique('Q');
  const inactiveCode = `SP-${suffix}-OLD`;
  await createDictEntry(connection, 'sales_party', inactiveCode, 'inactive');
  const customer = await createPartner(admin, { isCustomer: true });
  const item = await createItem(connection);
  const lines = [{ itemId: item, qty: 1 }];

  const missing = await admin.fetch(PATH, write({
    customerId: customer.id,
    orderDate: '2026-12-02',
    salesPartyCode: `SP-${suffix}-NONE`,
    lines,
  }));
  expect(missing.status).toBe(422);
  expect((await jsonOf(missing)).error?.reason).toBe('ORDER_DICT_CODE_INVALID');

  const inactive = await admin.fetch(PATH, write({
    customerId: customer.id,
    orderDate: '2026-12-02',
    salesPartyCode: inactiveCode,
    lines,
  }));
  expect(inactive.status, `停用销售方码草稿应 201：${await inactive.clone().text()}`).toBe(201);
  const inactiveDraft = await jsonOf(inactive);
  const submitInactive = await admin.fetch(`${PATH}/${String(inactiveDraft.id)}/submit`, write());
  expect(submitInactive.status).toBe(422);
  expect((await jsonOf(submitInactive)).error?.reason).toBe('ORDER_DICT_CODE_INVALID');
}, TIMEOUT);

test('RS-SAL-005：明细单位关系 / 基本单位数量 / 辅助单位新建与更新原样回读，且不改数量与金额', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const created = await createOrder(admin, 'sales', {
    orderDate: '2026-12-04',
    lines: [{
      itemId: item,
      qty: 2,
      price: 10,
      unitRelation: '1箱=24个',
      baseQty: 48,
      auxUnit: '箱',
    }],
  });
  const createdLine = (created.lines as Row[])[0];
  expect(createdLine).toMatchObject({
    itemId: item,
    qty: 2,
    unitRelation: '1箱=24个',
    baseQty: 48,
    auxUnit: '箱',
  });
  expect(Number(created.totalQty)).toBe(2);
  const payable = Number(created.payableTotal);

  const id = String(created.id);
  const replaced = await admin.fetch(`${PATH}/${id}`, write({
    lines: [{
      itemId: item,
      qty: 2,
      price: 10,
      unitRelation: '1盒=12个',
      baseQty: 24,
      auxUnit: '盒',
    }],
  }, 'PATCH'));
  expect(replaced.status, `更新失败：${await replaced.clone().text()}`).toBe(200);
  const updated = await jsonOf(replaced);
  expect((updated.lines as Row[])[0]).toMatchObject({
    unitRelation: '1盒=12个',
    baseQty: 24,
    auxUnit: '盒',
  });
  // baseQty 只是录单记录：数量与金额不随它变。
  expect(Number(updated.totalQty)).toBe(2);
  expect(Number(updated.payableTotal)).toBe(payable);

  const detail = await jsonOf(await admin.fetch(`${PATH}/${id}`, get()));
  expect((detail.lines as Row[])[0]).toMatchObject({
    unitRelation: '1盒=12个',
    baseQty: 24,
    auxUnit: '盒',
  });
}, TIMEOUT);
