import { renderSettingsClient as renderWithApp } from '../helpers/settings-client.js';
import { answerApi } from '@nocobase/app-testing/client';
import { apiClientToken, type ClientApplication } from '@nocobase/app-client';
import {
  AuthorizationClient,
  authorizationClientToken,
} from '@nocobase/app-plugin-authorization/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import UsersPage from '../../client/pages/settings/users.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

/**
 * R-128：管理员在用户管理页替别人重置口令。
 * ① 有授权的账号在别的用户行打开对话框，输入两遍新口令，请求体只有 `{ password }`，
 *    成功后提示已重置且新口令只在这个对话框里出现一次；
 * ② 少于 8 位或两次不一致时前端拦住、不发请求；
 * ③ 没有 `reset-password` 授权的账号看不到入口（服务端拒绝在 server 测试里验）；
 * ④ 对自己不显示入口。
 */
const namespace = '@nocobase/user-reset-password-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};
const services = (app: ClientApplication) =>
  app.container.instance(
    authorizationClientToken,
    new AuthorizationClient(app.container.resolve(apiClientToken)),
  );
const words = zhCN.settings;
const userRow = {
  id: 'alice',
  name: 'Alice',
  email: 'alice@example.test',
  disabledAt: null as string | null,
  roleScopes: {},
};
const options = { data: { roleScopes: [] } };
const actionsLabel = words.actionsFor.replace('{{name}}', 'Alice');
const NEW_PASSWORD = 'New-password-123';

interface Call {
  readonly path: string;
  readonly method: string;
  readonly json?: unknown;
}

function api({
  unrestricted = true,
  actions = [],
  rows = [userRow],
}: {
  readonly unrestricted?: boolean;
  readonly actions?: readonly string[];
  readonly rows?: readonly (typeof userRow)[];
} = {}) {
  return vi.fn(({ path }: Call) => {
    if (path === 'authorization/permissions')
      return {
        data: {
          unrestricted,
          permissions: actions.length
            ? [{ resource: { type: 'user', id: 'alice' }, actions }]
            : [],
        },
      };
    if (path === 'users/options') return options;
    if (path === 'users/alice/resetPassword') return { data: null };
    return { data: rows, meta: { total: rows.length } };
  });
}

async function renderUsers(
  fetch: ReturnType<typeof api>,
  route = '/settings/users',
) {
  return await renderWithApp(<UsersPage />, {
    route,
    locale: 'zh-CN',
    namespace,
    namespaces,
    services,
    fetch: answerApi(fetch),
  });
}

async function openResetDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole('button', {
      name: actionsLabel,
      expanded: false,
    }),
  );
  await user.click(
    await screen.findByRole('menuitem', {
      name: words.resetPassword,
      exact: true,
    }),
  );
  return await screen.findByRole('dialog', {
    name: words.resetPasswordTitle.replace('{{name}}', 'Alice'),
  });
}

function resetCalls(fetch: ReturnType<typeof api>): Call[] {
  return fetch.mock.calls
    .map(([call]) => call as Call)
    .filter((call) => call.path === 'users/alice/resetPassword');
}

