// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { expect } from 'vitest';

import {
  CUSTOMER_DICT_VALUE_SEED,
  persistCustomerDictValues,
} from '../../database/main/seeds/202612070001_seed_customer_dict_values.js';
import {
  CONTACT_DICT_DEFAULT_SEED,
  persistContactDictDefaults,
} from '../../database/main/seeds/202612070002_seed_contact_dict_defaults.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * P0：客户联系人表单里两类有据的字典值（贸易类型内贸 / 外贸、跟进状态成交）。
 * 种子幂等：重跑不写，已有的名字与状态一个字不改，停用的不补回。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const keysOf = (
  rows: readonly { readonly dictType: string; readonly code: string }[],
): string[] => rows.map((row) => `${row.dictType}:${row.code}`);

test('P0：贸易类型与跟进状态的种子只加缺的，重跑不写、不改已有', async ({
  connection,
}) => {
  await connection.query.deleteFrom('bizDictEntries')
    .where('dictType', 'in', ['trade_type', 'follow_up_status'])
    .execute();

  const first = await persistCustomerDictValues(connection.query);
  expect(first.inserted).toEqual(keysOf(CUSTOMER_DICT_VALUE_SEED));
  expect(first.skipped).toEqual([]);

  const seeded = await connection.query.selectFrom('bizDictEntries')
    .select(['dictType', 'code', 'name', 'status'])
    .where('dictType', 'in', ['trade_type', 'follow_up_status'])
    .orderBy('dictType')
    .orderBy('code')
    .execute();
  expect(seeded).toEqual([
    { dictType: 'follow_up_status', code: 'DEAL_CLOSED', name: '成交', status: 'active' },
    { dictType: 'trade_type', code: 'DOMESTIC_TRADE', name: '内贸', status: 'active' },
    { dictType: 'trade_type', code: 'FOREIGN_TRADE', name: '外贸', status: 'active' },
  ]);

  // 用户改过的名字不能被覆盖；已停用的项不能被补回 active。
  await connection.query.updateTable('bizDictEntries')
    .set({ name: '用户自己改的名字', status: 'inactive' })
    .where('dictType', '=', 'trade_type')
    .where('code', '=', 'DOMESTIC_TRADE')
    .execute();
  const second = await persistCustomerDictValues(connection.query);
  expect(second.inserted).toEqual([]);
  expect(second.skipped).toEqual(keysOf(CUSTOMER_DICT_VALUE_SEED));
  const kept = await connection.query.selectFrom('bizDictEntries')
    .select(['name', 'status'])
    .where('dictType', '=', 'trade_type')
    .where('code', '=', 'DOMESTIC_TRADE')
    .executeTakeFirstOrThrow();
  expect(kept).toMatchObject({ name: '用户自己改的名字', status: 'inactive' });
});

/**
 * P0（2026-12-07）：客户/供应商联系人表单的四本系统默认清单。
 * 出处：raw/项目决策/2026-11-27-调研-百卓轻云的功能清单（复刻用）.md:750「系统默认清单」。
 * 客户来源 / 客户标签 / 图纸类型 / 文档类型原文是「暂无数据」，不在这里补。
 */
const CONTACT_DEFAULT_TYPES = [
  'social_media_type', 'decision_role', 'company_scale', 'contact_method',
] as const;

/** 条数与名字逐字钉住证据，不从种子常量推导，种子写错也能被这条测试抓住。 */
const EXPECTED_COUNTS: Readonly<Record<string, number>> = {
  social_media_type: 12,
  decision_role: 5,
  company_scale: 6,
  contact_method: 6,
};
const EXPECTED_NAMES: Readonly<Record<string, readonly string[]>> = {
  social_media_type: [
    '微信', 'QQ', 'WhatsApp', 'Facebook', 'Instagram', 'YouTube',
    'Telegram', 'Twitter', 'LinkedIn', 'Tiktok', '钉钉', '旺旺',
  ],
  decision_role: ['最终审核人', '业务决策人', '技术决策人', '业务执行人', '潜在影响人'],
  company_scale: ['1-5人', '6-10人', '11-50人', '51-100人', '101-500人', '500人以上'],
  contact_method: ['电话', '微信', 'QQ', '在线会议', '邮件', '短信'],
};

