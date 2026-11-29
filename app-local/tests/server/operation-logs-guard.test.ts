// @vitest-environment node
import { inspectApiRoutes } from '@nocobase/app-server/router';
import { expect } from 'vitest';

import {
  assertRegistryCovers,
  PINNED_PENDING_COUNT,
  REGISTRY_EXEMPTIONS,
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
  // 测试应用里只有登录类豁免端点实际登记；其余全部要有登记行。
  expect(writes.length, '运行时写端点总数').toBe(PINNED_PENDING_COUNT + REGISTRY_EXEMPTIONS.length);
  expect(REGISTRY_EXEMPTIONS.length, '豁免只一条：登录类').toBe(1);
  for (const exemption of REGISTRY_EXEMPTIONS) {
    expect(exemption.reason.length > 0, `${exemption.pathPattern} 必须写明豁免理由`).toBe(true);
  }
  const coverage = assertRegistryCovers(endpoints);
  expect(coverage.covered).toBe(PINNED_PENDING_COUNT);
  expect(coverage.exempted).toBe(1);
  expect(coverage.pending).toBe(PINNED_PENDING_COUNT);
  expect(WRITE_ENDPOINT_REGISTRY.length, '登记行数等于 pending 数').toBe(PINNED_PENDING_COUNT);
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
