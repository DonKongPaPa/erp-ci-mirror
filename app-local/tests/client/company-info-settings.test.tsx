import { apiClientToken, toasterToken } from '@nocobase/app-client';
import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import CompanyInfoSettingsPage from '../../client/pages/settings/company-info/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/** R-132 公司信息设置页：五项都可空、读取与保存、保存失败提示（非 root 由服务端 403 挡住）。 */
const T = 15_000;
const WAIT = { timeout: T };
const C = enUS.companyInfo;
const EMPTY = { name: '', address: '', phone: '', bankName: '', accountNo: '' };
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const permissions = vi.fn(async () => ({ data: admin }));
const getSession = vi.fn(async () => ({ data: null }));
const toaster = { show: vi.fn(), close: vi.fn() };

let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? permissions() : answer(call),
);
const calls = (): ApiCall[] => api.mock.calls.map(([call]) => call);

async function renderAt() {
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route
          path='/settings/company-info'
          element={<CompanyInfoSettingsPage />}
        />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/settings/company-info',
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.instance(toasterToken, toaster);
        app.container.singleton(
          authorizationClientToken,
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

beforeEach(() => {
  api.mockClear();
  toaster.show.mockClear();
  answer = () => new Response(null, { status: 404 });
});

describe('R-132 公司信息设置页', () => {
  it('读到空形状，五个字段齐全；保存时 PATCH 五项并显示成功提示', async () => {
    let patch: ApiCall | undefined;
    answer = (call) => {
      if (call.path === 'settings/company-info' && call.method === 'GET')
        return EMPTY;
      if (call.path === 'settings/company-info' && call.method === 'PATCH') {
        patch = call;
        return { ...(call.json as object) };
      }
      return new Response(null, { status: 404 });
    };
    const user = userEvent.setup();
    await renderAt();
    const name = await screen.findByRole('textbox', { name: C.name }, WAIT);
    expect(name).toHaveValue('');
    expect(screen.getByRole('textbox', { name: C.address })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: C.phone })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: C.bankName })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: C.accountNo })).toHaveValue('');

    await user.type(name, 'Sample Company');
    await user.type(
      screen.getByRole('textbox', { name: C.address }),
      'Sample Address',
    );
    await user.type(screen.getByRole('textbox', { name: C.phone }), '555-0100');
    await user.type(
      screen.getByRole('textbox', { name: C.bankName }),
      'Sample Bank',
    );
    await user.type(
      screen.getByRole('textbox', { name: C.accountNo }),
      'ACC-0001',
    );
    await user.click(screen.getByRole('button', { name: C.save }));
    await waitFor(() => expect(patch).toBeDefined(), WAIT);
    expect(patch?.json).toEqual({
      name: 'Sample Company',
      address: 'Sample Address',
      phone: '555-0100',
      bankName: 'Sample Bank',
      accountNo: 'ACC-0001',
    });
    await waitFor(
      () =>
        expect(toaster.show).toHaveBeenCalledWith({
          type: 'success',
          title: C.saved,
        }),
      WAIT,
    );
  });

  it('空字段可直接保存；服务端 403 时显示保存失败（非 root 改不了）', async () => {
    let patch: ApiCall | undefined;
    answer = (call) => {
      if (call.path === 'settings/company-info' && call.method === 'GET')
        return EMPTY;
      if (call.path === 'settings/company-info' && call.method === 'PATCH') {
        patch = call;
        return new Response(
          JSON.stringify({
            error: { reason: 'NO_PERMISSION', message: 'denied' },
          }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(null, { status: 404 });
    };
    const user = userEvent.setup();
    await renderAt();
    await screen.findByRole('textbox', { name: C.name }, WAIT);
    await user.click(screen.getByRole('button', { name: C.save }));
    await waitFor(() => expect(patch).toBeDefined(), WAIT);
    expect(patch?.json).toEqual(EMPTY);
    await waitFor(
      () =>
        expect(toaster.show).toHaveBeenCalledWith({
          type: 'error',
          title: C.saveFailed,
        }),
      WAIT,
    );
    expect(
      calls().filter(
        (call) =>
          call.path === 'settings/company-info' && call.method === 'GET',
      ),
    ).toHaveLength(1);
  });
});
