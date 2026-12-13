// @vitest-environment node
import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import { loggingToken } from '@nocobase/app-server/logging';
import { expect, test as vitestTest, vi } from 'vitest';

import SelfSignUpNoticeProvider from '../../server/providers/self-sign-up-notice.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest, createTestApp } from '../helpers/test-app.js';

/**
 * 生产环境默认关闭自助注册（2026-12-17 上线前的安全默认值）。
 *
 * 代码默认值必须安全：部署产物只带框架模板 `config.example.yml`，漏写开关的正式部署也不能
 * 让任何能打开注册页的人自建账号。只有配置文件里显式写 `disableSignUp: false` 才开放，
 * 开放时由启动提示说明。非生产环境（开发、测试）行为不变，默认开放。
 */

const config = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
};

const json = (payload: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: 'http://localhost' },
  body: JSON.stringify(payload),
});

const signUpBody = () => {
  const email = `self-sign-up-${randomUUID()}@example.test`;
  return {
    email,
    name: 'Self Sign-up',
    password: 'Self-sign-up-test-123!',
  };
};

const test = createAppTest({
  createServer: createStandaloneServer,
  server: { env: { NODE_ENV: 'production' } },
  config,
});

test('refuses self sign-up in production unless the configuration explicitly opens it', async ({
  testApp,
  app,
}) => {
  const response = await testApp.request(
    '/auth/sign-up/email',
    json(signUpBody()),
  );

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    code: 'EMAIL_PASSWORD_SIGN_UP_DISABLED',
    message: 'Email and password sign up is not enabled',
  });
  expect(app.config.get('auth.emailAndPassword.disableSignUp')).toBe(true);
  // 公开配置是浏览器判断要不要显示注册入口的唯一来源；必须与端点一致。
  expect(app.config.publicValues?.()).toMatchObject({
    auth: {
      emailAndPassword: { enabled: true, disableSignUp: true },
    },
  });
});

vitestTest(
  'accepts self sign-up in production when disableSignUp is explicitly false',
  async () => {
    const opened = await createTestApp({
      createServer: createStandaloneServer,
      server: { env: { NODE_ENV: 'production' } },
      config: {
        ...config,
        auth: {
          ...config.auth,
          emailAndPassword: { disableSignUp: false },
        },
      },
    });
    try {
      const payload = signUpBody();
      const response = await opened.request(
        '/auth/sign-up/email',
        json(payload),
      );

      expect(response.status).toBe(200);
      expect((await response.json()).user).toMatchObject({
        email: payload.email,
      });
      expect(
        opened.application.config.get('auth.emailAndPassword.disableSignUp'),
      ).toBe(false);
      expect(opened.application.config.publicValues?.()).toMatchObject({
        auth: {
          emailAndPassword: { enabled: true, disableSignUp: false },
        },
      });
    } finally {
      await opened.close();
    }
  },
);

function noticeApp(
  nodeEnv: string | undefined,
  emailAndPassword: { enabled?: boolean; disableSignUp?: boolean } = {},
) {
  const warn = vi.fn();
  const app = {
    nodeEnv,
    config: {
      get: (path: string) =>
        path === 'auth' ? { emailAndPassword } : undefined,
    },
    container: {
      has: (token: unknown) => token === loggingToken,
      resolve: () => ({ getLogger: () => ({ warn }) }),
    },
  } as unknown as Application;
  return { app, warn };
}

vitestTest(
  'prints a startup notice when production explicitly opens self sign-up',
  async () => {
    const { app, warn } = noticeApp('production', { disableSignUp: false });

    await new SelfSignUpNoticeProvider(app).boot();

    expect(warn).toHaveBeenCalledWith(
      { configKey: 'auth.emailAndPassword.disableSignUp' },
      expect.stringContaining('生产环境的自助注册已被显式打开'),
    );
  },
);

vitestTest.each([
  ['production', { disableSignUp: true }],
  ['production', {}],
  ['production', { enabled: false, disableSignUp: false }],
  ['development', { disableSignUp: false }],
  ['test', { disableSignUp: false }],
] as const)(
  'stays silent unless production explicitly opens self sign-up (%s, %O)',
  async (nodeEnv, emailAndPassword) => {
    const { app, warn } = noticeApp(nodeEnv, emailAndPassword);

    await new SelfSignUpNoticeProvider(app).boot();

    expect(warn).not.toHaveBeenCalled();
  },
);
