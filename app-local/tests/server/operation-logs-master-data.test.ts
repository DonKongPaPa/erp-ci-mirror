// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import type { TestApp } from '@nocobase/app-testing/server';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { get, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-079 接入批次⑤（主数据）：22 个写端点逐条在同事务追加操作记录。
 * 全部在真 Postgres 上跑；每一行都断言「调用后恰好多一行，action / docType / docId 对得上」。
 */
const it = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Conn = TestApp['connection'];
type Row = Record<string, unknown>;

const DOC_TYPE = {
  partners: 'partners',
  items: 'items',
  itemCategories: 'itemCategories',
  units: 'units',
  warehouses: 'warehouses',
  bizDict: 'bizDict',
  boms: 'boms',
  defectItems: 'defectItems',
} as const;

async function countLogs(connection: Conn): Promise<number> {
  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  return rows.length;
}

async function logsOf(connection: Conn, docId: string, action: string): Promise<Row[]> {
  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  return rows.filter((row) => row.docId === docId && row.action === action) as Row[];
}

const bodyOf = async (response: Response): Promise<Row> =>
  (await response.clone().json()) as Row;

it('22 个主数据写端点逐条在同事务追加操作记录', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);

  // 前提：每个端点的入参都来自它自己已经接受、业务表本来就存的字段。
  const setupUnit = await admin.fetch('/units', write({
    code: unique('U'), name: '编造的单位', decimals: 0,
  }));
  expect(setupUnit.status, `建单位失败：${await setupUnit.clone().text()}`).toBe(201);
  const unitCode = String((await bodyOf(setupUnit)).code);
  const createItem = async (itemType: 'product' | 'material'): Promise<string> => {
    const response = await admin.fetch('/items', write({
      name: `编造的${itemType}${unique('N')}`, itemType, unitCode,
    }));
    expect(response.status, `建物料失败：${await response.clone().text()}`).toBe(201);
    return String((await bodyOf(response)).id);
  };
  const productId = await createItem('product');
  const materialId = await createItem('material');

  const run = async (
    label: string,
    expectedStatus: number,
    expected: { readonly docType: string; readonly action: string },
    work: () => Promise<{ readonly response: Response; readonly docId: string }>,
  ): Promise<void> => {
    const before = await countLogs(connection);
    const { response, docId } = await work();
    expect(response.status, `${label}：${await response.clone().text()}`).toBe(expectedStatus);
    expect(await countLogs(connection), `${label} 应当恰好多一行`).toBe(before + 1);
    const rows = await logsOf(connection, docId, expected.action);
    expect(rows, `${label} 的 action / docId 对得上`).toHaveLength(1);
    expect(String(rows[0]!.docType), `${label} 的 docType 对得上`).toBe(expected.docType);
    expect(String(rows[0]!.actorId)).toBe(String(admin.user.id));
  };

  // ① 往来单位 6 条：建 / 改 / 联系人建改 / 地址建改。
  let partnerId = '';
  await run('partners 建单位', 201, { docType: DOC_TYPE.partners, action: 'create' }, async () => {
    const response = await admin.fetch('/partners', write({
      name: `编造的往来单位${unique('P')}`, isCustomer: true,
    }));
    partnerId = String((await bodyOf(response)).id ?? '');
    return { response, docId: partnerId };
  });
  await run('partners 改单位', 200, { docType: DOC_TYPE.partners, action: 'update' }, async () => {
    const response = await admin.fetch(`/partners/${partnerId}`, write({
      name: `编造的往来单位改名${unique('P')}`,
    }, 'PATCH'));
    return { response, docId: partnerId };
  });
  let contactId = '';
  await run('partners 建联系人', 200, { docType: DOC_TYPE.partners, action: 'add_contact' }, async () => {
    const response = await admin.fetch(`/partners/${partnerId}/contacts`, write({
      name: '编造的联系人', title: '采购',
    }));
    contactId = String((await bodyOf(response)).id ?? '');
    return { response, docId: partnerId };
  });
  await run('partners 改联系人', 200, { docType: DOC_TYPE.partners, action: 'update_contact' }, async () => {
    const response = await admin.fetch(`/partners/${partnerId}/contacts/${contactId}`, write({
      title: '销售',
    }, 'PATCH'));
    return { response, docId: partnerId };
  });
  let addressId = '';
  await run('partners 建地址', 201, { docType: DOC_TYPE.partners, action: 'add_address' }, async () => {
    const response = await admin.fetch(`/partners/${partnerId}/addresses`, write({
      address: `编造的交货地址${unique('A')}`,
    }));
    addressId = String((await bodyOf(response)).id ?? '');
    return { response, docId: partnerId };
  });
  await run('partners 改地址', 200, { docType: DOC_TYPE.partners, action: 'update_address' }, async () => {
    const response = await admin.fetch(`/partners/${partnerId}/addresses/${addressId}`, write({
      address: `编造的交货地址改${unique('A')}`,
    }, 'PATCH'));
    return { response, docId: partnerId };
  });

  // ② 物料 2 条。
  let itemId = '';
  await run('items 建物料', 201, { docType: DOC_TYPE.items, action: 'create' }, async () => {
    const response = await admin.fetch('/items', write({
      name: `编造的物料${unique('N')}`, itemType: 'material', unitCode,
    }));
    itemId = String((await bodyOf(response)).id ?? '');
    return { response, docId: itemId };
  });
  await run('items 改物料', 200, { docType: DOC_TYPE.items, action: 'update' }, async () => {
    const response = await admin.fetch(`/items/${itemId}`, write({
      name: `编造的物料改名${unique('N')}`,
    }, 'PATCH'));
    return { response, docId: itemId };
  });

  // ③ 物料分类 2 条。
  const categoryId = unique('CAT');
  await run('item-categories 建分类', 201, { docType: DOC_TYPE.itemCategories, action: 'create' }, async () => {
    const response = await admin.fetch('/item-categories', write({
      id: categoryId, code: unique('CG'), name: '编造的分类',
    }));
    return { response, docId: categoryId };
  });
  await run('item-categories 改分类', 200, { docType: DOC_TYPE.itemCategories, action: 'update' }, async () => {
    const response = await admin.fetch(`/item-categories/${categoryId}`, write({
      name: '编造的分类改名',
    }, 'PATCH'));
    return { response, docId: categoryId };
  });

  // ④ 单位 2 条（PATCH 的路径参数是 code，docId 记稳定键 code）。
  let unit2Code = '';
  await run('units 建单位', 201, { docType: DOC_TYPE.units, action: 'create' }, async () => {
    const response = await admin.fetch('/units', write({
      code: unique('U'), name: '编造的单位二', decimals: 2,
    }));
    unit2Code = String((await bodyOf(response)).code ?? '');
    return { response, docId: unit2Code };
  });
  await run('units 改单位', 200, { docType: DOC_TYPE.units, action: 'update' }, async () => {
    const response = await admin.fetch(`/units/${unit2Code}`, write({
      name: '编造的单位二改名',
    }, 'PATCH'));
    return { response, docId: unit2Code };
  });

  // ⑤ 仓库 2 条。
  let warehouseId = '';
  await run('warehouses 建仓库', 201, { docType: DOC_TYPE.warehouses, action: 'create' }, async () => {
    const response = await admin.fetch('/warehouses', write({
      code: unique('WH'), name: '编造的仓库',
    }));
    warehouseId = String((await bodyOf(response)).id ?? '');
    return { response, docId: warehouseId };
  });
  await run('warehouses 改仓库', 200, { docType: DOC_TYPE.warehouses, action: 'update' }, async () => {
    const response = await admin.fetch(`/warehouses/${warehouseId}`, write({
      name: '编造的仓库改名', note: 'R079 仓库改单',
    }, 'PATCH'));
    return { response, docId: warehouseId };
  });

  // ⑥ 业务字典 3 条：建 / 改 / 排序（docId 记字典类型这个稳定键）。
  let entryId = '';
  const dictType = 'settlement';
  await run('biz-dict 建取值', 201, { docType: DOC_TYPE.bizDict, action: 'create' }, async () => {
    const response = await admin.fetch('/biz-dict/entries', write({
      dictType, code: unique('ST'), name: '编造的结算方式', sort: 1,
    }));
    entryId = String((await bodyOf(response)).id ?? '');
    return { response, docId: entryId };
  });
  await run('biz-dict 改取值', 200, { docType: DOC_TYPE.bizDict, action: 'update' }, async () => {
    const response = await admin.fetch(`/biz-dict/entries/${entryId}`, write({
      name: '编造的结算方式改名', sort: 2,
    }, 'PATCH'));
    return { response, docId: entryId };
  });
  const second = await admin.fetch('/biz-dict/entries', write({
    dictType, code: unique('ST'), name: '编造的结算方式二', sort: 3,
  }));
  expect(second.status, `备第二条取值失败：${await second.clone().text()}`).toBe(201);
  const secondId = String((await bodyOf(second)).id);
  await run('biz-dict 排序', 200, { docType: DOC_TYPE.bizDict, action: 'reorder' }, async () => {
    const response = await admin.fetch('/biz-dict/entries/reorder', write({
      dictType, ids: [secondId, entryId],
    }));
    return { response, docId: dictType };
  });

  // ⑦ BOM 3 条：建 / 改 / 作废（无理由入参，记固定理由）。
  let bomId = '';
  const bomBody = {
    version: unique('V'), productId, effectiveFrom: '2026-01-01',
    lines: [{ itemId: materialId, qty: 2, lossRate: 0 }],
  };
  await run('boms 建单', 201, { docType: DOC_TYPE.boms, action: 'create' }, async () => {
    const response = await admin.fetch('/boms', write(bomBody));
    bomId = String((await bodyOf(response)).id ?? '');
    return { response, docId: bomId };
  });
  await run('boms 改单', 200, { docType: DOC_TYPE.boms, action: 'update' }, async () => {
    const response = await admin.fetch(`/boms/${bomId}`, write({
      version: `${bomBody.version}B`, remark: 'R079 BOM 改单',
    }, 'PATCH'));
    return { response, docId: bomId };
  });
  const voidSource = await admin.fetch('/boms', write({
    version: unique('V'), productId, effectiveFrom: '2026-01-01',
    lines: [{ itemId: materialId, qty: 1 }],
  }));
  expect(voidSource.status, `备作废 BOM 失败：${await voidSource.clone().text()}`).toBe(201);
  const voidId = String((await bodyOf(voidSource)).id);
  await run('boms 作废（带理由入参）', 200, { docType: DOC_TYPE.boms, action: 'void' }, async () => {
    const response = await admin.fetch(`/boms/${voidId}/void`, write({ reason: 'R080 录错了重复单' }));
    return { response, docId: voidId };
  });
  const voidRow = (await logsOf(connection, voidId, 'void'))[0]!;
  expect(String(voidRow.reason)).toBe('R080 录错了重复单');

  // ⑧ 不良品项 2 条。
  let defectId = '';
  await run('defect-items 建项', 201, { docType: DOC_TYPE.defectItems, action: 'create' }, async () => {
    const response = await admin.fetch('/defect-items', write({ name: '编造的不良品项' }));
    defectId = String((await bodyOf(response)).id ?? '');
    return { response, docId: defectId };
  });
  await run('defect-items 改项', 200, { docType: DOC_TYPE.defectItems, action: 'update' }, async () => {
    const response = await admin.fetch(`/defect-items/${defectId}`, write({
      name: '编造的不良品项改名', active: false,
    }, 'PATCH'));
    return { response, docId: defectId };
  });
}, 240_000);

