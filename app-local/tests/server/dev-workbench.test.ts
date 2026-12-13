// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { workbenchChildEnv } from '../../server/routes/dev-workbench.js';

/**
 * R-044 加片：调度工作台的只读端点。
 *
 * 验收 1–5：开发环境 + 管理员拿到 200 的完整页面与约定响应头；未登录 401、业务角色 403，
 * 两者的响应体里没有页面内容；开关关着时路由不注册（404）；脚本失败 500 且不回半页；
 * 两个请求同时到都拿到完整页面。
 *
 * 端点执行的是仓库里真实的 `scripts/dev/workbench.mjs`。测试把脚本的开关指向临时/不存在的目录，
 * 并用 `WORKBENCH_GH_MODE=off` 让 gh 那一块直接标「取不到」，不联网、不读本机运行记录。
 */

const config = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
};

const json = (body: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: 'http://localhost' },
  body: JSON.stringify(body),
});

const SECTIONS = ['waiting', 'agents', 'board', 'remote', 'feedback'] as const;

/** 页面里必然会出现的一句话；401/403/500 的响应体里不许出现它。 */
const PAGE_MARKER = 'data-section="waiting"';

let noAgents: string;
let noRepo: string;

beforeEach(() => {
  // 让脚本走确定性分支：不调 gh、不读本机 ZCode 运行记录、不认调用方环境里的仓库根。
  noAgents = mkdtempSync(path.join(tmpdir(), 'hs-r044-no-agents-'));
  rmSync(noAgents, { recursive: true, force: true });
  noRepo = mkdtempSync(path.join(tmpdir(), 'hs-r044-no-repo-'));
  rmSync(noRepo, { recursive: true, force: true });
  vi.stubEnv('WORKBENCH_GH_MODE', 'off');
  vi.stubEnv('WORKBENCH_AGENTS_DIR', noAgents);
  vi.stubEnv('WORKBENCH_REPO_ROOT', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('workbench endpoint enabled in development', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    server: { env: { NODE_ENV: 'development' } },
    config: { ...config, devTools: { accountSwitcher: { enabled: true } } },
  });

  test(
    '验收 1：管理员拿到 200 的 HTML，五块都在，响应头是约定的那一组',
    async ({ testApp }) => {
      const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
      const response = await admin.fetch('/dev/workbench');
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe(
        'text/html; charset=utf-8',
      );
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('content-security-policy')).toBe(
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      );
      const html = await response.text();
      for (const section of SECTIONS) {
        expect(html, `缺少区块 ${section}`).toContain(
          `data-section="${section}"`,
        );
      }
      expect(html).toContain('调度工作台');
    },
    60_000,
  );

  test(
    '全新克隆的开关组合：没有运行记录目录、没有 gh，端点仍 200，五块骨架都在，缺的写取不到',
    async ({ testApp }) => {
      // CI 镜像与任何全新克隆里都没有被忽略的 .local/ 状态、没有本机运行记录目录、没有 gh；
      // beforeEach 已把运行记录目录指到不存在的路径、把 gh 关掉，复现的就是这套输入。
      // 老版本在镜像上（白名单没带 workbench.mjs，或脚本找不到仓库根）整页 500。
      const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
      const response = await admin.fetch('/dev/workbench');
      expect(response.status).toBe(200);
      const html = await response.text();
      for (const section of SECTIONS) {
        expect(html, `缺少区块 ${section}`).toContain(`data-section="${section}"`);
      }
      for (const heading of [
        '1. 在等你的事',
        '2. 子代理',
        '3. 需求看板',
        '4. 合并请求与流水线',
        '5. 你提过的反馈',
      ]) {
        expect(html, `缺少标题 ${heading}`).toContain(`<h2>${heading}</h2>`);
      }
      // 运行记录与远端取不到只影响对应块，页面照常生成。
      expect(html).toContain('取不到');
      const text = html
        .replace(/<style[\s\S]*?<\/style>/giu, ' ')
        .replace(/<[^>]+>/gu, '');
      expect(text).not.toContain('undefined');
      expect(text).not.toContain('[object Object]');
    },
    60_000,
  );

  test(
    '验收 9：应用内链接跟本次请求的来源与应用前缀走，仓库文件链接渲染成纯文本',
    async ({ testApp }) => {
      const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
      const response = await admin.fetch('/dev/workbench');
      expect(response.status).toBe(200);
      const html = await response.text();
      const base = `http://localhost${testApp.publicBasePath.replace(/\/$/u, '')}`;
      expect(html).toContain(`href="${base}/dev/confirmations"`);
      expect(html).not.toContain('http://127.0.0.1:13000');
      expect(html).toContain(
        '本机文件：HANDOFF/tasks/waiting-on-user.md',
      );
      expect(html).not.toContain('href="../../HANDOFF/');
    },
    60_000,
  );

  test('验收 2：未登录 401，响应体里没有页面内容', async ({ testApp }) => {
    const response = await testApp.request('/dev/workbench');
    expect(response.status).toBe(401);
    const text = await response.text();
    expect(text).not.toContain(PAGE_MARKER);
    expect(text).not.toContain('调度工作台');
  });

  test(
    '验收 2：业务角色 403 DEV_TOOLS_ADMIN_ONLY，响应体里没有页面内容',
    async ({ testApp }) => {
      const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
      const listed = await admin.fetch('/dev-tools/accounts');
      expect(listed.status).toBe(200);
      const accounts = (
        (await listed.json()) as {
          data: readonly { id: string; username: string }[];
        }
      ).data;
      const staff = accounts.find(
        (account) => account.username === 'demo.staff',
      );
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

      const response = await testApp.request('/dev/workbench', {
        headers: { cookie },
      });
      expect(response.status).toBe(403);
      const text = await response.text();
      const body = JSON.parse(text) as { error?: { reason?: string } };
      expect(body.error?.reason).toBe('DEV_TOOLS_ADMIN_ONLY');
      expect(text).not.toContain(PAGE_MARKER);
      expect(text).not.toContain('调度工作台');
    },
    60_000,
  );

  test(
    '验收 4：脚本退出非零 → 500 DEV_WORKBENCH_FAILED，不回半页内容',
    async ({ testApp }) => {
      const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
      vi.stubEnv('WORKBENCH_REPO_ROOT', noRepo);
      const response = await admin.fetch('/dev/workbench');
      expect(response.status).toBe(500);
      const text = await response.text();
      const body = JSON.parse(text) as { error?: { reason?: string } };
      expect(body.error?.reason).toBe('DEV_WORKBENCH_FAILED');
      expect(text).not.toContain(PAGE_MARKER);
    },
    60_000,
  );

  test(
    '验收 5：两个请求同时到 → 都 200，内容都是完整的页面',
    async ({ testApp }) => {
      const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
      const [first, second] = await Promise.all([
        admin.fetch('/dev/workbench'),
        admin.fetch('/dev/workbench'),
      ]);
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      const pages = await Promise.all([first.text(), second.text()]);
      for (const html of pages) {
        for (const section of SECTIONS) {
          expect(html, `缺少区块 ${section}`).toContain(
            `data-section="${section}"`,
          );
        }
      }
    },
    120_000,
  );
});

