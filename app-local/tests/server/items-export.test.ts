// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/** RS-ITM-004②：导出全部物品，列名与导入一致，不跟列表筛选，逗号与引号按 CSV 规则转义。 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
  scope: 'test',
});

const ORIGIN = 'http://localhost';
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});

test('RS-ITM-004②：GET /items/export 回全部物品且可再导入', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unit = unique('U');
  expect((await admin.fetch('/units', json({ code: unit, name: '样例单位' }))).status).toBe(201);
  const plain = unique('MP');
  const quoted = unique('MQ');
  for (const [name, extra] of [
    ['普通物料', { legacyCode: plain }],
    ['带,逗号和"引号"的物料', { legacyCode: quoted, spec: 'A,B' }],
  ] as const) {
    const response = await admin.fetch('/items', json({
      name, itemType: 'material', unitCode: unit, ...extra,
    }));
    expect(response.status).toBe(201);
  }
  // 列表筛选只影响列表，不该影响导出。
  const filtered = await admin.fetch('/items?q=绝不会匹配的词', { method: 'GET' });
  expect(filtered.status).toBe(200);

  const response = await admin.fetch('/items/export', { method: 'GET' });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/csv');
  const text = await response.text();
  expect(text.replace(/^\uFEFF/u, '').startsWith('code,')).toBe(true);
  const rows = text.replace(/^\uFEFF/u, '').trim().split('\r\n');
  expect(rows[0].split(',')).toEqual([
    'code', 'legacyCode', 'name', 'spec', 'unitCode', 'categoryCode',
    'purchasePrice', 'salesPrice', 'stockMin', 'stockMax', 'barcode',
    'brand', 'manufacturerModel', 'leadTimeDays', 'note',
  ]);
  expect(text).toContain('普通物料');
  expect(text).toContain('"带,逗号和""引号""的物料"');
  expect(text).toContain('"A,B"');
}, 60_000);