describe('管理员替他人重置口令', () => {
  it('输入两遍新口令后只发新口令，成功后只显示一次并能关闭', async () => {
    const user = userEvent.setup();
    const fetch = api();
    await renderUsers(fetch);
    const dialog = await openResetDialog(user);
    await user.type(
      within(dialog).getByLabelText(`${words.newPassword} *`),
      NEW_PASSWORD,
    );
    await user.type(
      within(dialog).getByLabelText(`${words.confirmPassword} *`),
      NEW_PASSWORD,
    );
    await user.click(
      within(dialog).getByRole('button', {
        name: words.resetPasswordSubmit,
        exact: true,
      }),
    );
    await waitFor(() => expect(resetCalls(fetch)).toHaveLength(1));
    expect(resetCalls(fetch)[0]).toMatchObject({ method: 'POST' });
    // 请求体严格只有 password：多一个键都会被 toEqual 抓到。
    expect(resetCalls(fetch)[0]?.json).toEqual({ password: NEW_PASSWORD });
    expect(
      await within(dialog).findByText(words.resetPasswordDone),
    ).toBeVisible();
    expect(within(dialog).getByDisplayValue(NEW_PASSWORD)).toBeVisible();
    await user.click(
      within(dialog).getByRole('button', { name: words.done, exact: true }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    // 再打开一次：新口令不在界面上留下任何痕迹。
    const reopened = await openResetDialog(user);
    const reopenedPassword = await within(reopened).findByLabelText(
      `${words.newPassword} *`,
    );
    expect(reopenedPassword).toHaveValue('');
    expect(
      within(reopened).queryByDisplayValue(NEW_PASSWORD),
    ).not.toBeInTheDocument();
  });

  it('少于 8 位或两次不一致时拦住并完全不发请求', async () => {
    const user = userEvent.setup();
    const fetch = api();
    await renderUsers(fetch);
    const dialog = await openResetDialog(user);
    const password = await within(dialog).findByLabelText(
      `${words.newPassword} *`,
    );
    const confirmation = within(dialog).getByLabelText(
      `${words.confirmPassword} *`,
    );
    const submit = within(dialog).getByRole('button', {
      name: words.resetPasswordSubmit,
      exact: true,
    });
    await user.type(password, 'short12');
    await user.type(confirmation, 'short12');
    await user.click(submit);
    expect(
      await within(dialog).findByText(words.resetPasswordTooShort),
    ).toBeVisible();
    expect(resetCalls(fetch)).toHaveLength(0);
    await user.clear(password);
    await user.clear(confirmation);
    await user.type(password, NEW_PASSWORD);
    await user.type(confirmation, `${NEW_PASSWORD}x`);
    await user.click(submit);
    expect(
      await within(dialog).findByText(words.resetPasswordMismatch),
    ).toBeVisible();
    expect(resetCalls(fetch)).toHaveLength(0);
  });

  it('随机生成把同一个口令填进两栏，提交的就是这一串', async () => {
    const user = userEvent.setup();
    const fetch = api();
    await renderUsers(fetch);
    const dialog = await openResetDialog(user);
    await user.click(
      within(dialog).getByRole('button', {
        name: words.generatePassword,
        exact: true,
      }),
    );
    const password = (await within(dialog).findByLabelText(
      `${words.newPassword} *`,
    )) as HTMLInputElement;
    const confirmation = within(dialog).getByLabelText(
      `${words.confirmPassword} *`,
    ) as HTMLInputElement;
    await waitFor(() =>
      expect(password.value.length).toBeGreaterThanOrEqual(8),
    );
    expect(confirmation.value).toBe(password.value);
    await user.click(
      within(dialog).getByRole('button', {
        name: words.resetPasswordSubmit,
        exact: true,
      }),
    );
    await waitFor(() => expect(resetCalls(fetch)).toHaveLength(1));
    expect(resetCalls(fetch)[0]?.json).toEqual({ password: password.value });
    expect(
      await within(dialog).findByDisplayValue(password.value),
    ).toBeVisible();
  });

  it('没有重置口令授权时不显示入口，其它管理动作仍然在', async () => {
    const user = userEvent.setup();
    const fetch = api({
      unrestricted: false,
      actions: ['read', 'update', 'disable', 'revoke-sessions'],
    });
    await renderUsers(fetch);
    await user.click(
      await screen.findByRole('button', {
        name: actionsLabel,
        expanded: false,
      }),
    );
    expect(
      await screen.findByRole('menuitem', {
        name: words.disable,
        exact: true,
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole('menuitem', {
        name: words.resetPassword,
        exact: true,
      }),
    ).not.toBeInTheDocument();
  });

  it('自己的行不显示重置口令入口', async () => {
    const user = userEvent.setup();
    const self = {
      ...userRow,
      id: 'settings-test-user',
      name: 'Alice',
    };
    const fetch = api({ rows: [self] });
    await renderUsers(fetch);
    await user.click(
      await screen.findByRole('button', {
        name: actionsLabel,
        expanded: false,
      }),
    );
    expect(
      await screen.findByRole('menuitem', {
        name: words.disable,
        exact: true,
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole('menuitem', {
        name: words.resetPassword,
        exact: true,
      }),
    ).not.toBeInTheDocument();
  });
});
