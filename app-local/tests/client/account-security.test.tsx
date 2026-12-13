import { DEFAULT_ADMIN_CREDENTIALS } from '@nocobase/app-plugin-authentication/testing';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';

import AccountSecurityPage from '../../client/pages/account/security.js';
import enUS from '../../client/locales/en-US.js';
import { renderAuthenticatedClient } from '../helpers/authenticated-client.js';

/**
 * 每个登录用户自己改口令的页面。
 *
 * 走真实应用与真实会话：页面提交到 Better Auth 的 `/api/auth/change-password`，
 * 服务端真的换掉口令并换发当前浏览器的会话。端点本身的错误码与其它会话失效
 * 在 `tests/server/change-password.test.ts` 里钉住，这里只验界面这一半。
 */

interface RecordedChange {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const isChangePassword = (request: Request): boolean =>
  request.method === 'POST' &&
  new URL(request.url).pathname.endsWith('/api/auth/change-password');

/** Records the one request the page may send, including its whole body. */
function recordChanges(changes: RecordedChange[]) {
  return async (request: Request): Promise<void> => {
    if (!isChangePassword(request)) return;
    changes.push({
      method: request.method,
      path: new URL(request.url).pathname,
      body: await request.clone().json(),
    });
  };
}

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  values: { current: string; next: string; confirmation: string },
): Promise<void> {
  await user.type(
    await screen.findByLabelText(enUS.accountSecurity.currentPassword),
    values.current,
  );
  await user.type(
    screen.getByLabelText(enUS.accountSecurity.newPassword),
    values.next,
  );
  await user.type(
    screen.getByLabelText(enUS.accountSecurity.confirmPassword),
    values.confirmation,
  );
}

it('renders the three password fields without revealing their values', async () => {
  await renderAuthenticatedClient(<AccountSecurityPage />, {
    route: '/account/security',
    locale: 'en-US',
  });
  await screen.findByRole('heading', { name: enUS.accountSecurity.title });
  for (const label of [
    enUS.accountSecurity.currentPassword,
    enUS.accountSecurity.newPassword,
    enUS.accountSecurity.confirmPassword,
  ]) {
    const field = screen.getByLabelText(label);
    expect(field).toHaveAttribute('type', 'password');
    expect(field).toHaveValue('');
  }
  expect(
    screen.getByRole('button', { name: enUS.accountSecurity.submit }),
  ).toBeEnabled();
});

it('does not submit when the two new passwords differ and says why', async () => {
  const changes: RecordedChange[] = [];
  await renderAuthenticatedClient(<AccountSecurityPage />, {
    route: '/account/security',
    locale: 'en-US',
    beforeRequest: recordChanges(changes),
  });
  const user = userEvent.setup();
  await fill(user, {
    current: DEFAULT_ADMIN_CREDENTIALS.password,
    next: 'new-password-123',
    confirmation: 'new-password-456',
  });
  await user.click(
    screen.getByRole('button', { name: enUS.accountSecurity.submit }),
  );
  expect(await screen.findByText(enUS.accountSecurity.mismatch)).toBeVisible();
  expect(changes).toHaveLength(0);
});

it('rejects a short new password before sending it', async () => {
  const changes: RecordedChange[] = [];
  await renderAuthenticatedClient(<AccountSecurityPage />, {
    route: '/account/security',
    locale: 'en-US',
    beforeRequest: recordChanges(changes),
  });
  const user = userEvent.setup();
  await fill(user, {
    current: DEFAULT_ADMIN_CREDENTIALS.password,
    next: 'short',
    confirmation: 'short',
  });
  await user.click(
    screen.getByRole('button', { name: enUS.accountSecurity.submit }),
  );
  expect(await screen.findByText(enUS.accountSecurity.tooShort)).toBeVisible();
  expect(changes).toHaveLength(0);
});

it('changes the password with the current session and tells the person to sign in again elsewhere', async () => {
  const changes: RecordedChange[] = [];
  const view = await renderAuthenticatedClient(<AccountSecurityPage />, {
    route: '/account/security',
    locale: 'en-US',
    beforeRequest: recordChanges(changes),
  });
  const user = userEvent.setup();
  await fill(user, {
    current: DEFAULT_ADMIN_CREDENTIALS.password,
    next: 'new-password-123',
    confirmation: 'new-password-123',
  });
  await user.click(
    screen.getByRole('button', { name: enUS.accountSecurity.submit }),
  );
  await waitFor(
    () =>
      expect(view.toasts().map((toast) => toast.title)).toContain(
        enUS.accountSecurity.success,
      ),
    { timeout: 15_000 },
  );
  // 提交体的全部键：当前口令、新口令，以及让其它会话失效的开关。
  expect(changes).toEqual([
    {
      method: 'POST',
      path: expect.stringMatching(/\/api\/auth\/change-password$/u),
      body: {
        currentPassword: DEFAULT_ADMIN_CREDENTIALS.password,
        newPassword: 'new-password-123',
        revokeOtherSessions: true,
      },
    },
  ]);
  // 框架换发了当前浏览器的会话，登录身份仍是同一个人。
  await waitFor(() =>
    expect(view.identity().session?.user.id).toBe(view.session.user.id),
  );
  expect(view.toasts().filter((toast) => toast.type === 'error')).toHaveLength(
    0,
  );
});
