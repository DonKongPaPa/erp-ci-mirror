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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import LabelTemplateEditPage from '../../client/pages/settings/label-templates/edit.js';
import LabelTemplatesPage from '../../client/pages/settings/label-templates/index.js';
import LabelTemplateNewPage from '../../client/pages/settings/label-templates/new.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R019-07 标签模板维护页：列表、设默认、删除、新建 / 编辑、宽高与字段校验、
 * 没有维护权限时看不到写入口。真实 hook 与路由容器，只把 HTTP 换成夹具。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.labelTemplates;
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'labelTemplates' }, actions: ['view'] },
  ],
};
const notFound = () => new Response(null, { status: 404 });

const TEMPLATE = {
  id: 't1',
  name: 'Material 100 × 50',
  widthMm: 100,
  heightMm: 50,
  fields: ['itemCode', 'itemName'],
  fontSize: 'medium',
  isDefault: false,
  createdAt: '2026-12-13T00:00:00.000Z',
  updatedAt: '2026-12-13T00:00:00.000Z',
};
const DEFAULT_TEMPLATE = {
  ...TEMPLATE,
  id: 't2',
  name: 'Default 80 × 40',
  widthMm: 80,
  heightMm: 40,
  isDefault: true,
};

let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const calls = (): ApiCall[] => api.mock.calls.map(([call]) => call);
const getSession = vi.fn(async () => ({ data: null }));
const toaster = { show: vi.fn(() => 'toast-1'), close: vi.fn(() => {}) };

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/settings/label-templates' element={<LabelTemplatesPage />}>
          <Route path='new' element={<LabelTemplateNewPage />} />
          <Route path=':templateId/edit' element={<LabelTemplateEditPage />} />
        </Route>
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
  getSession.mockClear();
  toaster.show.mockClear();
  handlers = {
    'GET label-templates': () => ({ items: [DEFAULT_TEMPLATE, TEMPLATE] }),
  };
});

