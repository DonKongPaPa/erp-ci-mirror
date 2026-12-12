// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createPartner, get, jsonOf, unique, type Row } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { supplierQuotationServiceToken } from '../../server/providers/supplier-quotations.js';

/**
 * R-071 条目 10 / R-015：供应商报价五条端点。
 * 真 Postgres；发号器发 BJ 号；读侧不回 createdById，供应商只回编号与名称、
 * 物品只回编号 / 名称 / 规格 / 单位；作废后不能改；sourceKey 幂等 409。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const ORIGIN = 'http://localhost';
const TIMEOUT = 30_000;
const uniqueName = (prefix: string) => `${prefix}${unique('N')}`;
const writeJson = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const keysOf = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => [
      key,
      ...keysOf(child),
    ]);
  }
  return [];
};

const createUnit = async (session: TestSession): Promise<string> => {
  const code = unique('U');
  const response = await session.fetch('/units', writeJson({ code, name: `单位${code}` }));
  expect(response.status).toBe(201);
  return code;
};

const createItem = async (
  session: TestSession,
  unitCode: string,
  itemType: 'material' | 'product' = 'material',
): Promise<Record<string, unknown>> => {
  const response = await session.fetch('/items', writeJson({
    name: uniqueName('物品'),
    itemType,
    unitCode,
  }));
  expect(response.status).toBe(201);
  return await jsonOf(response);
};

const createQuotation = async (
  session: TestSession,
  body: Record<string, unknown>,
): Promise<Response> => session.fetch('/supplier-quotations', writeJson(body));

test('报价五条端点：建、改、作废、筛选与搜索、窄摘要、规则码；currentQuote 落点', async ({
  testApp,
  connection,
  app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = await createUnit(admin);
  const item = await createItem(admin, unitCode, 'material');
  const item2 = await createItem(admin, unitCode, 'material');
  const supplier = await createPartner(admin, { isSupplier: true });
  const customerOnly = await createPartner(admin, { isCustomer: true });
  const supplierId = String(supplier.id);
  const itemId = String(item.id);

  // 建报价：有效期 2026-12-01..2026-12-31、含税单价 12.3400，编号是 BJ 号。
  const created = await createQuotation(admin, {
    supplierId,
    itemId,
    quoteDate: '2026-12-01',
    validFrom: '2026-12-01',
    validUntil: '2026-12-31',
    taxIncludedPrice: 12.34,
    remark: '编造的报价备注',
  });
  expect(created.status).toBe(201);
  const row = await jsonOf(created);
  expect(row.status).toBe('active');
  expect(String(row.quotationNo)).toMatch(/^BJ-\d{8}-\d{4}$/u);
  expect(row.supplierId).toBe(supplierId);
  expect(row.itemId).toBe(itemId);
  expect(row.quoteDate).toBe('2026-12-01');
  expect(row.validFrom).toBe('2026-12-01');
  expect(row.validUntil).toBe('2026-12-31');
  expect(row.taxIncludedPrice).toBe(12.34);
  expect(row.remark).toBe('编造的报价备注');
  // 窄摘要：供应商恰好 id/code/name，物品恰好 id/code/name/spec/unitCode；
  // createdById 与联系人 / 电话 / 基准价不出现。
  expect(Object.keys(row.supplier as Record<string, unknown>).sort()).toEqual(['code', 'id', 'name']);
  expect(Object.keys(row.item as Record<string, unknown>).sort())
    .toEqual(['code', 'id', 'name', 'spec', 'unitCode']);
  expect(keysOf(row)).not.toContain('createdById');
  expect(JSON.stringify(row)).not.toMatch(/purchasePrice|basePrice|phone|email|buyer/u);
  const quotationId = String(row.id);
  const quotationNo = String(row.quotationNo);

  // 详情原样回读。
  const detail = await jsonOf(await admin.fetch(`/supplier-quotations/${quotationId}`, get()));
  expect(detail.quotationNo).toBe(quotationNo);
  expect(detail.files).toEqual([]);

  // 每一项筛选都要有「换了那一维」的对照行，否则删掉筛选条件回包数不变，断言是真空的：
  // q1 = S1 × I1 standard，报价日期 12-01，有效期 12-01..12-31（上面的首张）。
  // q2 = S2 × I1 written，12-02，同一有效期 —— supplierId 与 quoteMethod 的对照行。
  // q3 = S1 × I2 standard，12-03，同一有效期 —— itemId 与 q 搜物品编号的对照行。
  // q4 = S1 × I1 standard，12-05，有效期 2027-01（不盖 12-15）—— validOn 的对照行。
  const supplier2 = await createPartner(admin, { isSupplier: true });
  const contrastItem = await createItem(admin, unitCode, 'material');
  const supplier2Id = String(supplier2.id);
  const contrastItemId = String(contrastItem.id);
  const contrastBody = (overrides: Row): Row => ({
    quoteDate: '2026-12-02',
    validFrom: '2026-12-01',
    validUntil: '2026-12-31',
    taxIncludedPrice: 2,
    remark: '对照行',
    ...overrides,
  });
  const q2 = await createQuotation(admin, contrastBody({
    supplierId: supplier2Id, itemId, quoteMethod: 'written',
  }));
  expect(q2.status).toBe(201);
  const q2No = String((await jsonOf(q2)).quotationNo);
  const q3 = await createQuotation(admin, contrastBody({
    supplierId, itemId: contrastItemId, quoteDate: '2026-12-03', taxIncludedPrice: 3,
  }));
  expect(q3.status).toBe(201);
  const q3No = String((await jsonOf(q3)).quotationNo);
  const q4 = await createQuotation(admin, contrastBody({
    supplierId, itemId,
    quoteDate: '2026-12-05',
    validFrom: '2027-01-01', validUntil: '2027-01-31',
    taxIncludedPrice: 4,
  }));
  expect(q4.status).toBe(201);
  const q4No = String((await jsonOf(q4)).quotationNo);

  // 列表筛选逐项收敛：筛 A 只回 A、筛 B 只回 B、不筛回 A+B+全部。
  const listPath = (query: string) => `/supplier-quotations?${query}`;
  const nosOf = (page: Row): string[] =>
    (page.items as Row[]).map((row) => String(row.quotationNo)).sort();
  const unfiltered = await jsonOf(await admin.fetch(listPath('page=1&pageSize=20'), get()));
  expect(unfiltered.total).toBe(4);
  // supplierId：筛 S1 回 q1/q3/q4，筛 S2 只回 q2；删掉 supplierId 时 S1 查询回 4，断言必红。
  const bySupplier = await jsonOf(await admin.fetch(listPath(`supplierId=${supplierId}&page=1&pageSize=20`), get()));
  expect(bySupplier.total).toBe(3);
  expect(nosOf(bySupplier)).toEqual([quotationNo, q3No, q4No].sort());
  const bySupplier2 = await jsonOf(await admin.fetch(listPath(`supplierId=${supplier2Id}&page=1&pageSize=20`), get()));
  expect(bySupplier2.total).toBe(1);
  expect(nosOf(bySupplier2)).toEqual([q2No]);
  // itemId：筛 I1 回 q1/q2/q4，筛 I2 只回 q3；删掉 itemId 时 I1 查询回 4，断言必红。
  const byItem = await jsonOf(await admin.fetch(listPath(`itemId=${itemId}&page=1&pageSize=20`), get()));
  expect(byItem.total).toBe(3);
  expect(nosOf(byItem)).toEqual([quotationNo, q2No, q4No].sort());
  const byItem2 = await jsonOf(await admin.fetch(listPath(`itemId=${contrastItemId}&page=1&pageSize=20`), get()));
  expect(byItem2.total).toBe(1);
  expect(nosOf(byItem2)).toEqual([q3No]);
  // quoteMethod：筛 standard 回 q1/q3/q4，筛 written 只回 q2；删掉时 standard 查询回 4，必红。
  const byMethod = await jsonOf(await admin.fetch(listPath('quoteMethod=standard&page=1&pageSize=20'), get()));
  expect(byMethod.total).toBe(3);
  expect(nosOf(byMethod)).toEqual([quotationNo, q3No, q4No].sort());
  const byWritten = await jsonOf(await admin.fetch(listPath('quoteMethod=written&page=1&pageSize=20'), get()));
  expect(byWritten.total).toBe(1);
  expect(nosOf(byWritten)).toEqual([q2No]);
  // validOn：12-15 只有 2027-01 窗口的 q4 不在；2027-01-15 只回 q4；删掉时 12-15 查询回 4，必红。
  const inForce = await jsonOf(await admin.fetch(listPath('validOn=2026-12-15&page=1&pageSize=20'), get()));
  expect(inForce.total).toBe(3);
  expect(nosOf(inForce)).toEqual([quotationNo, q2No, q3No].sort());
  const expired = await jsonOf(await admin.fetch(listPath('validOn=2027-01-15&page=1&pageSize=20'), get()));
  expect(expired.total).toBe(1);
  expect(nosOf(expired)).toEqual([q4No]);
  // 报价日期区间：只 q1 是 12-01；删掉 from/to 时回 4，必红。
  const byDate = await jsonOf(await admin.fetch(listPath('from=2026-12-01&to=2026-12-01&page=1&pageSize=20'), get()));
  expect(byDate.total).toBe(1);
  expect(nosOf(byDate)).toEqual([quotationNo]);
  // q 搜单号与物品编号各收敛一次。
  const byNo = await jsonOf(await admin.fetch(listPath(`q=${quotationNo}&page=1&pageSize=20`), get()));
  expect(byNo.total).toBe(1);
  expect(nosOf(byNo)).toEqual([quotationNo]);
  const byItemCode = await jsonOf(await admin.fetch(
    listPath(`q=${encodeURIComponent(String(contrastItem.code))}&page=1&pageSize=20`),
    get(),
  ));
  expect(byItemCode.total).toBe(1);
  expect(nosOf(byItemCode)).toEqual([q3No]);

  // 改价后列表与详情同步（列表按报价日期倒序，改的是 12-01 那张）。
  const updated = await admin.fetch(`/supplier-quotations/${quotationId}`, writeJson(
    { taxIncludedPrice: 13.5 },
    'PATCH',
  ));
  expect(updated.status).toBe(200);
  expect((await jsonOf(updated)).taxIncludedPrice).toBe(13.5);
  const listAfter = await jsonOf(await admin.fetch(listPath(`supplierId=${supplierId}&page=1&pageSize=20`), get()));
  const updatedRow = listAfter.items.find((row: Row) => row.quotationNo === quotationNo);
  expect(updatedRow?.taxIncludedPrice).toBe(13.5);

  // 设计「同上可选键」：PATCH 可改 supplierId。换供应商走建单同一套规则（不存在 404 / 非供应商 422）。
  const moved = await admin.fetch(`/supplier-quotations/${quotationId}`, writeJson(
    { supplierId: supplier2Id },
    'PATCH',
  ));
  expect(moved.status).toBe(200);
  expect((await jsonOf(moved)).supplierId).toBe(supplier2Id);
  // 改回去，别影响后面的 currentQuote（S1×I1）口径。
  const movedBack = await admin.fetch(`/supplier-quotations/${quotationId}`, writeJson(
    { supplierId },
    'PATCH',
  ));
  expect(movedBack.status).toBe(200);
  const movedMissing = await admin.fetch(`/supplier-quotations/${quotationId}`, writeJson(
    { supplierId: `missing-${randomUUID()}` },
    'PATCH',
  ));
  expect(movedMissing.status).toBe(404);
  expect((await jsonOf(movedMissing)).error?.reason).toBe('QUOTATION_SUPPLIER_INVALID');

  // 规则反向：负价 / 五位小数 422 QUOTATION_PRICE_INVALID；有效期倒置 422；非供应商 422 / 不存在 404；物品缺失 404。
  const negative = await createQuotation(admin, {
    supplierId, itemId, taxIncludedPrice: -1,
  });
  expect(negative.status).toBe(422);
  expect((await jsonOf(negative)).error?.reason).toBe('QUOTATION_PRICE_INVALID');
  const fiveDecimals = await createQuotation(admin, {
    supplierId, itemId, taxIncludedPrice: 1.23456,
  });
  expect(fiveDecimals.status).toBe(422);
  expect((await jsonOf(fiveDecimals)).error?.reason).toBe('QUOTATION_PRICE_INVALID');
  const inverted = await createQuotation(admin, {
    supplierId, itemId, taxIncludedPrice: 1,
    validFrom: '2026-12-31', validUntil: '2026-12-01',
  });
  expect(inverted.status).toBe(422);
  expect((await jsonOf(inverted)).error?.reason).toBe('QUOTATION_DATE_INVALID');
  const notSupplier = await createQuotation(admin, {
    supplierId: String(customerOnly.id), itemId, taxIncludedPrice: 1,
  });
  expect(notSupplier.status).toBe(422);
  expect((await jsonOf(notSupplier)).error?.reason).toBe('QUOTATION_SUPPLIER_INVALID');
  const noSupplier = await createQuotation(admin, {
    supplierId: `missing-${randomUUID()}`, itemId, taxIncludedPrice: 1,
  });
  expect(noSupplier.status).toBe(404);
  expect((await jsonOf(noSupplier)).error?.reason).toBe('QUOTATION_SUPPLIER_INVALID');
  const noItem = await createQuotation(admin, {
    supplierId, itemId: `missing-${randomUUID()}`, taxIncludedPrice: 1,
  });
  expect(noItem.status).toBe(404);
  expect((await jsonOf(noItem)).error?.reason).toBe('ITEM_NOT_FOUND');
  // 停用物品 422。
  const item2Id = String(item2.id);
  await connection.query
    .updateTable('items')
    .set({ status: 'inactive', updatedAt: new Date() })
    .where('id', '=', item2Id)
    .execute();
  const inactive = await createQuotation(admin, {
    supplierId, itemId: item2Id, taxIncludedPrice: 1,
  });
  expect(inactive.status).toBe(422);
  expect((await jsonOf(inactive)).error?.reason).toBe('ITEM_INACTIVE');

  // sourceKey 幂等：同键再建 409；不带键不受影响。
  const withSource = await createQuotation(admin, {
    supplierId, itemId, taxIncludedPrice: 1, sourceKey: 'BAZHUO-Q-0001',
  });
  expect(withSource.status).toBe(201);
  const withSourceId = String((await jsonOf(withSource)).id);
  const duplicated = await createQuotation(admin, {
    supplierId, itemId, taxIncludedPrice: 2, sourceKey: 'BAZHUO-Q-0001',
  });
  expect(duplicated.status).toBe(409);
  expect((await jsonOf(duplicated)).error?.reason).toBe('QUOTATION_SOURCE_DUPLICATED');

  // 作废：status=void；再改 422 QUOTATION_NOT_ACTIVE；再作废同样 422；没有 DELETE。
  const voided = await admin.fetch(`/supplier-quotations/${withSourceId}/void`, writeJson({}));
  expect(voided.status).toBe(200);
  expect((await jsonOf(voided)).status).toBe('void');
  const patchVoid = await admin.fetch(`/supplier-quotations/${withSourceId}`, writeJson(
    { remark: '不该改上' },
    'PATCH',
  ));
  expect(patchVoid.status).toBe(422);
  expect((await jsonOf(patchVoid)).error?.reason).toBe('QUOTATION_NOT_ACTIVE');
  const reVoid = await admin.fetch(`/supplier-quotations/${withSourceId}/void`, writeJson({}));
  expect(reVoid.status).toBe(422);
  const deleted = await admin.fetch(`/supplier-quotations/${withSourceId}`, { method: 'DELETE' });
  // 没有删除路由：DELETE 被授权中间件挡（403，未声明的方法）或路由不存在（404/405）都算没有删除。
  expect([403, 404, 405]).toContain(deleted.status);

  // 比价落点（不开端点）：S1×I1 里有效期盖住 2026-12-15 的只有改过价的首张（q4 的窗口在 2027-01，
  // 不盖 12-15；sourceKey 那张已作废）；没有有效期覆盖时退到无有效期的最新一条（另一组物品，避开上面的计数）。
  const service = app.container.resolve(supplierQuotationServiceToken);
  const covered = await service.currentQuote(supplierId, itemId, '2026-12-15');
  expect(covered).toEqual({ price: 13.5, validUntil: '2026-12-31', source: 'quotation' });
  const fallbackItem = await createItem(admin, unitCode);
  await createQuotation(admin, { supplierId, itemId: String(fallbackItem.id), taxIncludedPrice: 9 });
  const fallback = await service.currentQuote(supplierId, String(fallbackItem.id), '2030-01-01');
  expect(fallback).toEqual({ price: 9, validUntil: null, source: 'quotation' });
}, TIMEOUT);
