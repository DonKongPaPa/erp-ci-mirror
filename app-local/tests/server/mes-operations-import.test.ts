// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { get, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-MFG-004 整改：工序导入导出。导出列与列表一致、按同一组筛选导出全部行；
 * 导入按编码 upsert 或新建，名称必填、文件内编码唯一、工作中心必须存在；
 * 行级问题只跳过该行，合法行照常写入并逐行落操作记录。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R023-mes-import-123!';
type Row = Record<string, unknown>;

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<TestSession> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

const HEADERS = [
  '工序编号', '工序名称', '默认工作中心', '排序', '单位工时产能',
  '设备必选', '交接确认', '免检', '自动完工',
  '当前工序报工限制', '前道工序报工限制', '展示状态', '新建人', '新建时间', '状态',
].join(',');

test('RS-MFG-004：导入按编码 upsert 或新建，行级问题只跳过该行', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const centerCode = unique('WC-IMP');
  const center = await admin.fetch('/work-centers', write({
    code: centerCode,
    name: '编造导入工作中心',
  }));
  expect(center.status, `建工作中心失败：${await center.clone().text()}`).toBe(201);
  const centerId = String((await jsonOf(center)).id);

  const existingCode = unique('OP-OLD');
  const existing = await admin.fetch('/operations', write({
    code: existingCode,
    name: '旧名称',
  }));
  expect(existing.status, `建工序失败：${await existing.clone().text()}`).toBe(201);
  const existingId = String((await jsonOf(existing)).id);

  const newCode = unique('OP-NEW');
  const csv = [
    '工序编号,工序名称,默认工作中心,排序,单位工时产能,设备必选,交接确认,免检,自动完工,当前工序报工限制,前道工序报工限制,展示状态,状态',
    `${newCode},编造下料工序,${centerCode},10,12.5,yes,no,yes,no,unrestricted,none,active,active`,
    `${existingCode},改过的名称,,20,,no,no,no,no,,,inactive,active`,
    `${unique('OP-NONAME')},,,30,,,,,,,,active,active`,
    `${newCode},重复编码,,30,,,,,,,,active,active`,
    `${unique('OP-NOCENTER')},工作中心不存在,WC-DOES-NOT-EXIST,30,,,,,,,,active,active`,
    `${unique('OP-BADSORT')},排序不合法,,1.5,,,,,,,,active,active`,
  ].join('\n');

  const imported = await admin.fetch('/operations/import', write({ csv }));
  expect(imported.status, `导入失败：${await imported.clone().text()}`).toBe(200);
  const report = await jsonOf(imported);
  expect(report).toMatchObject({ created: 1, updated: 1 });
  const issues = report.issues as Row[];
  expect(issues.map((issue) => `${issue.row}:${issue.code}`)).toEqual([
    '4:MES_IMPORT_REQUIRED',
    '5:MES_IMPORT_DUPLICATE',
    '6:MES_IMPORT_WORK_CENTER',
    '7:MES_IMPORT_VALUE',
  ]);

  const rows = (await jsonOf(await admin.fetch(
    `/operations?active=all&pageSize=100&q=${encodeURIComponent(newCode)}`, get(),
  ))).items as Row[];
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    code: newCode,
    name: '编造下料工序',
    defaultWorkCenterId: centerId,
    sortOrder: 10,
    unitHourlyCapacity: 12.5,
    equipmentRequired: true,
    handoverConfirm: false,
    inspectionFree: true,
    autoComplete: false,
    currentReportLimit: 'unrestricted',
    previousReportLimit: 'none',
    displayStatus: 'active',
    active: true,
  });

  const updated = (await jsonOf(await admin.fetch(
    `/operations?active=all&pageSize=100&q=${encodeURIComponent(existingCode)}`, get(),
  ))).items as Row[];
  expect(updated[0]).toMatchObject({ name: '改过的名称', displayStatus: 'inactive' });

  // 逐行写操作记录：新建与更新各一行 import，行级问题不写。
  const logs = await connection.query
    .selectFrom('operationLogs')
    .select(['docId', 'action'])
    .where('docType', '=', 'operations')
    .where('action', '=', 'import')
    .execute();
  expect(logs.map((entry) => entry.docId).sort()).toEqual(
    [String(rows[0]!.id), existingId].sort(),
  );
});

test('RS-MFG-004：导出列与列表一致，按筛选导出全部匹配行并转义引号', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const marker = unique('OP-EXP');
  for (let index = 0; index < 3; index += 1) {
    const created = await admin.fetch('/operations', write({
      code: `${marker}-${index}`,
      name: index === 0 ? '带,逗号与"引号"' : `编造导出工序 ${index}`,
      sortOrder: index,
    }));
    expect(created.status, `建工序失败：${await created.clone().text()}`).toBe(201);
  }

  const exported = await admin.fetch(
    `/operations/export?active=all&q=${encodeURIComponent(marker)}`, get(),
  );
  expect(exported.status, `导出失败：${await exported.clone().text()}`).toBe(200);
  expect(exported.headers.get('content-type')).toContain('text/csv');
  // Response.text() 按规范剥掉 UTF-8 BOM；导出的 BOM 由 bytes 带出，这里只看列与值。
  const text = (await exported.text()).replace(/^\uFEFF/u, '');
  const lines = text.trimEnd().split('\r\n');
  expect(lines[0]).toBe(HEADERS);
  expect(lines).toHaveLength(4);
  expect(lines.slice(1).map((line) => line.split(',')[0]).sort()).toEqual(
    [0, 1, 2].map((index) => `${marker}-${index}`).sort(),
  );
  expect(lines[1]).toContain('"带,逗号与""引号"""');
});

test('RS-MFG-004：缺编码或名称列整份拒绝 422 MES_IMPORT_INVALID', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  for (const csv of [
    '工序名称\n只有名称\n',
    '工序编号\n只有编码\n',
  ]) {
    const response = await admin.fetch('/operations/import', write({ csv }));
    expect(response.status).toBe(422);
    expect((await jsonOf(response)).error?.reason).toBe('MES_IMPORT_INVALID');
  }
});

test('RS-MFG-004：导入只给 maintain，导出的读动作与列表一致', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const shop = await makeRoleUser(admin, testApp, 'r023importshop', 'production');
  const denied = await shop.fetch('/operations/import', write({
    csv: '工序编号,工序名称\nOP-X,编造工序\n',
  }));
  expect(denied.status).toBe(403);
  expect((await shop.fetch('/operations/export?active=all', get())).status).toBe(200);
});
