import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { apiClientToken } from '@nocobase/app-client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import CustomersPage from '../../client/pages/customers/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 复刻补齐第 2 条：客户列表的来源 / 级别 / 跟进状态 / 联系记录四列与展开筛选。
 * 真实的应用 hook 与路由容器，只把 HTTP 换成夹具；示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const salesViewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [{ resource: { type: 'composite', id: 'customers' }, actions: ['view'] }],
};
const notFound = () => new Response(null, { status: 404 });

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'c1',
  code: 'CU-0001',
  name: 'Sample Buyer Co.',
  phone: null,
  email: null,
  group: null,
  salesperson: null,
  primaryContact: null,
  source: 'Sample source',
  level: 'Sample level',
  followUpStatus: 'Sample follow-up',
  lastContactAt: '2026-12-01T02:00:00.000Z',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...overrides,
});
const page = (...items: ReturnType<typeof row>[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});
const dictPage = (code: string, name: string) => ({
  items: [{ code, name, status: 'active' }],
  total: 1,
  page: 1,
  pageSize: 100,
});

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const location = useLocation();
  return (
    <>
      <span data-testid='location-pathname'>{location.pathname}</span>
      <span data-testid='location-search'>{location.search}</span>
    </>
  );
}

const listGets = () =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === 'GET' && call.path === 'customers');

async function renderAt(route: string, grants: AuthorizationSnapshot = salesViewer) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/customers' element={<CustomersPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route,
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

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = (call) => {
    if (call.method === 'GET' && call.path === 'customers')
      return page(
        row(),
        row({
          id: 'c2', code: 'CU-0002', name: 'Second Buyer Co.',
          source: null, level: null, followUpStatus: null, lastContactAt: null,
        }),
      );
    if (call.method === 'GET' && call.path === 'biz-dict/entries') {
      if (call.query?.dictType === 'customer_source') return dictPage('SRC_A', '来源甲');
      if (call.query?.dictType === 'customer_level') return dictPage('LVL_A', '级别甲');
      if (call.query?.dictType === 'follow_up_status') return dictPage('FUP_A', '跟进甲');
      if (call.query?.dictType === 'customer_group') return dictPage('GRP_A', '分组甲');
      return { items: [], total: 0, page: 1, pageSize: 100 };
    }
    if (call.method === 'GET' && call.path === 'person-options')
      return {
        items: [{ userId: 'u1', name: 'Sample Sales', departmentId: null, departmentName: null }],
        total: 1, page: 1, pageSize: 20,
      };
    return notFound();
  };
});

afterEach(() => vi.unstubAllGlobals());

