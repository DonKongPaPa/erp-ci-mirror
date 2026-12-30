// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createVerifyServer } from './operation-logs-fixture.js';

/**
 * R-079 验收第 4、5、6、7 条：助手与业务写入同事务、敏感字段只记「改过」、
 * 终态六动作（作废/撤回/更正/取消/中止/丢弃）缺原因 400 且回滚、
 * 草稿放弃与新建不要求原因、记录不提供改删端点。真 Postgres 上跑。
 */
const it = createAppTest({
  createServer: createVerifyServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const write = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});

interface Row {
  [key: string]: unknown;
  error?: { reason?: string };
}
const jsonOf = async (response: Response): Promise<Row> => (await response.json()) as Row;

async function countLogs(connection: DatabaseConnection): Promise<number> {
  // 测试数据量很小，直接数行；避开 kysely count 的方言细节。
  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  return rows.length;
}

interface InsertLogInput {
  readonly id: string;
  readonly at: string;
  readonly actorId?: string;
  readonly actorName?: string;
  readonly docType?: string;
  readonly docId?: string | null;
  readonly docNo?: string | null;
  readonly action?: string;
  readonly changeSummary?: unknown;
  readonly reason?: string | null;
  readonly requestId?: string;
}

async function insertLog(
  connection: DatabaseConnection,
  input: InsertLogInput,
): Promise<void> {
  await connection.query
    .insertInto('operationLogs')
    .values({
      id: input.id,
      at: input.at,
      actorId: input.actorId ?? 'u1',
      actorName: input.actorName ?? 'Fixture Operator',
      docType: input.docType ?? 'purchaseOrders',
      docId: input.docId ?? 'doc-1',
      docNo: input.docNo ?? null,
      action: input.action ?? 'submit',
      changeSummary:
        input.changeSummary === undefined ? null : JSON.stringify(input.changeSummary),
      reason: input.reason ?? null,
      requestId: input.requestId ?? `req-${input.id}`,
    })
    .execute();
}

async function queryItems(
  session: {
    fetch: (path: string, init?: RequestInit) => Promise<Response>;
  },
  query: string,
): Promise<Row[]> {
  const response = await session.fetch(`/operation-logs/query?${query}`, {
    method: 'GET',
  });
  expect(response.status, `查询 ${query}：${await response.clone().text()}`).toBe(200);
  const body = await jsonOf(response);
  return body.items as Row[];
}

function idsOf(items: readonly Row[]): string[] {
  return items.map((item) => String(item.id));
}

it('同事务：成功多一行且字段对应，业务在提交前抛错则一行不多', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const before = await countLogs(connection);
  const requestId = `r079-req-${randomUUID()}`;

  const ok = await admin.fetch('/oplog-verify/write', write({
    docType: 'purchaseOrders',
    docId: 'po-1',
    docNo: 'PO-20261128-001',
    action: 'create',
    requestId,
    // 调用方试图覆盖操作人，助手必须忽略。
    actorId: 'attacker',
    actorName: 'Attacker',
  }));
  expect(ok.status, `成功写入：${await ok.clone().text()}`).toBe(201);
  expect(await countLogs(connection)).toBe(before + 1);

  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  const row = rows.find((entry) => entry.requestId === requestId);
  expect(row, '恰好找到本次请求写的那行').toBeDefined();
  expect(row).toMatchObject({
    docType: 'purchaseOrders',
    docId: 'po-1',
    docNo: 'PO-20261128-001',
    action: 'create',
  });
  // 操作人来自会话，不是请求体里的 attacker。
  expect(row!.actorId).toBe(admin.user.id);
  expect(row!.actorId).not.toBe('attacker');
  expect(row!.actorName).not.toBe('Attacker');
  expect(row!.actorName).toBe(String(admin.user.name ?? admin.user.id));

  const failed = await admin.fetch('/oplog-verify/write', write({
    docType: 'purchaseOrders',
    docId: 'po-2',
    action: 'create',
    fail: true,
  }));
  expect(failed.status).toBe(500);
  expect(await countLogs(connection), '业务失败时日志一并回滚').toBe(before + 1);
});

