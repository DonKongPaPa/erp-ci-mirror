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
  createEmployee,
  createOrder,
  createWarehouse,
  get,
  jsonOf,
  unique,
  write,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-079 接入批次③（库存类）：27 个写端点逐条在同事务追加操作记录。
 * 全部在真 Postgres 上跑；每一行都断言「调用后恰好多一行，action 与 docId 对得上」。
 */
const it = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Conn = Parameters<typeof createItem>[0];
type Row = Record<string, unknown>;

async function countLogs(connection: Conn): Promise<number> {
  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  return rows.length;
}

async function logsOf(connection: Conn, docId: string, action: string): Promise<Row[]> {
  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  return rows.filter((row) => row.docId === docId && row.action === action) as Row[];
}

async function seedBom(connection: Conn, productId: string, materialId: string): Promise<void> {
  const bomId = randomUUID();
  const now = new Date().toISOString();
  await connection.query.insertInto('boms').values({
    id: bomId, docNo: unique('BOM'), version: '1.0', productId,
    isDefault: true, effectiveFrom: '2026-01-01', effectiveTo: null,
    status: 'active', remark: '', createdById: 'r079-stock-test',
    createdAt: now, updatedAt: now,
  }).execute();
  await connection.query.insertInto('bomLines').values({
    id: randomUUID(), bomId, lineNo: 1, itemId: materialId,
    qty: 10, lossRate: 0, childBomId: null, note: null,
  }).execute();
}

