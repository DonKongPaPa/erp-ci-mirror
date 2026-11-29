// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 编码查重端点（真 Postgres）：只回「可用 / 已占用」，不回占用者的任何信息；
 * 先按该资源已有的读动作授权，没有读动作的人一律 403，且响应里探不出编码是否被占用。
 * 测试数据一律编造。
 */
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const ORIGIN = 'http://localhost';
const PASSWORD = 'CA-audit-123!';
const TIMEOUT = 30_000;
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
const unique = (prefix: string) => `${prefix}${marker()}`;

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

interface Row {
  [key: string]: unknown;
}
const jsonOf = async (response: Response): Promise<Row & { error?: { reason: string } }> =>
  (await response.json()) as Row & { error?: { reason: string } };

const availability = (query: Record<string, string>): string => {
  const search = new URLSearchParams(query);
  return `/code-availability?${search.toString()}`;
};

async function makeOutsider(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
): Promise<TestSession> {
  const username = unique('caout');
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [] },
  }));
  expect(created.status, `建无角色用户失败：${await created.clone().text()}`).toBe(201);
  const userId = String(((await jsonOf(created)).data as Row).id);
  // 新用户默认带 staff 权限集，而 staff 有 shifts.view：要真正「没有读动作」就得先摘掉它。
  const authz = testApp.application.container.resolve(authorizationToken);
  for (const assignment of await authz.permissionSets.listAssignments('staff')) {
    if (assignment.subject.type === 'user' && assignment.subject.id === userId) {
      await authz.permissionSets.revoke(assignment.id);
    }
  }
  return await signIn(testApp, { username, password: PASSWORD });
}

/** 五类各建一条占用记录，返回查重需要的 type、编码、排除自己的值与额外参数。 */
async function seedTaken(
  admin: TestSession,
): Promise<readonly { readonly type: string; readonly code: string; readonly excludeId: string; readonly extra?: Record<string, string> }[]> {
  const cases: { type: string; code: string; excludeId: string; extra?: Record<string, string> }[] = [];

  const warehouseCode = unique('CAWH');
  const warehouse = await jsonOf(await admin.fetch('/warehouses', write({ code: warehouseCode, name: '样例仓' })));
  cases.push({ type: 'warehouse', code: warehouseCode, excludeId: String(warehouse.id) });

  const shiftCode = unique('CAS');
  const shift = await jsonOf(await admin.fetch('/shifts', write({
    id: shiftCode, title: '样例班次', startMinute: 480, endMinute: 1020,
  })));
  cases.push({ type: 'shift', code: shiftCode, excludeId: String(shift.id ?? shiftCode) });

  const unitCode = unique('CAU');
  await admin.fetch('/units', write({ code: unitCode, name: '样例单位', decimals: 0 }));
  cases.push({ type: 'unit', code: unitCode, excludeId: unitCode });

  const categoryCode = unique('CAC');
  const category = await jsonOf(await admin.fetch('/item-categories', write({
    id: randomUUID(), code: categoryCode, name: '样例分类', parentId: null,
  })));
  cases.push({ type: 'category', code: categoryCode, excludeId: String(category.id) });

  const dictCode = unique('CAD');
  const entry = await jsonOf(await admin.fetch('/biz-dict/entries', write({
    dictType: 'settlement', code: dictCode, name: '样例条目',
  })));
  cases.push({
    type: 'bizDictEntry', code: dictCode, excludeId: String(entry.id),
    extra: { dictType: 'settlement' },
  });

  return cases;
}

test('编码被占用回「已占用」，未占用回「可用」，且响应只有 available 一列', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const cases = await seedTaken(admin);

  for (const item of cases) {
    const taken = await admin.fetch(availability({ type: item.type, code: item.code, ...item.extra }), get());
    expect(taken.status, `${item.type} 占用查询应成功`).toBe(200);
    const body = await jsonOf(taken);
    expect(Object.keys(body), `${item.type} 不回占用者的任何信息`).toEqual(['available']);
    expect(body.available, `${item.type} 已占用`).toBe(false);

    const free = await admin.fetch(
      availability({ type: item.type, code: unique('CAF'), ...item.extra }),
      get(),
    );
    expect(free.status, `${item.type} 可用查询应成功`).toBe(200);
    expect((await jsonOf(free)).available, `${item.type} 可用`).toBe(true);
  }
}, TIMEOUT);

test('编辑时排除自己：排除后原编码判为可用，但别人占用仍判为已占用', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const cases = await seedTaken(admin);

  for (const item of cases) {
    const self = await admin.fetch(
      availability({ type: item.type, code: item.code, excludeId: item.excludeId, ...item.extra }),
      get(),
    );
    expect(self.status, `${item.type} 排除自己应成功`).toBe(200);
    expect((await jsonOf(self)).available, `${item.type} 排除自己应可用`).toBe(true);

    const other = await admin.fetch(
      availability({ type: item.type, code: item.code, excludeId: unique('CAX'), ...item.extra }),
      get(),
    );
    expect((await jsonOf(other)).available, `${item.type} 别人占用仍已占用`).toBe(false);
  }
}, TIMEOUT);

test('没有读动作的人 403，响应里探不出编码是否被占用（含先授权后查）', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const cases = await seedTaken(admin);
  const outsider = await makeOutsider(admin, testApp);

  for (const item of cases) {
    const takenResponse = await outsider.fetch(
      availability({ type: item.type, code: item.code, ...item.extra }),
      get(),
    );
    const takenBody = await jsonOf(takenResponse);
    expect(takenResponse.status, `${item.type} 无读动作应 403`).toBe(403);
    const text = JSON.stringify(takenBody);
    expect(text, `${item.type} 403 不透露是否占用`).not.toContain('available');
    expect(text, `${item.type} 403 不回显编码`).not.toContain(item.code);

    const freeResponse = await outsider.fetch(
      availability({ type: item.type, code: unique('CAF'), ...item.extra }),
      get(),
    );
    const freeBody = await jsonOf(freeResponse);
    expect(freeResponse.status, `${item.type} 可用编码同样 403`).toBe(403);
    // 占用与可用两种请求的拒绝理由同形（每次请求的 requestId 是动态的，不比它），
    // 探不出编码是否被占用。
    expect(freeBody.error?.reason, `${item.type} 拒绝理由同形`).toBe(
      takenBody.error?.reason,
    );
    expect(freeBody.error?.message, `${item.type} 拒绝消息同形`).toBe(
      takenBody.error?.message,
    );
    expect(JSON.stringify(freeBody), `${item.type} 可用编码也不回显编码`).not.toContain(
      item.code,
    );
  }

  // 业务上不完整的请求（字典条目缺 dictType）也是先 403，不先回 400。
  const incomplete = await outsider.fetch(
    availability({ type: 'bizDictEntry', code: unique('CAD') }),
    get(),
  );
  expect(incomplete.status).toBe(403);
  expect(JSON.stringify(await jsonOf(incomplete))).not.toContain('available');
}, TIMEOUT);