describe('workbench endpoint off by default', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    config,
  });

  test('验收 3：开关关着 → 404（路由没注册）', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const response = await admin.fetch('/dev/workbench');
    expect(response.status).toBe(404);
  });
});

describe('workbench child process environment', () => {
  it('只传 PATH/HOME/LANG/TZ 与 WORKBENCH_*，应用配置的键不进子进程', () => {
    const env = workbenchChildEnv(
      {
        PATH: '/usr/bin',
        HOME: '/home/tester',
        LANG: 'zh_CN.UTF-8',
        TZ: 'Asia/Shanghai',
        WORKBENCH_GH_MODE: 'off',
        WORKBENCH_REPO_ROOT: '/tmp/fixture',
        HS_WORKBENCH_SECRET: 'must-not-reach-the-script',
        DATABASE_URL: 'postgres://user:secret@host/db',
      },
      { appBase: 'https://demo.example:13000/main', appMode: true },
    );
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/tester',
      LANG: 'zh_CN.UTF-8',
      TZ: 'Asia/Shanghai',
      WORKBENCH_GH_MODE: 'off',
      WORKBENCH_REPO_ROOT: '/tmp/fixture',
      WORKBENCH_APP_BASE: 'https://demo.example:13000/main',
      WORKBENCH_IN_APP: '1',
    });
    expect(env).not.toHaveProperty('HS_WORKBENCH_SECRET');
    expect(env).not.toHaveProperty('DATABASE_URL');
  });
});
