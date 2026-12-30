// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { get, jsonOf, unique, write, type Row } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-022 复刻补齐第 7 条：报价参数与报价公式的端点验收（真 Postgres）。
 *
 * 参数：默认输入方式 manual、单位必填、最小不大于最大、重名 409、清空边界为 null；
 * 公式：物品可选、必填三项、表达式只存只读文本、预览端点原样回且不改单据、附件整组绑定；
 * 四个写端点都在同一条 operation_logs 里留业务语义的 action。没有 DELETE 路由。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n报价公式附件');

const upload = (session: TestSession, name = 'formula.pdf'): Promise<Response> => {
  const form = new FormData();
  form.append('file', new File([PDF_BYTES], name, { type: 'application/pdf' }));
  return session.fetch('/doc-files', {
    method: 'POST',
    headers: { origin: 'http://localhost' },
    body: form,
  });
};

interface LogRow {
  id: string;
  docType: string;
  docId: string | null;
  action: string;
}

async function logRows(connection: {
  query: { selectFrom(table: string): { selectAll(): { execute(): Promise<unknown[]> } } };
}): Promise<LogRow[]> {
  return (await connection.query.selectFrom('operationLogs').selectAll().execute()) as LogRow[];
}

async function expectLog(
  connection: Parameters<typeof logRows>[0],
  docType: string,
  docId: string,
  action: string,
): Promise<void> {
  const rows = await logRows(connection);
  expect(
    rows.some((row) => row.docType === docType && String(row.docId) === docId && row.action === action),
    `${docType} ${action} 没有留操作记录`,
  ).toBe(true);
}

test('参数：默认手动输入、边界可空、重名 409、最小大于最大 422、改与清空、无删除', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const name = unique('参数');
  const created = await admin.fetch('/quotation-params', write({ name, unit: '件' }));
  expect(created.status, `建参数失败：${await created.clone().text()}`).toBe(201);
  const param = await jsonOf(created);
  expect(param).toMatchObject({
    name, unit: '件', inputMode: 'manual', minValue: null, maxValue: null,
  });
  expect(Object.keys(param)).not.toContain('createdById');
  await expectLog(connection, 'quotationParams', String(param.id), 'create');

  const duplicate = await admin.fetch('/quotation-params', write({ name, unit: '套' }));
  expect(duplicate.status).toBe(409);
  expect((await jsonOf(duplicate)).error?.reason).toBe('QUOTATION_PARAM_NAME_TAKEN');

  const missingUnit = await admin.fetch('/quotation-params', write({ name: unique('参数') }));
  expect(missingUnit.status).toBe(400);
  expect((await jsonOf(missingUnit)).error?.reason).toBe('INVALID_INPUT');

  const inverted = await admin.fetch('/quotation-params', write({
    name: unique('参数'), unit: '件', minValue: 5, maxValue: 1,
  }));
  expect(inverted.status).toBe(422);
  expect((await jsonOf(inverted)).error?.reason).toBe('QUOTATION_PARAM_RANGE_INVALID');

  const updated = await admin.fetch(`/quotation-params/${String(param.id)}`, write({
    name: `${name}-改`, unit: '套', inputMode: 'auto', minValue: 1.5, maxValue: 2.25,
  }, 'PATCH'));
  expect(updated.status, `改参数失败：${await updated.clone().text()}`).toBe(200);
  expect(await jsonOf(updated)).toMatchObject({
    name: `${name}-改`, unit: '套', inputMode: 'auto', minValue: 1.5, maxValue: 2.25,
  });
  await expectLog(connection, 'quotationParams', String(param.id), 'update');

  // 只改最大值到比最小值还小：拿库里的最小值比较，不是只看请求体。
  const narrowed = await admin.fetch(`/quotation-params/${String(param.id)}`, write({
    maxValue: 1,
  }, 'PATCH'));
  expect(narrowed.status).toBe(422);
  expect((await jsonOf(narrowed)).error?.reason).toBe('QUOTATION_PARAM_RANGE_INVALID');

  const cleared = await admin.fetch(`/quotation-params/${String(param.id)}`, write({
    minValue: null, maxValue: null,
  }, 'PATCH'));
  expect(cleared.status).toBe(200);
  const clearedRow = await jsonOf(cleared);
  expect(clearedRow.minValue).toBeNull();
  expect(clearedRow.maxValue).toBeNull();

  const missing = await admin.fetch('/quotation-params/no-such-id', write({ name: '不存在' }, 'PATCH'));
  expect(missing.status).toBe(404);
  expect((await jsonOf(missing)).error?.reason).toBe('QUOTATION_PARAM_NOT_FOUND');

  const removed = await admin.fetch(`/quotation-params/${String(param.id)}`, {
    method: 'DELETE', headers: { origin: 'http://localhost' },
  });
  expect([404, 405]).toContain(removed.status);
  expect((await jsonOf(await admin.fetch(
    `/quotation-params?q=${encodeURIComponent(`${name}-改`)}`, get(),
  ))).items).toHaveLength(1);
}, TIMEOUT);

