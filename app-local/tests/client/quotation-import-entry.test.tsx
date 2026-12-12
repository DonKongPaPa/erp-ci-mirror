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
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import QuotationsPage from '../../client/pages/quotations/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-SAL-032：报价单列表的导入入口与模板下载。入口只看 quotations.create，
 * 文件在列表上直接走 parse → dry-run → commit，不再跳 root-only 的系统设置导入页。
 * 数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const pageOf = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });
const NOW = '2026-11-28T08:00:00.000Z';
const CUSTOMER = { id: 'c1', code: 'C001', name: 'Sample Customer' };
const ITEM = {
  id: 'i1',
  code: 'M-20261128-0001',
  name: 'Sample Steel Sheet',
  spec: null,
  itemType: 'material',
  categoryCode: null,
  unitCode: 'KG',
  status: 'active',
};
const ROW = {
  id: 'r1',
  docNo: 'QT-20261128-0001',
  quoteDate: '2026-11-28',
  validUntil: '2026-12-28',
  status: 'draft',
  expired: false,
  warehouse: null,
  customer: CUSTOMER,
  contactName: null,
  contactPhone: null,
  deliveryAddress: null,
  projectCode: null,
  projectLabel: null,
  settlementCode: null,
  settlementLabel: null,
  customerOrderNo: null,
  remark: null,
  itemSummary: [{ code: ITEM.code, name: ITEM.name, spec: null, unitCode: ITEM.unitCode }],
  handler: null,
  discountAmount: 0,
  totalQty: 10,
  taxIncludedTotal: 100,
  taxExcludedTotal: 100,
  taxTotal: 0,
  payableTotal: 100,
  convertedOrderId: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
/** 销售：能建报价单，但没有系统设置导入页的权限。 */
const seller: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('quotations', ['view', 'create', 'update']),
    grant('items', ['view']),
    grant('customers', ['view']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
};
/** 只读：没有 create，导入入口不画。 */
const reader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('quotations', ['view']),
    grant('items', ['view']),
    grant('customers', ['view']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
};

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderList(grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <QuotationsPage />
    </AuthenticationProvider>,
    {
      route: '/quotations',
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

const calls = (path: string): ApiCall[] =>
  api.mock.calls.map(([call]) => call).filter((call) => call.path === path);

// jsdom 的 FormData 与 Request 序列化不兼容；夹具只按 method/path 记录，body 不进 Request。
beforeEach(() => {
  const NativeRequest = globalThis.Request;
  vi.stubGlobal('Request', class extends NativeRequest {
    public constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(input, init?.body instanceof FormData ? { ...init, body: undefined } : init);
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = (call) => {
    if (call.method === 'GET' && call.path === 'quotations') return pageOf(ROW);
    if (call.method === 'GET' && call.path === 'customers/options') return pageOf(CUSTOMER);
    if (call.method === 'GET' && call.path === 'items') return pageOf(ITEM);
    if (call.method === 'GET' && call.path === 'biz-dict/entries') return pageOf();
    if (call.method === 'GET' && call.path === 'person-options') return pageOf();
    return notFound();
  };
});

describe('RS-SAL-032 报价单列表导入入口', () => {
  it('销售角色（只有 create）看到导入与模板，文件按 parse→dry-run→commit 导入', async () => {
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'imports/quotations/parse') {
        return { token: 'tok-1', rowCount: 1, headers: [], issues: [] };
      }
      if (call.method === 'POST' && call.path === 'imports/quotations/dry-run') {
        return { errorCount: 0, wouldCreate: 1, issues: [] };
      }
      if (call.method === 'POST' && call.path === 'imports/quotations/commit') {
        return { errorCount: 0, wouldCreate: 1, issues: [] };
      }
      if (call.method === 'GET' && call.path === 'quotations') return pageOf(ROW);
      if (call.method === 'GET' && call.path === 'customers/options') return pageOf(CUSTOMER);
      if (call.method === 'GET' && call.path === 'items') return pageOf(ITEM);
      if (call.method === 'GET' && call.path === 'biz-dict/entries') return pageOf();
      if (call.method === 'GET' && call.path === 'person-options') return pageOf();
      return notFound();
    };
    await renderList(seller);
    // 先等到列表行，避免在空 DOM 上断言入口。
    expect(await screen.findByText(ROW.docNo, {}, WAIT)).toBeVisible();

    const template = await screen.findByRole('link', {
      name: enUS.quotations.actions.downloadTemplate,
    }, WAIT);
    expect(template).toHaveAttribute('download', 'quotations.csv');
    expect(template.getAttribute('href') ?? '').toContain('import-samples/quotations.csv');

    const importButton = await screen.findByRole(
      'button',
      { name: enUS.quotations.actions.import },
      WAIT,
    );
    await waitFor(() => expect(importButton).toBeEnabled(), WAIT);

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input, '列表要有隐藏的文件输入').not.toBeNull();
    const file = new File(['customerCode,itemCode,qty\r\nC001,M-20261128-0001,1\r\n'], 'quotations.csv', {
      type: 'text/csv',
    });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(calls('imports/quotations/commit').length).toBe(1), WAIT);
    expect(calls('imports/quotations/dry-run')[0]?.json).toMatchObject({ token: 'tok-1' });
    expect(calls('imports/quotations/commit')[0]?.json).toMatchObject({
      token: 'tok-1',
      mode: 'skip',
    });
    expect(await screen.findByText('Imported 1 quotation(s)', {}, WAIT)).toBeVisible();
    // 导入后列表重新取数：GET quotations 至少两次（首次与刷新）。
    await waitFor(() => expect(calls('quotations').length).toBeGreaterThanOrEqual(2), WAIT);
  });

  it('业务角色没有 create 就看不到导入入口', async () => {
    await renderList(reader);
    // 列表本身可用（不是空白页），但两个入口都不在。
    expect(await screen.findByText(ROW.docNo, {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: enUS.quotations.actions.import }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: enUS.quotations.actions.downloadTemplate }),
    ).not.toBeInTheDocument();
  });
});
