// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { describe, expect, vi } from 'vitest';

import {
  FIXTURE_ANSWERS,
  FIXTURE_CHANGE_RECORDS,
  FIXTURE_DIMENSION_MAP,
  FIXTURE_FEEDBACKS,
  FIXTURE_LEDGER,
  FIXTURE_QUESTIONS,
} from '../fixtures/tendencies.js';
import { parseDimensionMap } from '../../server/dev-tools/tendencies.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 验收第 1、6、7 条的端点部分：非开发环境 404、非管理员 403 且不回信号文本、
 * 管理员读到十个维度、纠正只追加。文件读取替换成夹具，端点/守卫/授权/路由走真实应用。
 */

const mocks = vi.hoisted(() => ({
  append: vi.fn((dimension: string, note: string, at: string) => ({
    dimension,
    note,
    at,
  })),
}));

const sources = {
  feedbacks: FIXTURE_FEEDBACKS,
  questions: FIXTURE_QUESTIONS as never,
  answers: FIXTURE_ANSWERS,
  ledger: FIXTURE_LEDGER,
  changeRecords: FIXTURE_CHANGE_RECORDS,
  dimensionMap: parseDimensionMap(JSON.stringify(FIXTURE_DIMENSION_MAP)),
};

vi.mock(
  '../../server/dev-tools/tendencies-files.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../server/dev-tools/tendencies-files.js')
      >();
    return {
      ...actual,
      readTendencySources: async () => ({
        sources,
        questions: [],
        answers: {},
        corrections: [],
      }),
      appendCorrection: (...args: unknown[]) => mocks.append(...args),
    };
  },
);

const config = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
};

const json = (body: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: 'http://localhost' },
  body: JSON.stringify(body),
});

describe('倾向画像端点（开发环境）', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    server: { env: { NODE_ENV: 'development' } },
    config: { ...config, devTools: { accountSwitcher: { enabled: true } } },
  });

  test('管理员读到十个维度与信号计数', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const response = await admin.fetch('/dev/tendencies');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        generatedAt: string;
        dimensions: readonly { id: string; samples: number }[];
        signals: { total: number; unmapped: number };
      };
    };
    expect(body.data.dimensions).toHaveLength(10);
    expect(body.data.signals.total).toBe(15);
    expect(body.data.signals.unmapped).toBe(6);
    expect(body.data.generatedAt).toBeTruthy();
  });

  test('多选答复数组不报错，按项各出一条信号', async ({ testApp }) => {
    const stored = sources.answers as Record<string, unknown>;
    const original = stored['PERM01'];
    stored['PERM01'] = ['不放宽（默认）', '放宽给部门主管'];
    try {
      const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
      const response = await admin.fetch('/dev/tendencies');
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        data: { signals: { total: number } };
      };
      // 原先一条答复出一条信号；两项各出一条，总数 +1。
      expect(body.data.signals.total).toBe(16);
    } finally {
      stored['PERM01'] = original;
    }
  }, 60_000);

  test('非管理员 403 且响应体没有任何信号文本', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const listed = await admin.fetch('/dev-tools/accounts');
    const accounts = (
      (await listed.json()) as {
        data: readonly { id: string; username: string }[];
      }
    ).data;
    const staff = accounts.find((account) => account.username === 'demo.staff');
    expect(staff).toBeDefined();
    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff!.id }),
    );
    expect(switched.status).toBe(200);
    const cookie = switched.headers
      .getSetCookie()
      .map((header) => header.split(';')[0])
      .join('; ');

    const response = await testApp.request('/dev/tendencies', {
      headers: { cookie },
    });
    expect(response.status).toBe(403);
    const text = await response.text();
    const body = JSON.parse(text) as { error?: { reason?: string } };
    expect(body.error?.reason).toBe('DEV_TOOLS_ADMIN_ONLY');
    expect(body).not.toHaveProperty('data');
    expect(text).not.toContain('FB-001');
    expect(text).not.toContain('权限宽窄');
  });

  test('纠正只追加，未知维度 400', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const response = await admin.fetch(
      '/dev/tendencies/naming/corrections',
      json({ note: '这条不对' }),
    );
    expect(response.status).toBe(201);
    expect((await response.json()) as unknown).toMatchObject({
      data: { dimension: 'naming' },
    });
    expect(mocks.append).toHaveBeenCalledWith(
      'naming',
      '这条不对',
      expect.any(String),
    );
    const bad = await admin.fetch(
      '/dev/tendencies/not-a-dimension/corrections',
      json({}),
    );
    expect(bad.status).toBe(400);
    expect(mocks.append).toHaveBeenCalledTimes(1);
  });
});

describe('倾向画像端点未开启', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    config,
  });

  test('非开发环境或开关关着时端点不存在', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    expect((await admin.fetch('/dev/tendencies')).status).toBe(404);
    expect(
      (await admin.fetch('/dev/tendencies/naming/corrections', json({})))
        .status,
    ).toBe(404);
  });
});
