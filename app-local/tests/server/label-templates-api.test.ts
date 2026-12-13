// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R019-07 标签模板端点（真 Postgres）：增删改、默认位、字段顺序、宽高校验、
 * 删默认模板被拒，以及四个写端点的操作记录登记。数据一律编造。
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
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const write = (body: unknown = {}, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const get = (): RequestInit => ({ method: 'GET' });

interface Row {
  [key: string]: unknown;
  error?: { reason?: string };
}
const jsonOf = async (response: Response): Promise<Row> =>
  (await response.json()) as Row;

interface TemplateBody {
  readonly name: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly fields: readonly string[];
  readonly fontSize?: string;
  readonly isDefault?: boolean;
}

async function createTemplate(
  admin: TestSession,
  overrides: Partial<TemplateBody> = {},
): Promise<Row> {
  const response = await admin.fetch(
    '/label-templates',
    write({
      name: unique('标签'),
      widthMm: 100,
      heightMm: 50,
      fields: ['itemCode', 'itemName', 'spec'],
      ...overrides,
    }),
  );
  expect(response.status, `建模板失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

async function listTemplates(admin: TestSession): Promise<Row[]> {
  const response = await admin.fetch('/label-templates', get());
  expect(response.status, `读模板失败：${await response.clone().text()}`).toBe(200);
  return (await jsonOf(response)).items as Row[];
}

test('正向：建两条读回字段顺序与毫米尺寸，默认模板排在最前，响应不回建单人', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const plain = await createTemplate(admin, {
    name: unique('普通'),
    widthMm: 120.5,
    heightMm: 60.5,
    fields: ['itemCode', 'unit', 'quantity'],
    fontSize: 'large',
  });
  expect(plain).toMatchObject({
    widthMm: 120.5,
    heightMm: 60.5,
    fields: ['itemCode', 'unit', 'quantity'],
    fontSize: 'large',
    isDefault: false,
  });
  expect(Object.keys(plain)).not.toContain('createdById');

  const preferred = await createTemplate(admin, {
    name: unique('默认'),
    fields: ['itemName', 'category', 'spec', 'itemCode'],
    isDefault: true,
  });
  expect(preferred.isDefault).toBe(true);

  const items = await listTemplates(admin);
  const ids = items.map((row) => String(row.id));
  expect(ids.indexOf(String(preferred.id))).toBeLessThan(ids.indexOf(String(plain.id)));

  const detail = await admin.fetch(
    `/label-templates/${encodeURIComponent(String(plain.id))}`,
    get(),
  );
  expect(detail.status).toBe(200);
  expect(await jsonOf(detail)).toMatchObject({
    id: plain.id,
    fields: ['itemCode', 'unit', 'quantity'],
  });
}, TIMEOUT);

test('设默认只留一条默认；默认模板不许删，改默认后可以删', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const first = await createTemplate(admin, { name: unique('甲'), isDefault: true });
  const second = await createTemplate(admin, { name: unique('乙') });

  const setDefault = await admin.fetch(
    `/label-templates/${encodeURIComponent(String(second.id))}/default`,
    write(),
  );
  expect(setDefault.status, `设默认失败：${await setDefault.clone().text()}`).toBe(200);
  expect((await jsonOf(setDefault)).isDefault).toBe(true);

  const after = await listTemplates(admin);
  const byId = new Map(after.map((row) => [String(row.id), row]));
  expect(byId.get(String(first.id))?.isDefault).toBe(false);
  expect(byId.get(String(second.id))?.isDefault).toBe(true);

  const refused = await admin.fetch(
    `/label-templates/${encodeURIComponent(String(second.id))}`,
    { method: 'DELETE', headers: { origin: ORIGIN } },
  );
  expect(refused.status).toBe(422);
  expect((await jsonOf(refused)).error?.reason).toBe(
    'LABEL_TEMPLATE_DEFAULT_CANNOT_DELETE',
  );

  const moved = await admin.fetch(
    `/label-templates/${encodeURIComponent(String(first.id))}/default`,
    write(),
  );
  expect(moved.status).toBe(200);
  const removed = await admin.fetch(
    `/label-templates/${encodeURIComponent(String(second.id))}`,
    { method: 'DELETE', headers: { origin: ORIGIN } },
  );
  expect(removed.status, `删非默认模板失败：${await removed.clone().text()}`).toBe(204);
  expect((await listTemplates(admin)).map((row) => String(row.id)))
    .not.toContain(String(second.id));
}, TIMEOUT);

test('修改：字段与顺序、宽高、字号都能改；名称唯一', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const template = await createTemplate(admin, { name: unique('原') });
  const renamed = unique('改');
  const updated = await admin.fetch(
    `/label-templates/${encodeURIComponent(String(template.id))}`,
    write({
      name: renamed,
      widthMm: 60,
      heightMm: 40,
      fields: ['itemName', 'itemCode'],
      fontSize: 'small',
    }, 'PATCH'),
  );
  expect(updated.status, `改模板失败：${await updated.clone().text()}`).toBe(200);
  expect(await jsonOf(updated)).toMatchObject({
    name: renamed,
    widthMm: 60,
    heightMm: 40,
    fields: ['itemName', 'itemCode'],
    fontSize: 'small',
  });

  const taken = await createTemplate(admin, { name: unique('占位') });
  const conflict = await admin.fetch(
    `/label-templates/${encodeURIComponent(String(template.id))}`,
    write({ name: String(taken.name) }, 'PATCH'),
  );
  expect(conflict.status).toBe(422);
  expect((await jsonOf(conflict)).error?.reason).toBe('LABEL_TEMPLATE_NAME_TAKEN');
}, TIMEOUT);

test('校验：重名、宽高越界、字段为空 / 未知 / 重复、字号不认识都按规则码拒绝', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const existing = await createTemplate(admin, { name: unique('已有') });

  const cases: readonly [Partial<TemplateBody>, string][] = [
    [{ name: String(existing.name) }, 'LABEL_TEMPLATE_NAME_TAKEN'],
    [{ widthMm: 5 }, 'LABEL_TEMPLATE_SIZE_INVALID'],
    [{ heightMm: 301 }, 'LABEL_TEMPLATE_SIZE_INVALID'],
    [{ fields: [] }, 'LABEL_TEMPLATE_FIELDS_INVALID'],
    [{ fields: ['itemCode', 'barcode'] }, 'LABEL_TEMPLATE_FIELDS_INVALID'],
    [{ fields: ['itemCode', 'itemCode'] }, 'LABEL_TEMPLATE_FIELDS_INVALID'],
    [{ fontSize: 'huge' }, 'LABEL_TEMPLATE_FONT_INVALID'],
  ];
  for (const [overrides, reason] of cases) {
    const response = await admin.fetch('/label-templates', write({
      name: unique('校验'),
      widthMm: 100,
      heightMm: 50,
      fields: ['itemCode'],
      ...overrides,
    }));
    expect(response.status, `${reason} 的状态`).toBe(422);
    const body = await jsonOf(response);
    expect(body.error?.reason ?? `expected ${reason}`).toBe(reason);
  }

  const missing = await admin.fetch(
    `/label-templates/${encodeURIComponent('no-such-template')}`,
    get(),
  );
  expect(missing.status).toBe(404);
  expect((await jsonOf(missing)).error?.reason).toBe('LABEL_TEMPLATE_NOT_FOUND');
}, TIMEOUT);

interface LogRow {
  readonly docType: string;
  readonly docId: string | null;
  readonly action: string;
  readonly changeSummary: string | null;
  readonly requestId: string;
}

test('操作记录：建 / 改 / 设默认 / 删各留一行，白名单字段带改前改后值', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const template = await createTemplate(admin, {
    name: unique('日志'),
    fields: ['itemCode', 'itemName'],
  });
  const id = String(template.id);
  await admin.fetch(
    `/label-templates/${encodeURIComponent(id)}`,
    write({ fields: ['itemName', 'itemCode'], widthMm: 90 }, 'PATCH'),
  );
  await admin.fetch(
    `/label-templates/${encodeURIComponent(id)}/default`,
    write(),
  );
  // 先把默认改到另一条，再删这一条。
  const other = await createTemplate(admin, { name: unique('另一') });
  await admin.fetch(
    `/label-templates/${encodeURIComponent(String(other.id))}/default`,
    write(),
  );
  const removed = await admin.fetch(
    `/label-templates/${encodeURIComponent(id)}`,
    { method: 'DELETE', headers: { origin: ORIGIN } },
  );
  expect(removed.status).toBe(204);

  const rows = (await connection.query
    .selectFrom('operationLogs')
    .selectAll()
    .where('docType', '=', 'labelTemplate')
    .where('docId', '=', id)
    .execute()) as unknown as LogRow[];
  const actions = rows.map((row) => row.action).sort();
  expect(actions).toEqual(['create', 'delete', 'setDefault', 'update']);
  for (const row of rows) expect(row.requestId.length).toBeGreaterThan(0);

  const update = rows.find((row) => row.action === 'update');
  const summary = JSON.parse(update?.changeSummary ?? '{}') as {
    changed?: readonly { field: string; before?: unknown; after?: unknown }[];
  };
  expect(summary.changed).toEqual(expect.arrayContaining([
    { field: 'fields', before: ['itemCode', 'itemName'], after: ['itemName', 'itemCode'] },
    { field: 'widthMm', before: 100, after: 90 },
  ]));
  // 建单人不进日志白名单。
  const create = rows.find((row) => row.action === 'create');
  expect(create?.changeSummary ?? '').not.toContain('createdById');
}, TIMEOUT);