async function seedDepartment(connection: Conn): Promise<string> {
  const id = randomUUID();
  await connection.query.insertInto('departments').values({
    id, title: '编造的生产部门', active: true, sortOrder: 0,
    createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  return id;
}

async function makeOnlineWorkOrder(
  admin: TestSession,
  connection: Conn,
  productId: string,
): Promise<string> {
  const departmentId = await seedDepartment(connection);
  const productionUserId = randomUUID();
  await createEmployee(connection, productionUserId);
  const created = await admin.fetch('/internal-production-orders', write({
    productionDepartmentId: departmentId,
    productionUserId,
    lines: [{ section: 'product', itemId: productId, plannedQty: 100, note: null }],
  }));
  expect(created.status, `建生产单失败：${await created.clone().text()}`).toBe(201);
  const orderId = String((await created.clone().json() as Row).id);
  const issued = await admin.fetch(`/internal-production-orders/${orderId}/issue`, write());
  expect(issued.status, `下达失败：${await issued.clone().text()}`).toBe(200);
  const workOrderId = String(((await issued.clone().json() as Row).workOrderIds as string[])[0]);
  // R-155 S2 起 0 工序工单不能上线，夹具先补一道工序再上线。
  await connection.query.insertInto('work_order_operations').values({
    id: randomUUID(), workOrderId, operationId: randomUUID(), stepNo: 0, planQty: 100,
    status: 'issued',
  }).execute();
  expect((await admin.fetch(`/work-orders/${workOrderId}/online`, write())).status).toBe(200);
  return workOrderId;
}

/** 建一张已过账的出入库单，作为退货单的来源。 */
async function postedSource(
  admin: TestSession,
  kind: 'purchase' | 'sales',
  itemId: string,
  warehouseId: string,
  qty: number,
): Promise<{ docId: string; sourceLineId: string }> {
  const order = await createOrder(admin, kind, {
    lines: [{ itemId, qty, price: 113, taxRate: 13, deliveryDate: '2026-12-01' }],
  });
  const orderId = String(order.id);
  expect((await admin.fetch(`/${kind}-orders/${orderId}/submit`, write())).status).toBe(200);
  const generated = await admin.fetch(
    `/${kind}-orders/${orderId}/${kind === 'purchase' ? 'create-receipt' : 'create-issue'}`,
    write({ warehouseId }),
  );
  expect(generated.status, `生成来源单据失败：${await generated.clone().text()}`).toBe(201);
  const docId = String((await generated.clone().json() as Row).id);
  expect((await admin.fetch(`/stock-docs/${docId}/post`, write())).status).toBe(200);
  const detail = await jsonOf(await admin.fetch(`/stock-docs/${docId}`, get()));
  const sourceLineId = String(((detail.lines ?? []) as Row[])[0]?.id);
  expect(sourceLineId, '来源行 id').not.toBe('');
  return { docId, sourceLineId };
}

interface StepResult {
  readonly response: Response;
  readonly docId: string;
}

it('27 个库存写端点逐条在同事务追加操作记录', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const wh1 = String((await createWarehouse(admin)).id);
  const wh2 = String((await createWarehouse(admin)).id);
  const itemId = await createItem(connection);
  const productId = await createItem(connection);
  const supervisorId = randomUUID();
  await createEmployee(connection, supervisorId);
  await seedBom(connection, productId, itemId);
  const workOrderId = await makeOnlineWorkOrder(admin, connection, productId);

  // 存量与退货来源先备好，之后每一条断言只测目标端点自己那一行。
  const seedIn = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: [{ itemId, warehouseId: wh1, qty: 50 }],
  }));
  expect(seedIn.status, `备库存失败：${await seedIn.clone().text()}`).toBe(201);
  const seedInId = String((await seedIn.clone().json() as Row).id);
  expect((await admin.fetch(`/stock-docs/${seedInId}/post`, write())).status).toBe(200);
  const seedWh2 = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: [{ itemId, warehouseId: wh2, qty: 10 }],
  }));
  expect(seedWh2.status, `备调出仓库存失败：${await seedWh2.clone().text()}`).toBe(201);
  const seedWh2Id = String((await seedWh2.clone().json() as Row).id);
  expect((await admin.fetch(`/stock-docs/${seedWh2Id}/post`, write())).status).toBe(200);
  const purchaseSource = await postedSource(admin, 'purchase', itemId, wh1, 10);
  const salesSource = await postedSource(admin, 'sales', itemId, wh1, 10);

  const run = async (
    label: string,
    expectedStatus: number,
    action: string,
    work: () => Promise<StepResult>,
    expectedReason?: string,
    expectedDelta = 1,
  ): Promise<void> => {
    const before = await countLogs(connection);
    const { response, docId } = await work();
    expect(response.status, `${label}：${await response.clone().text()}`).toBe(expectedStatus);
    expect(await countLogs(connection), `${label} 应当多 ${expectedDelta} 行`).toBe(before + expectedDelta);
    const rows = await logsOf(connection, docId, action);
    expect(rows, `${label} 的 action / docId 对得上`).toHaveLength(1);
    expect(rows[0]!.actorId).toBe(String(admin.user.id));
    if (expectedReason !== undefined) expect(String(rows[0]!.reason)).toBe(expectedReason);
  };

  /** R-080：七个作废端点先验证不带理由 → 400，且不写日志、单据状态不变。 */
  const assertReasonRequired = async (
    label: string,
    path: string,
    read: () => Promise<Row>,
    expectedStatus: string,
  ): Promise<void> => {
    const before = await countLogs(connection);
    const denied = await admin.fetch(path, write({}));
    expect(
      denied.status,
      `${label} 不带理由应为 400：${await denied.clone().text()}`,
    ).toBe(400);
    expect(((await jsonOf(denied)).error as Row)?.reason).toBe('OPLOG_REASON_REQUIRED');
    expect(await countLogs(connection), `${label} 不带理由不该写日志`).toBe(before);
    expect(String((await read()).status), `${label} 不带理由状态不变`).toBe(expectedStatus);
  };

  // ① 出入库单：建 / 改 / 过账 / 作废
  await run('stock-docs 建单', 201, 'create', async () => {
    const response = await admin.fetch('/stock-docs', write({
      docType: 'in', reason: 'purchase_receipt', contactPhone: 'R079_SECRET_PHONE_4417',
      lines: [{ itemId, warehouseId: wh1, qty: 5 }],
    }));
    const body = (await response.clone().json() as Row);
    return { response, docId: String(body.id) };
  });
  // 上面那条只为建单断言；后续端点用各自建出来的单据 id。
  const docForUpdate = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: [{ itemId, warehouseId: wh1, qty: 6 }],
  }));
  const updateId = String((await docForUpdate.clone().json() as Row).id);
  await run('stock-docs 改单', 200, 'update', async () => {
    const response = await admin.fetch(`/stock-docs/${updateId}`, write({
      lines: [{ itemId, warehouseId: wh1, qty: 7 }], remark: 'R079 改单备注',
    }, 'PATCH'));
    return { response, docId: updateId };
  });
  const docForPost = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: [{ itemId, warehouseId: wh1, qty: 8 }],
  }));
  const postId = String((await docForPost.clone().json() as Row).id);
  await run('stock-docs 过账', 200, 'post', async () => {
    const response = await admin.fetch(`/stock-docs/${postId}/post`, write());
    return { response, docId: postId };
  });
  const docForVoid = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: [{ itemId, warehouseId: wh1, qty: 9 }],
  }));
  const voidId = String((await docForVoid.clone().json() as Row).id);
  await assertReasonRequired('stock-docs 作废', `/stock-docs/${voidId}/void`, async () =>
    jsonOf(await admin.fetch(`/stock-docs/${voidId}`, get())), 'draft');
  await run('stock-docs 作废（带理由，记 void）', 200, 'void', async () => {
    const response = await admin.fetch(`/stock-docs/${voidId}/void`, write({ reason: 'R080 录错了重复单' }));
    return { response, docId: voidId };
  }, 'R080 录错了重复单');
  const voidRow = (await logsOf(connection, voidId, 'void'))[0]!;
  const voidDetail = await jsonOf(await admin.fetch(`/stock-docs/${voidId}`, get()));
  expect(String(voidRow.docNo), '作废行带单号快照').toBe(String(voidDetail.docNo));
  expect(String(voidRow.docNo).length, '单号不为空').toBeGreaterThan(0);

  // ② 盘点单：建 / 改 / 盘点确认 / 作废
  let id = '';
  await run('stocktakings 建单', 201, 'create', async () => {
    const response = await admin.fetch('/stocktakings', write({
      warehouseId: wh1, lines: [{ itemId, actualQty: 30 }],
    }));
    id = String((await response.clone().json() as Row).id);
    return { response, docId: id };
  });
  await run('stocktakings 改单', 200, 'update', async () => {
    const response = await admin.fetch(`/stocktakings/${id}`, write({
      lines: [{ itemId, actualQty: 31 }], remark: 'R079 盘点改单',
    }, 'PATCH'));
    return { response, docId: id };
  });
  await run('stocktakings 盘点确认', 200, 'finish', async () => {
    const response = await admin.fetch(`/stocktakings/${id}/finish`, write({
      supervisorUserId: supervisorId,
    }));
    return { response, docId: id };
  }, undefined, 3);
  const stVoid = await admin.fetch('/stocktakings', write({
    warehouseId: wh1, lines: [{ itemId, actualQty: 30 }],
  }));
  const stVoidId = String((await stVoid.clone().json() as Row).id);
  await assertReasonRequired('stocktakings 作废', `/stocktakings/${stVoidId}/void`, async () =>
    jsonOf(await admin.fetch(`/stocktakings/${stVoidId}`, get())), 'staging');
  await run('stocktakings 作废（带理由，记 void）', 200, 'void', async () => {
    const response = await admin.fetch(`/stocktakings/${stVoidId}/void`, write({ reason: 'R080 录错了重复单' }));
    return { response, docId: stVoidId };
  }, 'R080 录错了重复单');

  // ③ 调拨单：建 / 改 / 过账 / 作废
  await run('transfers 建单', 201, 'create', async () => {
    const response = await admin.fetch('/transfers', write({
      transferInWarehouseId: wh1, transferOutWarehouseId: wh2,
      lines: [{ itemId, qty: 2 }],
    }));
    id = String((await response.clone().json() as Row).id);
    return { response, docId: id };
  });
  await run('transfers 改单', 200, 'update', async () => {
    const response = await admin.fetch(`/transfers/${id}`, write({
      lines: [{ itemId, qty: 3 }], remark: 'R079 调拨改单',
    }, 'PATCH'));
    return { response, docId: id };
  });
  await run('transfers 过账', 200, 'post', async () => {
    const response = await admin.fetch(`/transfers/${id}/post`, write());
    return { response, docId: id };
  }, undefined, 5);
  const trVoid = await admin.fetch('/transfers', write({
    transferInWarehouseId: wh1, transferOutWarehouseId: wh2,
    lines: [{ itemId, qty: 1 }],
  }));
  const trVoidId = String((await trVoid.clone().json() as Row).id);
  await assertReasonRequired('transfers 作废', `/transfers/${trVoidId}/void`, async () =>
    jsonOf(await admin.fetch(`/transfers/${trVoidId}`, get())), 'draft');
  await run('transfers 作废（带理由，记 void）', 200, 'void', async () => {
    const response = await admin.fetch(`/transfers/${trVoidId}/void`, write({ reason: 'R080 录错了重复单' }));
    return { response, docId: trVoidId };
  }, 'R080 录错了重复单');

  // ④ 采购退货单：建 / 改 / 过账 / 作废（作废带理由）
  await run('purchase-returns 建单', 201, 'create', async () => {
    const response = await admin.fetch('/purchase-returns', write({
      sourceType: 'stock_doc', sourceId: purchaseSource.docId,
      lines: [{ sourceLineId: purchaseSource.sourceLineId, returnQty: 1 }],
    }));
    id = String((await response.clone().json() as Row).id);
    return { response, docId: id };
  });
  await run('purchase-returns 改单', 200, 'update', async () => {
    const response = await admin.fetch(`/purchase-returns/${id}`, write({
      lines: [{ sourceLineId: purchaseSource.sourceLineId, returnQty: 2 }],
      remark: 'R079 采购退货改单',
    }, 'PATCH'));
    return { response, docId: id };
  });
  await run('purchase-returns 过账', 200, 'post', async () => {
    const response = await admin.fetch(`/purchase-returns/${id}/post`, write());
    return { response, docId: id };
  }, undefined, 3);
  const prVoid = await admin.fetch('/purchase-returns', write({
    sourceType: 'stock_doc', sourceId: purchaseSource.docId,
    lines: [{ sourceLineId: purchaseSource.sourceLineId, returnQty: 1 }],
  }));
  const prVoidId = String((await prVoid.clone().json() as Row).id);
  await assertReasonRequired('purchase-returns 作废', `/purchase-returns/${prVoidId}/void`, async () =>
    jsonOf(await admin.fetch(`/purchase-returns/${prVoidId}`, get())), 'draft');
  await run('purchase-returns 作废（带理由，记 void）', 200, 'void', async () => {
    const response = await admin.fetch(`/purchase-returns/${prVoidId}/void`, write({
      reason: 'R079 录错了重复单',
    }));
    return { response, docId: prVoidId };
  }, 'R079 录错了重复单');

  // ⑤ 销售退货单：建 / 改 / 过账 / 作废（作废带理由）
  await run('sales-returns 建单', 201, 'create', async () => {
    const response = await admin.fetch('/sales-returns', write({
      sourceType: 'stock_doc', sourceId: salesSource.docId,
      lines: [{ sourceLineId: salesSource.sourceLineId, returnQty: 1 }],
    }));
    id = String((await response.clone().json() as Row).id);
    return { response, docId: id };
  });
  await run('sales-returns 改单', 200, 'update', async () => {
    const response = await admin.fetch(`/sales-returns/${id}`, write({
      lines: [{ sourceLineId: salesSource.sourceLineId, returnQty: 2 }],
      remark: 'R079 销售退货改单',
    }, 'PATCH'));
    return { response, docId: id };
  });
  await run('sales-returns 过账', 200, 'post', async () => {
    const response = await admin.fetch(`/sales-returns/${id}/post`, write());
    return { response, docId: id };
  }, undefined, 3);
  const srVoid = await admin.fetch('/sales-returns', write({
    sourceType: 'stock_doc', sourceId: salesSource.docId,
    lines: [{ sourceLineId: salesSource.sourceLineId, returnQty: 1 }],
  }));
  const srVoidId = String((await srVoid.clone().json() as Row).id);
  await assertReasonRequired('sales-returns 作废', `/sales-returns/${srVoidId}/void`, async () =>
    jsonOf(await admin.fetch(`/sales-returns/${srVoidId}`, get())), 'draft');
  await run('sales-returns 作废（带理由，记 void）', 200, 'void', async () => {
    const response = await admin.fetch(`/sales-returns/${srVoidId}/void`, write({
      reason: 'R079 录错了重复单',
    }));
    return { response, docId: srVoidId };
  }, 'R079 录错了重复单');

  // ⑥ 领料单：建 / 改 / 过账 / 作废
  await run('production-issues 建单', 201, 'create', async () => {
    const response = await admin.fetch('/production-issues', write({
      workOrderId, warehouseId: wh1,
      lines: [{ itemId, qty: 2 }],
    }));
    id = String((await response.clone().json() as Row).id);
    return { response, docId: id };
  });
  await run('production-issues 改单', 200, 'update', async () => {
    const response = await admin.fetch(`/production-issues/${id}`, write({
      lines: [{ itemId, qty: 3 }], remark: 'R079 领料改单',
    }, 'PATCH'));
    return { response, docId: id };
  });
  const postedIssueId = id;
  await run('production-issues 过账', 200, 'post', async () => {
    const response = await admin.fetch(`/production-issues/${postedIssueId}/post`, write());
    return { response, docId: postedIssueId };
  }, undefined, 3);
  const issueVoid = await admin.fetch('/production-issues', write({
    workOrderId, warehouseId: wh1, lines: [{ itemId, qty: 1 }],
  }));
  const issueVoidId = String((await issueVoid.clone().json() as Row).id);
  await assertReasonRequired('production-issues 作废', `/production-issues/${issueVoidId}/void`, async () =>
    jsonOf(await admin.fetch(`/production-issues/${issueVoidId}`, get())), 'draft');
  await run('production-issues 作废（带理由，记 void）', 200, 'void', async () => {
    const response = await admin.fetch(`/production-issues/${issueVoidId}/void`, write({ reason: 'R080 录错了重复单' }));
    return { response, docId: issueVoidId };
  }, 'R080 录错了重复单');

  // ⑦ 退料单：建 / 过账 / 作废（无改单端点）
  const postedIssue = await jsonOf(await admin.fetch(`/production-issues/${postedIssueId}`, get()));
  const issueLineId = String(((postedIssue.lines ?? []) as Row[])[0]?.id);
  expect(issueLineId, '已过账领料行 id').not.toBe('');
  await run('material-returns 建单', 201, 'create', async () => {
    const response = await admin.fetch('/material-returns', write({
      workOrderId, warehouseId: wh1,
      lines: [{ issueLineId, qty: 1 }],
    }));
    id = String((await response.clone().json() as Row).id);
    return { response, docId: id };
  });
  await run('material-returns 过账', 200, 'post', async () => {
    const response = await admin.fetch(`/material-returns/${id}/post`, write());
    return { response, docId: id };
  }, undefined, 3);
  const mrVoid = await admin.fetch('/material-returns', write({
    workOrderId, warehouseId: wh1, lines: [{ issueLineId, qty: 1 }],
  }));
  const mrVoidId = String((await mrVoid.clone().json() as Row).id);
  await assertReasonRequired('material-returns 作废', `/material-returns/${mrVoidId}/void`, async () =>
    jsonOf(await admin.fetch(`/material-returns/${mrVoidId}`, get())), 'draft');
  await run('material-returns 作废（带理由，记 void）', 200, 'void', async () => {
    const response = await admin.fetch(`/material-returns/${mrVoidId}/void`, write({ reason: 'R080 录错了重复单' }));
    return { response, docId: mrVoidId };
  }, 'R080 录错了重复单');
}, 180_000);