it('原因必填：六个终态动作缺原因 400 且回滚，带原因可读回', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const before = await countLogs(connection);
  const terminal = ['void', 'withdraw', 'correct', 'cancel', 'abort', 'discard'] as const;
  for (const action of terminal) {
    const denied = await admin.fetch('/oplog-verify/write', write({
      docType: 'purchaseOrders', docId: `po-${action}`, action,
    }));
    expect(denied.status, `${action} 缺原因`).toBe(400);
    expect((await jsonOf(denied)).error?.reason).toBe('OPLOG_REASON_REQUIRED');
  }
  expect(await countLogs(connection), '六次失败一行都不写').toBe(before);

  const withReason = await admin.fetch('/oplog-verify/write', write({
    docType: 'purchaseOrders', docId: 'po-void', action: 'void', reason: '录错了重复单',
    requestId: `r079-reason-${randomUUID()}`,
  }));
  expect(withReason.status).toBe(201);
  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  const row = rows.find((entry) =>
    String(entry.requestId ?? '').startsWith('r079-reason-'));
  expect(row?.reason).toBe('录错了重复单');
});

it('草稿放弃与新建不要求原因：abandonDraft / create 缺原因照常写入', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const before = await countLogs(connection);
  for (const action of ['abandonDraft', 'create'] as const) {
    const ok = await admin.fetch('/oplog-verify/write', write({
      docType: 'purchaseOrders', docId: `po-${action}-no-reason`, action,
    }));
    expect(ok.status, `${action} 不该要求原因`).toBe(201);
  }
  expect(await countLogs(connection), '两次都成功').toBe(before + 2);
});

it('写入明细：价格、金额、备注存改前改后值；口令/令牌/密钥、完整联系方式、证件号、人员详细只记「改过」', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const business = {
    price: 'DETAIL_PRICE_9317',
    amount: 'DETAIL_AMOUNT_4826',
    remark: 'DETAIL_REMARK_7712',
  };
  const secrets = {
    password: 'SECRET_PASSWORD_1199',
    token: 'SECRET_TOKEN_3308',
    apiKey: 'SECRET_KEY_5510',
    contactPhone: 'SECRET_PHONE_6635',
    email: 'SECRET_EMAIL_7742',
    idNumber: 'SECRET_ID_2288',
    departmentId: 'SECRET_DEPT_4461',
    jobNo: 'SECRET_JOBNO_3377',
    address: 'SECRET_ADDRESS_9900',
  };
  const requestId = `r079-secret-${randomUUID()}`;
  const response = await admin.fetch('/oplog-verify/write', write({
    docType: 'items',
    docId: 'item-secret',
    action: 'update',
    requestId,
    whitelist: [...Object.keys(business), ...Object.keys(secrets)],
    changeSummary: {
      changed: Object.entries({ ...business, ...secrets }).map(([field, value]) => ({
        field, before: `BEFORE_${value}`, after: value,
      })),
    },
  }));
  expect(response.status, `敏感字段写入：${await response.clone().text()}`).toBe(201);

  const all = await connection.query.selectFrom('operationLogs').selectAll().execute();
  const row = all.find((entry) => entry.requestId === requestId);
  expect(row, '本次记录存在').toBeDefined();
  const summary = JSON.parse(String(row!.changeSummary)) as {
    changed: { field: string; before?: unknown; after?: unknown; changed?: boolean }[];
  };
  // 业务明细按白名单存改前改后值；备注也能读回。
  for (const [field, value] of Object.entries(business)) {
    expect(summary.changed.find((entry) => entry.field === field), `${field} 存了值`).toEqual({
      field, before: `BEFORE_${value}`, after: value,
    });
  }
  // 三类敏感字段只记「改过」。
  for (const field of Object.keys(secrets)) {
    expect(summary.changed.find((entry) => entry.field === field), `${field} 只记改过`).toEqual({
      field, changed: true,
    });
  }
  // 全文搜库：敏感值改前改后都不出现；业务明细的值确实在库里。
  const dump = JSON.stringify(all);
  for (const value of Object.values(secrets)) {
    expect(dump, `库里不该出现 ${value}`).not.toContain(value);
    expect(dump, `库里不该出现改前值`).not.toContain(`BEFORE_${value}`);
  }
  for (const value of Object.values(business)) {
    expect(dump, `业务明细 ${value} 应当存下来`).toContain(value);
  }
});

