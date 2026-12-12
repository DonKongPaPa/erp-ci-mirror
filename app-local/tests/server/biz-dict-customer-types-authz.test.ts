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
 * 2026-12-07 裁决：社媒类型 / 决策角色是客户与供应商联系人的通用枚举，
 * `customers.view` 或 `suppliers.view` 任一即可；其余七类口径不变。
 * 只有字典读授权的角色（采购、仓管、财务）读客户专属七类 403，读其它类型照常；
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
/** 2026-12-07 裁决：两类通用联系人枚举，suppliers.view 也可读。 */
const PARTY_CONTACT_TYPES = ['social_media_type', 'decision_role'] as const;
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

test('只有字典读授权的角色：联系人通用枚举可读，其余七类客户字典 403，其它类型照常', async ({
  testApp,
}) => {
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

  // 采购只有 bizDict.view 与 suppliers.view，没有 customers.view。
  // 通用枚举（社媒类型 / 决策角色）三种读法都应可读；其余七类三种读法都应 403。
  const purchase = await makeUser(admin, testApp, 'r072purchase', ['purchase']);
  for (const dictType of CUSTOMER_TYPES) {
    const code = codes.get(dictType)!;
    const shared = (PARTY_CONTACT_TYPES as readonly string[]).includes(dictType);
    for (const path of [
      entriesPath(dictType),
      `/biz-dict/entries?dictType=${dictType}&q=${code}`,
      `/biz-dict/entries?dictType=${dictType}&status=all`,
    ]) {
      const response = await purchase.fetch(path, get());
      if (shared) {
        expect(response.status, `purchase 读 ${path} 应可读`).toBe(200);
        expect(
          (await jsonOf(response)).items as Row[],
          `purchase 读 ${path} 应回取值`,
        ).toContainEqual(expect.objectContaining({ code }));
      } else {
        expect(response.status, `purchase 读 ${path} 应被拒`).toBe(403);
        expect(
          (await jsonOf(response)).items,
          `purchase 读 ${path} 不该回任何取值`,
        ).toBeUndefined();
      }
    }
  }

  // 仓管、财务既没有 customers.view 也没有 suppliers.view：通用枚举也读不到。
  const readOnly: readonly [string, readonly string[]][] = [
    [
      'warehouse',
      ['customer_source', 'contact_method', 'customer_level', ...PARTY_CONTACT_TYPES],
    ],
    [
      'finance',
      ['company_scale', 'customer_tag', 'trade_type', 'follow_up_status', ...PARTY_CONTACT_TYPES],
    ],
  ];
  for (const [role, types] of readOnly) {
    const session = await makeUser(admin, testApp, `r072${role}`, [role]);
    for (const dictType of types) {
      const response = await session.fetch(entriesPath(dictType), get());
      expect(response.status, `${role} 读 ${dictType} 应被拒`).toBe(403);
      expect((await jsonOf(response)).items, `${role} 读 ${dictType} 不该回任何取值`)
        .toBeUndefined();
    }
  }

  // 采购读其它类型照常，按码搜也照常。
  for (const dictType of OTHER_TYPES) {
    const response = await purchase.fetch(entriesPath(dictType), get());
    expect(response.status, `purchase 读 ${dictType} 应可读`).toBe(200);
  }
  const other = await jsonOf(
    await purchase.fetch(
      `/biz-dict/entries?dictType=settlement&q=${settlementCode}`,
      get(),
    ),
  );
  expect((other.items as Row[]).map((row) => row.code)).toEqual([settlementCode]);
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

test('先授权后读内容：不允许的类型不读字典；通用枚举经 suppliers.view 授权后才读', async ({
  app,
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const buyer = await makeUser(admin, testApp, 'r072probe', ['purchase']);
  const dictionary = app.container.resolve(bizDictReaderToken);
  const listSpy = vi.spyOn(dictionary, 'list');
  try {
    expect((await buyer.fetch(entriesPath('customer_source'), get())).status).toBe(403);
    expect(listSpy, '无读授权时不应读字典取值').not.toHaveBeenCalled();
    // 联系人通用枚举：customers.view 被拒后由 suppliers.view 放行，先授权后读。
    expect((await buyer.fetch(entriesPath('social_media_type'), get())).status).toBe(200);
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect((await buyer.fetch(entriesPath('settlement'), get())).status).toBe(200);
    expect(listSpy).toHaveBeenCalledTimes(2);
  } finally {
    listSpy.mockRestore();
  }
});

test('混列（不带 dictType）：没有 customers.view 的采购只读不到客户专属七类，通用枚举照常', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const buyer = await makeUser(admin, testApp, 'r072mixed', ['purchase']);
  const customerCode = unique('CT');
  const settlementCode = unique('ST');
  const socialCode = unique('SM');
  const decisionCode = unique('DR');
  for (const [dictType, code] of [
    ['customer_source', customerCode],
    ['settlement', settlementCode],
    ['social_media_type', socialCode],
    ['decision_role', decisionCode],
  ] as const) {
    const created = await admin.fetch(
      '/biz-dict/entries',
      write({ dictType, code, name: '编造取值' }),
    );
    expect(created.status, `建取值失败：${await created.clone().text()}`).toBe(201);
  }

  // 用 q 收窄，避开分页；剔除靠的是授权而不是页码。
  const buyerCustomer = await jsonOf(
    await buyer.fetch(`/biz-dict/entries?q=${customerCode}`, get()),
  );
  expect(buyerCustomer.items).toEqual([]);
  const buyerOther = await jsonOf(
    await buyer.fetch(`/biz-dict/entries?q=${settlementCode}`, get()),
  );
  expect((buyerOther.items as Row[]).map((row) => row.code)).toEqual([settlementCode]);
  for (const [dictType, code] of [
    ['social_media_type', socialCode],
    ['decision_role', decisionCode],
  ] as const) {
    const shared = await jsonOf(
      await buyer.fetch(`/biz-dict/entries?q=${code}`, get()),
    );
    expect((shared.items as Row[]).map((row) => row.code), `混列读 ${dictType}`)
      .toEqual([code]);
  }

  const sales = await makeUser(admin, testApp, 'r072mixedsales', ['sales']);
  const salesCustomer = await jsonOf(
    await sales.fetch(`/biz-dict/entries?q=${customerCode}`, get()),
  );
  expect((salesCustomer.items as Row[]).map((row) => row.code)).toEqual([customerCode]);
  const salesShared = await jsonOf(
    await sales.fetch(`/biz-dict/entries?q=${socialCode}`, get()),
  );
  expect((salesShared.items as Row[]).map((row) => row.code)).toEqual([socialCode]);
});
