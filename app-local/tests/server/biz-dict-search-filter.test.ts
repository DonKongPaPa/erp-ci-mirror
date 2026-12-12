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
 * 整版重做：字典取值混在一张表里，分组是筛选而不是页签；搜索是 R-101 的模糊语义
 * （trim、切词、每词包含、多词同时满足），`code` / `name` / `description` 都参与。
 * 真 Postgres，断言全部从端点读回，不靠「库里恰好没有别的行」。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const ORIGIN = 'http://localhost';
const unique = (prefix: string): string =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
const write = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});

interface Row {
  [key: string]: unknown;
}
const jsonOf = async (response: Response): Promise<Row> =>
  (await response.json()) as Row;

async function createEntry(session: TestSession, body: Row): Promise<Row> {
  const response = await session.fetch('/biz-dict/entries', write(body));
  expect(response.status, `建取值失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

/** 不传 dictType 就是混列；可选 q、status。 */
async function listEntries(
  session: TestSession,
  query: Readonly<Record<string, string>> = {},
): Promise<Row> {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) search.set(key, value);
  const response = await session.fetch(
    `/biz-dict/entries?${search.toString()}`,
    { method: 'GET' },
  );
  expect(response.status, `读字典失败：${await response.clone().text()}`).toBe(200);
  return await jsonOf(response);
}

const codesOf = (body: Row): string[] =>
  ((body.items as Row[] | undefined) ?? []).map((row) => String(row.code));

test('默认混列所有分组，选一个 dictType 只看这一组', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const rateCode = unique('RATE');
  const projectCode = unique('PROJ');
  await createEntry(admin, {
    dictType: 'tax_rate', code: rateCode, name: '税率取值', rate: 13,
  });
  await createEntry(admin, {
    dictType: 'project', code: projectCode, name: '项目取值',
    startDate: '2026-01-01', endDate: '2026-12-31',
  });

  // 默认页大小 20 会被已有系统默认清单（company_scale / contact_method /
  // decision_role / social_media_type 共 29 条）吃满，新的 rate / project 条目
  // 落在第二页；本用例要验的是「混列不打 dictType 时两条都在其中」，
  // 所以显式取到路由允许的最大页（100），仍是混列、不分组。
  const all = await listEntries(admin, { pageSize: '100' });
  const allCodes = codesOf(all);
  expect(allCodes).toContain(rateCode);
  expect(allCodes).toContain(projectCode);
  // 混列时按分组排，同组再按 sort / code；每条都回自己的 dictType。
  const rows = (all.items as Row[]).filter((row) =>
    [rateCode, projectCode].includes(String(row.code)),
  );
  expect(rows.map((row) => row.dictType)).toEqual(['project', 'tax_rate']);

  const filtered = await listEntries(admin, { dictType: 'tax_rate' });
  expect(codesOf(filtered)).toEqual([rateCode]);
  const projects = await listEntries(admin, { dictType: 'project' });
  expect(codesOf(projects)).toEqual([projectCode]);
});

test('模糊搜索：码、名称、描述都参与；词与词同时满足；不分大小写', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const suffix = unique('FZ');
  const rateCode = `${suffix}-RATE`;
  const projectCode = `${suffix}-PROJ`;
  await createEntry(admin, {
    dictType: 'tax_rate', code: rateCode, name: '优惠税率', rate: 6,
  });
  await createEntry(admin, {
    dictType: 'project', code: projectCode, name: '华东试点项目',
    description: '钢板 首年返点', startDate: '2026-01-01', endDate: '2026-12-31',
  });

  // 码的子串、大小写不敏感。
  expect(codesOf(await listEntries(admin, {
    q: suffix.toLowerCase().slice(0, 6),
  }))).toEqual(expect.arrayContaining([rateCode, projectCode]));

  // 只在描述里出现的词：只搜 code/name 的实现这里会零命中。
  expect(codesOf(await listEntries(admin, { q: '返点' }))).toEqual([projectCode]);

  // 多个词，分别命中名称与描述（R-101 第 3 条），整串子串回退不该把它们找回来。
  expect(codesOf(await listEntries(admin, { q: '华东 钢板' }))).toEqual([projectCode]);
  expect(codesOf(await listEntries(admin, { q: '华东钢板' }))).toEqual([]);

  // 名称的子串，不是整串精确。
  expect(codesOf(await listEntries(admin, { q: '试点' }))).toEqual([projectCode]);
  expect(codesOf(await listEntries(admin, { q: '不存在的词' }))).toEqual([]);

  // 分组筛选与搜索取「且」。
  expect(codesOf(await listEntries(admin, { dictType: 'tax_rate', q: '返点' }))).toEqual([]);
});
