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
import DocPrintTemplatesPage from '../../client/pages/settings/doc-print-templates/index.js';
import PrecisionSettingsPage from '../../client/pages/settings/precision/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-SET-019 / 027 的两个设置页：组件测试只换掉 HTTP，路由、翻译、按钮都是真的。
 * 断言照验收标准写：默认 3 位、只能调高、三张模板可设默认。数据一律编造。
 */
const WAIT = { timeout: 15_000 };
const P = enUS.precisionSettings;
const D = enUS.docPrintTemplates;
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const permissions = vi.fn(async () => ({ data: admin }));
const getSession = vi.fn(async () => ({ data: null }));

/** 服务端回的是 i18n 键，设置页负责翻译。 */
const TEMPLATES = [
  { code: 'internal-use-triplicate', name: 'docPrintTemplates.name.internalUse', docType: 'internal-use', maxLines: 20 },
  { code: 'sales-issue-triplicate', name: 'docPrintTemplates.name.salesIssue', docType: 'sales-issue', maxLines: 20 },
  { code: 'purchase-receipt-triplicate', name: 'docPrintTemplates.name.purchaseReceipt', docType: 'purchase-receipt', maxLines: 20 },
];

let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? permissions()
    : answer(call),
);
const calls = (): ApiCall[] => api.mock.calls.map(([call]) => call);
const toasts: Array<{ readonly type: string; readonly title: string }> = [];
const toaster = {
  show: vi.fn((options: { type: string; title: string }) => {
    toasts.push({ type: options.type, title: options.title });
    return `toast-${toasts.length}`;
  }),
  close: vi.fn(() => {}),
};

async function renderAt(route: string) {
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/settings/precision' element={<PrecisionSettingsPage />} />
        <Route path='/settings/doc-print-templates' element={<DocPrintTemplatesPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.instance(toasterToken, toaster);
        app.container.singleton(
          authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

beforeEach(() => {
  api.mockClear();
  toaster.show.mockClear();
  toasts.length = 0;
  answer = () => new Response(null, { status: 404 });
});

describe('RS-SET-019 数据精度设置页', () => {
  it('读到默认 3/3，数量调到 4 后 PATCH 提交 4/3', async () => {
    let patch: ApiCall | undefined;
    answer = (call) => {
      if (call.path === 'settings/precision' && call.method === 'GET')
        return { qty: 3, price: 3 };
      if (call.path === 'settings/precision' && call.method === 'PATCH') {
        patch = call;
        return { qty: 4, price: 3 };
      }
      return new Response(null, { status: 404 });
    };
    const user = userEvent.setup();
    await renderAt('/settings/precision');

    const qty = await screen.findByRole('spinbutton', { name: P.qty }, WAIT);
    expect(qty).toHaveValue(3);
    expect(screen.getByRole('spinbutton', { name: P.price })).toHaveValue(3);

    await user.clear(qty);
    await user.type(qty, '4');
    await user.click(screen.getByRole('button', { name: P.save }));

    await waitFor(() => {
      expect(patch).toBeDefined();
      expect(patch?.json).toEqual({ qty: 4, price: 3 });
    }, WAIT);
    expect(calls().some((call) => call.path === 'settings/precision' && call.method === 'PATCH'))
      .toBe(true);
  });

  it('服务端 422 PRECISION_CANNOT_DECREASE 显示专用文案', async () => {
    answer = (call) => {
      if (call.path === 'settings/precision' && call.method === 'GET')
        return { qty: 4, price: 3 };
      if (call.path === 'settings/precision' && call.method === 'PATCH')
        return new Response(
          JSON.stringify({
            error: { reason: 'PRECISION_CANNOT_DECREASE', message: 'cannot decrease' },
          }),
          { status: 422 },
        );
      return new Response(null, { status: 404 });
    };
    const user = userEvent.setup();
    await renderAt('/settings/precision');

    const qty = await screen.findByRole('spinbutton', { name: P.qty }, WAIT);
    await user.clear(qty);
    await user.type(qty, '3');
    const saveButton = await waitFor(
      () => {
        const button = screen.getByRole('button', { name: P.save });
        expect(button).toBeEnabled();
        return button;
      },
      WAIT,
    );
    await user.click(saveButton);

    await waitFor(() => {
      expect(calls().some((call) => call.path === 'settings/precision' && call.method === 'PATCH'))
        .toBe(true);
    }, WAIT);
    await waitFor(() => {
      expect(toasts.some((one) => one.type === 'error' && one.title === P.cannotDecrease))
        .toBe(true);
    }, WAIT);
  });
});

describe('RS-SET-027 打印模板列表页', () => {
  it('列出三张模板，设为默认后提交对应 docType 与编码并显示当前默认', async () => {
    let defaults: Record<string, string> = {};
    let patch: ApiCall | undefined;
    answer = (call) => {
      if (call.path === 'doc-print/templates' && call.method === 'GET')
        return { items: TEMPLATES, defaults };
      if (call.path === 'doc-print/templates/default' && call.method === 'PATCH') {
        patch = call;
        defaults = { 'internal-use': 'internal-use-triplicate' };
        return { defaultTemplates: defaults };
      }
      return new Response(null, { status: 404 });
    };
    const user = userEvent.setup();
    await renderAt('/settings/doc-print-templates');

    expect(await screen.findByText(D.name.internalUse, {}, WAIT)).toBeTruthy();
    expect(screen.getByText(D.name.salesIssue)).toBeTruthy();
    expect(screen.getByText(D.name.purchaseReceipt)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: new RegExp(D.setDefault) })).toHaveLength(3);

    await user.click(
      screen.getByRole('button', {
        name: `${D.setDefault} ${D.name.internalUse}`,
      }),
    );
    await waitFor(() => {
      expect(patch).toBeDefined();
      expect(patch?.json).toEqual({
        docType: 'internal-use',
        templateCode: 'internal-use-triplicate',
      });
    }, WAIT);
    expect(await screen.findByText(D.default, {}, WAIT)).toBeTruthy();
  });
});
