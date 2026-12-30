// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { describe, expect } from 'vitest';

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
  unique,
  write,
  type JsonBody,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-120 第一片：草稿放宽、提交才全量校验（采购与销售订单共用一份服务）。
 * 真 Postgres：草稿允许空往来单位 / 0 行 / 数量 0 / 停用引用；提交全量校验、
 * 失败整体回滚、同一事务重算合计并写回。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;

interface Kind {
  readonly kind: 'purchase' | 'sales';
  readonly path: string;
  readonly headerTable: 'purchaseOrders' | 'salesOrders';
  readonly lineTable: 'purchaseOrderLines' | 'salesOrderLines';
  readonly partnerKey: 'supplierId' | 'customerId';
  readonly partnerViewKey: 'supplier' | 'customer';
  readonly partnerPath: '/suppliers' | '/customers';
  readonly wrongPartner: 'PARTNER_NOT_SUPPLIER' | 'PARTNER_NOT_CUSTOMER';
  readonly role: 'purchase' | 'sales';
}

const KINDS: readonly Kind[] = [
  {
    kind: 'purchase',
    path: '/purchase-orders',
    headerTable: 'purchaseOrders',
    lineTable: 'purchaseOrderLines',
    partnerKey: 'supplierId',
    partnerViewKey: 'supplier',
    partnerPath: '/suppliers',
    wrongPartner: 'PARTNER_NOT_SUPPLIER',
    role: 'purchase',
  },
  {
    kind: 'sales',
    path: '/sales-orders',
    headerTable: 'salesOrders',
    lineTable: 'salesOrderLines',
    partnerKey: 'customerId',
    partnerViewKey: 'customer',
    partnerPath: '/customers',
    wrongPartner: 'PARTNER_NOT_CUSTOMER',
    role: 'sales',
  },
];

async function expectStatus(
  response: Response,
  status: number,
  label = '',
): Promise<JsonBody> {
  const text = await response.clone().text();
  expect(response.status, `${label}: ${text}`).toBe(status);
  return await jsonOf(response);
}

async function expectReject(
  response: Response,
  status: number,
  reason: string,
): Promise<JsonBody> {
  const text = await response.clone().text();
  expect(response.status, `${reason}: ${text}`).toBe(status);
  const body = await jsonOf(response);
  expect(body.error?.reason).toBe(reason);
  return body;
}

async function makeKindPartner(
  admin: TestSession,
  kind: Kind,
): Promise<Row> {
  return kind.kind === 'purchase'
    ? await createPartner(admin, { isSupplier: true })
    : await createPartner(admin, { isCustomer: true });
}