it('同事务：过账写现存量与流水失败时不留行；作废失败也不留行', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const wh = String((await createWarehouse(admin)).id);
  const itemId = await createItem(connection);

  const created = await admin.fetch('/stock-docs', write({
    docType: 'out', reason: 'other_out',
    lines: [{ itemId, warehouseId: wh, qty: 5 }],
  }));
  expect(created.status, `建出库单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await created.clone().json() as Row).id);
  const before = await countLogs(connection);
  const failed = await admin.fetch(`/stock-docs/${id}/post`, write());
  expect(failed.status, '库存不足应当 422').toBe(422);
  expect(await countLogs(connection), '过账失败不留操作记录').toBe(before);
  expect(await logsOf(connection, id, 'post')).toHaveLength(0);

  const postedIn = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: [{ itemId, warehouseId: wh, qty: 3 }],
  }));
  const postedInId = String((await postedIn.clone().json() as Row).id);
  expect((await admin.fetch(`/stock-docs/${postedInId}/post`, write())).status).toBe(200);
  const beforeVoid = await countLogs(connection);
  const badVoid = await admin.fetch(`/stock-docs/${postedInId}/void`, write());
  expect(badVoid.status, '已过账单据不能作废').toBe(422);
  expect(await countLogs(connection), '作废失败不留操作记录').toBe(beforeVoid);
  expect(await logsOf(connection, postedInId, 'void')).toHaveLength(0);
}, 60_000);

it('敏感字段：经办人、联系方式只记「改过」，库里搜不到值', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const wh = String((await createWarehouse(admin)).id);
  const itemId = await createItem(connection);
  const phone = 'R079_PRIVATE_PHONE_8891';
  const handlerId = randomUUID();
  await createEmployee(connection, handlerId);
  const created = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    contactPhone: phone,
    handlerUserId: handlerId,
    lines: [{ itemId, warehouseId: wh, qty: 1 }],
  }));
  expect(created.status, `建单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await created.clone().json() as Row).id);
  const rows = await logsOf(connection, id, 'create');
  expect(rows).toHaveLength(1);
  const summary = String(rows[0]!.changeSummary ?? '');
  expect(summary, '联系方式不落值').not.toContain(phone);
  expect(summary, '经办人不落值').not.toContain(String(rows[0]!.actorId));
  expect(summary, '物料仍按白名单存值').toContain(itemId);
  const all = await connection.query.selectFrom('operationLogs').selectAll().execute();
  expect(JSON.stringify(all), '全库都搜不到敏感值').not.toContain(phone);
}, 60_000);


