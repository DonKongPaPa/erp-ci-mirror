// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-132 系统设置「公司信息」：五项都可空、存在现有 appSettings 键值存储里；
 * 只有 root 能改（读写都要 bizDict.manage），先授权后读内容，越界拒绝。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 40_000;
const PASSWORD = 'R132-company-test-123!';
const get = (): RequestInit => ({ method: 'GET' });
const EMPTY = { name: '', address: '', phone: '', bankName: '', accountNo: '' };

async function makeRoleUser(
  admin: TestSession,
  app: Parameters<typeof signIn>[0],
  role: string,
): Promise<TestSession> {
  const username = unique(`r132co${role}`);
  const created = await admin.fetch(
    '/users',
    write({
      name: username,
      username,
      email: `${username.toLowerCase()}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [role] },
    }),
  );
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(
    201,
  );
  return await signIn(app, { username, password: PASSWORD });
}

test(
  '公司信息：默认五项全空；root 可整体保存与读回；越界与空 patch 400',
  async ({ testApp, connection }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const initial = await admin.fetch('/settings/company-info', get());
    expect(initial.status, `读取失败：${await initial.clone().text()}`).toBe(
      200,
    );
    expect(await jsonOf(initial)).toEqual(EMPTY);

    const saved = await admin.fetch(
      '/settings/company-info',
      write(
        {
          name: '编造公司名称',
          address: '编造公司地址',
          phone: '555-0123',
          bankName: '编造开户行',
          accountNo: 'ACC-0009',
        },
        'PATCH',
      ),
    );
    expect(saved.status, `保存失败：${await saved.clone().text()}`).toBe(200);
    expect(await jsonOf(saved)).toEqual({
      name: '编造公司名称',
      address: '编造公司地址',
      phone: '555-0123',
      bankName: '编造开户行',
      accountNo: 'ACC-0009',
    });
    expect(
      await jsonOf(await admin.fetch('/settings/company-info', get())),
    ).toEqual({
      name: '编造公司名称',
      address: '编造公司地址',
      phone: '555-0123',
      bankName: '编造开户行',
      accountNo: 'ACC-0009',
    });

    // 部分更新只改给出的键，其余保留。
    const partial = await admin.fetch(
      '/settings/company-info',
      write({ phone: '' }, 'PATCH'),
    );
    expect(partial.status).toBe(200);
    expect(await jsonOf(partial)).toEqual({
      name: '编造公司名称',
      address: '编造公司地址',
      phone: '',
      bankName: '编造开户行',
      accountNo: 'ACC-0009',
    });

    // 全部清空也合法（五项都可空）。
    const cleared = await admin.fetch(
      '/settings/company-info',
      write(EMPTY, 'PATCH'),
    );
    expect(cleared.status).toBe(200);
    expect(await jsonOf(cleared)).toEqual(EMPTY);

    // 形状与长度挡在 body schema：空 patch 与超长都是 400，且不改值。
    const { query } = connection;
    const before = await query
      .selectFrom('appSettings')
      .selectAll()
      .where('code', '=', 'company.info')
      .executeTakeFirst();
    expect(before, '设置落 appSettings 的 company.info 键').toBeDefined();
    const empty = await admin.fetch(
      '/settings/company-info',
      write({}, 'PATCH'),
    );
    expect(empty.status).toBe(400);
    const tooLong = await admin.fetch(
      '/settings/company-info',
      write({ name: 'x'.repeat(129) }, 'PATCH'),
    );
    expect(tooLong.status).toBe(400);
    expect(
      await jsonOf(await admin.fetch('/settings/company-info', get())),
    ).toEqual(EMPTY);
  },
  TIMEOUT,
);

test(
  '公司信息只有 root 能读写：销售/仓管/员工 403 且请求体格式不对也先 403',
  async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const sales = await makeRoleUser(admin, testApp, 'sales');
    const warehouse = await makeRoleUser(admin, testApp, 'warehouse');
    const staff = await makeRoleUser(admin, testApp, 'staff');

    for (const session of [sales, warehouse, staff]) {
      const read = await session.fetch('/settings/company-info', get());
      expect(read.status).toBe(403);
      const writeAttempt = await session.fetch(
        '/settings/company-info',
        write(
          {
            name: '不该改进去',
          },
          'PATCH',
        ),
      );
      expect(writeAttempt.status).toBe(403);
      // 授权先于参数校验：非法 body 也回 403，不泄露 schema。
      const invalid = await session.fetch(
        '/settings/company-info',
        write(
          {
            name: 'x'.repeat(500),
          },
          'PATCH',
        ),
      );
      expect(invalid.status).toBe(403);
    }
    expect(
      await jsonOf(await admin.fetch('/settings/company-info', get())),
    ).toEqual(EMPTY);
  },
  TIMEOUT,
);
