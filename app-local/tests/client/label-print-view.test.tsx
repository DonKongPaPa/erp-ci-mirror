import { apiClientToken } from '@nocobase/app-client';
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
import { Route, Routes } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import LabelPrintViewPage from '../../client/pages/label-print/index.js';
import {
  labelLayout,
  labelPages,
  previewScale,
} from '../../client/pages/label-print/model.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R019-07 打印视图：没有 items.view / labelTemplates.view 就 403 且不取数；
 * 有则按模板毫米宽高与 A4 分页排版、数据就绪后自动调起浏览器打印。
 * 示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const permission = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const snapshot = (
  ...items: { resource: { type: string; id: string }; actions: string[] }[]
): AuthorizationSnapshot => ({ unrestricted: false, permissions: items });

const TEMPLATE = {
  id: 't1',
  name: 'Material 100 × 50',
  widthMm: 100,
  heightMm: 50,
  fields: ['itemCode', 'itemName', 'unit', 'quantity'],
  fontSize: 'medium',
  isDefault: true,
  createdAt: '2026-12-13T00:00:00.000Z',
  updatedAt: '2026-12-13T00:00:00.000Z',
};
const ITEM = {
  id: 'i1',
  code: 'M001',
  name: 'Sample brass sheet',
  spec: '2.0mm',
  unitCode: 'KG',
  categoryCode: 'C1',
};
const UNITS = { items: [{ code: 'KG', name: 'Kilogram' }] };
const CATEGORIES = { items: [{ code: 'C1', name: 'Metal' }] };

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));
const print = vi.fn();

async function renderAt(path: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/label-print/:itemId' element={<LabelPrintViewPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: path,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const dataCalls = () =>
  api.mock.calls.map(([call]) => call).filter(
    (call) =>
      call.method === 'GET' &&
      ['label-templates/', 'items/', 'units', 'item-categories'].some(
        (prefix) => call.path.startsWith(prefix) || call.path === prefix,
      ),
  );

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  print.mockClear();
  Object.defineProperty(window, 'print', { value: print, configurable: true });
  answer = (call) => {
    if (call.path === 'label-templates/t1') return TEMPLATE;
    if (call.path === 'items/i1') return ITEM;
    if (call.path === 'units') return UNITS;
    if (call.path === 'item-categories') return CATEGORIES;
    return new Response(null, { status: 404 });
  };
});

it('A4 排布参数：按毫米宽高算列 × 行，分页不丢张', () => {
  expect(labelLayout(100, 50)).toEqual({ columns: 1, rows: 5, perPage: 5 });
  expect(labelLayout(80, 40)).toEqual({ columns: 2, rows: 6, perPage: 12 });
  expect(labelLayout(210, 297)).toEqual({ columns: 1, rows: 1, perPage: 1 });
  const pages = labelPages(12, 5);
  expect(pages).toHaveLength(3);
  expect(pages.flat()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  // 375 的内容区约 346px，194mm≈733px：缩到容器宽度；宽屏不放大。
  expect(previewScale(346, 194)).toBeLessThan(1);
  expect(previewScale(1181, 194)).toBe(1);
  expect(previewScale(0, 194)).toBe(1);
});

it('有查看权限：渲染 12 张 100×50 的标签、分成 3 页并自动调起打印', async () => {
  await renderAt(
    '/label-print/i1?templateId=t1&copies=12&quantity=25',
    snapshot(permission('items', ['view']), permission('labelTemplates', ['view'])),
  );
  const labels = await screen.findAllByTestId('label-print-label', {}, WAIT);
  expect(labels).toHaveLength(12);
  expect(screen.getAllByTestId('label-print-page')).toHaveLength(3);
  const first = labels[0]!;
  expect(within(first).getByText('M001')).toBeVisible();
  expect(within(first).getByText('Sample brass sheet')).toBeVisible();
  expect(within(first).getByText('Kilogram')).toBeVisible();
  expect(within(first).getByText('25')).toBeVisible();
  // 100×50 毫米：每页 1 列 × 5 行，页上网格的列数与标签一行的宽度都来自模板。
  // jsdom 会把 mm 换算成 px，直接读内联样式原文。
  expect(first.getAttribute('style') ?? '').toContain('width: 100mm');
  expect(first.getAttribute('style') ?? '').toContain('height: 50mm');
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1), WAIT);
  // 只打文字：页面上没有画条码 / 二维码的图形元素。
  expect(document.querySelector('canvas')).toBeNull();
  expect(document.querySelector('svg')).toBeNull();
});

it('纸面装在自己的横向滚动容器里，窄视口不裁标签', async () => {
  await renderAt(
    '/label-print/i1?templateId=t1&copies=2',
    snapshot(permission('items', ['view']), permission('labelTemplates', ['view'])),
  );
  const scroll = await screen.findByTestId('label-print-scroll', {}, WAIT);
  expect(scroll).toHaveClass('overflow-x-auto');
  // 窄视口里缩放层也在滚动容器内，纸面按容器宽度缩，标签不被裁。
  expect(within(scroll).getByTestId('label-print-scale')).toHaveClass('label-print-scale');
  const pages = screen.getAllByTestId('label-print-page');
  expect(pages).toHaveLength(1);
  expect(scroll).toContainElement(pages[0]!);
  // 纸面宽度来自 CSS 的 194mm；标签不被外层裁掉，靠这个容器横向滚动。
  expect(pages[0]).toHaveClass('label-print-page');
});

it('没有查看权限时显示 403，且不发任何取数请求', async () => {
  await renderAt(
    '/label-print/i1?templateId=t1&copies=12',
    snapshot(permission('labelTemplates', ['view'])),
  );
  await screen.findByTestId('label-print-denied', {}, WAIT);
  expect(dataCalls()).toHaveLength(0);
  expect(print).not.toHaveBeenCalled();
});

it('份数不在 1–200 时给提示，不打印', async () => {
  await renderAt(
    '/label-print/i1?templateId=t1&copies=0',
    snapshot(permission('items', ['view']), permission('labelTemplates', ['view'])),
  );
  expect(await screen.findByText(enUS.labelPrint.copiesInvalid, {}, WAIT)).toBeVisible();
  expect(print).not.toHaveBeenCalled();
  expect(dataCalls()).toHaveLength(0);
});