it('退货作废不带理由：400 OPLOG_REASON_REQUIRED，业务回滚且状态不变', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const wh = String((await createWarehouse(admin)).id);
  const itemId = await createItem(connection);
  for (const kind of ['purchase', 'sales'] as const) {
    const source = await postedSource(admin, kind, itemId, wh, 10);
    const created = await admin.fetch(`/${kind}-returns`, write({
      sourceType: 'stock_doc', sourceId: source.docId,
      lines: [{ sourceLineId: source.sourceLineId, returnQty: 1 }],
    }));
    expect(created.status, `建 ${kind} 退货单失败：${await created.clone().text()}`).toBe(201);
    const id = String((await created.clone().json() as Row).id);
    const before = await countLogs(connection);
    const denied = await admin.fetch(`/${kind}-returns/${id}/void`, write({}));
    expect(denied.status, `${kind} 退货作废不带理由应当 400`).toBe(400);
    const body = await jsonOf(denied.clone());
    expect(body.error?.reason).toBe('OPLOG_REASON_REQUIRED');
    expect(await countLogs(connection), '失败不留操作记录').toBe(before);
    const detail = await jsonOf(await admin.fetch(`/${kind}-returns/${id}`, get()));
    expect(detail.status, '业务状态未变').toBe('draft');
  }
}, 60_000);

