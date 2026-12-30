// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-003：处理质量工单的人只读来源单据。
 *
 * 一个只读端点 `GET /api/quality/tickets/source-doc?type=&no=`：外层认 fqc.ticket，
 * 内层按类型认对应资源的 qualitySourceView。按单号精确查，只回最小摘要；不存在的单号
 * 回 `{ data: null }`（页面显示「没找到」），不区分不存在与无权（无权在动作层 403）。
 * 真 Postgres 上跑。
 */
vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R003-source-doc-123!';
const ORIGIN = 'http://localhost';
type Row = Record<string, unknown>;

const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  roles: readonly string[],
): Promise<{ session: TestSession; userId: string }> {
  const username = unique(prefix).toLowerCase();
  const created = await admin.fetch('/users', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify({
      name: username,
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [...roles] },
    }),
  });
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(
    201,
  );
  const body = (await created.json()) as { data: { id: string } };
  return {
    userId: String(body.data.id),
    session: await signIn(testApp, { username, password: PASSWORD }),
  };
}

async function makeGrantedUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  app: { container: { resolve: (token: unknown) => unknown } },
  prefix: string,
  grants: readonly unknown[],
): Promise<{ session: TestSession; userId: string }> {
  const username = unique(prefix).toLowerCase();
  const created = await admin.fetch('/users', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify({
      name: username,
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [] },
    }),
  });
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(
    201,
  );
  const body = (await created.json()) as { data: { id: string } };
  const userId = String(body.data.id);
  const authz = app.container.resolve(authorizationToken) as {
    permissionSets: {
      create: (input: {
        key: string;
        grants: readonly unknown[];
      }) => Promise<unknown>;
      assign: (input: {
        subject: { type: string; id: string };
        permissionSet: string;
      }) => Promise<unknown>;
    };
  };
  const key = unique('r003ps');
  await authz.permissionSets.create({ key, grants });
  await authz.permissionSets.assign({
    subject: { type: 'user', id: userId },
    permissionSet: key,
  });
  return {
    userId,
    session: await signIn(testApp, { username, password: PASSWORD }),
  };
}

interface Seeded {
  readonly customerName: string;
  readonly itemCode: string;
  readonly itemName: string;
  readonly orderNo: string;
  readonly reconDocNo: string;
  readonly returnDocNo: string;
  readonly outDocNos: readonly string[];
  readonly returnStockDocNo: string;
  readonly purchaseOrderNo: string;
  readonly purchaseReturnNo: string;
}