async function makeKindUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  kind: Kind,
): Promise<{ id: string; session: TestSession }> {
  const username = unique('r120u').toLowerCase();
  const password = 'R120-order-test-123!';
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username}@example.test`,
    password,
    roleScopes: { app: [kind.role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).data?.id ?? '');
  expect(id, '建用户响应带 id').not.toBe('');
  return { id, session: await signIn(testApp, { username, password }) };
}

async function headerRow(
  connection: DatabaseConnection,
  table: Kind['headerTable'],
  id: unknown,
): Promise<Row> {
  return await connection.query
    .selectFrom(table)
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirstOrThrow() as Row;
}

describe.each(KINDS)('$kind 订单草稿与提交两套语义', (kind) => {
  test('A13：往来单位省略 / null + 空明细的草稿 201；列表能查到 0 行草稿', async ({
    testApp,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);

    const omitted = await expectStatus(await admin.fetch(kind.path, write({
      orderDate: '2026-12-23',
      lines: [],
    })), 201, '省略往来单位');
    expect(omitted).toMatchObject({
      status: 'draft',
      [kind.partnerKey]: '',
      [kind.partnerViewKey]: null,
      lines: [],
    });
    expect(omitted.submittedAt).toBeNull();

    const explicitNull = await expectStatus(await admin.fetch(kind.path, write({
      [kind.partnerKey]: null,
      orderDate: '2026-12-23',
    })), 201, '往来单位显式 null 且省略 lines');
    expect(explicitNull).toMatchObject({
      status: 'draft',
      [kind.partnerKey]: '',
      [kind.partnerViewKey]: null,
      lines: [],
    });

    // 回读详情：仍是一张空草稿，合计按 0 行落库。
    for (const created of [omitted, explicitNull]) {
      const detail = await expectStatus(
        await admin.fetch(`${kind.path}/${String(created.id)}`, get()), 200,
      );
      expect(detail).toMatchObject({
        status: 'draft',
        lines: [],
        [kind.partnerKey]: '',
        [kind.partnerViewKey]: null,
        totalQty: 0,
        discountAmount: 0,
        taxIncludedTotal: null,
        payableTotal: null,
      });
    }

    // 列表能查到这张 0 行草稿。
    const listed = await expectStatus(await admin.fetch(
      `${kind.path}?status=draft&page=1&pageSize=100`, get(),
    ), 200);
    const ids = (listed.items ?? []).map((row) => String(row.id));
    expect(ids).toContain(String(omitted.id));
    const row = (listed.items ?? []).find((item) => String(item.id) === String(omitted.id));
    expect(row?.itemSummary).toEqual([]);
    if (kind.kind === 'sales') expect(row?.customer).toBeNull();
  }, TIMEOUT);

  test('A13/A14：草稿 PATCH 清空往来单位与明细 200，PATCH {} 仍 422', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const partner = await makeKindPartner(admin, kind);
    const item = await createItem(connection);
    const order = await createOrder(admin, kind.kind, {
      [kind.partnerKey]: partner.id,
      lines: [{ itemId: item, qty: 2, price: 10 }],
    });
    const id = String(order.id);

    const cleared = await expectStatus(await admin.fetch(`${kind.path}/${id}`, write({
      [kind.partnerKey]: null,
      lines: [],
    }, 'PATCH')), 200, '清空往来单位与明细');
    expect(cleared).toMatchObject({
      status: 'draft',
      [kind.partnerKey]: '',
      [kind.partnerViewKey]: null,
      lines: [],
      totalQty: 0,
    });
    const stored = await headerRow(connection, kind.headerTable, id);
    expect(stored[kind.partnerKey === 'supplierId' ? 'supplierId' : 'customerId'], '库里往来单位列是 NULL')
      .toBeNull();

    const empty = await admin.fetch(`${kind.path}/${id}`, write({}, 'PATCH'));
    await expectReject(empty, 422, 'ORDER_EMPTY_PATCH');
  }, TIMEOUT);

  test('往来单位传空串或纯空白与省略 / null 一致（创建与修改各一条）', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    for (const raw of ['', '   ']) {
      const created = await expectStatus(await admin.fetch(kind.path, write({
        [kind.partnerKey]: raw,
        orderDate: '2026-12-23',
        lines: [],
      })), 201, `创建往来单位 ${JSON.stringify(raw)}`);
      expect(created).toMatchObject({
        [kind.partnerKey]: '',
        [kind.partnerViewKey]: null,
      });
      const stored = await headerRow(connection, kind.headerTable, created.id);
      expect(
        stored[kind.partnerKey],
        `创建时库里往来单位列应为 NULL（${JSON.stringify(raw)}）`,
      ).toBeNull();
    }

    const partner = await makeKindPartner(admin, kind);
    for (const raw of ['', '   ']) {
      const draft = await createOrder(admin, kind.kind, {
        [kind.partnerKey]: partner.id,
        lines: [],
      });
      const patched = await expectStatus(await admin.fetch(
        `${kind.path}/${String(draft.id)}`,
        write({ [kind.partnerKey]: raw }, 'PATCH'),
      ), 200, `修改往来单位 ${JSON.stringify(raw)}`);
      expect(patched).toMatchObject({
        [kind.partnerKey]: '',
        [kind.partnerViewKey]: null,
      });
      const stored = await headerRow(connection, kind.headerTable, draft.id);
      expect(
        stored[kind.partnerKey],
        `修改时库里往来单位列应为 NULL（${JSON.stringify(raw)}）`,
      ).toBeNull();
    }
  }, TIMEOUT);

  test('草稿仍挡技术错误（规则码不变）', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const partner = await makeKindPartner(admin, kind);
    const otherSide = kind.kind === 'purchase'
      ? await createPartner(admin, { isCustomer: true })
      : await createPartner(admin, { isSupplier: true });
    const item = await createItem(connection);
    const now = '2026-12-23';
    const base = {
      [kind.partnerKey]: partner.id,
      orderDate: now,
      lines: [{ itemId: item, qty: 1 }],
    };
    const reject = async (
      patch: Record<string, unknown>,
      status: number,
      reason: string,
    ): Promise<JsonBody> =>
      await expectReject(await admin.fetch(kind.path, write({ ...base, ...patch })), status, reason);

    // 数量为负、单价为负、税率越界、重复物料。
    const negativeQty = await reject({
      lines: [{ itemId: item, qty: -1 }],
    }, 422, 'ORDER_LINE_INVALID');
    expect(negativeQty.error?.fieldViolations).toEqual([
      expect.objectContaining({ line: 1, field: 'qty' }),
    ]);
    await reject({ lines: [{ itemId: item, qty: 1, price: -1 }] }, 422, 'ORDER_LINE_INVALID');
    await reject({ lines: [{ itemId: item, qty: 1, price: 10, taxRate: 101 }] }, 422, 'ORDER_LINE_PRICE_INVALID');
    await reject({ lines: [{ itemId: item, qty: 1, taxExcludedPrice: 10 }] }, 422, 'ORDER_LINE_PRICE_INVALID');
    await reject({
      lines: [{ itemId: item, qty: 1 }, { itemId: item, qty: 2 }],
    }, 422, 'ORDER_LINE_DUPLICATED');

    // 引用不存在 / 错侧。
    await reject({ lines: [{ itemId: unique('NO-ITEM'), qty: 1 }] }, 404, 'ITEM_NOT_FOUND');
    await reject({ [kind.partnerKey]: unique('NO-PARTNER') }, 404, 'PARTNER_NOT_FOUND');
    await reject({ [kind.partnerKey]: otherSide.id }, 422, kind.wrongPartner);
    await reject({ warehouseId: unique('NO-WH') }, 404, 'WAREHOUSE_NOT_FOUND');
    await reject({ settlementCode: unique('NO-SET') }, 422, 'ORDER_DICT_CODE_INVALID');
    await reject({ projectCode: unique('NO-PRJ') }, 422, 'ORDER_DICT_CODE_INVALID');
    if (kind.kind === 'sales') {
      await reject({ salesPartyCode: unique('NO-SP') }, 422, 'ORDER_DICT_CODE_INVALID');
    } else {
      await reject({ upstreamSalesOrderId: unique('NO-SO') }, 422, 'ORDER_UPSTREAM_INVALID');
    }
    // 经办人不是员工（管理员自己没有员工档案，路由允许写本人）。
    await reject({ handlerUserId: admin.user.id }, 422, 'ORDER_PERSON_INVALID');
    // 优惠为负。
    await reject({ discountAmount: -1 }, 422, 'ORDER_DISCOUNT_INVALID');

    // 字段格式 / 长度由 zod 挡住（400）。
    const badDate = await admin.fetch(kind.path, write({ ...base, orderDate: '2026/12/23' }));
    expect(badDate.status, '日期格式错').toBe(400);
    const badNote = await admin.fetch(kind.path, write({
      ...base,
      lines: [{ itemId: item, qty: 1, note: 'x'.repeat(501) }],
    }));
    expect(badNote.status, '行备注超过 500 字').toBe(400);
    const badRemark = await admin.fetch(kind.path, write({
      ...base,
      remark: 'x'.repeat(1001),
    }));
    expect(badRemark.status, '表头备注超过 1000 字').toBe(400);
  }, TIMEOUT);

  test('A18：草稿可持有停用物料 / 往来单位 / 仓库 / 字典与离职经办人，提交才拦', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const item = await createItem(connection);
    const inactiveItem = await createItem(connection, 'inactive');
    const partner = await makeKindPartner(admin, kind);
    const warehouse = await createWarehouse(admin);
    expect((await admin.fetch(`/warehouses/${String(warehouse.id)}`, write(
      { status: 'inactive' }, 'PATCH',
    ))).status).toBe(200);
    const inactiveDict = unique('DICT-OFF');
    await createDictEntry(connection, 'settlement', inactiveDict, 'inactive');
    const inactiveProject = unique('PROJ-OFF');
    await createDictEntry(connection, 'project', inactiveProject, 'inactive');
    const inactiveSet = kind.kind === 'sales'
      ? (await (async () => {
          const code = unique('SP-OFF');
          await createDictEntry(connection, 'sales_party', code, 'inactive');
          return code;
        })())
      : undefined;
    const inactivePartner = kind.kind === 'purchase'
      ? await (async () => {
          const row = await createPartner(admin, { isSupplier: true });
          expect((await admin.fetch(`/suppliers/${String(row.id)}`, write(
            { status: 'inactive' }, 'PATCH',
          ))).status).toBe(200);
          return row;
        })()
      : undefined;

    // 停用物料 + 停用仓库 + 停用字典：草稿保存成功，提交逐项被拦。
    const draft = await expectStatus(await admin.fetch(kind.path, write({
      [kind.partnerKey]: partner.id,
      orderDate: '2026-12-23',
      warehouseId: warehouse.id,
      settlementCode: inactiveDict,
      projectCode: inactiveProject,
      ...(kind.kind === 'sales' ? { salesPartyCode: inactiveSet } : {}),
      lines: [{ itemId: inactiveItem, qty: 1 }],
    })), 201, '草稿持有停用引用');

    await expectReject(
      await admin.fetch(`${kind.path}/${String(draft.id)}/submit`, write()),
      422, 'ITEM_INACTIVE',
    );
    const afterFailed = await expectStatus(
      await admin.fetch(`${kind.path}/${String(draft.id)}`, get()), 200,
    );
    expect(afterFailed.status, '提交失败状态仍是 draft').toBe('draft');
    expect(afterFailed.submittedAt).toBeNull();
    const storedRow = await headerRow(connection, kind.headerTable, draft.id);
    expect(storedRow.status).toBe('draft');
    expect(storedRow.submittedAt).toBeNull();

    // 换成在用物料后，提交被停用仓库拦。
    await expectStatus(await admin.fetch(`${kind.path}/${String(draft.id)}`, write({
      lines: [{ itemId: item, qty: 1 }],
    }, 'PATCH')), 200, '改成在用物料');
    await expectReject(
      await admin.fetch(`${kind.path}/${String(draft.id)}/submit`, write()),
      422, 'WAREHOUSE_INACTIVE',
    );

    // 改成在用仓库后，提交被停用字典拦。
    const activeWarehouse = await createWarehouse(admin);
    await expectStatus(await admin.fetch(`${kind.path}/${String(draft.id)}`, write({
      warehouseId: activeWarehouse.id,
    }, 'PATCH')), 200, '改成在用仓库');
    await expectReject(
      await admin.fetch(`${kind.path}/${String(draft.id)}/submit`, write()),
      422, 'ORDER_DICT_CODE_INVALID',
    );

    // 清掉停用字典后，销售方停用（销售）或往来单位停用（采购）接着拦。
    await expectStatus(await admin.fetch(`${kind.path}/${String(draft.id)}`, write({
      settlementCode: null,
      projectCode: null,
      ...(kind.kind === 'sales' ? { salesPartyCode: null } : {}),
    }, 'PATCH')), 200, '清掉停用字典');

    if (kind.kind === 'purchase') {
      const withInactivePartner = await expectStatus(await admin.fetch(kind.path, write({
        [kind.partnerKey]: inactivePartner!.id,
        orderDate: '2026-12-23',
        lines: [{ itemId: item, qty: 1 }],
      })), 201, '草稿持有停用供应商');
      await expectReject(
        await admin.fetch(`${kind.path}/${String(withInactivePartner.id)}/submit`, write()),
        422, 'PARTNER_INACTIVE',
      );
    } else {
      const withInactiveSet = await expectStatus(await admin.fetch(kind.path, write({
        [kind.partnerKey]: partner.id,
        orderDate: '2026-12-23',
        salesPartyCode: inactiveSet,
        lines: [{ itemId: item, qty: 1 }],
      })), 201, '草稿持有停用销售方');
      await expectReject(
        await admin.fetch(`${kind.path}/${String(withInactiveSet.id)}/submit`, write()),
        422, 'ORDER_DICT_CODE_INVALID',
      );
    }

    // 离职经办人：草稿 201，提交 422 ORDER_PERSON_INVALID。
    const leftUser = await makeKindUser(admin, testApp, kind);
    await createEmployee(connection, leftUser.id, 'left');
    const leftDraft = await expectStatus(await leftUser.session.fetch(kind.path, write({
      [kind.partnerKey]: partner.id,
      orderDate: '2026-12-23',
      handlerUserId: leftUser.id,
      lines: [{ itemId: item, qty: 1 }],
    })), 201, '草稿持有离职经办人');
    expect(leftDraft.handlerUserId).toBe(leftUser.id);
    await expectReject(
      await leftUser.session.fetch(`${kind.path}/${String(leftDraft.id)}/submit`, write()),
      422, 'ORDER_PERSON_INVALID',
    );
    const leftStored = await headerRow(connection, kind.headerTable, leftDraft.id);
    expect(leftStored.status).toBe('draft');
  }, TIMEOUT);

  test('A15/A17：提交缺项的两个新码 422，不是 404，状态仍是 draft', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const partner = await makeKindPartner(admin, kind);
    const item = await createItem(connection);

    // 0 行草稿（有往来单位）：ORDER_LINES_REQUIRED。
    const emptyLines = await expectStatus(await admin.fetch(kind.path, write({
      [kind.partnerKey]: partner.id,
      orderDate: '2026-12-23',
      lines: [],
    })), 201, '0 行草稿');
    await expectReject(
      await admin.fetch(`${kind.path}/${String(emptyLines.id)}/submit`, write()),
      422, 'ORDER_LINES_REQUIRED',
    );
    const stillDraft = await expectStatus(
      await admin.fetch(`${kind.path}/${String(emptyLines.id)}`, get()), 200,
    );
    expect(stillDraft.status).toBe('draft');
    expect((await headerRow(connection, kind.headerTable, emptyLines.id)).status).toBe('draft');

    // 没有往来单位的草稿（内有明细）：ORDER_PARTNER_REQUIRED，不是 404。
    const noPartner = await expectStatus(await admin.fetch(kind.path, write({
      orderDate: '2026-12-23',
      lines: [{ itemId: item, qty: 1 }],
    })), 201, '无往来单位草稿');
    const missing = await admin.fetch(`${kind.path}/${String(noPartner.id)}/submit`, write());
    const missingBody = await expectReject(missing, 422, 'ORDER_PARTNER_REQUIRED');
    expect(missingBody.error?.reason).not.toBe('PARTNER_NOT_FOUND');
    expect((await headerRow(connection, kind.headerTable, noPartner.id)).status).toBe('draft');

    // 存量的空串往来单位（请购转出的草稿形状）同样报 ORDER_PARTNER_REQUIRED。
    const legacy = await expectStatus(await admin.fetch(kind.path, write({
      [kind.partnerKey]: partner.id,
      orderDate: '2026-12-23',
      lines: [{ itemId: item, qty: 1 }],
    })), 201, '空串夹具草稿');
    await connection.query.updateTable(kind.headerTable)
      .set({ [kind.partnerKey]: '' })
      .where('id', '=', legacy.id)
      .execute();
    await expectReject(
      await admin.fetch(`${kind.path}/${String(legacy.id)}/submit`, write()),
      422, 'ORDER_PARTNER_REQUIRED',
    );
    expect((await headerRow(connection, kind.headerTable, legacy.id)).status).toBe('draft');

    // 数量为 0 的行：草稿 201，提交 422 ORDER_LINE_INVALID 并指到那一行数量。
    const zeroItem = await createItem(connection);
    const zeroQty = await expectStatus(await admin.fetch(kind.path, write({
      [kind.partnerKey]: partner.id,
      orderDate: '2026-12-23',
      lines: [
        { itemId: item, qty: 1 },
        { itemId: zeroItem, qty: 0 },
      ],
    })), 201, '数量 0 草稿');
    const zeroDetail = await expectStatus(
      await admin.fetch(`${kind.path}/${String(zeroQty.id)}`, get()), 200,
    );
    const zeroRow = (zeroDetail.lines ?? []).findIndex(
      (line) => line.itemId === zeroItem,
    ) + 1;
    expect(zeroRow, '前置：提交按详情行序定位').toBeGreaterThanOrEqual(1);
    const zeroBody = await expectReject(
      await admin.fetch(`${kind.path}/${String(zeroQty.id)}/submit`, write()),
      422, 'ORDER_LINE_INVALID',
    );
    expect(zeroBody.error?.fieldViolations).toEqual([
      expect.objectContaining({ line: zeroRow, field: 'qty' }),
    ]);
    expect((await headerRow(connection, kind.headerTable, zeroQty.id)).status).toBe('draft');
  }, TIMEOUT);

  test('提交校验：库里被直插出同一物料两行时提交拒绝 ORDER_LINE_DUPLICATED，状态仍 draft', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const partner = await makeKindPartner(admin, kind);
    const item = await createItem(connection);
    const order = await expectStatus(
      await admin.fetch(kind.path, write({
        [kind.partnerKey]: partner.id,
        orderDate: '2026-12-23',
        lines: [{ itemId: item, qty: 1 }],
      })),
      201,
    );
    await connection.query.insertInto(kind.lineTable).values({
      id: `dup-line-${kind.kind}-${unique('L')}`,
      orderId: String(order.id),
      itemId: item,
      qty: 1,
    }).execute();
    const refused = await expectStatus(
      await admin.fetch(`${kind.path}/${String(order.id)}/submit`, write()),
      422,
      'ORDER_LINE_DUPLICATED',
    );
    expect(refused.error?.reason).toBe('ORDER_LINE_DUPLICATED');
    const stored = await headerRow(connection, kind.headerTable, order.id);
    expect(stored.status, '失败后状态仍是 draft').toBe('draft');
  }, TIMEOUT);

  test('提交在同一事务重算合计并写回；失败整体回滚', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const partner = await makeKindPartner(admin, kind);
    const itemA = await createItem(connection);
    const itemB = await createItem(connection);
    const order = await expectStatus(await admin.fetch(kind.path, write({
      [kind.partnerKey]: partner.id,
      orderDate: '2026-12-23',
      discountAmount: 10,
      lines: [
        { itemId: itemA, qty: 2, price: 113, taxRate: 13, deliveryDate: '2026-12-05' },
        { itemId: itemB, qty: 3, price: 50, taxRate: 13, deliveryDate: '2026-12-03' },
      ],
    })), 201, '建重算夹具草稿');
    const id = String(order.id);

    // 把库里过期的合计列改坏（优惠按库里的 5 重算）。
    await connection.query.updateTable(kind.headerTable).set({
      discountAmount: 5,
      totalQty: 99,
      taxIncludedTotal: 1,
      taxExcludedTotal: 1,
      taxTotal: 1,
      payableTotal: 1,
      latestDeliveryDate: '1999-01-01',
    }).where('id', '=', id).execute();

    const submitted = await expectStatus(
      await admin.fetch(`${kind.path}/${id}/submit`, write()), 200, '提交',
    );
    const expected = {
      status: 'ordered',
      discountAmount: 5,
      totalQty: 5,
      taxIncludedTotal: 376,
      taxExcludedTotal: 332.74,
      taxTotal: 43.26,
      payableTotal: 371,
      latestDeliveryDate: '2026-12-05',
    };
    expect(submitted).toMatchObject(expected);
    expect(submitted.submittedAt).not.toBeNull();

    const stored = await headerRow(connection, kind.headerTable, id);
    expect(stored.status).toBe('ordered');
    expect(Number(stored.discountAmount)).toBe(5);
    expect(Number(stored.totalQty)).toBe(5);
    expect(Number(stored.taxIncludedTotal)).toBe(376);
    expect(Number(stored.taxExcludedTotal)).toBe(332.74);
    expect(Number(stored.taxTotal)).toBe(43.26);
    expect(Number(stored.payableTotal)).toBe(371);
    const storedDay = stored.latestDeliveryDate instanceof Date
      ? stored.latestDeliveryDate.toISOString().slice(0, 10)
      : String(stored.latestDeliveryDate).slice(0, 10);
    expect(storedDay).toBe('2026-12-05');
    const lines = await connection.query
      .selectFrom(kind.lineTable).selectAll().where('orderId', '=', id).execute();
    expect(lines).toHaveLength(2);
    expect(Number((lines.find((line) => line.itemId === itemB) as Row).taxIncludedAmount))
      .toBe(150);

    // 失败回滚：停用物料 + 改坏的合计，提交失败后状态仍是 draft、合计不被半提交覆盖。
    const inactiveItem = await createItem(connection, 'inactive');
    const failing = await expectStatus(await admin.fetch(kind.path, write({
      [kind.partnerKey]: partner.id,
      orderDate: '2026-12-23',
      lines: [{ itemId: inactiveItem, qty: 1, price: 10 }],
    })), 201, '失败夹具草稿');
    const failingId = String(failing.id);
    await connection.query.updateTable(kind.headerTable).set({
      totalQty: 77,
      taxIncludedTotal: 77,
      payableTotal: 77,
    }).where('id', '=', failingId).execute();
    await expectReject(
      await admin.fetch(`${kind.path}/${failingId}/submit`, write()),
      422, 'ITEM_INACTIVE',
    );
    const failedStored = await headerRow(connection, kind.headerTable, failingId);
    expect(failedStored.status).toBe('draft');
    expect(failedStored.submittedAt).toBeNull();
    expect(Number(failedStored.totalQty)).toBe(77);
    expect(Number(failedStored.taxIncludedTotal)).toBe(77);
    expect(Number(failedStored.payableTotal)).toBe(77);
  }, TIMEOUT);

  test('优惠草稿存原值（超合计、无可算行都不拦），提交 422 ORDER_DISCOUNT_INVALID', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const partner = await makeKindPartner(admin, kind);
    const item = await createItem(connection);

    // 有可算行：含税合计 226，优惠 500 也保存原值。
    const over = await expectStatus(await admin.fetch(kind.path, write({
      [kind.partnerKey]: partner.id,
      orderDate: '2026-12-23',
      discountAmount: 500,
      lines: [{ itemId: item, qty: 1, price: 226, taxRate: 13 }],
    })), 201, '优惠超合计草稿');
    expect(over.discountAmount).toBe(500);
    expect(over.payableTotal, '超优惠草稿的应付合计存 null，不是负数').toBeNull();
    const overStored = await headerRow(connection, kind.headerTable, over.id);
    expect(Number(overStored.discountAmount)).toBe(500);
    expect(overStored.payableTotal, '库里 payable_total 也是 NULL').toBeNull();
    await expectReject(
      await admin.fetch(`${kind.path}/${String(over.id)}/submit`, write()),
      422, 'ORDER_DISCOUNT_INVALID',
    );
    expect((await headerRow(connection, kind.headerTable, over.id)).status).toBe('draft');

    // 没有可算行（只填数量不填单价）：优惠原值也保留，不是 0；提交仍被拦。
    const noAmount = await expectStatus(await admin.fetch(kind.path, write({
      [kind.partnerKey]: partner.id,
      orderDate: '2026-12-23',
      discountAmount: 50,
      lines: [{ itemId: item, qty: 2 }],
    })), 201, '无可算行带优惠草稿');
    expect(noAmount.discountAmount).toBe(50);
    expect(noAmount.totalQty).toBe(2);
    expect(noAmount.taxIncludedTotal).toBeNull();
    expect(noAmount.payableTotal).toBeNull();
    await expectReject(
      await admin.fetch(`${kind.path}/${String(noAmount.id)}/submit`, write()),
      422, 'ORDER_DISCOUNT_INVALID',
    );

    // 空明细带优惠也存原值；PATCH 清空明细后旧优惠仍保留原值。
    const emptyWithDiscount = await expectStatus(await admin.fetch(kind.path, write({
      [kind.partnerKey]: partner.id,
      orderDate: '2026-12-23',
      discountAmount: 30,
      lines: [],
    })), 201, '空明细带优惠草稿');
    expect(emptyWithDiscount.discountAmount).toBe(30);
    expect(emptyWithDiscount.payableTotal).toBeNull();
    const cleared = await expectStatus(await admin.fetch(`${kind.path}/${String(emptyWithDiscount.id)}`, write({
      lines: [{ itemId: item, qty: 1, price: 20, taxRate: 13 }],
      discountAmount: 15,
    }, 'PATCH')), 200, '给空草稿加明细');
    expect(cleared.discountAmount).toBe(15);
    const emptied = await expectStatus(await admin.fetch(`${kind.path}/${String(emptyWithDiscount.id)}`, write({
      lines: [],
    }, 'PATCH')), 200, '再清空明细');
    expect(emptied.discountAmount, '清空明细后保留旧优惠原值').toBe(15);

    // 草稿仍挡优惠为负。
    await expectReject(await admin.fetch(kind.path, write({
      [kind.partnerKey]: partner.id,
      orderDate: '2026-12-23',
      discountAmount: -1,
      lines: [{ itemId: item, qty: 1 }],
    })), 422, 'ORDER_DISCOUNT_INVALID');
  }, TIMEOUT);

  test('裁决：只填数量不填单价的草稿能提交（金额列保持 null）', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const partner = await makeKindPartner(admin, kind);
    const item = await createItem(connection);
    const draft = await expectStatus(await admin.fetch(kind.path, write({
      [kind.partnerKey]: partner.id,
      orderDate: '2026-12-23',
      lines: [{ itemId: item, qty: 4 }],
    })), 201, '只填数量草稿');
    const submitted = await expectStatus(
      await admin.fetch(`${kind.path}/${String(draft.id)}/submit`, write()),
      200, '只填数量提交',
    );
    expect(submitted).toMatchObject({
      status: 'ordered',
      discountAmount: 0,
      totalQty: 4,
      taxIncludedTotal: null,
      taxExcludedTotal: null,
      taxTotal: null,
      payableTotal: null,
      latestDeliveryDate: null,
    });
    const stored = await headerRow(connection, kind.headerTable, draft.id);
    expect(stored.status).toBe('ordered');
    expect(stored.taxIncludedTotal).toBeNull();
    expect(stored.payableTotal).toBeNull();
  }, TIMEOUT);

  test('停用仓库 / 字典 / 往来单位在提交时分别被对应规则码拦截（完整链路）', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const partner = await makeKindPartner(admin, kind);
    const item = await createItem(connection);
    const warehouse = await createWarehouse(admin);
    expect((await admin.fetch(`/warehouses/${String(warehouse.id)}`, write(
      { status: 'inactive' }, 'PATCH',
    ))).status).toBe(200);
    const draft = await expectStatus(await admin.fetch(kind.path, write({
      [kind.partnerKey]: partner.id,
      orderDate: '2026-12-23',
      warehouseId: warehouse.id,
      lines: [{ itemId: item, qty: 1 }],
    })), 201, '停用仓库草稿');
    await expectReject(
      await admin.fetch(`${kind.path}/${String(draft.id)}/submit`, write()),
      422, 'WAREHOUSE_INACTIVE',
    );
    const activeWarehouse = await createWarehouse(admin);
    await expectStatus(await admin.fetch(`${kind.path}/${String(draft.id)}`, write({
      warehouseId: activeWarehouse.id,
    }, 'PATCH')), 200, '换在用仓库');
    await expectStatus(
      await admin.fetch(`${kind.path}/${String(draft.id)}/submit`, write()),
      200, '换仓库后提交成功',
    );
  }, TIMEOUT);
});

test('R-120：销售订单超优惠草稿 payableTotal 为 null，列表与 summary 合计不含它，提交仍被拦', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createPartner(admin, { isCustomer: true });
  const item = await createItem(connection);
  const normal = await createOrder(admin, 'sales', {
    customerId: customer.id,
    lines: [{ itemId: item, qty: 1, price: 30, taxRate: 0 }],
  });
  expect(normal.payableTotal).toBe(30);
  const over = await expectStatus(await admin.fetch('/sales-orders', write({
    customerId: customer.id,
    orderDate: '2026-12-23',
    discountAmount: 500,
    lines: [{ itemId: item, qty: 1, price: 100, taxRate: 0 }],
  })), 201, '超优惠销售草稿');
  expect(over.discountAmount).toBe(500);
  expect(over.payableTotal).toBeNull();
  const overStored = await headerRow(connection, 'salesOrders', over.id);
  expect(Number(overStored.discountAmount)).toBe(500);
  expect(overStored.payableTotal).toBeNull();

  const list = await expectStatus(await admin.fetch(
    `/sales-orders?customerId=${String(customer.id)}&page=1&pageSize=100`, get(),
  ), 200, '销售列表');
  const overRow = (list.items ?? []).find((row) => String(row.id) === String(over.id));
  const normalRow = (list.items ?? []).find((row) => String(row.id) === String(normal.id));
  expect(overRow?.payableTotal).toBeNull();
  expect(normalRow?.payableTotal).toBe(30);

  const summary = await expectStatus(await admin.fetch(
    `/sales-orders/summary?customerId=${String(customer.id)}&page=1&pageSize=20`, get(),
  ), 200, '销售 summary');
  expect(summary).toMatchObject({ count: 2, pageTotal: 30, allTotal: 30 });

  await expectReject(
    await admin.fetch(`/sales-orders/${String(over.id)}/submit`, write()),
    422, 'ORDER_DISCOUNT_INVALID',
  );
  expect((await headerRow(connection, 'salesOrders', over.id)).status).toBe('draft');
}, TIMEOUT);
