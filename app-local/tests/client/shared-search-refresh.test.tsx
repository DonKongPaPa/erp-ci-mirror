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
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import {
  createContext,
  useContext,
  useEffect,
  useReducer,
  type ReactNode,
} from 'react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ApprovalMinePage from '../../client/pages/approvals/mine.js';
import ApprovalTasksPage from '../../client/pages/approvals/tasks.js';
import StockPage from '../../client/pages/stock/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * SIMU-F09：地址栏的 q 变了，列表却没有按它取数。
 *
 * 浏览器里 q 是 `history.replaceState` 写进地址栏的（路由导航替换历史条目），
 * react-router 的 `useLocation()` 可能仍停在旧值。这里把这一行为钉住：
 * `useSearchParams()` 的读取端冻结在进入页时的 q，写入端只改地址栏。
 * 断言的不只是地址栏，还有实际发出的请求参数。
 */
const router = vi.hoisted(() => ({ frozen: new URLSearchParams() }));
const external = vi.hoisted(() => ({ rerender: () => undefined as void }));

/** 让外部 q 变化能触发一次真实的重渲染（模拟前进 / 后退或别的组件改地址栏）。 */
const ExternalSignalContext = createContext(0);

function ExternalQControl({ children }: { children: ReactNode }) {
  const [signal, force] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    external.rerender = () => {
      force();
    };
  }, [force]);
  return (
    <ExternalSignalContext.Provider value={signal}>{children}</ExternalSignalContext.Provider>
  );
}

function StockWithSignal() {
  useContext(ExternalSignalContext);
  return <StockPage />;
}

