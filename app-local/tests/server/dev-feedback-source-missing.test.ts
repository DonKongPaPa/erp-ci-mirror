// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { afterAll, describe, expect } from 'vitest';

import {
  readChecklist,
  readFeedbackState,
} from '../../server/dev-tools/feedback-files.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 数据源缺失（脱敏镜像不带 HANDOFF/）时，读取端点回 200 空快照而不是 503：
 * 页面显示空态；文件读取函数回空清单与空状态，不把 undefined 交给客户端去 map。
 */

const repo = mkdtempSync(path.join(tmpdir(), 'hs-feedback-source-missing-'));
process.env.FEEDBACK_REPO_ROOT = repo;

afterAll(() => {
  delete process.env.FEEDBACK_REPO_ROOT;
  rmSync(repo, { recursive: true, force: true });
});

const config = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
};

const test = createAppTest({
  createServer: createStandaloneServer,
  scope: 'test',
  server: { env: { NODE_ENV: 'development' } },
  config: { ...config, devTools: { accountSwitcher: { enabled: true } } },
});

describe('缺少反馈数据源', () => {
  test('读取端点回 200 空快照', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const response = await admin.fetch('/dev/feedback');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        items: readonly unknown[];
        checklist: readonly unknown[];
        counts: Readonly<Record<string, number>>;
      };
    };
    expect(body.data.items).toEqual([]);
    expect(body.data.checklist).toEqual([]);
    expect(body.data.counts).toEqual({
      new: 0,
      accepted: 0,
      fixed: 0,
      wontfix: 0,
      duplicate: 0,
    });
  }, 90_000);

  test('文件读取函数回空清单与空状态', async () => {
    expect(await readChecklist()).toEqual([]);
    expect(await readFeedbackState()).toEqual({ items: [], seen: {} });
  });
});