describe('客户列表复刻补齐第 2 条', () => {
  it('列表出现来源 / 级别 / 跟进状态 / 联系记录四列，无记录显示破折号', async () => {
    await renderAt('/customers');
    expect(await screen.findByText('Sample Buyer Co.', {}, WAIT)).toBeVisible();
    for (const header of ['Source', 'Level', 'Follow-up status', 'Contact record'])
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    expect(screen.getByText('Sample source')).toBeVisible();
    expect(screen.getByText('Sample level')).toBeVisible();
    expect(screen.getByText('Sample follow-up')).toBeVisible();
    // 第二行的复刻列与既有的人员/分组列都是空值，各画一个破折号（3 个既有 + 4 个复刻）。
    const secondRow = screen.getByText('Second Buyer Co.').closest('tr')!;
    expect(within(secondRow).getAllByText('—')).toHaveLength(7);
    expect(screen.getByText(/2026/)).toBeVisible();
  });

  it('展开筛选面板选来源与级别同时生效，写入 URL 且清空后复原', async () => {
    await renderAt('/customers?page=2');
    expect(await screen.findByText('Sample Buyer Co.', {}, WAIT)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: /^Filters/ }));

    const panel = document.querySelector<HTMLElement>(
      '[data-slot="data-table-filter-panel"]',
    )!;
    for (const label of [
      'Source', 'Level', 'Group', 'Follow-up status',
      'Contact date from', 'Contact date to', 'Salesperson',
      'Next contact date from', 'Next contact date to',
    ])
      expect(await within(panel).findByText(label, {}, WAIT)).toBeVisible();
    // 账号权限（不做）与展示状态（客户没有在用状态，换了做法）不画；下次联系日期
    // 已按第 3 条加上的客户列接上筛选，不再有「未复刻」占位。
    expect(within(panel).queryByText('Not replicated')).toBeNull();
    expect(within(panel).queryByText('Account permission')).toBeNull();
    expect(within(panel).queryByText('Display status')).toBeNull();

    await userEvent.click(screen.getByRole('combobox', { name: 'Source' }));
    await userEvent.click(await screen.findByRole('option', { name: '来源甲' }, WAIT));
    await waitFor(
      () => expect(screen.getByTestId('location-search')).toHaveTextContent('sourceCode=SRC_A'),
      WAIT,
    );

    await userEvent.click(screen.getByRole('combobox', { name: 'Level' }));
    await userEvent.click(await screen.findByRole('option', { name: '级别甲' }, WAIT));
    await waitFor(() => {
      const search = screen.getByTestId('location-search');
      expect(search).toHaveTextContent('sourceCode=SRC_A');
      expect(search).toHaveTextContent('levelCode=LVL_A');
      // 改筛选回到第一页。
      expect(search).not.toHaveTextContent('page=2');
    }, WAIT);

    const last = listGets().at(-1);
    expect(last?.query).toMatchObject({ sourceCode: 'SRC_A', levelCode: 'LVL_A' });

    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(
      () => expect(screen.getByTestId('location-search')).toHaveTextContent(/^$/),
      WAIT,
    );
    expect(listGets().at(-1)?.query).not.toHaveProperty('sourceCode');
    expect(listGets().at(-1)?.query).not.toHaveProperty('levelCode');
  });

  it('刷新后按 URL 里的筛选恢复取数', async () => {
    await renderAt('/customers?sourceCode=SRC_A&levelCode=LVL_A');
    expect(await screen.findByText('Sample Buyer Co.', {}, WAIT)).toBeVisible();
    expect(listGets()[0]?.query).toMatchObject({
      sourceCode: 'SRC_A',
      levelCode: 'LVL_A',
    });
    await userEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    expect(await screen.findByRole('combobox', { name: 'Source' }, WAIT))
      .toHaveTextContent('来源甲');
  });
});

/**
 * RS-CUS-009：用户 2026-12-02 裁决复刻阶段原则上都做。行末做「设为隐藏 / 推荐」；
 * 「分配子账号」仍不做 —— 要新表与新权限，与 R-028 人员信息收窄冲突（见交付第四段）。
 */
describe('RS-CUS-009 客户行末：两项状态做、分配子账号不做', () => {
  it('offers hide / recommend in the row menu but no sub-account action', async () => {
    const updater: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [{
        resource: { type: 'composite', id: 'customers' },
        actions: ['view', 'update'],
      }],
    };
    await renderAt('/customers', updater);
    expect(await screen.findByText('Sample Buyer Co.', {}, WAIT)).toBeVisible();
    await userEvent.click(
      screen.getByRole('button', { name: 'Actions for Sample Buyer Co.' }),
    );
    expect(await screen.findByRole('menuitem', { name: 'Edit' }, WAIT)).toBeVisible();
    expect(
      await screen.findByRole('menuitem', { name: 'Hide from mall' }, WAIT),
    ).toBeVisible();
    expect(
      await screen.findByRole('menuitem', { name: 'Recommend' }, WAIT),
    ).toBeVisible();
    // 子账号要新建用户表与授权，不做；这条反向断言仍按 R-028 守着。
    expect(
      screen.queryByRole('menuitem', { name: 'Assign sub-account' }),
    ).toBeNull();
    // 两项状态用名字单元格里的徽标展示，不另开列。
    for (const forbidden of ['Hidden', 'Recommended']) {
      expect(screen.queryByRole('columnheader', { name: forbidden })).toBeNull();
    }
  });
});