vi.mock('react-router', async (original) => {
  const actual = await original<typeof import('react-router')>();
  return {
    ...actual,
    useSearchParams: () => [
      router.frozen,
      (init: unknown) => {
        const from = new URLSearchParams(window.location.search);
        const next =
          typeof init === 'function'
            ? (init as (old: URLSearchParams) => URLSearchParams)(from)
            : new URLSearchParams(init as string);
        // 地址栏更新，而共享的 useSearchParams 读到的仍是冻结值。
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}?${next.toString()}`,
        );
      },
    ],
  };
});

const T = 15_000;
const WAIT = { timeout: T };
const at = '2026-11-27T10:30:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const pageOf = <T,>(items: readonly T[]) => ({
  items: [...items],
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

const stockGrant: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'inventory' },
      actions: ['stockView', 'warehouseView'],
    },
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
  ],
};
const approvalGrant: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'approval' },
      actions: ['submit', 'review'],
    },
  ],
};
const balance = {
  itemId: 'i1',
  warehouseId: 'w1',
  batchNo: 'B2611-07',
  qty: 3,
};
const item = {
  id: 'i1',
  code: 'M001',
  name: 'Sample Item',
  spec: null,
  itemType: 'material',
  categoryCode: 'RAW',
  unitCode: 'KG',
  status: 'active',
  legacyCode: null,
  note: null,
  createdById: 'u1',
  createdAt: at,
  updatedAt: at,
};
const warehouse = {
  id: 'w1',
  code: 'WH01',
  name: 'Sample Warehouse',
  status: 'active',
  note: '',
  createdAt: at,
  updatedAt: at,
};
const approval = {
  id: 't1',
  approvalId: 'a1',
  nodeKey: 'leave',
  status: 'pending',
  seq: 1,
  dueAt: null,
};

async function renderAt(route: string, ui: ReactNode, grants: AuthorizationSnapshot) {
  permissions = grants;
  router.frozen = new URLSearchParams(
    route.includes('?') ? `?${route.split('?')[1]}` : '',
  );
  window.history.replaceState(null, '', route);
  await renderWithApp(ui, {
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
  });
}

/** 打字 → 防抖 → 地址栏的 q 变化 → 列表按 q 取数；计时器是假的。 */
async function typeAndAssert(
  path: string,
  expected: Record<string, string>,
  rowText?: string,
) {
  const box = await screen.findByRole('searchbox', {}, WAIT);
  vi.useFakeTimers();
  try {
    fireEvent.change(box, { target: { value: 'B2612' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
  } finally {
    vi.useRealTimers();
  }
  expect(new URLSearchParams(window.location.search).get('q')).toBe('B2612');
  const calls = api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === 'GET' && call.path === path);
  expect(calls.at(-1)?.query).toEqual(expected);
  if (rowText)
    await waitFor(() => expect(screen.queryAllByText(rowText)).toHaveLength(0), WAIT);
}

const gets = (path: string) =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === 'GET' && call.path === path);

/** 在固定的搜索框里再提交一次，断言地址栏与最后一次取数都用了新 q。 */
async function applySearch(
  value: string,
  path: string,
  expected: Record<string, string>,
) {
  const box = await screen.findByRole('searchbox', {}, WAIT);
  vi.useFakeTimers();
  try {
    fireEvent.change(box, { target: { value } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
  } finally {
    vi.useRealTimers();
  }
  expect(new URLSearchParams(window.location.search).get('q')).toBe(
    value || null,
  );
  expect(gets(path).at(-1)?.query).toEqual(expected);
}

async function renderStock() {
  await renderAt(
    '/stock',
    <AuthenticationProvider>
      <ExternalQControl>
        <Routes>
          <Route path='/stock' element={<StockWithSignal />} />
        </Routes>
      </ExternalQControl>
    </AuthenticationProvider>,
    stockGrant,
  );
  expect(await screen.findAllByText('M001', {}, WAIT)).toHaveLength(2);
}

const stockQuery = (q: string, page = '1') => ({
  ...(q ? { q } : {}),
  page,
  pageSize: '20',
});

/** router 自己走到另一个 q（前进 / 后退、别的组件改地址栏）。 */
async function externalQ(q: string) {
  router.frozen = new URLSearchParams(q ? `?q=${q}` : '');
  window.history.replaceState(null, '', `/stock${q ? `?q=${q}` : ''}`);
  await act(async () => {
    external.rerender();
  });
  await waitFor(
    () => expect(gets('stock/balances').at(-1)?.query).toEqual(stockQuery(q)),
    WAIT,
  );
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = (call) => {
    if (call.method !== 'GET') return notFound();
    if (call.path === 'stock/balances')
      return pageOf(call.query?.q ? [] : [balance, balance]);
    if (call.path === 'items') return pageOf([item]);
    if (call.path === 'warehouses') return pageOf([warehouse]);
    if (call.path === 'approvals/mine' || call.path === 'approvals/tasks')
      return { data: call.query?.q ? [] : [approval, approval], meta: { total: 2 } };
    return notFound();
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SIMU-F09 共享搜索：打字后地址栏的 q 必须重新取数', () => {
  it('现存量（带页签）', async () => {
    await renderAt(
      '/stock',
      <AuthenticationProvider>
        <Routes>
          <Route path='/stock' element={<StockPage />} />
        </Routes>
      </AuthenticationProvider>,
      stockGrant,
    );
    expect(await screen.findAllByText('M001', {}, WAIT)).toHaveLength(2);
    expect(gets('stock/balances').at(-1)?.query).toEqual({
      page: '1',
      pageSize: '20',
    });
    await typeAndAssert(
      'stock/balances',
      { q: 'B2612', page: '1', pageSize: '20' },
      'M001',
    );
  });

  it('我的审批（与我的审批页签共用列表骨架）', async () => {
    await renderAt(
      '/approvals/tasks',
      <AuthenticationProvider>
        <Routes>
          <Route path='/approvals/mine' element={<ApprovalMinePage />} />
          <Route path='/approvals/tasks' element={<ApprovalTasksPage />} />
        </Routes>
      </AuthenticationProvider>,
      approvalGrant,
    );
    expect(await screen.findAllByText('leave', {}, WAIT)).toHaveLength(2);
    expect(gets('approvals/tasks').at(-1)?.query).toEqual({
      scope: 'pending',
      page: '1',
      pageSize: '20',
      sortBy: 'createdAt',
      sortDir: 'desc',
    });
    await typeAndAssert(
      'approvals/tasks',
      {
        q: 'B2612',
        scope: 'pending',
        page: '1',
        pageSize: '20',
        sortBy: 'createdAt',
        sortDir: 'desc',
      },
    );
  });
});

describe('SIMU-F09 连续搜索', () => {
  it('HUNTER 二次搜索：第二次提交的 q 必须生效', async () => {
    await renderStock();
    await applySearch('B2612', 'stock/balances', stockQuery('B2612'));
    await applySearch('B2613', 'stock/balances', stockQuery('B2613'));
  });

  it('连续三次搜索都以最后一次的 q 取数', async () => {
    await renderStock();
    for (const term of ['B2611', 'B2612', 'B2613']) {
      await applySearch(term, 'stock/balances', stockQuery(term));
    }
    expect(gets('stock/balances').map((call) => call.query?.q)).toEqual([
      undefined,
      'B2611',
      'B2612',
      'B2613',
    ]);
  });

  it('清空后再搜：先回全量，再按新 q 取数', async () => {
    await renderStock();
    await applySearch('B2612', 'stock/balances', stockQuery('B2612'));
    await applySearch('', 'stock/balances', stockQuery(''));
    await applySearch('B2613', 'stock/balances', stockQuery('B2613'));
  });

  it('停在第二页时搜索回到第一页', async () => {
    answer = (call) => {
      if (call.method !== 'GET') return notFound();
      if (call.path === 'stock/balances')
        return {
          items: call.query?.q ? [] : [balance, balance],
          total: call.query?.q ? 0 : 50,
          page: Number(call.query?.page ?? 1),
          pageSize: 20,
        };
      if (call.path === 'items') return pageOf([item]);
      if (call.path === 'warehouses') return pageOf([warehouse]);
      return notFound();
    };
    await renderAt(
      '/stock?page=2',
      <AuthenticationProvider>
        <Routes>
          <Route path='/stock' element={<StockPage />} />
        </Routes>
      </AuthenticationProvider>,
      stockGrant,
    );
    await screen.findAllByText('M001', {}, WAIT);
    expect(gets('stock/balances').at(-1)?.query).toEqual(
      stockQuery('', '2'),
    );
    await applySearch('B2613', 'stock/balances', stockQuery('B2613'));
  });
});

describe('SIMU-F09 外部改动 q', () => {
  it('router 的 q 变成第三种值时放手，按新值取数', async () => {
    await renderStock();
    await applySearch('B2612', 'stock/balances', stockQuery('B2612'));
    await externalQ('OTHER');
  });

  it('前进 / 后退回到带旧 q 的地址时按旧值取数', async () => {
    await renderStock();
    await applySearch('B2612', 'stock/balances', stockQuery('B2612'));
    await externalQ('OTHER');
    await externalQ('B2611');
    await externalQ('B2612');
  });
});