it('新增记录只有 after，没有 before', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const requestId = `r079-create-${randomUUID()}`;
  const response = await admin.fetch('/oplog-verify/write', write({
    docType: 'items', docId: 'item-new', action: 'create', requestId,
    whitelist: ['name'],
    changeSummary: { changed: [{ field: 'name', after: '新建物料' }] },
  }));
  expect(response.status).toBe(201);
  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  const summary = JSON.parse(String(rows.find((e) => e.requestId === requestId)!.changeSummary)) as {
    changed: { field: string; before?: unknown; after?: unknown }[];
  };
  expect(summary.changed).toEqual([{ field: 'name', after: '新建物料' }]);
});

it('OperationLog 形状：actor 只有两个键；没有 PATCH / DELETE 端点', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const requestId = `r079-shape-${randomUUID()}`;
  await admin.fetch('/oplog-verify/write', write({
    docType: 'items', docId: 'item-shape', action: 'create', requestId,
  }));
  const response = await admin.fetch('/operation-logs/query', { method: 'GET' });
  expect(response.status, `全局查询：${await response.clone().text()}`).toBe(200);
  const body = await jsonOf(response);
  const item = (body.items as Row[]).find((entry) => entry.requestId === requestId);
  expect(item, '查到刚才那行').toBeDefined();
  expect(Object.keys(item!.actor as object).sort(), 'actor 只有两个键').toEqual(['actorId', 'actorName']);
  expect(Object.keys(item as object).sort()).toEqual([
    'action', 'actor', 'at', 'changeSummary', 'docId', 'docNo', 'docType', 'id', 'reason', 'requestId',
  ]);

  for (const method of ['PATCH', 'DELETE']) {
    const mutating = await admin.fetch('/operation-logs/query', { method });
    expect([403, 404, 405], `${method} 不可改记录`).toContain(mutating.status);
    const byId = await admin.fetch('/operation-logs/doc/items/item-shape', { method });
    expect([403, 404, 405], `${method} 不可删记录`).toContain(byId.status);
  }
});

it('全局查询时间范围：from / to 精确到秒，止点含该秒内全部记录', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await insertLog(connection, { id: 'sec-before', at: '2026-01-15T01:59:59.999Z' });
  await insertLog(connection, { id: 'sec-at', at: '2026-01-15T02:00:00.000Z' });
  await insertLog(connection, { id: 'sec-mid', at: '2026-01-15T02:00:00.500Z' });
  await insertLog(connection, { id: 'sec-next', at: '2026-01-15T02:00:01.000Z' });

  const query = new URLSearchParams({
    from: '2026-01-15T10:00:00+08:00',
    to: '2026-01-15T10:00:00+08:00',
    pageSize: '100',
  }).toString();
  const ids = idsOf(await queryItems(admin, query));
  expect(ids, '止点 10:00:00 含 .000 与 .500，不含前一秒与下一秒').toEqual(
    expect.arrayContaining(['sec-at', 'sec-mid']),
  );
  expect(ids).not.toContain('sec-before');
  expect(ids).not.toContain('sec-next');
});

it('全局查询时间范围：to=YYYY-MM-DD 含该天全天（Asia/Shanghai 自然日）', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await insertLog(connection, { id: 'day-prev', at: '2026-01-15T15:59:59.999Z' });
  await insertLog(connection, { id: 'day-start', at: '2026-01-15T16:00:00.000Z' });
  await insertLog(connection, { id: 'day-noon', at: '2026-01-16T04:00:00.000Z' });
  await insertLog(connection, { id: 'day-end', at: '2026-01-16T15:59:59.999Z' });
  await insertLog(connection, { id: 'day-next', at: '2026-01-16T16:00:00.000Z' });

  const query = new URLSearchParams({
    from: '2026-01-16',
    to: '2026-01-16',
    pageSize: '100',
  }).toString();
  const ids = idsOf(await queryItems(admin, query));
  expect(ids, '整天 00:00:00 到 23:59:59.999 都包含').toEqual(
    expect.arrayContaining(['day-start', 'day-noon', 'day-end']),
  );
  expect(ids).not.toContain('day-prev');
  expect(ids).not.toContain('day-next');
});

