// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { expect } from 'vitest';

import { get, unique } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';
import {
  CONTACT_RECORD_TARGETS,
  persistContactRecordGrants,
} from '../../database/main/seeds/202611300013_seed_contact_record_grants.js';
import { markGrantRevoked } from '../../server/grant-revocation-ledger.js';

/**
 * 复刻补齐（客户经营与销售 第 3 条）：联系记录的授权与种子幂等。
 *
 * 五个端点只给持 customerContactRecords.view / create 的会话；先授权后校验，
 * 所以空请求体也是 403，不从 400/404 里探出规则码或记录是否存在。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R071-contact-authz-123!';
const ORIGIN = 'http://localhost';
const TIMEOUT = 30_000;

const makeUser = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  roles: readonly string[],
): Promise<TestSession> => {
  const username = unique(prefix);
  const created = await admin.fetch('/users', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify({
      name: username,
      username,
      email: `${username.toLowerCase()}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [...roles] },
    }),
  });
  expect(created.status).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
};

const ENDPOINTS = [
  '/customers/any-id/contact-records?page=1&pageSize=20',
  '/customer-contact-records?range=today&page=1&pageSize=20',
  '/customers/follow-ups?type=planned&page=1&pageSize=20',
  '/customer-contact-records/report?page=1&pageSize=20',
] as const;

test('第 3 条授权：采购 / 仓库 / 员工 / 普通成员调五个端点都 403，空请求体也只到 403', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const outsiders = [] as TestSession[];
  for (const role of ['purchase', 'warehouse', 'staff', 'member'] as const) {
    outsiders.push(await makeUser(admin, testApp, `r071c${role}`, [role]));
  }
  for (const session of outsiders) {
    for (const path of ENDPOINTS) {
      expect((await session.fetch(path, get())).status).toBe(403);
    }
    // 带非法内容的 POST 也先 403：授权在参数校验之前。
    const post = await session.fetch('/customers/any-id/contact-records', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({}),
    });
    expect(post.status).toBe(403);
  }

  const sales = await makeUser(admin, testApp, 'r071csales', ['sales']);
  expect((await sales.fetch(ENDPOINTS[1], get())).status).toBe(200);
}, TIMEOUT);

test('第 3 条种子幂等：首跑补授权，重跑不写；撤销账本里撤掉的动作不补回', async ({
  connection,
}) => {
  const rowOf = async () =>
    (await connection.query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', 'sales')
      .executeTakeFirst())!;
  const grantsNow = (value: unknown): PermissionGrant[] =>
    JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as PermissionGrant[];
  const ourGrant = (list: readonly PermissionGrant[], id: string, type = 'composite') =>
    list.filter(
      (grant) => grant.resource.type === type && grant.resource.id === id,
    );

  // 先撤掉本片四条（模拟未升级环境），再让种子补。
  const stored = grantsNow((await rowOf()).grants);
  const stripped = stored.filter(
    (grant) =>
      !(grant.resource.type === 'composite' && grant.resource.id === 'customerContactRecords') &&
      !(grant.resource.type === 'page' &&
        ['customerContacts', 'contactRecordReports', 'followUps'].includes(grant.resource.id)),
  );
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(stripped), updatedAt: new Date() })
    .where('key', '=', 'sales')
    .execute();

  expect(await persistContactRecordGrants(connection.query)).toEqual({
    granted: [...CONTACT_RECORD_TARGETS], skipped: [],
  });
  const afterFirst = grantsNow((await rowOf()).grants);
  expect(ourGrant(afterFirst, 'customerContactRecords')).toHaveLength(1);
  expect(ourGrant(afterFirst, 'customerContacts', 'page')).toHaveLength(1);

  expect(await persistContactRecordGrants(connection.query)).toEqual({
    granted: [], skipped: [...CONTACT_RECORD_TARGETS],
  });

  // 撤销账本记下 customerContacts.access，并把它从授权里删掉：重跑跳过、不补回。
  await markGrantRevoked(connection.query, 'sales', 'customerContacts', 'access');
  const withRevoked = grantsNow((await rowOf()).grants).filter(
    (grant) => !(grant.resource.type === 'page' && grant.resource.id === 'customerContacts'),
  );
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(withRevoked), updatedAt: new Date() })
    .where('key', '=', 'sales')
    .execute();
  expect(await persistContactRecordGrants(connection.query)).toEqual({
    granted: [], skipped: [...CONTACT_RECORD_TARGETS],
  });
  expect(ourGrant(grantsNow((await rowOf()).grants), 'customerContacts', 'page')).toHaveLength(0);
}, TIMEOUT);
