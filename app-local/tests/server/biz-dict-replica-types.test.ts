// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { DEFAULT_ADMIN_CREDENTIALS, signIn } from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { BIZ_DICT_TYPES } from '../../server/providers/biz-dict.js';
import { createAppTest } from '../helpers/test-app.js';
import { get, jsonOf, write, type Row } from '../helpers/orders.js';

/**
 * 复刻补齐第 5、6 条：分类管理 9 类 + 收支/订单选项 4 类字典结构。
 * 只建结构不录值（R071-04）；测试取值一律编造，不进仓库。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const unique = (prefix: string) => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;

const NEW_TYPES = [
  'bom_group', 'customer_source', 'company_scale', 'customer_tag',
  'social_media_type', 'decision_role', 'contact_method', 'drawing_type',
  'document_type', 'payment_method', 'purchase_payer', 'sales_party',
  'delivery_address',
] as const;

test('33 个类型可读且标签非空，#618 的 13 个新类型均在其中', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const response = await admin.fetch('/biz-dict/types', get());
  expect(response.status).toBe(200);
  const body = await jsonOf(response);
  expect((body.items as Row[]).map((row) => row.dictType)).toEqual([...BIZ_DICT_TYPES]);
  // 28 = #618/#622/R-070 的存量；RS-SET-017（R-072 复刻补齐第三批）再补订单选项五类。
  expect(BIZ_DICT_TYPES).toHaveLength(33);
  for (const type of NEW_TYPES) expect(BIZ_DICT_TYPES).toContain(type);
  // R-070 第三批复刻：质检项与质检清单只建结构，类型必须在白名单里。
  expect(BIZ_DICT_TYPES).toEqual(expect.arrayContaining(['quality_item', 'quality_checklist']));
  for (const row of body.items as Row[]) {
    expect(String(row.label).length, `${String(row.dictType)} 的标签不能为空`).toBeGreaterThan(0);
    expect(String(row.label), `${String(row.dictType)} 的标签不能只是码`).not.toBe(row.dictType);
  }
}, TIMEOUT);

test('新类型能建能读，且不适用字段仍被拒绝', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const code = unique('BOM');
  const created = await admin.fetch('/biz-dict/entries', write({
    dictType: 'bom_group', code, name: 'Sample BOM group', sort: 3,
  }));
  expect(created.status, `建新类型取值失败：${await created.clone().text()}`).toBe(201);
  const row = await jsonOf(created);
  expect(row.dictType).toBe('bom_group');
  expect(row.code).toBe(code);
  expect(row.status).toBe('active');

  const read = await jsonOf(await admin.fetch(`/biz-dict/entries?dictType=bom_group&q=${code}`, get()));
  expect((read.items as Row[]).map((one) => one.code)).toContain(code);

  const rejected = await admin.fetch('/biz-dict/entries', write({
    dictType: 'payment_method', code: unique('PM'), name: 'Sample method', rate: 13,
  }));
  expect(rejected.status).toBe(422);
  expect((await jsonOf(rejected)).error?.reason).toBe('DICT_FIELD_NOT_APPLICABLE');
}, TIMEOUT);

/** 本片新增：报销类型（RS-SET-014 第 4 类）与 R-096 设计里有、#618 未收的三个往来类型。 */
const ADDED_TYPES = [
  ['reimbursement_type', /报销类型|Reimbursement type/u],
  ['trade_type', /贸易类型|Trade type/u],
  ['customer_level', /客户级别|Customer level/u],
  ['follow_up_status', /跟进状态|Follow-up status/u],
] as const;

/**
 * P0（2026-12-07）：贸易类型与跟进状态预置有据值；报销类型、客户级别仍只建结构不录值。
 * 早期 R-096 的口径是全部不预录，这两类由任务书点名补上，其余不编造。
 */
const SEEDED_PARTY_DICTS: Readonly<
  Record<string, readonly { readonly code: string; readonly name: string }[]>
> = {
  trade_type: [
    { code: 'DOMESTIC_TRADE', name: '内贸' },
    { code: 'FOREIGN_TRADE', name: '外贸' },
  ],
  follow_up_status: [{ code: 'DEAL_CLOSED', name: '成交' }],
};