it('已过账作废记真实改前状态：posted → void', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const wh = String((await createWarehouse(admin)).id);
  const itemId = await createItem(connection);
  const productId = await createItem(connection);
  const seeded = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: [{ itemId, warehouseId: wh, qty: 20 }],
  }));
  expect(seeded.status, `备库存失败：${await seeded.clone().text()}`).toBe(201);
  const seededId = String((await seeded.clone().json() as Row).id);
  expect((await admin.fetch(`/stock-docs/${seededId}/post`, write())).status).toBe(200);
  await seedBom(connection, productId, itemId);
  const workOrderId = await makeOnlineWorkOrder(admin, connection, productId);
  const created = await admin.fetch('/production-issues', write({
    workOrderId, warehouseId: wh, lines: [{ itemId, qty: 2 }],
  }));
  expect(created.status, `建领料单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await created.clone().json() as Row).id);
  expect((await admin.fetch(`/production-issues/${id}/post`, write())).status).toBe(200);
  expect((await admin.fetch(`/production-issues/${id}/void`, write({ reason: 'R080 已过账冲回作废' }))).status).toBe(200);
  const row = (await logsOf(connection, id, 'void'))[0]!;
  const summary = JSON.parse(String(row.changeSummary)) as {
    changed: { field: string; before?: unknown; after?: unknown }[];
  };
  expect(summary.changed.find((entry) => entry.field === 'status')).toMatchObject({
    before: 'posted', after: 'void',
  });
  expect(String(row.reason)).toBe('R080 已过账冲回作废');
}, 60_000);

it('代建库存单据同请求记行：操作人与 requestId 与父单据一致', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const wh1 = String((await createWarehouse(admin)).id);
  const wh2 = String((await createWarehouse(admin)).id);
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const productId = await createItem(connection);
  const supervisorId = randomUUID();
  await createEmployee(connection, supervisorId);
  await seedBom(connection, productId, itemB);
  const workOrderId = await makeOnlineWorkOrder(admin, connection, productId);
  for (const [item, qty, warehouse] of [[itemA, 10, wh1], [itemB, 10, wh1], [itemB, 10, wh2]] as const) {
    const doc = await admin.fetch('/stock-docs', write({
      docType: 'in', reason: 'purchase_receipt', lines: [{ itemId: item, warehouseId: warehouse, qty }],
    }));
    expect(doc.status, `备库存失败：${await doc.clone().text()}`).toBe(201);
    const docId = String((await doc.clone().json() as Row).id);
    expect((await admin.fetch(`/stock-docs/${docId}/post`, write())).status).toBe(200);
  }
  const rowsOf = async (requestId: string): Promise<Row[]> => {
    const all = await connection.query.selectFrom('operationLogs').selectAll().execute();
    return all.filter((row) => row.requestId === requestId) as Row[];
  };
  const withKey = (key: string, body: unknown = {}): RequestInit => ({
    method: 'POST',
    headers: {
      'content-type': 'application/json', origin: 'http://localhost',
      'Idempotency-Key': key,
    },
    body: JSON.stringify(body),
  });
  const assertGenerated = (rows: Row[], docIds: readonly string[], reasonPart: string): void => {
    expect(rows.length, '本次请求有多行').toBeGreaterThan(1);
    for (const rows2 of rows) expect(String(rows2.actorId)).toBe(String(admin.user.id));
    const ids = new Set(rows.filter((row) => row.docType === 'stockDocs').map((row) => String(row.docId)));
    for (const docId of docIds) {
      expect(ids.has(docId), `${docId} 代建单据有记录`).toBe(true);
      for (const action of ['create', 'post']) {
        const generated = rows.find((row) => row.docId === docId && row.action === action);
        expect(generated, `${docId} ${action} 一行`).toBeDefined();
        expect(String(generated!.reason)).toContain(reasonPart);
      }
    }
  };

  // 盘点完成：一盈一亏两张代建出入库单
  const stKey = `r079-st-${randomUUID()}`;
  const st = await admin.fetch('/stocktakings', withKey(stKey, {
    warehouseId: wh1, lines: [{ itemId: itemA, actualQty: 12 }, { itemId: itemB, actualQty: 8 }],
  }));
  expect(st.status, `建盘点单失败：${await st.clone().text()}`).toBe(201);
  const stId = String((await st.clone().json() as Row).id);
  const finishKey = `r079-fin-${randomUUID()}`;
  const finished = await admin.fetch(`/stocktakings/${stId}/finish`, withKey(finishKey, {
    supervisorUserId: supervisorId,
  }));
  expect(finished.status, `结束盘点失败：${await finished.clone().text()}`).toBe(200);
  const finishedBody = (await finished.clone().json() as Row);
  const finishRows = await rowsOf(finishKey);
  expect(finishRows.find((row) => row.docId === stId && row.action === 'finish'), '父记录同一 requestId').toBeDefined();
  assertGenerated(finishRows, [String(finishedBody.profitDocId), String(finishedBody.lossDocId)], '盘点完成生成');

  // 调拨过账：调出与调入两张代建出入库单
  const trKey = `r079-tr-${randomUUID()}`;
  const tr = await admin.fetch('/transfers', withKey(trKey, {
    transferInWarehouseId: wh1, transferOutWarehouseId: wh2, lines: [{ itemId: itemB, qty: 2 }],
  }));
  expect(tr.status, `建调拨单失败：${await tr.clone().text()}`).toBe(201);
  const trId = String((await tr.clone().json() as Row).id);
  const postKey = `r079-trpost-${randomUUID()}`;
  const postedTr = await admin.fetch(`/transfers/${trId}/post`, withKey(postKey));
  expect(postedTr.status, `调拨过账失败：${await postedTr.clone().text()}`).toBe(200);
  const trBody = (await postedTr.clone().json() as Row);
  assertGenerated(await rowsOf(postKey), [String(trBody.outDocId), String(trBody.inDocId)], '调拨过账生成');

  // 领料过账：生成的出库单
  const issueKey = `r079-issue-${randomUUID()}`;
  const issue = await admin.fetch('/production-issues', withKey(issueKey, {
    workOrderId, warehouseId: wh1, lines: [{ itemId: itemB, qty: 2 }],
  }));
  expect(issue.status, `建领料单失败：${await issue.clone().text()}`).toBe(201);
  const issueId = String((await issue.clone().json() as Row).id);
  const issuePostKey = `r079-issuepost-${randomUUID()}`;
  const postedIssue = await admin.fetch(`/production-issues/${issueId}/post`, withKey(issuePostKey));
  expect(postedIssue.status, `领料过账失败：${await postedIssue.clone().text()}`).toBe(200);
  const issueRows = await rowsOf(issuePostKey);
  expect(issueRows.find((row) => row.docId === issueId && row.action === 'post'), '父记录同一 requestId').toBeDefined();
  const stockRows = issueRows.filter((row) => row.docType === 'stockDocs');
  expect(stockRows.length, '代建库存单据有 create+post 两行').toBeGreaterThanOrEqual(2);
  for (const row of stockRows) expect(String(row.reason)).toContain('领料过账生成');
}, 90_000);

it('没有幂等键时用框架请求标识作为 requestId', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const wh = String((await createWarehouse(admin)).id);
  const itemId = await createItem(connection);
  const requestId = `r079-xreq-${randomUUID()}`;
  const created = await admin.fetch('/stock-docs', {
    method: 'POST',
    headers: {
      'content-type': 'application/json', origin: 'http://localhost',
      'x-request-id': requestId,
    },
    body: JSON.stringify({
      docType: 'in', reason: 'purchase_receipt',
      lines: [{ itemId, warehouseId: wh, qty: 1 }],
    }),
  });
  expect(created.status, `建单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await created.clone().json() as Row).id);
  const rows = await logsOf(connection, id, 'create');
  expect(rows).toHaveLength(1);
  expect(String(rows[0]!.requestId), 'requestId 取框架请求标识').toBe(requestId);
}, 60_000);