it('全局查询参数校验：from 晚于 to、格式不对、q 超长或为空都回 400', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const badQueries = [
    'from=2026-01-16&to=2026-01-15',
    'from=2026-01-15T10%3A00%3A00%2B08%3A00&to=2026-01-15T09%3A59%3A59%2B08%3A00',
    'from=2026-01-15T10%3A00%3A00',
    'to=not-a-date',
    'from=2026-02-30',
    'order=name',
    'q=',
    `q=${'a'.repeat(101)}`,
  ];
  for (const query of badQueries) {
    const response = await admin.fetch(`/operation-logs/query?${query}`, {
      method: 'GET',
    });
    expect(response.status, `${query} 应当 400：${await response.clone().text()}`).toBe(400);
  }
});

it('全局查询 q：对单据号、原因、操作人姓名不区分大小写包含匹配', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const docToken = `DOC${suffix}`;
  const reasonToken = `REASON${suffix}`;
  const actorToken = `ACTOR${suffix}`;
  await insertLog(connection, {
    id: `q-doc-${suffix}`, at: '2026-01-17T02:00:00.000Z', docNo: `PO-${docToken}`,
  });
  await insertLog(connection, {
    id: `q-reason-${suffix}`, at: '2026-01-17T02:00:00.000Z', reason: `Reason ${reasonToken}`,
  });
  await insertLog(connection, {
    id: `q-actor-${suffix}`, at: '2026-01-17T02:00:00.000Z', actorName: `Operator ${actorToken}`,
  });
  await insertLog(connection, {
    id: `q-none-${suffix}`, at: '2026-01-17T02:00:00.000Z',
  });

  const queryFor = (q: string): string =>
    new URLSearchParams({
      from: '2026-01-17',
      to: '2026-01-17',
      q,
      pageSize: '100',
    }).toString();

  const docIds = idsOf(await queryItems(admin, queryFor(`  ${docToken.toLowerCase()}  `)));
  expect(docIds).toContain(`q-doc-${suffix}`);
  expect(docIds).not.toContain(`q-reason-${suffix}`);
  expect(docIds).not.toContain(`q-actor-${suffix}`);
  expect(docIds).not.toContain(`q-none-${suffix}`);

  const reasonIds = idsOf(await queryItems(admin, queryFor(reasonToken.toLowerCase())));
  expect(reasonIds).toContain(`q-reason-${suffix}`);
  expect(reasonIds).not.toContain(`q-doc-${suffix}`);

  const actorIds = idsOf(await queryItems(admin, queryFor(actorToken.toLowerCase())));
  expect(actorIds).toContain(`q-actor-${suffix}`);
  expect(actorIds).not.toContain(`q-doc-${suffix}`);

  const noneIds = idsOf(await queryItems(admin, queryFor(`nomatch${suffix}`)));
  expect(noneIds).toEqual([]);
});

it('全局查询排序：order 默认 desc，asc / desc 只按时间与 id 排', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await insertLog(connection, { id: 'ord-a', at: '2026-01-18T02:00:00.000Z' });
  await insertLog(connection, { id: 'ord-b', at: '2026-01-18T02:00:00.000Z' });
  await insertLog(connection, { id: 'ord-c', at: '2026-01-18T02:00:01.000Z' });

  const base = new URLSearchParams({
    from: '2026-01-18',
    to: '2026-01-18',
    pageSize: '100',
  });
  const defaultIds = idsOf(await queryItems(admin, base.toString()));
  expect(defaultIds).toEqual(['ord-c', 'ord-b', 'ord-a']);

  const asc = new URLSearchParams(base);
  asc.set('order', 'asc');
  expect(idsOf(await queryItems(admin, asc.toString()))).toEqual(['ord-a', 'ord-b', 'ord-c']);

  const desc = new URLSearchParams(base);
  desc.set('order', 'desc');
  expect(idsOf(await queryItems(admin, desc.toString()))).toEqual(['ord-c', 'ord-b', 'ord-a']);
});