test('报销类型与三个往来类型可读、初始取值按种子有据、可建值（RS-SET-014 与 R-096）', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const types = await jsonOf(await admin.fetch('/biz-dict/types', get()));
  for (const [dictType, label] of ADDED_TYPES) {
    const listed = (types.items as Row[]).find((one) => one.dictType === dictType);
    expect(listed, `${dictType} 必须出现在字典类型清单里`).toBeDefined();
    expect(String(listed!.label)).toMatch(label);

    // 有据的两类种子预置了值；其余仍只建结构、全新库是空列表。
    const seeded = SEEDED_PARTY_DICTS[dictType] ?? [];
    const before = await jsonOf(await admin.fetch(`/biz-dict/entries?dictType=${dictType}`, get()));
    expect(before.total, `${dictType} 的初始取值与种子不一致`).toBe(seeded.length);
    expect(
      (before.items as Row[]).map((one) => `${String(one.code)}:${String(one.name)}`).sort(),
      `${dictType} 的初始取值与种子不一致`,
    ).toEqual(seeded.map((one) => `${one.code}:${one.name}`).sort());

    const code = unique('D');
    const created = await admin.fetch('/biz-dict/entries', write({
      dictType, code, name: 'Sample dictionary value', sort: 1,
    }));
    expect(created.status, `建 ${dictType} 取值失败：${await created.clone().text()}`).toBe(201);
    expect((await jsonOf(created)).dictType).toBe(dictType);
    const read = await jsonOf(await admin.fetch(`/biz-dict/entries?dictType=${dictType}&q=${code}`, get()));
    expect((read.items as Row[]).map((one) => one.code)).toEqual([code]);
  }

  const rejected = await admin.fetch('/biz-dict/entries', write({
    dictType: 'reimbursement_type', code: unique('BX'), name: 'Sample', rate: 13,
  }));
  expect(rejected.status).toBe(422);
  expect((await jsonOf(rejected)).error?.reason).toBe('DICT_FIELD_NOT_APPLICABLE');
}, TIMEOUT);

/**
 * P0（2026-12-07）：客户 / 供应商联系人表单的四本系统默认清单由新种子预置。
 * 出处：raw/项目决策/2026-11-27-调研-百卓轻云的功能清单（复刻用）.md:750「系统默认清单」。
 * 同一行的客户来源 / 客户标签 / 图纸类型 / 文档类型原文「暂无数据」，不在这里补。
 */
const CONTACT_DEFAULT_NAMES: Readonly<Record<string, readonly string[]>> = {
  social_media_type: [
    '微信', 'QQ', 'WhatsApp', 'Facebook', 'Instagram', 'YouTube',
    'Telegram', 'Twitter', 'LinkedIn', 'Tiktok', '钉钉', '旺旺',
  ],
  decision_role: ['最终审核人', '业务决策人', '技术决策人', '业务执行人', '潜在影响人'],
  company_scale: ['1-5人', '6-10人', '11-50人', '51-100人', '101-500人', '500人以上'],
  contact_method: ['电话', '微信', 'QQ', '在线会议', '邮件', '短信'],
};

test('联系人四本系统默认清单在全新库里由种子预置，下拉不再暂无可选值', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  for (const [dictType, names] of Object.entries(CONTACT_DEFAULT_NAMES)) {
    const body = await jsonOf(await admin.fetch(
      `/biz-dict/entries?dictType=${dictType}&pageSize=100`, get(),
    ));
    expect(body.total, `${dictType} 初始取值条数`).toBe(names.length);
    expect(
      (body.items as Row[]).map((one) => String(one.name)).sort(),
      `${dictType} 的清单与证据不一致`,
    ).toEqual([...names].sort());
    expect((body.items as Row[]).every((one) => one.status === 'active')).toBe(true);
  }
}, TIMEOUT);

/** RS-SET-017（R-072 复刻补齐第三批）：订单选项的印章、报价方式、物流公司、交货方式、交易条款五类，只建结构不录值（R071-04）。 */
const ORDER_OPTION_TYPES = [
  ['seal_type', /印章|Seal/u],
  ['quotation_method', /报价方式|Quotation method/u],
  ['logistics_company', /物流公司|Logistics company/u],
  ['delivery_method', /交货方式|Delivery method/u],
  ['trade_terms', /交易条款|Trade terms/u],
] as const;

