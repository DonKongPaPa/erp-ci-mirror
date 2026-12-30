// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createOrder,
  createPartner,
  createWarehouse,
  get,
  jsonOf,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-132 面向客户的打印数据端点：报价单与销售订单。
 * 白名单只回客户可见字段、公司信息（为空时是全空形状）、作废标记、销售订单联查物料，
 * 没有对应 print 动作一律 403 且响应不含单据内容；print-mark 落痕迹。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 40_000;
const PASSWORD = 'R132-customer-test-123!';
const EMPTY_COMPANY = {
  name: '',
  address: '',
  phone: '',
  bankName: '',
  accountNo: '',
};

async function makeRoleUser(
  admin: TestSession,
  app: Parameters<typeof signIn>[0],
  role: string,
): Promise<{ session: TestSession; id: string }> {
  const username = unique(`r132${role}`);
  const created = await admin.fetch(
    '/users',
    write({
      name: username,
      username,
      email: `${username.toLowerCase()}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [role] },
    }),
  );
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(
    201,
  );
  const body = await jsonOf(created);
  const id = String((body.data as Row | undefined)?.id ?? body.id ?? '');
  expect(id, '账号 id 不为空').not.toBe('');
  return { id, session: await signIn(app, { username, password: PASSWORD }) };
}

async function setCompany(
  admin: TestSession,
  company: Record<string, string>,
): Promise<void> {
  const saved = await admin.fetch(
    '/settings/company-info',
    write(company, 'PATCH'),
  );
  expect(saved.status, `保存公司信息失败：${await saved.clone().text()}`).toBe(
    200,
  );
}

async function itemWithSpec(
  connection: Parameters<typeof createItem>[0],
  name: string,
  spec: string,
  unitCode: string,
): Promise<string> {
  const id = await createItem(connection);
  await connection.query
    .updateTable('items')
    .set({ name, spec, unitCode })
    .where('id', '=', id)
    .execute();
  return id;
}

interface Docs {
  readonly quotationId: string;
  readonly quotationNo: string;
  readonly orderId: string;
  readonly orderNo: string;
  readonly customerName: string;
  readonly otherCustomerName: string;
  readonly itemName: string;
  readonly itemSpec: string;
  readonly itemUnit: string;
}

async function seedDocs(
  admin: TestSession,
  connection: Parameters<typeof createItem>[0],
): Promise<Docs> {
  const customer = await createPartner(admin, { isCustomer: true });
  const otherCustomer = await createPartner(admin, { isCustomer: true });
  const itemId = await itemWithSpec(
    connection,
    '编造客户钢板',
    '1.5mm 折弯',
    'KG',
  );
  const quotation = await admin.fetch(
    '/quotations',
    write({
      customerId: customer.id,
      quoteDate: '2026-12-22',
      validUntil: '2027-01-21',
      contactName: '编造报价联系人',
      contactPhone: '555-0100',
      deliveryAddress: '编造报价地址',
      remark: '编造报价备注',
      discountAmount: 10,
      lines: [
        {
          itemId,
          qty: 10,
          price: 113,
          taxRate: 13,
          deliveryDate: '2026-12-30',
          note: '内部行备注',
        },
        {
          pendingItemName: '按图定制法兰说明',
          qty: 2,
          deliveryDate: '2027-01-05',
        },
      ],
    }),
  );
  expect(
    quotation.status,
    `建报价单失败：${await quotation.clone().text()}`,
  ).toBe(201);
  const quoteBody = await jsonOf(quotation);
  const order = await createOrder(admin, 'sales', {
    customerId: customer.id,
    orderDate: '2026-12-22',
    contactName: '编造订单联系人',
    contactPhone: '555-0101',
    deliveryAddress: '编造订单地址',
    remark: '编造订单备注',
    lines: [
      {
        itemId,
        qty: 5,
        price: 113,
        taxRate: 13,
        deliveryDate: '2026-12-31',
        note: '内部行备注',
      },
    ],
  });
  // 另一张单与另一客户留作对照：请求其中一张时绝不出现它们。
  await admin.fetch(
    '/quotations',
    write({
      customerId: otherCustomer.id,
      quoteDate: '2026-12-22',
      remark: '别的客户报价备注',
      lines: [{ itemId, qty: 1, price: 9 }],
    }),
  );
  await createOrder(admin, 'sales', {
    customerId: otherCustomer.id,
    remark: '别的客户订单备注',
    lines: [{ itemId, qty: 1, price: 9 }],
  });
  return {
    quotationId: String(quoteBody.id),
    quotationNo: String(quoteBody.docNo),
    orderId: String(order.id),
    orderNo: String(order.orderNo),
    customerName: String(customer.name),
    otherCustomerName: String(otherCustomer.name),
    itemName: '编造客户钢板',
    itemSpec: '1.5mm 折弯',
    itemUnit: 'KG',
  };
}

test(
  '报价单打印数据：白名单字段、公司信息空形状、待定行说明、别的单据不出现',
  async ({ testApp, connection }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const sales = await makeRoleUser(admin, testApp, 'sales');
    const docs = await seedDocs(admin, connection);
    await setCompany(admin, EMPTY_COMPANY);

    const response = await sales.session.fetch(
      `/doc-print/quotation/${encodeURIComponent(docs.quotationId)}`,
      get(),
    );
    expect(
      response.status,
      `报价单打印失败：${await response.clone().text()}`,
    ).toBe(200);
    const data = await jsonOf(response);

    expect(Object.keys(data).sort()).toEqual([
      'company',
      'contactName',
      'contactPhone',
      'customerName',
      'deliveryAddress',
      'docDate',
      'docNo',
      'docType',
      'handlerName',
      'lines',
      'remark',
      'totals',
      'validUntil',
      'voided',
    ]);
    expect(data.docType).toBe('quotation');
    expect(data.docNo).toBe(docs.quotationNo);
    expect(data.docDate).toBe('2026-12-22');
    expect(data.validUntil).toBe('2027-01-21');
    expect(data.customerName).toBe(docs.customerName);
    expect(data.contactName).toBe('编造报价联系人');
    expect(data.contactPhone).toBe('555-0100');
    expect(data.deliveryAddress).toBe('编造报价地址');
    expect(data.remark).toBe('编造报价备注');
    expect(data.handlerName).toEqual(expect.any(String));
    expect(data.voided).toBe(false);
    expect(data.company).toEqual(EMPTY_COMPANY);

    const lines = data.lines as Row[];
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(Object.keys(line).sort()).toEqual([
        'deliveryDate',
        'itemName',
        'price',
        'qty',
        'seq',
        'spec',
        'unit',
      ]);
    }
    expect(lines.map((line) => line.seq).sort()).toEqual([1, 2]);
    expect(lines.find((line) => line.itemName === docs.itemName)).toMatchObject(
      {
        itemName: docs.itemName,
        spec: docs.itemSpec,
        unit: docs.itemUnit,
        qty: 10,
        price: 113,
        deliveryDate: '2026-12-30',
      },
    );
    // 待定行显示品名说明，不出现物料 id 或空行。
    expect(
      lines.find((line) => line.itemName === '按图定制法兰说明'),
    ).toMatchObject({
      itemName: '按图定制法兰说明',
      spec: null,
      unit: '',
      qty: 2,
      price: null,
      deliveryDate: '2027-01-05',
    });
    expect(data.totals).toEqual({
      taxIncludedTotal: 1130,
      taxExcludedTotal: 1000,
      taxTotal: 130,
      discountAmount: 10,
      payableTotal: 1120,
    });

    const text = JSON.stringify(data);
    for (const forbidden of [
      'status',
      'createdById',
      'stockSatisfaction',
      'unitCost',
      'cost',
      'itemId',
      'pendingItemName',
      'note',
      '内部行备注',
      '内部备注',
      docs.otherCustomerName,
      '别的客户报价备注',
    ]) {
      expect(text, `报价单打印数据不应含 ${forbidden}`).not.toContain(
        forbidden,
      );
    }
  },
  TIMEOUT,
);

test(
  '公司信息保存后进入两张单据；联系人等为空时这些键不出现',
  async ({ testApp, connection }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const sales = await makeRoleUser(admin, testApp, 'sales');
    const docs = await seedDocs(admin, connection);
    const company = {
      name: '编造公司抬头',
      address: '编造公司地址',
      phone: '555-0199',
      bankName: '编造开户行',
      accountNo: 'ACC-0001',
    };
    await setCompany(admin, company);

    const quote = await jsonOf(
      await sales.session.fetch(
        `/doc-print/quotation/${encodeURIComponent(docs.quotationId)}`,
        get(),
      ),
    );
    expect(quote.company).toEqual(company);
    expect(JSON.stringify(quote.company).length).toBeGreaterThan(0);

    const bare = await createOrder(admin, 'sales', {
      remark: '',
      lines: [
        {
          itemId: await itemWithSpec(connection, '编造裸单物料', '', 'PCS'),
          qty: 1,
          price: 10,
        },
      ],
    });
    const order = await jsonOf(
      await sales.session.fetch(
        `/doc-print/sales-order/${encodeURIComponent(String(bare.id))}`,
        get(),
      ),
    );
    expect(order.company).toEqual(company);
    for (const absent of ['contactName', 'contactPhone', 'deliveryAddress']) {
      expect(Object.hasOwn(order, absent), `空 ${absent} 不该出现`).toBe(false);
    }
    expect(order.remark).toBe('');
  },
  TIMEOUT,
);

test(
  '销售订单打印数据：联查物料名称 / 规格 / 单位，只回三项合计',
  async ({ testApp, connection }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const sales = await makeRoleUser(admin, testApp, 'sales');
    const docs = await seedDocs(admin, connection);
    const response = await sales.session.fetch(
      `/doc-print/sales-order/${encodeURIComponent(docs.orderId)}`,
      get(),
    );
    expect(
      response.status,
      `销售订单打印失败：${await response.clone().text()}`,
    ).toBe(200);
    const data = await jsonOf(response);
    expect(Object.keys(data).sort()).toEqual([
      'company',
      'contactName',
      'contactPhone',
      'customerName',
      'deliveryAddress',
      'docDate',
      'docNo',
      'docType',
      'handlerName',
      'lines',
      'remark',
      'totals',
      'voided',
    ]);
    expect(data).toMatchObject({
      docType: 'sales_order',
      docNo: docs.orderNo,
      docDate: '2026-12-22',
      customerName: docs.customerName,
      contactName: '编造订单联系人',
      contactPhone: '555-0101',
      deliveryAddress: '编造订单地址',
      remark: '编造订单备注',
      voided: false,
    });
    expect(data).not.toHaveProperty('validUntil');
    const lines = data.lines as Row[];
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      seq: 1,
      itemName: docs.itemName,
      spec: docs.itemSpec,
      unit: docs.itemUnit,
      qty: 5,
      price: 113,
      deliveryDate: '2026-12-31',
    });
    expect(Object.keys(lines[0]!).sort()).toEqual([
      'deliveryDate',
      'itemName',
      'price',
      'qty',
      'seq',
      'spec',
      'unit',
    ]);
    expect(data.totals).toEqual({
      taxIncludedTotal: 565,
      taxExcludedTotal: 500,
      taxTotal: 65,
    });
    expect(Object.keys(data.totals as Row).sort()).toEqual([
      'taxExcludedTotal',
      'taxIncludedTotal',
      'taxTotal',
    ]);
    const text = JSON.stringify(data);
    for (const forbidden of [
      'status',
      'createdById',
      'stockSatisfaction',
      'unitCost',
      'cost',
      'itemId',
      'note',
      '内部行备注',
      docs.otherCustomerName,
      '别的客户订单备注',
    ]) {
      expect(text, `销售订单打印数据不应含 ${forbidden}`).not.toContain(
        forbidden,
      );
    }
  },
  TIMEOUT,
);

test(
  '作废标记：作废的报价单与取消的销售订单给 voided=true，不暴露内部状态码',
  async ({ testApp, connection }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const sales = await makeRoleUser(admin, testApp, 'sales');
    const docs = await seedDocs(admin, connection);

    const voided = await admin.fetch(
      `/quotations/${docs.quotationId}/void`,
      write({ reason: '编造作废原因' }),
    );
    expect(
      voided.status,
      `报价单作废失败：${await voided.clone().text()}`,
    ).toBe(200);
    // 销售订单先提交再取消，模拟已提交后的取消。
    expect(
      (await admin.fetch(`/sales-orders/${docs.orderId}/submit`, write()))
        .status,
    ).toBe(200);
    const cancelled = await admin.fetch(
      `/sales-orders/${docs.orderId}/cancel`,
      write({ reason: '编造取消原因' }),
    );
    expect(
      cancelled.status,
      `取消订单失败：${await cancelled.clone().text()}`,
    ).toBe(200);

    const quote = await jsonOf(
      await sales.session.fetch(
        `/doc-print/quotation/${encodeURIComponent(docs.quotationId)}`,
        get(),
      ),
    );
    expect(quote.voided).toBe(true);
    expect(Object.hasOwn(quote, 'status')).toBe(false);
    expect(JSON.stringify(quote)).not.toContain('"void"');

    const order = await jsonOf(
      await sales.session.fetch(
        `/doc-print/sales-order/${encodeURIComponent(docs.orderId)}`,
        get(),
      ),
    );
    expect(order.voided).toBe(true);
    expect(Object.hasOwn(order, 'status')).toBe(false);
    expect(JSON.stringify(order)).not.toContain('"cancelled"');
  },
  TIMEOUT,
);

test(
  '没有对应 print 动作一律 403（仓管、计划），响应体不含任何单据内容',
  async ({ testApp, connection }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const docs = await seedDocs(admin, connection);
    const warehouse = await makeRoleUser(admin, testApp, 'warehouse');
    const planning = await makeRoleUser(admin, testApp, 'planning');
    const staff = await makeRoleUser(admin, testApp, 'staff');

    for (const session of [
      warehouse.session,
      planning.session,
      staff.session,
    ]) {
      for (const path of [
        `/doc-print/quotation/${encodeURIComponent(docs.quotationId)}`,
        `/doc-print/sales-order/${encodeURIComponent(docs.orderId)}`,
        `/doc-print/quotation/${encodeURIComponent(docs.quotationId)}/print-mark`,
        `/doc-print/sales-order/${encodeURIComponent(docs.orderId)}/print-mark`,
      ]) {
        const response = path.endsWith('/print-mark')
          ? await session.fetch(path, write())
          : await session.fetch(path, get());
        expect(response.status, `${path} 应 403`).toBe(403);
        const body = JSON.stringify(await jsonOf(response));
        expect(body).toContain('NO_PERMISSION');
        for (const forbidden of [
          'lines',
          'company',
          'docNo',
          'customerName',
          docs.customerName,
        ]) {
          expect(body, `403 不应回 ${forbidden}`).not.toContain(forbidden);
        }
      }
    }
  },
  TIMEOUT,
);

test(
  'print-mark：报价单与销售订单各连打两次次数加一、记调用人；并发五次不丢',
  async ({ testApp, connection }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const sales = await makeRoleUser(admin, testApp, 'sales');
    const docs = await seedDocs(admin, connection);

    for (const [path, id, docNo] of [
      ['quotation', docs.quotationId, docs.quotationNo],
      ['sales-order', docs.orderId, docs.orderNo],
    ] as const) {
      const markPath = `/doc-print/${path}/${encodeURIComponent(id)}/print-mark`;
      let previous = '';
      for (let expected = 1; expected <= 2; expected += 1) {
        const response = await sales.session.fetch(markPath, write());
        expect(
          response.status,
          `第 ${expected} 次痕迹失败：${await response.clone().text()}`,
        ).toBe(201);
        const mark = await jsonOf(response);
        expect(mark.docNo).toBe(docNo);
        expect(mark.printCount).toBe(expected);
        expect(mark.lastPrintedBy).toBe(sales.id);
        expect(String(mark.lastPrintedAt) > previous).toBe(true);
        previous = String(mark.lastPrintedAt);
      }
      const race = await Promise.all(
        Array.from({ length: 5 }, () => sales.session.fetch(markPath, write())),
      );
      for (const response of race) expect(response.status).toBe(201);
      const counts = await Promise.all(
        race.map(async (response) =>
          Number((await jsonOf(response)).printCount),
        ),
      );
      expect([...counts].sort((a, b) => a - b)).toEqual([3, 4, 5, 6, 7]);
    }

    const quoteRows = await connection
      .repository<Row>('quotations')
      .findMany({ filter: { id: docs.quotationId } });
    expect(quoteRows[0]?.printCount).toBe(7);
    expect(quoteRows[0]?.lastPrintedBy).toBe(sales.id);
    const orderRows = await connection
      .repository<Row>('salesOrders')
      .findMany({ filter: { id: docs.orderId } });
    expect(orderRows[0]?.printCount).toBe(7);
    expect(orderRows[0]?.lastPrintedBy).toBe(sales.id);
  },
  TIMEOUT,
);

test(
  '不存在的单据 404 且不回内容',
  async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    for (const path of [
      `/doc-print/quotation/${randomUUID()}`,
      `/doc-print/sales-order/${randomUUID()}`,
    ]) {
      const response = await admin.fetch(path, get());
      expect(response.status).toBe(404);
      const body = await jsonOf(response);
      expect(body.error?.reason).toBe('PRINT_DOC_NOT_FOUND');
      expect(JSON.stringify(body)).not.toContain('lines');
    }
  },
  TIMEOUT,
);

test(
  '销售出库单打印数据带上公司信息（内部领用不带）',
  async ({ testApp, connection }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const warehouse = await createWarehouse(admin);
    const itemId = await createItem(connection);
    const company = {
      name: '编造发货公司',
      address: '编造发货地址',
      phone: '555-0188',
      bankName: '编造发货开户行',
      accountNo: 'ACC-0002',
    };
    await setCompany(admin, company);
    for (const [reason, path] of [
      ['sales_issue', 'sales-issue'],
      ['internal_use', 'internal-use'],
    ] as const) {
      const created = await admin.fetch(
        '/stock-docs',
        write({
          docType: 'out',
          reason,
          lines: [
            {
              itemId,
              warehouseId: warehouse.id,
              qty: 1,
              taxIncludedPrice: 10,
              taxRate: 13,
            },
          ],
        }),
      );
      expect(
        created.status,
        `建单据失败：${await created.clone().text()}`,
      ).toBe(201);
      const doc = await jsonOf(created);
      const printed = await admin.fetch(
        `/doc-print/${path}/${encodeURIComponent(String(doc.docNo))}`,
        get(),
      );
      expect(
        printed.status,
        `打印 ${reason} 失败：${await printed.clone().text()}`,
      ).toBe(200);
      const body = await jsonOf(printed);
      if (path === 'sales-issue') expect(body.company).toEqual(company);
      else expect(Object.hasOwn(body, 'company')).toBe(false);
    }
  },
  TIMEOUT,
);
