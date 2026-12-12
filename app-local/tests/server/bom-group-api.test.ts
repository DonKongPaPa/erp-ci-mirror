// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/** RS-ITM-024：BOM 分组码随 BOM 建改存回真 Postgres，读回原值；未选组回 null。 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const ORIGIN = 'http://localhost';
const TIMEOUT = 60_000;
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
const write = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const get = (): RequestInit => ({ method: 'GET' });
type Row = Record<string, unknown>;
const jsonOf = async (response: Response): Promise<Row> => (await response.json()) as Row;
async function expectStatus(response: Response, status: number): Promise<void> {
  if (response.status !== status) {
    throw new Error(`期望 ${status}，实际 ${response.status}：${await response.text()}`);
  }
}

async function seed(session: Awaited<ReturnType<typeof signIn>>): Promise<{
  unit: string; productId: string; group: string;
}> {
  const unit = unique('U');
  await expectStatus(
    await session.fetch('/units', write({ code: unit, name: '单位' })), 201,
  );
  const product = await jsonOf(await session.fetch('/items', write({
    name: unique('成品'), itemType: 'product', unitCode: unit,
  })));
  const group = unique('G');
  await expectStatus(
    await session.fetch('/biz-dict/entries', write({
      dictType: 'bom_group', code: group, name: '钣金组',
    })), 201,
  );
  return { unit, productId: String(product.id), group };
}

test('RS-ITM-024：BOM 建单写分组、详情读回，改分组再读回', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { unit, productId, group } = await seed(admin);
  const material = await jsonOf(await admin.fetch('/items', write({
    name: unique('物料'), itemType: 'material', unitCode: unit,
  })));
  const body = {
    version: 'A',
    productId,
    effectiveFrom: '2026-01-01',
    groupCode: group,
    lines: [{ itemId: String(material.id), qty: 2 }],
  };
  const created = await jsonOf(await admin.fetch('/boms', write(body)));
  expect(created.groupCode).toBe(group);
  const id = String(created.id);
  const read = await jsonOf(await admin.fetch(`/boms/${id}`, get()));
  expect(read.groupCode).toBe(group);

  const updated = await jsonOf(await admin.fetch(`/boms/${id}`,
    write({ groupCode: null }, 'PATCH')));
  expect(updated.groupCode).toBeNull();
  const reread = await jsonOf(await admin.fetch(`/boms/${id}`, get()));
  expect(reread.groupCode).toBeNull();
}, TIMEOUT);
