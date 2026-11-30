// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { DEFAULT_ADMIN_CREDENTIALS, signIn } from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { BIZ_DICT_TYPES } from '../../server/providers/biz-dict.js';
import { createAppTest } from '../helpers/test-app.js';
import { get, jsonOf, write, type Row } from '../helpers/orders.js';

/**
 * 复刻补齐第 5、6 条：分类管理 9 类 + 收支/订单选项 4 类字典结构。
 * 只建结构不录值（R071-04）；测试取值一律编造，不进仓库。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const unique = (prefix: string) => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;

const NEW_TYPES = [
  'bom_group', 'customer_source', 'company_scale', 'customer_tag',
  'social_media_type', 'decision_role', 'contact_method', 'drawing_type',
  'document_type', 'payment_method', 'purchase_payer', 'sales_party',
  'delivery_address',
] as const;

test('22 个类型可读且标签非空，13 个新类型均在其中', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const response = await admin.fetch('/biz-dict/types', get());
  expect(response.status).toBe(200);
  const body = await jsonOf(response);
  expect((body.items as Row[]).map((row) => row.dictType)).toEqual([...BIZ_DICT_TYPES]);
  expect(BIZ_DICT_TYPES).toHaveLength(22);
  for (const type of NEW_TYPES) expect(BIZ_DICT_TYPES).toContain(type);
  for (const row of body.items as Row[]) {
    expect(String(row.label).length, `${String(row.dictType)} 的标签不能为空`).toBeGreaterThan(0);
    expect(String(row.label), `${String(row.dictType)} 的标签不能只是码`).not.toBe(row.dictType);
  }
}, TIMEOUT);

test('新类型能建能读，且不适用字段仍被拒绝', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const code = unique('BOM');
  const created = await admin.fetch('/biz-dict/entries', write({
    dictType: 'bom_group', code, name: 'Sample BOM group', sort: 3,
  }));
  expect(created.status, `建新类型取值失败：${await created.clone().text()}`).toBe(201);
  const row = await jsonOf(created);
  expect(row.dictType).toBe('bom_group');
  expect(row.code).toBe(code);
  expect(row.status).toBe('active');

  const read = await jsonOf(await admin.fetch(`/biz-dict/entries?dictType=bom_group&q=${code}`, get()));
  expect((read.items as Row[]).map((one) => one.code)).toContain(code);

  const rejected = await admin.fetch('/biz-dict/entries', write({
    dictType: 'payment_method', code: unique('PM'), name: 'Sample method', rate: 13,
  }));
  expect(rejected.status).toBe(422);
  expect((await jsonOf(rejected)).error?.reason).toBe('DICT_FIELD_NOT_APPLICABLE');
}, TIMEOUT);