async function seedSources(
  connection: DatabaseConnection,
  suffix: string,
): Promise<Seeded> {
  const now = new Date();
  const entityId = `ent-${suffix}`;
  const customerId = `cus-${suffix}`;
  const customerName = `合成客户 ${suffix}`;
  const itemId = `item-${suffix}`;
  const itemCode = `M${suffix.slice(-6)}`;
  const itemName = `合成物料 ${suffix}`;
  await connection.query
    .insertInto('businessEntities')
    .values({
      id: entityId,
      name: customerName,
      entityType: 'company',
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  await connection.query
    .insertInto('customers')
    .values({
      id: customerId,
      entityId,
      code: `CU${suffix.slice(-8)}`,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  await connection.query
    .insertInto('items')
    .values({
      id: itemId,
      code: itemCode,
      name: itemName,
      itemType: 'product',
      unitCode: 'PCS',
      status: 'active',
      createdById: 'r003-source-test',
      createdAt: now,
      updatedAt: now,
    })
    .execute();

  const orderId = `so-${suffix}`;
  const orderNo = `SO-${suffix}`;
  await connection.query
    .insertInto('salesOrders')
    .values({
      id: orderId,
      orderNo,
      customerId,
      orderDate: '2026-12-01',
      status: 'ordered',
      remark: '合成订单备注',
      contactName: '合成联系人',
      contactPhone: 'phone-example',
      deliveryAddress: '合成地址',
      handlerUserId: 'handler-uuid',
      payableTotal: 1234.56,
      createdById: 'r003-source-test',
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  await connection.query
    .insertInto('salesOrderLines')
    .values({
      id: `sol-${suffix}`,
      orderId,
      itemId,
      qty: 10,
      price: 99.5,
      shippedQty: 6,
      returnedQty: 2,
    })
    .execute();

  const purchaseOrderNo = `PO-${suffix}`;
  await connection.query
    .insertInto('purchaseOrders')
    .values({
      id: `po-${suffix}`,
      orderNo: purchaseOrderNo,
      supplierId: `sup-${suffix}`,
      orderDate: '2026-12-02',
      status: 'ordered',
      createdById: 'r003-source-test',
      createdAt: now,
      updatedAt: now,
    })
    .execute();

  const outDocIds = [`ck1-${suffix}`, `ck2-${suffix}`];
  const outDocNos = [`CK-${suffix}-1`, `CK-${suffix}-2`];
  await connection.query
    .insertInto('stockDocs')
    .values([
      {
        id: outDocIds[0],
        docNo: outDocNos[0],
        docType: 'out',
        reason: 'sales_order',
        status: 'posted',
        remark: '',
        createdById: 'r003-source-test',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: outDocIds[1],
        docNo: outDocNos[1],
        docType: 'out',
        reason: 'sales_order',
        status: 'posted',
        remark: '',
        createdById: 'r003-source-test',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: `rk-${suffix}`,
        docNo: `RK-${suffix}`,
        docType: 'in',
        reason: 'sales_return',
        status: 'posted',
        remark: '',
        createdById: 'r003-source-test',
        createdAt: now,
        updatedAt: now,
      },
    ])
    .execute();

  const reconId = `rc-${suffix}`;
  const reconDocNo = `YS-${suffix}`;
  await connection.query
    .insertInto('receivableRecons')
    .values({
      id: reconId,
      docNo: reconDocNo,
      reconDate: '2026-11-30',
      customerId,
      contactName: '对账联系人',
      phone: 'recon-phone-example',
      periodAmount: 8888.88,
      status: 'confirmed',
      reconStatus: 'unsettled',
      reconciledIncomeAmount: 0,
      reconciledInvoiceAmount: 0,
      handlerUserId: 'handler-uuid',
      projectCode: 'PRJ-1',
      remark: '对账备注',
      createdById: 'r003-source-test',
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  await connection.query
    .insertInto('reconSnapshotLines')
    .values([
      {
        id: `rsl1-${suffix}`,
        reconId,
        side: 'out',
        sourceDocId: outDocIds[1],
        itemId,
        itemCode,
        itemName,
        itemSpec: '规格',
        unitCode: 'PCS',
        qty: 1,
        taxIncludedPrice: 10,
        taxIncludedAmount: 10,
        note: '快照行',
      },
      {
        id: `rsl2-${suffix}`,
        reconId,
        side: 'out',
        sourceDocId: outDocIds[0],
        itemId,
        itemCode,
        itemName,
        itemSpec: '规格',
        unitCode: 'PCS',
        qty: 1,
        taxIncludedPrice: 10,
        taxIncludedAmount: 10,
        note: '快照行',
      },
      {
        id: `rsl3-${suffix}`,
        reconId,
        side: 'return',
        sourceDocId: `rk-${suffix}`,
        itemId,
        itemCode,
        itemName,
        itemSpec: '规格',
        unitCode: 'PCS',
        qty: 1,
        taxIncludedPrice: 10,
        taxIncludedAmount: 10,
        note: '快照行',
      },
    ])
    .execute();

  const returnDocId = `rt-${suffix}`;
  const returnDocNo = `TH-${suffix}`;
  await connection.query
    .insertInto('returnDocs')
    .values({
      id: returnDocId,
      docNo: returnDocNo,
      docType: 'sales',
      sourceType: 'order',
      sourceId: orderId,
      partnerId: customerId,
      handlerUserId: 'handler-uuid',
      status: 'posted',
      remark: '退货备注',
      createdById: 'r003-source-test',
      postedAt: new Date('2026-12-19T18:30:00.000Z'),
      createdAt: new Date('2026-12-18T01:00:00.000Z'),
      updatedAt: now,
    })
    .execute();
  await connection.query
    .insertInto('returnDocLines')
    .values({
      id: `rtl-${suffix}`,
      docId: returnDocId,
      sourceLineId: null,
      itemId,
      warehouseId: 'wh-test',
      batchNo: '',
      qty: 5,
      returnQty: 3,
      note: '退货行备注',
    })
    .execute();

  const purchaseReturnNo = `THP-${suffix}`;
  await connection.query
    .insertInto('returnDocs')
    .values({
      id: `rtp-${suffix}`,
      docNo: purchaseReturnNo,
      docType: 'purchase',
      sourceType: 'order',
      sourceId: `po-${suffix}`,
      partnerId: null,
      status: 'posted',
      remark: '',
      createdById: 'r003-source-test',
      createdAt: now,
      updatedAt: now,
    })
    .execute();

  return {
    customerName,
    itemCode,
    itemName,
    orderNo,
    reconDocNo,
    returnDocNo,
    outDocNos,
    returnStockDocNo: `RK-${suffix}`,
    purchaseOrderNo,
    purchaseReturnNo,
  };
}

const sourceDocUrl = (type: string, no: string) =>
  `/quality/tickets/source-doc?type=${encodeURIComponent(type)}&no=${encodeURIComponent(no)}`;

async function getJson(response: Response, status: number): Promise<Row> {
  const text = await response.text();
  expect(response.status, `响应：${text}`).toBe(status);
  return JSON.parse(text) as Row;
}

const FORBIDDEN_RESPONSE_KEYS = [
  'amount',
  'price',
  'payableTotal',
  'taxIncludedTotal',
  'periodAmount',
  'totalAmount',
  'handler',
  'handlerUserId',
  'handlerName',
  'contactName',
  'contactPhone',
  'phone',
  'deliveryAddress',
  'address',
  'email',
  'remark',
  'note',
  'id',
  'itemId',
  'customerId',
  'orderId',
  'docId',
  'reconId',
  'sourceDocId',
  'createdById',
  'postedById',
  'createdBy',
] as const;

function allKeys(value: unknown, collected: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) allKeys(item, collected);
  } else if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Row)) {
      collected.push(key);
      allKeys(nested, collected);
    }
  }
  return collected;
}

test('质量主管与质量员各能查到三种来源的摘要，响应逐键不含金额与人员信息', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const suffix = unique('S');
  const seeded = await seedSources(connection, suffix);
  const manager = await makeUser(admin, testApp, 'r003mgr', [
    'quality_manager',
  ]);
  const inspector = await makeUser(admin, testApp, 'r003insp', [
    'quality_inspector',
  ]);

  for (const { session, label } of [
    { session: manager.session, label: '质量主管' },
    { session: inspector.session, label: '质量员' },
  ] as const) {
    const order = await getJson(
      await session.fetch(sourceDocUrl('sales_order', seeded.orderNo)),
      200,
    );
    expect(order.data, `${label} 应查到销售订单`).toBeDefined();
    const orderData = order.data as Row;
    expect(Object.keys(orderData).sort()).toEqual(
      ['type', 'docNo', 'orderDate', 'status', 'customerName', 'lines'].sort(),
    );
    expect(orderData).toMatchObject({
      type: 'sales_order',
      docNo: seeded.orderNo,
      orderDate: '2026-12-01',
      status: 'ordered',
      customerName: seeded.customerName,
    });
    expect(orderData.lines).toEqual([
      {
        itemCode: seeded.itemCode,
        itemName: seeded.itemName,
        qty: 10,
        shippedQty: 6,
        returnedQty: 2,
      },
    ]);
    expect(Object.keys((orderData.lines as Row[])[0]!).sort()).toEqual(
      ['itemCode', 'itemName', 'qty', 'shippedQty', 'returnedQty'].sort(),
    );

    const recon = await getJson(
      await session.fetch(sourceDocUrl('receivable_recon', seeded.reconDocNo)),
      200,
    );
    expect(Object.keys(recon.data as Row).sort()).toEqual(
      [
        'type',
        'docNo',
        'reconDate',
        'status',
        'customerName',
        'outDocNos',
        'returnDocNos',
      ].sort(),
    );
    expect(recon.data).toEqual({
      type: 'receivable_recon',
      docNo: seeded.reconDocNo,
      reconDate: '2026-11-30',
      status: 'confirmed',
      customerName: seeded.customerName,
      outDocNos: [...seeded.outDocNos],
      returnDocNos: [seeded.returnStockDocNo],
    });

    const returned = await getJson(
      await session.fetch(sourceDocUrl('sales_return', seeded.returnDocNo)),
      200,
    );
    expect(Object.keys(returned.data as Row).sort()).toEqual(
      ['type', 'docNo', 'returnDate', 'status', 'customerName', 'lines'].sort(),
    );
    expect(returned.data).toEqual({
      type: 'sales_return',
      docNo: seeded.returnDocNo,
      returnDate: '2026-12-20',
      status: 'posted',
      customerName: seeded.customerName,
      lines: [
        {
          itemCode: seeded.itemCode,
          itemName: seeded.itemName,
          returnQty: 3,
        },
      ],
    });

    for (const payload of [order, recon, returned]) {
      const keys = allKeys(payload);
      for (const forbidden of FORBIDDEN_RESPONSE_KEYS) {
        expect(keys, `${label} 摘要里出现了 ${forbidden}`).not.toContain(
          forbidden,
        );
      }
    }
  }
});

test('销售、仓管、计划调这个端点 403；质量角色仍打不开销售订单页', async ({
  testApp,
  app,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const suffix = unique('D');
  const seeded = await seedSources(connection, suffix);
  const users = await Promise.all(
    (['sales', 'warehouse', 'planning'] as const).map(async (role) => ({
      role,
      ...(await makeUser(admin, testApp, `r003d${role === 'sales' ? 's' : role === 'warehouse' ? 'w' : 'p'}`, [role])),
    })),
  );
  for (const { role, session } of users) {
    const response = await session.fetch(
      sourceDocUrl('sales_order', seeded.orderNo),
    );
    expect(response.status, `${role} 应 403`).toBe(403);
  }

  for (const role of ['quality_manager', 'quality_inspector'] as const) {
    const { session } = await makeUser(admin, testApp, `r003p${role === 'quality_manager' ? 'm' : 'i'}`, [
      role,
    ]);
    expect(
      (await session.fetch('/sales-orders')).status,
      `${role} 不该能读销售订单`,
    ).toBe(403);
    expect(
      (await session.fetch(`/sales-orders/${seeded.orderNo}`)).status,
    ).toBe(403);
  }
  const authz = app.container.resolve(authorizationToken) as unknown as {
    for: (input: { principal: { type: string; id: string } }) => {
      can: (input: {
        resource: { type: string; id: string };
        action: string;
      }) => Promise<boolean>;
    };
  };
  const pageIds = ['salesOrders', 'receivableRecons', 'salesReturns'];
  const quality = await makeUser(admin, testApp, 'r003pc', [
    'quality_manager',
  ]);
  for (const id of pageIds) {
    expect(
      await authz.for({ principal: { type: 'user', id: quality.userId } }).can({
        resource: { type: 'page', id },
        action: 'access',
      }),
      `quality_manager 不该拿到 ${id} 页`,
    ).toBe(false);
  }
});

test('缺 fqc.ticket 外层 403；持 fqc.ticket 但缺对应类型动作内层 403', async ({
  testApp,
  app,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const suffix = unique('A');
  const seeded = await seedSources(connection, suffix);
  const ticketScopes = {
    type: 'composite',
    scopes: {
      fqcTickets: 'allRecords',
    },
  };
  const ticketOnly = await makeGrantedUser(
    admin,
    testApp,
    app,
    'r003to',
    [
      {
        resource: { type: 'composite', id: 'fqc' },
        actions: [{ action: 'ticket', policy: ticketScopes }],
      },
    ],
  );
  for (const type of [
    'sales_order',
    'receivable_recon',
    'sales_return',
  ] as const) {
    const no =
      type === 'sales_order'
        ? seeded.orderNo
        : type === 'receivable_recon'
          ? seeded.reconDocNo
          : seeded.returnDocNo;
    expect(
      (await ticketOnly.session.fetch(sourceDocUrl(type, no))).status,
      `只有 fqc.ticket、没有 ${type} 的 qualitySourceView 应 403`,
    ).toBe(403);
  }

  const salesOnly = await makeGrantedUser(
    admin,
    testApp,
    app,
    'r003so',
    [
      {
        resource: { type: 'composite', id: 'fqc' },
        actions: [{ action: 'ticket', policy: ticketScopes }],
      },
      {
        resource: { type: 'composite', id: 'salesOrders' },
        actions: [{ action: 'qualitySourceView' }],
      },
    ],
  );
  expect(
    (await salesOnly.session.fetch(sourceDocUrl('sales_order', seeded.orderNo)))
      .status,
  ).toBe(200);
  expect(
    (
      await salesOnly.session.fetch(
        sourceDocUrl('receivable_recon', seeded.reconDocNo),
      )
    ).status,
    '只有销售订单窄读时查对账单应 403',
  ).toBe(403);
  expect(
    (
      await salesOnly.session.fetch(
        sourceDocUrl('sales_return', seeded.returnDocNo),
      )
    ).status,
  ).toBe(403);
});

test('查不到回没找到（data=null）；类型对不上也是没找到', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const suffix = unique('N');
  const seeded = await seedSources(connection, suffix);
  const manager = await makeUser(admin, testApp, 'r003nf', [
    'quality_manager',
  ]);

  for (const [type, no] of [
    ['sales_order', 'SO-NOT-EXIST'],
    // 拿采购订单号查销售订单 → 没找到。
    ['sales_order', seeded.purchaseOrderNo],
    // 拿采购退货单号查销售退货 → 没找到。
    ['sales_return', seeded.purchaseReturnNo],
    ['receivable_recon', seeded.orderNo],
  ] as const) {
    const body = await getJson(
      await manager.session.fetch(sourceDocUrl(type, no)),
      200,
    );
    expect(body, `${type} / ${no} 应回 data=null`).toEqual({ data: null });
  }
});

test('从反馈转来的工单读的是那张反馈的两列', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const suffix = unique('F');
  const seeded = await seedSources(connection, suffix);
  const now = new Date();
  const feedbackId = `fb-${suffix}`;
  const ticketId = `tk-${suffix}`;
  await connection.repository('fqcMessages').createOne({
    values: {
      id: feedbackId,
      channel: 'web',
      externalId: null,
      senderName: '反馈发件人',
      senderContact: 'contact-example',
      content: '合成的客户反馈',
      rawContentType: 'text',
      receivedAt: now,
      status: 'open',
      customerName: '合成客户',
      bizDocType: 'sales_order',
      bizDocNo: seeded.orderNo,
      createdAt: now,
      updatedAt: now,
    },
  });
  await connection.repository('fqcTickets').createOne({
    values: {
      id: ticketId,
      code: `FQC-${suffix}`,
      title: '来源单据测试工单',
      description: null,
      sourceMessageId: feedbackId,
      screeningId: null,
      category: 'dimension',
      severity: 'major',
      departmentId: null,
      createdBy: 'r003-source-test',
      assigneeId: null,
      state: 'open',
      closedAt: null,
      createdAt: now,
      updatedAt: now,
      statusChangedAt: null,
      lifecycleVersion: 0,
      lifecycleDefinition: 'fqcTickets',
      reopenCount: 0,
    },
  });
  const manager = await makeUser(admin, testApp, 'r003fb', [
    'quality_manager',
  ]);

  const ticket = await getJson(
    await manager.session.fetch(`/quality/tickets/${ticketId}`),
    200,
  );
  expect((ticket.data as Row).ticket).toMatchObject({
    id: ticketId,
    sourceMessageId: feedbackId,
  });
  const feedback = await getJson(
    await manager.session.fetch(`/quality/feedbacks/${feedbackId}`),
    200,
  );
  expect(feedback.data).toMatchObject({
    id: feedbackId,
    bizDocType: 'sales_order',
    bizDocNo: seeded.orderNo,
  });
  const summary = await getJson(
    await manager.session.fetch(
      sourceDocUrl(
        String((feedback.data as Row).bizDocType),
        String((feedback.data as Row).bizDocNo),
      ),
    ),
    200,
  );
  expect((summary.data as Row).docNo).toBe(seeded.orderNo);
  expect((summary.data as Row).customerName).toBe(seeded.customerName);
});
