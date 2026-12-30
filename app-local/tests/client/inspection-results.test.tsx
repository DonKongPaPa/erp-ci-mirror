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
import InspectionResultsPage from '../../client/pages/inspection-results/index.js';
import InspectionsPage from '../../client/pages/inspections/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-071 检验侧条目 6（RS-IQC-007）：采购检验结果只读列表。
 * 数据复用 GET /inspections：默认只查三种完成状态，筛选写进地址栏；
 * 九列与验收一致；手机档转卡片；入口在检验单列表页头、只给持 view 的会话。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-12-02T08:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

const ITEM = {
  id: 'i1', code: 'M2612020001', name: 'Sample Steel Sheet',
  spec: null, unitCode: 'KG',
};
const SUPPLIER = { id: 's1', code: 'SU1', name: 'Sample Vendor' };
const ORDER = { id: 'po1', orderNo: 'CG-20261202-0001', orderDate: '2026-12-01' };
const INSPECTOR = { userId: 'u1', name: 'Sample Inspector' };
const CREATOR = { userId: 'u2', name: 'Sample Creator' };
const ITEM_SUMMARY = [{
  code: ITEM.code, name: ITEM.name, spec: ITEM.spec, unitCode: ITEM.unitCode,
}];

const summary = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'ins1', docNo: 'JY-20261202-0001', inspectionDate: '2026-12-01',
  scene: 'iqc', sourceId: null, verdict: null, status: 'partial',
  purchaseOrder: ORDER, supplier: SUPPLIER, inspector: INSPECTOR,
  remark: 'Sample result remark', createdAt: NOW, updatedAt: NOW,
  itemSummary: ITEM_SUMMARY, createdBy: CREATOR,
  ...overrides,
});
const orderOption = {
  id: 'po1', orderNo: ORDER.orderNo, orderDate: ORDER.orderDate,
  supplier: { id: SUPPLIER.id, code: SUPPLIER.code, name: SUPPLIER.name },
  lines: [{
    itemId: ITEM.id, item: ITEM, purchaseQty: 10, receivedRemainQty: 8,
  }],
};

const R = enUS.inspectionResults;
const L = enUS.inspections;
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
/** 质量员：只有读。 */
const inspector: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('inspectionOrders', ['view'])],
};
/** 仓管：只有 receiveView，没有 view —— 入口与数据都不该出现。 */
const keeper: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('inspectionOrders', ['receiveView'])],
};

let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const location = useLocation();
  return (
    <span data-testid='location'>{location.pathname + location.search}</span>
  );
}

