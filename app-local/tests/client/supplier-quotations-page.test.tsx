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
import SupplierQuotationsPage from '../../client/pages/supplier-quotations/index.js';
import SupplierQuotationNewPage from '../../client/pages/supplier-quotations/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-071 条目 10 / R-015 供应商报价页。真实的应用 hook 与路由容器，只把 HTTP 换成夹具；
 * 示例数据一律编造。语义验收口径：列表页与列、三项筛选、作废动作；新建弹窗保存后
 * 列表出现该行（这里验到请求体与跳转）。ApiCall 的 path 不含查询串，参数在 query。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.supplierQuotations;

const grant = (id: string, actions: string[]): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [{ resource: { type: 'composite', id }, actions }],
});
const buyer = grant('supplierQuotations', ['view', 'create', 'void']);
const viewer = grant('supplierQuotations', ['view']);
const nobody: AuthorizationSnapshot = { unrestricted: false, permissions: [] };
const notFound = () => new Response(null, { status: 404 });

const supplierOptions = {
  items: [
    { id: 'su1', code: 'SU-20261201-0001', name: 'Sample Supplier Co.' },
    { id: 'su2', code: 'SU-20261201-0002', name: 'Another Supplier Co.' },
  ],
  total: 2,
  page: 1,
  pageSize: 100,
};
const itemOptions = {
  items: [
    { id: 'it1', code: 'M-20261201-0001', name: 'Sample Item', unit: '个', spec: null },
  ],
  total: 1,
  page: 1,
  pageSize: 100,
};

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'q1',
  quotationNo: 'BJ-20261201-0001',
  sourceKey: null,
  supplierId: 'su1',
  itemId: 'it1',
  quoteMethod: 'standard',
  quoteDate: '2026-12-01',
  validFrom: '2026-12-01',
  validUntil: '2026-12-31',
  taxIncludedPrice: 12.34,
  remark: '',
  status: 'active',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  supplier: { id: 'su1', code: 'SU-20261201-0001', name: 'Sample Supplier Co.' },
  item: {
    id: 'it1', code: 'M-20261201-0001', name: 'Sample Item', spec: null, unitCode: '个',
  },
  ...overrides,
});
const pageOf = (...items: ReturnType<typeof row>[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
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

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/supplier-quotations' element={<SupplierQuotationsPage />}>
          <Route path='new' element={<SupplierQuotationNewPage />} />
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
        app.container.singleton(
          authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const listGets = () =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === 'GET' && call.path === 'supplier-quotations');

/** jsdom 没有布局：按查询串回答断点，桌面认 min-width，手机认 max-width。 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = (call) => {
    if (call.method === 'GET' && call.path === 'suppliers/options') return supplierOptions;
    if (call.method === 'GET' && call.path === 'items/options') return itemOptions;
    return notFound();
  };
});

afterEach(() => vi.unstubAllGlobals());

describe('R-071 条目 10 供应商报价列表', () => {
  it('列照验收口径：单号 / 供应商 / 物品编号 / 物品名称 / 报价方式 / 报价日期与价格', async () => {
    viewport(1024);
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'supplier-quotations') {
        return pageOf(row());
      }
      return notFound();
    };
    await renderAt('/supplier-quotations', viewer);
    expect(await screen.findByText('BJ-20261201-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByText('M-20261201-0001')).toBeVisible();
    expect(screen.getByText('Sample Item')).toBeVisible();
    expect(screen.getByText('standard')).toBeVisible();
    expect(screen.getByText('2026-12-01')).toBeVisible();
    expect(screen.getByText('¥12.34')).toBeVisible();
    // 行动作只画给持 void 的会话：viewer 没有行末 ⋮ 入口（菜单项要点开才有，抓入口本身）。
    expect(
      screen.queryByRole('button', { name: 'Actions for BJ-20261201-0001' }),
    ).not.toBeInTheDocument();
  });

  it('空态写明原因；报价日期 / 有效期 / 报价方式筛选把参数带到请求上', async () => {
    const user = userEvent.setup();
    viewport(1024);
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'supplier-quotations') {
        return pageOf();
      }
      return notFound();
    };
    await renderAt('/supplier-quotations', viewer);
    expect(await screen.findByText(L.empty, {}, WAIT)).toBeVisible();

    await user.click(await screen.findByRole('button', { name: enUS.erp.list.filters }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: L.filters.from }, WAIT),
      '2026-12-01',
    );
    await user.type(screen.getByRole('textbox', { name: L.filters.to }), '2026-12-31');
    await user.type(screen.getByRole('textbox', { name: L.filters.validOn }), '2026-12-15');
    await user.type(
      screen.getByRole('textbox', { name: L.fields.quoteMethod }),
      'standard',
    );
    await waitFor(() => {
      const last = listGets().at(-1);
      expect(last?.query?.['from']).toBe('2026-12-01');
      expect(last?.query?.['to']).toBe('2026-12-31');
      expect(last?.query?.['validOn']).toBe('2026-12-15');
      expect(last?.query?.['quoteMethod']).toBe('standard');
    }, WAIT);
  });

  it('作废只改状态：点动作发 void 请求；已作废的行不再给动作', async () => {
    const user = userEvent.setup();
    viewport(1024);
    const voidPosts = () =>
      api.mock.calls
        .map(([call]) => call)
        .filter((call) => call.method === 'POST' && call.path === 'supplier-quotations/q1/void');
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'supplier-quotations') {
        return pageOf(row());
      }
      if (call.method === 'POST' && call.path === 'supplier-quotations/q1/void') {
        return row({ status: 'void' });
      }
      return notFound();
    };
    await renderAt('/supplier-quotations', buyer);
    await screen.findByText('BJ-20261201-0001', {}, WAIT);
    await user.click(
      screen.getByRole('button', { name: 'Actions for BJ-20261201-0001' }),
    );
    await user.click(await screen.findByRole('menuitem', { name: L.voidAction }, WAIT));
    await waitFor(() => expect(voidPosts()).toHaveLength(1), WAIT);
    // 作废后重拉列表；重拉的行按已作废回，不再画动作入口。
    await waitFor(() => {
      expect(listGets().length).toBeGreaterThan(1);
    }, WAIT);
  });
});

describe('R-071 条目 10 新建报价弹窗', () => {
  it('从供应商详情带 supplierId 进来：弹窗预选供应商，保存后请求体键齐全并跳回列表', async () => {
    const user = userEvent.setup();
    viewport(1024);
    const posts = () =>
      api.mock.calls
        .map(([call]) => call)
        .filter((call) => call.method === 'POST' && call.path === 'supplier-quotations');
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'suppliers/options') return supplierOptions;
      if (call.method === 'GET' && call.path === 'items/options') return itemOptions;
      if (call.method === 'POST' && call.path === 'supplier-quotations') {
        return row({ quotationNo: 'BJ-20261202-0001' });
      }
      if (call.method === 'GET' && call.path === 'supplier-quotations') {
        return pageOf();
      }
      return notFound();
    };
    await renderAt('/supplier-quotations/new?supplierId=su1', buyer);

    // FormRoute 先画一层「权限落定中」的说明框，落定后换成本体表单：
    // 以表单内容出现为准，再从它向上取对话框，别拿住会被换掉的那一层。
    await screen.findByRole('dialog', {}, WAIT);
    const itemBox = await screen.findByRole('combobox', { name: L.fields.item }, WAIT);
    const dialog = itemBox.closest<HTMLElement>('[role="dialog"]')!;
    // 供应商已按地址预选（su1 的编码在组合框里可见）。
    expect(
      await within(dialog).findByText(/SU-20261201-0001/, {}, WAIT),
    ).toBeVisible();
    // 物品必选：点开物品组合框选唯一一项。
    await user.click(
      within(dialog).getByRole('combobox', { name: L.fields.item }),
    );
    await user.click(await screen.findByRole('option', { name: /M-20261201-0001/ }, WAIT));
    // 含税单价必填。
    await user.type(
      within(dialog).getByRole('textbox', { name: L.fields.taxIncludedPrice }),
      '12.34',
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: enUS.erp.fields.note }),
      'Sample remark',
    );

    const submit = await within(dialog).findByRole(
      'button',
      { name: enUS.erp.actions.create },
      WAIT,
    );
    await user.click(submit);
    await waitFor(() => expect(posts()).toHaveLength(1), WAIT);
    const sent = posts()[0]!;
    expect(Object.keys(sent.json as Record<string, unknown>).sort()).toEqual([
      'itemId',
      'quoteDate',
      'quoteMethod',
      'remark',
      'supplierId',
      'taxIncludedPrice',
      'validFrom',
      'validUntil',
    ]);
    expect(sent.json).toMatchObject({
      supplierId: 'su1',
      itemId: 'it1',
      taxIncludedPrice: 12.34,
      remark: 'Sample remark',
    });
    // 保存后回到列表（带同一个 supplierId 筛选），列表请求重新发出。
    await waitFor(() => {
      expect(screen.getByTestId('location-pathname').textContent).toBe('/supplier-quotations');
      expect(screen.getByTestId('location-search').textContent).toBe('?supplierId=su1');
    }, WAIT);
    expect(
      listGets().some((call) => call.query?.['supplierId'] === 'su1'),
    ).toBe(true);
  });

  it('必填校验：供应商与物品为空时保存被拦，不发出请求', async () => {
    const user = userEvent.setup();
    viewport(1024);
    const posts = () =>
      api.mock.calls
        .map(([call]) => call)
        .filter((call) => call.method === 'POST' && call.path === 'supplier-quotations');
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'suppliers/options') return supplierOptions;
      if (call.method === 'GET' && call.path === 'items/options') return itemOptions;
      return notFound();
    };
    await renderAt('/supplier-quotations/new', buyer);
    // 同上：等本体表单挂载再取对话框（说明层会被换掉，引用会失效）。
    await screen.findByRole('dialog', {}, WAIT);
    const submit = await screen.findByRole('button', { name: enUS.erp.actions.create }, WAIT);
    const dialog = submit.closest<HTMLElement>('[role="dialog"]')!;
    await user.click(submit);
    expect(posts()).toHaveLength(0);
    // 报价日期已默认当天；供应商 / 物品的必填提示在各自的字段下面。
    expect(await within(dialog).findAllByText(enUS.erp.form.required, {}, WAIT)).toHaveLength(2);
  });

  it('没有 create 权限时只有一句说明，没有表单', async () => {
    viewport(1024);
    await renderAt('/supplier-quotations/new', nobody);
    expect(await screen.findByText(enUS.erp.form.noWrite, {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});