test('参数列表：按输入方式收窄，q 只匹配名称，新建的排在前', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const manualName = unique('手动');
  const autoName = unique('自动');
  expect((await admin.fetch('/quotation-params', write({
    name: manualName, unit: '件',
  }))).status).toBe(201);
  expect((await admin.fetch('/quotation-params', write({
    name: autoName, unit: '件', inputMode: 'auto',
  }))).status).toBe(201);

  const auto = await jsonOf(await admin.fetch(
    `/quotation-params?inputMode=auto&q=${encodeURIComponent(autoName)}`, get(),
  ));
  expect(auto.items).toHaveLength(1);
  expect(auto.items?.[0]).toMatchObject({ name: autoName, inputMode: 'auto' });
  const manualByQ = await jsonOf(await admin.fetch(
    `/quotation-params?q=${encodeURIComponent(manualName)}`, get(),
  ));
  expect(manualByQ.items?.[0]).toMatchObject({ name: manualName, inputMode: 'manual' });
  expect(manualByQ.total).toBe(1);
}, TIMEOUT);

test('公式：物品可选、表达式只存文本、预览原样回且不改单据、必填与坏物品被拒', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const expression = 'qty * price * (1 + taxRate / 100)';
  const name = unique('公式');
  const created = await admin.fetch('/quotation-formulas', write({
    name,
    itemId,
    resultCode: 'unit_price',
    decimalPlaces: '2',
    expression,
    remark: '编造的公式说明',
  }));
  expect(created.status, `建公式失败：${await created.clone().text()}`).toBe(201);
  const formula = await jsonOf(created);
  expect(formula).toMatchObject({
    name, itemId, resultCode: 'unit_price', decimalPlaces: '2',
    expression, remark: '编造的公式说明',
  });
  expect(formula.item).toMatchObject({ id: itemId, name: '测试物料', spec: null, unitCode: 'PCS' });
  expect(Object.keys(formula)).not.toContain('createdById');
  await expectLog(connection, 'quotationFormulas', String(formula.id), 'create');

  const preview = await admin.fetch(`/quotation-formulas/${String(formula.id)}/preview`, get());
  expect(preview.status).toBe(200);
  expect(await jsonOf(preview)).toEqual({ id: formula.id, preview: expression });
  const again = await jsonOf(await admin.fetch(`/quotation-formulas/${String(formula.id)}/preview`, get()));
  expect(again.preview).toBe(expression);
  // 预览不改单据：列表里的 updatedAt 与创建时一致。
  const listed = await jsonOf(await admin.fetch(
    `/quotation-formulas?q=${encodeURIComponent(name)}`, get(),
  ));
  expect(listed.items?.[0]?.updatedAt).toBe(formula.updatedAt);

  const missingPreview = await admin.fetch('/quotation-formulas/no-such-id/preview', get());
  expect(missingPreview.status).toBe(404);
  expect((await jsonOf(missingPreview)).error?.reason).toBe('QUOTATION_FORMULA_NOT_FOUND');

  const optionalItem = await admin.fetch('/quotation-formulas', write({
    name: unique('不选物品'), resultCode: 'total', decimalPlaces: '0',
  }));
  expect(optionalItem.status, `不选物品应可保存：${await optionalItem.clone().text()}`).toBe(201);
  const optionalRow = await jsonOf(optionalItem);
  expect(optionalRow.item).toBeNull();
  expect(optionalRow.expression).toBeNull();

  for (const [body, field] of [
    [{ name: unique('缺结果'), decimalPlaces: '2' }, 'resultCode'],
    [{ name: unique('缺位数'), resultCode: 'total' }, 'decimalPlaces'],
    [{ resultCode: 'total', decimalPlaces: '2' }, 'name'],
  ] as const) {
    const rejected = await admin.fetch('/quotation-formulas', write(body));
    expect(rejected.status, `${field} 必填`).toBe(400);
    expect((await jsonOf(rejected)).error?.reason).toBe('INVALID_INPUT');
  }

  const badItem = await admin.fetch('/quotation-formulas', write({
    name: unique('坏物品'), itemId: 'no-such-item', resultCode: 'total', decimalPlaces: '2',
  }));
  expect(badItem.status).toBe(422);
  expect((await jsonOf(badItem)).error?.reason).toBe('QUOTATION_FORMULA_ITEM_INVALID');

  const updated = await admin.fetch(`/quotation-formulas/${String(formula.id)}`, write({
    itemId: null, expression: 'qty * 2', remark: null,
  }, 'PATCH'));
  expect(updated.status, `改公式失败：${await updated.clone().text()}`).toBe(200);
  const updatedRow = await jsonOf(updated);
  expect(updatedRow.itemId).toBeNull();
  expect(updatedRow.item).toBeNull();
  expect(updatedRow.expression).toBe('qty * 2');
  expect(updatedRow.remark).toBeNull();
  await expectLog(connection, 'quotationFormulas', String(formula.id), 'update');

  const removed = await admin.fetch(`/quotation-formulas/${String(formula.id)}`, {
    method: 'DELETE', headers: { origin: 'http://localhost' },
  });
  expect([404, 405]).toContain(removed.status);
}, TIMEOUT);

