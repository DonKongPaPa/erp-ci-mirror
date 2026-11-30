// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';
import {
  BIZ_DICT_TYPES,
  bizDictReaderToken,
} from '../../server/providers/biz-dict.js';

/**
 * R-072：客户相关九类字典的读要同时持有客户档案的读授权（customers.view）。
 * 只有字典读授权的角色（采购、仓管、财务）读这九类 403，读其它类型照常；
 * 销售与 root 照常。真 Postgres。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R072-cust-types-123!';
const unique = (prefix: string): string =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10)}`;
const write = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const get = (): RequestInit => ({ method: 'GET' });

/** 设计点名的九类：客户档案字段的下拉来源。 */
const CUSTOMER_TYPES = [
  'customer_source',
  'company_scale',
  'customer_tag',
  'social_media_type',
  'decision_role',
  'contact_method',
  'trade_type',
  'customer_level',
  'follow_up_status',
] as const;
/** 不属于客户档案的类型，读口径不变。 */
const OTHER_TYPES = BIZ_DICT_TYPES.filter(
  (dictType): dictType is Exclude<(typeof BIZ_DICT_TYPES)[number], (typeof CUSTOMER_TYPES)[number]> =>
    !(CUSTOMER_TYPES as readonly string[]).includes(dictType),
);

interface Row {
  [key: string]: unknown;
}
const jsonOf = async (response: Response): Promise<Row & { error?: { reason: string } }> =>
  (await response.json()) as Row & { error?: { reason: string } };

type TestApp = Parameters<typeof signIn>[0];

async function makeUser(
  admin: TestSession,
  testApp: TestApp,
  prefix: string,
  roles: readonly string[],
): Promise<TestSession> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [...roles] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

const entriesPath = (dictType: string): string =>
  `/biz-dict/entries?dictType=${dictType}`;

test('只有字典读授权的角色：九类客户相关类型 403，其它类型照常', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const codes = new Map<string, string>();
  for (const dictType of CUSTOMER_TYPES) {
    const code = unique('CT');
    codes.set(dictType, code);
    const created = await admin.fetch(
      '/biz-dict/entries',
      write({ dictType, code, name: '编造取值' }),
    );
    expect(created.status, `建取值失败：${await created.clone().text()}`).toBe(201);
  }
  const settlementCode = unique('ST');
  const settlement = await admin.fetch(
    '/biz-dict/entries',
    write({ dictType: 'settlement', code: settlementCode, name: '编造取值' }),
  );
  expect(settlement.status).toBe(201);

  // 采购、仓管、财务：seed 只给 bizDict.view，不给 customers.view。
  // 采购跑全量；仓管、财务各抽一类，三种读法只在采购上走一遍。
  const readOnly: readonly [string, readonly string[]][] = [
    ['purchase', [...CUSTOMER_TYPES]],
    ['warehouse', ['customer_source', 'contact_method', 'customer_level']],
    ['finance', ['company_scale', 'customer_tag', 'trade_type', 'follow_up_status']],
  ];
  for (const [role, types] of readOnly) {
    const session = await makeUser(admin, testApp, `r072${role}`, [role]);

    for (const dictType of types) {
      const code = codes.get(dictType)!;
      // 默认、按码搜、含停用三种读法都挡在授权上，不靠「库里恰好没有值」。
      for (const path of role === 'purchase'
        ? [
            entriesPath(dictType),
            `/biz-dict/entries?dictType=${dictType}&q=${code}`,
            `/biz-dict/entries?dictType=${dictType}&status=all`,
          ]
        : [entriesPath(dictType)]) {
        const response = await session.fetch(path, get());
        expect(response.status, `${role} 读 ${path} 应被拒`).toBe(403);
        expect((await jsonOf(response)).items, `${role} 读 ${path} 不该回任何取值`).toBeUndefined();
      }
    }

    if (role !== 'purchase') continue;
    for (const dictType of OTHER_TYPES) {
      const response = await session.fetch(entriesPath(dictType), get());
      expect(response.status, `${role} 读 ${dictType} 应可读`).toBe(200);
    }
    const other = await jsonOf(
      await session.fetch(
        `/biz-dict/entries?dictType=settlement&q=${settlementCode}`,
        get(),
      ),
    );
    expect((other.items as Row[]).map((row) => row.code)).toEqual([settlementCode]);
  }
});

test('销售（有 customers.view）与 root：九类照常读到取值', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const sales = await makeUser(admin, testApp, 'r072sales', ['sales']);

  for (const dictType of CUSTOMER_TYPES) {
    const code = unique('CT');
    const created = await admin.fetch(
      '/biz-dict/entries',
      write({ dictType, code, name: '编造取值' }),
    );
    expect(created.status, `建取值失败：${await created.clone().text()}`).toBe(201);

    for (const [who, session] of [['root', admin], ['sales', sales]] as const) {
      const response = await session.fetch(
        `/biz-dict/entries?dictType=${dictType}&q=${code}`,
        get(),
      );
      expect(response.status, `${who} 读 ${dictType} 应可读`).toBe(200);
      const rows = (await jsonOf(response)).items as Row[];
      expect(rows.map((row) => row.code), `${who} 读 ${dictType}`).toEqual([code]);
    }
  }
});

test('先授权后读内容：没有 customers.view 时取数服务不被调用', async ({ app, testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const buyer = await makeUser(admin, testApp, 'r072probe', ['purchase']);
  const dictionary = app.container.resolve(bizDictReaderToken);
  const listSpy = vi.spyOn(dictionary, 'list');
  try {
    expect((await buyer.fetch(entriesPath('customer_source'), get())).status).toBe(403);
    expect(listSpy, '无 customers.view 时不应读字典取值').not.toHaveBeenCalled();
    expect((await buyer.fetch(entriesPath('settlement'), get())).status).toBe(200);
    expect(listSpy).toHaveBeenCalledTimes(1);
  } finally {
    listSpy.mockRestore();
  }
});