/** jsdom 没有布局：按查询串回答断点，手机认 max-width。 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

afterEach(() => vi.unstubAllGlobals());

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/inspection-results' element={<InspectionResultsPage />} />
        <Route path='/inspections' element={<InspectionsPage />} />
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
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const calls = (method: string, path: string): ApiCall[] =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

async function choose(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  option: string,
): Promise<void> {
  await user.click(await screen.findByRole('combobox', { name }, WAIT));
  await user.click(await screen.findByRole('option', { name: option }, WAIT));
}

const listHandlers = (): void => {
  handlers = {
    'GET inspections': () => page(summary()),
    'GET inspections/order-options': () => page(orderOption),
  };
};

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  listHandlers();
});

describe('R-071 检验侧条目 6：采购检验结果只读列表', () => {
  it('默认只查三种完成状态，九列齐全，行内没有写操作', async () => {
    await renderAt('/inspection-results', inspector);

    expect(
      await screen.findByRole('heading', { name: R.title }, WAIT),
    ).toBeVisible();
    // 先等到行出现（请求已完成），再核对发出去的查询。
    expect(await screen.findByText('JY-20261202-0001', {}, WAIT)).toBeVisible();
    const firstQuery = calls('GET', 'inspections').at(-1)?.query;
    expect(firstQuery?.status).toBe('passed,partial,failed');

    // 九列：单号、检验日期、采购单号、供应商、物品概要、检验人、新建人、状态、备注。
    expect(screen.getByText('JY-20261202-0001')).toBeVisible();
    expect(screen.getByText('2026-12-01')).toBeVisible();
    expect(screen.getByText(ORDER.orderNo)).toBeVisible();
    expect(screen.getByText(SUPPLIER.name)).toBeVisible();
    expect(screen.getByText(`${ITEM.code} ${ITEM.name}`)).toBeVisible();
    expect(screen.getByText(INSPECTOR.name)).toBeVisible();
    expect(screen.getByText(CREATOR.name)).toBeVisible();
    expect(screen.getByText('Sample result remark')).toBeVisible();
    expect(screen.getByText(L.status.partial)).toBeVisible();

    // 只读：没有行操作菜单，也没有新建按钮。
    expect(screen.queryByRole('button', { name: /Actions for / })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: L.actions.new }),
    ).not.toBeInTheDocument();
  });

  it('状态、关键字筛选即时生效并写进地址栏', async () => {
    const user = userEvent.setup();
    await renderAt('/inspection-results', inspector);
    // 先等到行出现（请求已完成），再操作筛选。
    await screen.findByText('JY-20261202-0001', {}, WAIT);

    await user.click(await screen.findByRole('button', { name: /Filters/ }, WAIT));
    // 「全部结果」恢复默认三状态。
    await choose(user, L.filters.status, R.filters.all);
    await waitFor(
      () => expect(calls('GET', 'inspections').at(-1)?.query?.status).toBe('passed,partial,failed'),
      WAIT,
    );

    // 切到单一结果，地址栏跟着变。
    await choose(user, L.filters.status, L.status.failed);
    await waitFor(
      () => {
        expect(calls('GET', 'inspections').at(-1)?.query?.status).toBe('failed');
        expect(screen.getByTestId('location').textContent).toContain('status=failed');
      },
      WAIT,
    );

    // 关键字也写进地址栏。
    await user.type(await screen.findByRole('searchbox', { name: L.search }, WAIT), 'JY-2026');
    await waitFor(
      () => {
        expect(calls('GET', 'inspections').at(-1)?.query?.q).toBe('JY-2026');
        expect(screen.getByTestId('location').textContent).toContain('q=JY-2026');
      },
      WAIT,
    );

    // 采购单号筛选来自选单数据源的摘要。
    await choose(user, L.filters.purchaseOrder, ORDER.orderNo);
    await waitFor(
      () => expect(calls('GET', 'inspections').at(-1)?.query?.purchaseOrderId).toBe('po1'),
      WAIT,
    );
  });

  it('手机档转卡片：首行单号加状态，次行物品概要加日期', async () => {
    viewport(375);
    await renderAt('/inspection-results', inspector);

    const title = await screen.findByText('JY-20261202-0001', {}, WAIT);
    const card = title.closest('article');
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).getByText(L.status.partial)).toBeVisible();
    expect(within(card as HTMLElement).getByText(`${ITEM.code} ${ITEM.name}`)).toBeVisible();
    expect(within(card as HTMLElement).getByText('2026-12-01')).toBeVisible();
    // R-070 / R-101：手机卡片字段带列名，供应商也能看到。
    expect(within(card as HTMLElement).getByText(L.fields.itemSummary)).toBeVisible();
    expect(within(card as HTMLElement).getByText(L.fields.supplier)).toBeVisible();
    expect(within(card as HTMLElement).getByText(SUPPLIER.name)).toBeVisible();
    expect(within(card as HTMLElement).getByText(L.fields.inspectionDate)).toBeVisible();
  });

  it('检验单列表页头有检验结果入口，只给持 view 的会话', async () => {
    const first = await renderAt('/inspections', inspector);
    // 先等到页面骨架与数据稳定，再看入口。入口是按钮化的链接（role=button + href）。
    await screen.findByText('JY-20261202-0001', {}, WAIT);
    expect(
      await screen.findByRole('button', { name: L.resultsLink }, WAIT),
    ).toHaveAttribute('href', '/inspection-results');
    first.unmount();

    // 仓管只有 receiveView：先等到无权访问这个稳定态，再断言入口与数据请求都不在。
    // 先清掉上一个会话的请求记录，计数只看这个会话。
    api.mockClear();
    await renderAt('/inspections', keeper);
    expect(await screen.findByText('Access denied', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: L.resultsLink }),
    ).not.toBeInTheDocument();
    expect(calls('GET', 'inspections')).toHaveLength(0);
  });
});