test('公式附件：随公式保存、详情可读、响应没有 storageKey 与上传人，整组替换', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const uploaded = await upload(admin, '拍到的公式说明.pdf');
  expect(uploaded.status, `上传失败：${await uploaded.clone().text()}`).toBe(201);
  const file = await jsonOf(uploaded);
  expect(Object.keys(file)).not.toContain('storageKey');
  expect(Object.keys(file)).not.toContain('createdById');

  const created = await admin.fetch('/quotation-formulas', write({
    name: unique('带附件'), resultCode: 'total', decimalPlaces: '2',
    fileIds: [file.id],
  }));
  expect(created.status, `建公式失败：${await created.clone().text()}`).toBe(201);
  const formula = await jsonOf(created);
  expect(formula.files).toEqual([{
    id: file.id,
    name: '拍到的公式说明.pdf',
    contentType: 'application/pdf',
    size: PDF_BYTES.byteLength,
    category: null,
  }]);
  const owner = await connection.repository<Row>('docFiles').findOne({
    filter: { id: file.id },
  });
  expect(owner?.ownerType).toBe('quotation_formula');
  expect(String(owner?.ownerId)).toBe(String(formula.id));

  const cleared = await admin.fetch(`/quotation-formulas/${String(formula.id)}`, write({
    fileIds: [],
  }, 'PATCH'));
  expect(cleared.status).toBe(200);
  expect((await jsonOf(cleared)).files).toEqual([]);
  const unbound = await connection.repository<Row>('docFiles').findOne({
    filter: { id: file.id },
  });
  expect(unbound?.ownerId).toBeNull();
}, TIMEOUT);

test('操作记录：四个写端点的 docType 与动作码各就各位', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const param = await jsonOf(await admin.fetch('/quotation-params', write({
    name: unique('记参数'), unit: '件',
  })));
  const formula = await jsonOf(await admin.fetch('/quotation-formulas', write({
    name: unique('记公式'), resultCode: 'total', decimalPlaces: '2',
  })));
  await admin.fetch(`/quotation-params/${String(param.id)}`, write({ unit: '套' }, 'PATCH'));
  await admin.fetch(`/quotation-formulas/${String(formula.id)}`, write({ remark: '改过' }, 'PATCH'));
  const rows = await logRows(connection);
  const mine = rows.filter((row) =>
    String(row.docId) === String(param.id) || String(row.docId) === String(formula.id));
  expect(mine.map((row) => `${row.docType}:${row.action}`).sort()).toEqual([
    'quotationFormulas:create', 'quotationFormulas:update',
    'quotationParams:create', 'quotationParams:update',
  ]);
}, TIMEOUT);