test('订单选项五个页签类型可读、初始为空、可建值（RS-SET-017）', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const types = await jsonOf(await admin.fetch('/biz-dict/types', get()));
  for (const [dictType, label] of ORDER_OPTION_TYPES) {
    const listed = (types.items as Row[]).find((one) => one.dictType === dictType);
    expect(listed, `${dictType} 必须出现在字典类型清单里`).toBeDefined();
    expect(String(listed!.label)).toMatch(label);

    // 有据的两类种子预置了值；其余仍只建结构、全新库是空列表。
    const seeded = SEEDED_PARTY_DICTS[dictType] ?? [];
    const before = await jsonOf(await admin.fetch(`/biz-dict/entries?dictType=${dictType}`, get()));
    expect(before.total, `${dictType} 的初始取值与种子不一致`).toBe(seeded.length);
    expect(
      (before.items as Row[]).map((one) => `${String(one.code)}:${String(one.name)}`).sort(),
      `${dictType} 的初始取值与种子不一致`,
    ).toEqual(seeded.map((one) => `${one.code}:${one.name}`).sort());

    const code = unique('DD');
    const created = await admin.fetch('/biz-dict/entries', write({
      dictType, code, name: 'Sample dictionary value', sort: 1,
    }));
    expect(created.status, `建 ${dictType} 取值失败：${await created.clone().text()}`).toBe(201);
    expect((await jsonOf(created)).dictType).toBe(dictType);
    const read = await jsonOf(await admin.fetch(`/biz-dict/entries?dictType=${dictType}&q=${code}`, get()));
    expect((read.items as Row[]).map((one) => one.code)).toEqual([code]);
  }

  // 五类都不适用额外列：给印章填税率同样 422。
  const rejected = await admin.fetch('/biz-dict/entries', write({
    dictType: 'seal_type', code: unique('SEAL'), name: 'Sample', rate: 13,
  }));
  expect(rejected.status).toBe(422);
  expect((await jsonOf(rejected)).error?.reason).toBe('DICT_FIELD_NOT_APPLICABLE');
}, TIMEOUT);

/**
 * RS-SET-007：社媒类型是系统默认清单，条目不可改名、不可停用、不可删。
 * 其余类型不受影响；新建仍可用（取值由数据导入或 root 手工录入，仓库不预录）。
 */
test('RS-SET-007: 社媒类型条目不可改名与停用，其它类型照常', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const code = unique('SM');
  const created = await admin.fetch('/biz-dict/entries', write({
    dictType: 'social_media_type', code, name: '编造的社媒取值', sort: 1,
  }));
  expect(created.status, `建社媒取值失败：${await created.clone().text()}`).toBe(201);
  const entry = await jsonOf(created);
  const url = `/biz-dict/entries/${String(entry.id)}`;

  const renamed = await admin.fetch(url, write({ name: '改名后的社媒' }, 'PATCH'));
  expect(renamed.status, `改名应被拒：${await renamed.clone().text()}`).toBe(422);
  expect((await jsonOf(renamed)).error?.reason).toBe('DICT_TYPE_LOCKED');

  const stopped = await admin.fetch(url, write({ status: 'inactive' }, 'PATCH'));
  expect(stopped.status, `停用应被拒：${await stopped.clone().text()}`).toBe(422);
  expect((await jsonOf(stopped)).error?.reason).toBe('DICT_TYPE_LOCKED');

  const read = await jsonOf(await admin.fetch(
    `/biz-dict/entries?dictType=social_media_type&status=all&q=${code}`, get(),
  ));
  expect((read.items as Row[])[0]).toMatchObject({
    code, name: '编造的社媒取值', status: 'active',
  });

  // 对照类型：同一类 PATCH 在结算方式上照常生效，证明锁只落在社媒类型。
  const controlCode = unique('ST');
  const control = await admin.fetch('/biz-dict/entries', write({
    dictType: 'settlement', code: controlCode, name: '编造的结算方式',
  }));
  expect(control.status).toBe(201);
  const controlEntry = await jsonOf(control);
  const controlUrl = `/biz-dict/entries/${String(controlEntry.id)}`;
  const controlRenamed = await admin.fetch(controlUrl, write({ name: '改过的结算方式' }, 'PATCH'));
  expect(controlRenamed.status).toBe(200);
  expect((await jsonOf(controlRenamed)).name).toBe('改过的结算方式');
  const controlStopped = await admin.fetch(controlUrl, write({ status: 'inactive' }, 'PATCH'));
  expect(controlStopped.status).toBe(200);
  expect((await jsonOf(controlStopped)).status).toBe('inactive');

  // 没有 DELETE；停用也停不掉，条目仍在。
  const removed = await admin.fetch(url, { method: 'DELETE', headers: { origin: 'http://localhost' } });
  expect([404, 405]).toContain(removed.status);
  const still = await jsonOf(await admin.fetch(
    `/biz-dict/entries?dictType=social_media_type&status=all&q=${code}`, get(),
  ));
  expect((still.items as Row[])).toHaveLength(1);
}, TIMEOUT);