describe('R019-07 标签模板维护页', () => {
  it('列出名称、毫米尺寸、字段、字号与默认位，并说明只打文字', async () => {
    await renderAt('/settings/label-templates', admin);
    expect(await screen.findByText(TEMPLATE.name, {}, WAIT)).toBeVisible();
    expect(screen.getByText(DEFAULT_TEMPLATE.name)).toBeVisible();
    const row = screen.getByText(TEMPLATE.name).closest('li');
    expect(row).not.toBeNull();
    // 尺寸、字段与字号都从模板行读回：一行文本里要有宽、高、毫米与字段名。
    const rowText = row?.textContent ?? '';
    expect(rowText).toContain('100');
    expect(rowText).toContain('50');
    expect(rowText).toContain('mm');
    expect(within(row as HTMLElement).getByText('Item code / Item name')).toBeVisible();
    expect(rowText).toContain(L.fontSizeValue.medium);
    expect(screen.getAllByText(L.default).length).toBeGreaterThan(0);
    expect(screen.getByText(L.note)).toBeVisible();
    // 默认模板不给删除入口。
    expect(screen.queryByRole('button', { name: `${L.delete} ${DEFAULT_TEMPLATE.name}` }))
      .toBeNull();
  });

  it('设默认发 POST；删除非默认模板先确认再 DELETE', async () => {
    const user = userEvent.setup();
    await renderAt('/settings/label-templates', admin);
    await screen.findByText(TEMPLATE.name, {}, WAIT);
    await user.click(
      screen.getByRole('button', { name: `${L.setDefault} ${TEMPLATE.name}` }),
    );
    await waitFor(() => {
      expect(calls().some((call) =>
        call.path === 'label-templates/t1/default' && call.method === 'POST')).toBe(true);
    }, WAIT);

    await user.click(
      screen.getByRole('button', { name: `${L.delete} ${TEMPLATE.name}` }),
    );
    const confirm = await screen.findByRole('alertdialog', {}, WAIT);
    expect(within(confirm).getByText(L.deleteDescription)).toBeVisible();
    await user.click(within(confirm).getByRole('button', { name: L.delete }));
    await waitFor(() => {
      expect(calls().some((call) =>
        call.path === 'label-templates/t1' && call.method === 'DELETE')).toBe(true);
    }, WAIT);
  });

  it('一张模板都没有时给新建引导', async () => {
    handlers = { 'GET label-templates': () => ({ items: [] }) };
    await renderAt('/settings/label-templates', admin);
    expect(await screen.findByText(L.empty, {}, WAIT)).toBeVisible();
    expect(screen.getByText(L.emptyHint)).toBeVisible();
    // 页头与空态各有一个「新建」，两个都指向同一个新建路由。
    const newButtons = screen.getAllByRole('button', { name: L.new });
    expect(newButtons).toHaveLength(2);
    for (const button of newButtons) {
      expect(button).toHaveAttribute('href', '/settings/label-templates/new');
    }
  });

  it('没有维护权限：列表能看，但没有新建、编辑、删除、设默认入口', async () => {
    await renderAt('/settings/label-templates', viewer);
    expect(await screen.findByText(TEMPLATE.name, {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: L.new })).toBeNull();
    expect(screen.queryByRole('button', { name: `${L.edit} ${TEMPLATE.name}` })).toBeNull();
    expect(screen.queryByRole('button', { name: `${L.delete} ${TEMPLATE.name}` })).toBeNull();
    expect(screen.queryByRole('button', { name: `${L.setDefault} ${TEMPLATE.name}` }))
      .toBeNull();
  });

  it('新建：宽高越界不提交；修正后按调好的字段顺序 POST', async () => {
    let posted: ApiCall | undefined;
    handlers = {
      ...handlers,
      'POST label-templates': (call) => {
        posted = call;
        return {
          ...TEMPLATE,
          id: 't3',
          name: (call.json as { name: string }).name,
        };
      },
    };
    const user = userEvent.setup();
    await renderAt('/settings/label-templates/new', admin);

    const name = await screen.findByRole('textbox', { name: L.form.name }, WAIT);
    const width = screen.getByRole('spinbutton', { name: L.form.width });
    const height = screen.getByRole('spinbutton', { name: L.form.height });
    await user.type(name, '新标签');
    await user.clear(width);
    await user.type(width, '5');
    await user.click(screen.getByRole('button', { name: enUS.erp.actions.create }));
    expect((await screen.findAllByText(L.errors.sizeInvalid, {}, WAIT)).length)
      .toBeGreaterThan(0);
    expect(posted).toBeUndefined();

    await user.clear(width);
    await user.type(width, '80');
    await user.clear(height);
    await user.type(height, '40');
    // 默认字段是 itemCode / itemName；把 itemCode 下移，顺序变成 itemName / itemCode。
    await user.click(screen.getByRole('button', { name: 'Move Item code down' }));
    await user.click(screen.getByRole('button', { name: enUS.erp.actions.create }));

    await waitFor(() => expect(posted).toBeDefined(), WAIT);
    expect(posted?.json).toEqual({
      name: '新标签',
      widthMm: 80,
      heightMm: 40,
      fields: ['itemName', 'itemCode'],
      fontSize: 'medium',
      isDefault: false,
    });
  });

  it('字号控件显示中文档位，不是英文枚举值', async () => {
    await renderAt('/settings/label-templates/new', admin);
    const font = await screen.findByRole(
      'combobox',
      { name: L.form.fontSize },
      WAIT,
    );
    // 触发器文本里还带一个展开箭头字符；只断言翻译后的档位在、英文枚举不在。
    expect(font.textContent).toContain(L.fontSizeValue.medium);
    expect(font.textContent).not.toContain('medium');
  });

  it('同名 422：红框显示服务端原因词条，不是模板名', async () => {
    const duplicated = '界面检查标签';
    handlers = {
      ...handlers,
      'POST label-templates': () => new Response(
        JSON.stringify({
          error: {
            code: 422,
            status: 'FAILED_PRECONDITION',
            reason: 'LABEL_TEMPLATE_NAME_TAKEN',
            message: duplicated,
            metadata: { reason: duplicated },
          },
        }),
        { status: 422 },
      ),
    };
    const user = userEvent.setup();
    await renderAt('/settings/label-templates/new', admin);
    await user.type(
      await screen.findByRole('textbox', { name: L.form.name }, WAIT),
      duplicated,
    );
    await user.click(screen.getByRole('button', { name: enUS.erp.actions.create }));
    const alert = await screen.findByRole('alert', {}, WAIT);
    expect(alert).toHaveTextContent(L.errors.nameTaken);
    expect(alert).not.toHaveTextContent(duplicated);
  });

  it('编辑：改名称后 PATCH 同一条', async () => {
    let patched: ApiCall | undefined;
    handlers = {
      ...handlers,
      'PATCH label-templates/t1': (call) => {
        patched = call;
        return { ...TEMPLATE, ...(call.json as Record<string, unknown>) };
      },
    };
    const user = userEvent.setup();
    await renderAt('/settings/label-templates/t1/edit', admin);
    const name = await screen.findByRole('textbox', { name: L.form.name }, WAIT);
    expect(name).toHaveValue(TEMPLATE.name);
    await user.clear(name);
    await user.type(name, '改后的模板');
    await user.click(screen.getByRole('button', { name: enUS.erp.actions.save }));
    await waitFor(() => expect(patched).toBeDefined(), WAIT);
    expect(patched?.json).toMatchObject({
      name: '改后的模板',
      widthMm: 100,
      heightMm: 50,
      fields: ['itemCode', 'itemName'],
    });
  });
});