it('敏感字段与白名单：电话与采购价只记改过，白名单字段留前后值', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitResponse = await admin.fetch('/units', write({
    code: unique('U'), name: '编造的单位', decimals: 0,
  }));
  expect(unitResponse.status, `建单位失败：${await unitResponse.clone().text()}`).toBe(201);
  const unitCode = String((await bodyOf(unitResponse)).code);

  // 字段都是端点本来就收、业务表本来就存的：联系人 phone、物料 basePurchasePrice。
  const phone = `R079_PRIVATE_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
  const partnerResponse = await admin.fetch('/partners', write({
    name: `编造的往来单位${unique('P')}`, isCustomer: true,
  }));
  expect(partnerResponse.status, `建往来单位失败：${await partnerResponse.clone().text()}`).toBe(201);
  const partnerId = String((await bodyOf(partnerResponse)).id);
  const contactResponse = await admin.fetch(`/partners/${partnerId}/contacts`, write({
    name: '编造的联系人', phone,
  }));
  expect(contactResponse.status, `建联系人失败：${await contactResponse.clone().text()}`).toBe(200);
  const contactId = String((await bodyOf(contactResponse)).id);
  const updatedPhone = `R079_PRIVATE_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
  const contactPatch = await admin.fetch(`/partners/${partnerId}/contacts/${contactId}`, write({
    phone: updatedPhone,
  }, 'PATCH'));
  expect(contactPatch.status, `改联系人失败：${await contactPatch.clone().text()}`).toBe(200);
  const contactLog = (await logsOf(connection, partnerId, 'update_contact'))[0]!;
  const contactSummary = JSON.parse(String(contactLog.changeSummary)) as {
    changed: { field: string; before?: unknown; after?: unknown; changed?: true }[];
  };
  expect(contactSummary.changed.find((entry) => entry.field === 'phone')).toMatchObject({
    field: 'phone', changed: true,
  });
  expect(contactSummary.changed.find((entry) => entry.field === 'phone')).not.toHaveProperty('after');
  const allLogs = await connection.query.selectFrom('operationLogs').selectAll().execute();
  expect(JSON.stringify(allLogs), '旧电话不落库').not.toContain(phone);
  expect(JSON.stringify(allLogs), '新电话不落库').not.toContain(updatedPhone);

  // 物料采购价是非白名单的业务字段；名称是白名单字段，同一条改动里要留前后值。
  const itemResponse = await admin.fetch('/items', write({
    name: `编造的物料${unique('N')}`, itemType: 'material', unitCode,
    basePurchasePrice: 11.5,
  }));
  expect(itemResponse.status, `建物料失败：${await itemResponse.clone().text()}`).toBe(201);
  const itemId = String((await bodyOf(itemResponse)).id);
  const itemPatch = await admin.fetch(`/items/${itemId}`, write({
    name: `编造的物料改名${unique('N')}`, basePurchasePrice: 22.75,
  }, 'PATCH'));
  expect(itemPatch.status, `改物料失败：${await itemPatch.clone().text()}`).toBe(200);
  const allAfter = await connection.query.selectFrom('operationLogs').selectAll().execute();
  expect(JSON.stringify(allAfter), '采购价不落库').not.toContain('22.75');

  // 读端点：items 是底座登记的 docType；即使管理员有价格动作，库里没存值也只能回「改过」。
  const read = await admin.fetch(`/operation-logs/doc/items/${itemId}`, get());
  expect(read.status, `读操作记录失败：${await read.clone().text()}`).toBe(200);
  const list = (await bodyOf(read)).items as Row[];
  const updateLog = list.find((row) => row.action === 'update');
  expect(updateLog, '物料改单有一行').toBeDefined();
  const readSummary = updateLog!.changeSummary as {
    changed: { field: string; before?: unknown; after?: unknown; changed?: true }[];
  };
  expect(readSummary.changed.find((entry) => entry.field === 'basePurchasePrice')).toEqual({
    field: 'basePurchasePrice', changed: true,
  });
  expect(readSummary.changed.find((entry) => entry.field === 'name')).toMatchObject({
    field: 'name', before: expect.any(String), after: expect.any(String),
  });
  expect(Object.keys((updateLog!.actor ?? {}) as Row).sort()).toEqual(['actorId', 'actorName']);
}, 120_000);