test('P0：四本系统默认清单首次插入 29 条，重跑全 skip，用户改名与停用不被覆盖', async ({
  connection,
}) => {
  await connection.query.deleteFrom('bizDictEntries')
    .where('dictType', 'in', [...CONTACT_DEFAULT_TYPES])
    .execute();

  const first = await persistContactDictDefaults(connection.query);
  expect(first.inserted).toEqual(keysOf(CONTACT_DICT_DEFAULT_SEED));
  expect(first.inserted).toHaveLength(29);
  expect(first.skipped).toEqual([]);

  const seeded = await connection.query.selectFrom('bizDictEntries')
    .select(['dictType', 'code', 'name', 'status'])
    .where('dictType', 'in', [...CONTACT_DEFAULT_TYPES])
    .orderBy('dictType')
    .orderBy('code')
    .execute();
  for (const dictType of CONTACT_DEFAULT_TYPES) {
    const ofType = seeded.filter((row) => row.dictType === dictType);
    expect(ofType, `${dictType} 的条数`).toHaveLength(EXPECTED_COUNTS[dictType]!);
    expect(
      ofType.map((row) => row.name).sort(),
      `${dictType} 的清单与证据不一致`,
    ).toEqual([...EXPECTED_NAMES[dictType]!].sort());
    expect(ofType.every((row) => row.status === 'active')).toBe(true);
  }

  const second = await persistContactDictDefaults(connection.query);
  expect(second.inserted).toEqual([]);
  expect(second.skipped).toEqual(keysOf(CONTACT_DICT_DEFAULT_SEED));
  expect(await connection.query.selectFrom('bizDictEntries')
    .select('id')
    .where('dictType', 'in', [...CONTACT_DEFAULT_TYPES])
    .execute()).toHaveLength(29);

  // 用户改过的名字与停用状态不能被种子覆盖；按 (dictType, code) 判重后整条跳过。
  await connection.query.updateTable('bizDictEntries')
    .set({ name: '用户自己改的名字', status: 'inactive' })
    .where('dictType', '=', 'social_media_type')
    .where('code', '=', 'WECHAT')
    .execute();
  const third = await persistContactDictDefaults(connection.query);
  expect(third.inserted).toEqual([]);
  expect(third.skipped).toEqual(keysOf(CONTACT_DICT_DEFAULT_SEED));
  const kept = await connection.query.selectFrom('bizDictEntries')
    .select(['name', 'status'])
    .where('dictType', '=', 'social_media_type')
    .where('code', '=', 'WECHAT')
    .executeTakeFirstOrThrow();
  expect(kept).toMatchObject({ name: '用户自己改的名字', status: 'inactive' });
});

test('P0：同名不同码也判重，用户自建的同名项不让默认清单重复插入', async ({
  connection,
}) => {
  await connection.query.deleteFrom('bizDictEntries')
    .where('dictType', 'in', [...CONTACT_DEFAULT_TYPES])
    .execute();
  const now = new Date();
  await connection.query.insertInto('bizDictEntries').values({
    id: randomUUID(),
    dictType: 'social_media_type',
    code: 'CUSTOM_WECHAT',
    name: '微信',
    rate: null,
    startDate: null,
    endDate: null,
    description: null,
    isDefault: false,
    sort: 1,
    status: 'active',
    createdById: 'seed-contact-dict-defaults-test',
    createdAt: now,
    updatedAt: now,
  }).execute();
  try {
    const report = await persistContactDictDefaults(connection.query);
    expect(report.skipped).toContain('social_media_type:WECHAT');
    expect(report.inserted).not.toContain('social_media_type:WECHAT');
    expect(report.inserted).toHaveLength(28);
    const sameName = await connection.query.selectFrom('bizDictEntries')
      .select(['code', 'name'])
      .where('dictType', '=', 'social_media_type')
      .where('name', '=', '微信')
      .execute();
    expect(sameName).toEqual([{ code: 'CUSTOM_WECHAT', name: '微信' }]);
  } finally {
    await connection.query.deleteFrom('bizDictEntries')
      .where('dictType', 'in', [...CONTACT_DEFAULT_TYPES])
      .execute();
  }
});
