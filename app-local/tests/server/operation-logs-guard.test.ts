// @vitest-environment node
import { inspectApiRoutes } from '@nocobase/app-server/router';
import { expect, test } from 'vitest';

import {
  OPERATION_LOG_DOC_TYPES,
  OPERATION_LOG_READ_EXEMPT_DOC_TYPES,
} from '../../server/operation-logs-resources.js';
import {
  assertRegistryCovers,
  PINNED_PENDING_COUNT,
  REGISTRY_EXEMPTIONS,
  WIRED_BATCH_ROW_COUNTS,
  WRITE_ENDPOINT_REGISTRY,
} from '../../server/operation-log-registry.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-079 验收第 1、3 条：遍历应用运行时登记的全部写端点，每条恰好一行登记；
 * pending 条数钉死、只减不增；豁免逐条有理由。变异自检直接改传入的登记/端点集合，
 * 证明删行与新增未登记端点都会红。
 */
const it = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

it('运行时每个写端点都恰好一行登记，pending 数钉住', async ({ app }) => {
  const endpoints = inspectApiRoutes(app);
  const writes = endpoints.filter((entry) =>
    ['POST', 'PATCH', 'PUT', 'DELETE'].includes(entry.method.toUpperCase()),
  );

  // 先把基线钉住：写端点总数变了必须同步改登记表，不能靠自动展开蒙混过去。
  // 接入片把行从 pending 改成 wired 时，登记行数与运行时端点数都不变，只有 pending 减少。
  const wiredCount = WRITE_ENDPOINT_REGISTRY.filter((row) => row.status === 'wired').length;
  expect(writes.length, '运行时写端点总数').toBe(WRITE_ENDPOINT_REGISTRY.length + REGISTRY_EXEMPTIONS.length);
  expect(REGISTRY_EXEMPTIONS.length, '豁免只一条：登录类').toBe(1);
  for (const exemption of REGISTRY_EXEMPTIONS) {
    expect(exemption.reason.length > 0, `${exemption.pathPattern} 必须写明豁免理由`).toBe(true);
  }
  const coverage = assertRegistryCovers(endpoints);
  expect(coverage.covered).toBe(writes.length - REGISTRY_EXEMPTIONS.length);
  expect(coverage.exempted).toBe(1);
  expect(coverage.pending).toBe(PINNED_PENDING_COUNT);
  expect(WRITE_ENDPOINT_REGISTRY.length, '登记行数 = pending + wired').toBe(PINNED_PENDING_COUNT + wiredCount);
});

it('同一个端点只许在一张批次表里', () => {
  // 各批次表的行数之和必须等于已接入的行数：同一个端点写进两张表，和就比行数大；
  // 表里写了登记表之外的端点也一样（构造时查不到，不会变成 wired）。
  const wired = WRITE_ENDPOINT_REGISTRY.filter((row) => row.status === 'wired').length;
  expect(
    WIRED_BATCH_ROW_COUNTS.reduce((sum, count) => sum + count, 0),
    '各批次表的行数之和 = 已接入的行数（有重复，或表里有登记表之外的端点）',
  ).toBe(wired);
});

it('变异 A：临时删一行登记 → 红', async ({ app }) => {
  const endpoints = inspectApiRoutes(app);
  const trimmed = WRITE_ENDPOINT_REGISTRY.slice(1);
  expect(() => assertRegistryCovers(endpoints, trimmed)).toThrow(
    /写端点没有登记行/u,
  );
});

it('变异 B：临时加一个没有登记行的写端点 → 红', async ({ app }) => {
  const endpoints = [
    ...inspectApiRoutes(app),
    { method: 'POST', path: '/api/r079-never-registered', declared: true, hidden: false },
  ];
  expect(() => assertRegistryCovers(endpoints)).toThrow(
    /写端点没有登记行/u,
  );
});

it('变异 C：pending 数被动过 → 红', async ({ app }) => {
  const endpoints = inspectApiRoutes(app);
  expect(() => assertRegistryCovers(endpoints, WRITE_ENDPOINT_REGISTRY, PINNED_PENDING_COUNT + 1)).toThrow(
    /pending 条数/u,
  );
});

/**
 * 验收标准 1（读取侧）：写登记表里每个 docType 要么有读取登记，要么在带理由的豁免清单里。
 * 纯集合断言，不连库、不起服务；变更只改两张表的键，不碰任何阈值。
 */
test('每个有写入登记的 docType 都有读取登记或带理由的豁免', () => {
  const written = new Set(WRITE_ENDPOINT_REGISTRY.map((row) => row.docType));
  const readable = new Set(Object.keys(OPERATION_LOG_DOC_TYPES));
  const missing = [...written].filter(
    (docType) => !readable.has(docType) && !Object.hasOwn(OPERATION_LOG_READ_EXEMPT_DOC_TYPES, docType),
  );
  expect(missing, `没有读取登记也没有豁免的 docType：${missing.join(', ')}`).toEqual([]);
  for (const [docType, reason] of Object.entries(OPERATION_LOG_READ_EXEMPT_DOC_TYPES)) {
    expect(reason.length > 0, `${docType} 必须写明豁免理由`).toBe(true);
  }
});

test('变异 D：临时删掉一条读取登记 → 红', () => {
  const written = new Set(WRITE_ENDPOINT_REGISTRY.map((row) => row.docType));
  const trimmed = { ...OPERATION_LOG_DOC_TYPES };
  delete trimmed.employees;
  const readable = new Set(Object.keys(trimmed));
  const missing = [...written].filter(
    (docType) => !readable.has(docType) && !Object.hasOwn(OPERATION_LOG_READ_EXEMPT_DOC_TYPES, docType),
  );
  expect(missing).toContain('employees');
});