it('失败回滚：BOM 建单后续绑定附件失败时，业务写入与日志一起回滚', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitResponse = await admin.fetch('/units', write({
    code: unique('U'), name: '编造的单位', decimals: 0,
  }));
  expect(unitResponse.status, `建单位失败：${await unitResponse.clone().text()}`).toBe(201);
  const unitCode = String((await bodyOf(unitResponse)).code);
  const product = await admin.fetch('/items', write({
    name: `编造的成品${unique('N')}`, itemType: 'product', unitCode,
  }));
  expect(product.status, `建成品失败：${await product.clone().text()}`).toBe(201);
  const productId = String((await bodyOf(product)).id);
  const material = await admin.fetch('/items', write({
    name: `编造的物料${unique('N')}`, itemType: 'material', unitCode,
  }));
  expect(material.status, `建物料失败：${await material.clone().text()}`).toBe(201);
  const materialId = String((await bodyOf(material)).id);

  const before = await countLogs(connection);
  const version = unique('V');
  const failed = await admin.fetch('/boms', write({
    version, productId, effectiveFrom: '2026-01-01',
    lines: [{ itemId: materialId, qty: 1 }],
    fileIds: [randomUUID()], // 不存在的附件：绑定在事务内报错，整单回滚。
  }));
  expect(failed.status, '附件不存在应失败').toBeGreaterThanOrEqual(400);
  expect(await countLogs(connection), '失败不留操作记录').toBe(before);
  const bomList = await bodyOf(await admin.fetch('/boms', get()));
  expect(JSON.stringify(bomList.items ?? []), '业务写入也回滚').not.toContain(version);
}, 120_000);

it('requestId：幂等键优先，缺省取框架 x-request-id', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const key = `r079-master-${randomUUID()}`;
  const unitResponse = await admin.fetch('/units', {
    method: 'POST',
    headers: {
      'content-type': 'application/json', origin: 'http://localhost',
      'Idempotency-Key': key, 'x-request-id': `other-${randomUUID()}`,
    },
    body: JSON.stringify({ code: unique('U'), name: '编造的单位', decimals: 0 }),
  });
  expect(unitResponse.status, `建单位失败：${await unitResponse.clone().text()}`).toBe(201);
  const code = String((await bodyOf(unitResponse)).code);
  const rows = await logsOf(connection, code, 'create');
  expect(rows).toHaveLength(1);
  expect(String(rows[0]!.requestId)).toBe(key);

  const xRequestId = `r079-xreq-${randomUUID()}`;
  const second = await admin.fetch('/units', {
    method: 'POST',
    headers: {
      'content-type': 'application/json', origin: 'http://localhost',
      'x-request-id': xRequestId,
    },
    body: JSON.stringify({ code: unique('U'), name: '编造的单位二', decimals: 0 }),
  });
  expect(second.status, `建单位失败：${await second.clone().text()}`).toBe(201);
  const code2 = String((await bodyOf(second)).code);
  const rows2 = await logsOf(connection, code2, 'create');
  expect(rows2).toHaveLength(1);
  expect(String(rows2[0]!.requestId)).toBe(xRequestId);
}, 120_000);
