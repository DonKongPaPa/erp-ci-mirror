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
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';

import zhCN from '../../client/locales/zh-CN.js';
import WorkOrdersPage from '../../client/pages/work-orders/index.js';
import WorkOrderNewPage from '../../client/pages/work-orders/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/** 复刻补齐 第 5 条：列表的良品四列与新建表单的五个字段。示例全为编造数据。 */
const T = 15_000;
const WAIT = { timeout: T };
const unrestricted: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const AT = '2026-11-30T10:00:00.000Z';
const base = {
  id: 'wo1', docNo: 'GD-TEST-0001', name: '编造的工单名称',
  salesOrderId: null, salesOrder: null, internalProductionOrderId: null,
  productId: 'item1',
  product: { id: 'item1', code: 'P-TEST', name: '编造成品', spec: null, unitCode: 'PCS' },
  demandDate: null, planQty: 100,
  lockedBom: { id: 'bom1', docNo: 'BOM-TEST', version: '1.0' },
  lockedBomVersion: '1.0', priority: 'urgent', status: 'issued',
  remark: '', createdAt: AT, updatedAt: AT,
  goodQty: 120, badQty: 30, goodRate: 0.8,
  goodProgress: [
    { operationId: 'op1', stepNo: 1, name: '编造工序', goodQty: 80, planQty: 100, percent: 0.8 },
  ],
};
const empty = {
  ...base, id: 'wo2', docNo: 'GD-TEST-0002', name: null,
  goodQty: 0, badQty: 0, goodRate: 0, goodProgress: [],
};

let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: unrestricted }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string) {
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/work-orders' element={<WorkOrdersPage />}>
          <Route path='new' element={<WorkOrderNewPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: zhCN },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)));
      },
    },
  );
}

beforeEach(() => {
  api.mockClear();
  answer = (call: ApiCall) => {
    if (call.method === 'GET' && call.path === 'work-orders')
      return { items: [base, empty], total: 2, page: 1, pageSize: 20 };
    if (call.method === 'GET')
      return { items: [], total: 0, page: 1, pageSize: 20 };
    return new Response(null, { status: 404 });
  };
});

it('R-023 复刻补齐：工单列表显示良品数、不良数、良品率与逐工序良品进度', async () => {
  await renderAt('/work-orders');
  // 真的等到两行都渲染出来，再断言列。
  expect(await screen.findByText('GD-TEST-0001', {}, WAIT)).toBeDefined();
  expect(screen.getByRole('columnheader', { name: '良品数' })).toBeDefined();
  expect(screen.getByRole('columnheader', { name: '不良数' })).toBeDefined();
  expect(screen.getByRole('columnheader', { name: '良品率' })).toBeDefined();
  expect(screen.getByRole('columnheader', { name: '良品进度' })).toBeDefined();
  expect(screen.getAllByText('80%').length).toBeGreaterThan(0);
  // 无报工的行良品率显示破折号，不出现 NaN / Infinity。
  expect(screen.getAllByText('—').length).toBeGreaterThan(0);
  expect(screen.queryByText(/NaN|Infinity/u)).toBeNull();
});

it('R-023 复刻补齐：新建工单能填名称、计划起止、负责人与优先级', async () => {
  const user = userEvent.setup();
  await renderAt('/work-orders/new');
  expect(await screen.findByLabelText('工单名称', {}, WAIT)).toBeDefined();
  expect(screen.getByLabelText('计划开始时间')).toBeDefined();
  expect(screen.getByLabelText('计划结束时间')).toBeDefined();
  expect(screen.getByLabelText('负责人')).toBeDefined();
  expect(screen.getByLabelText('优先级')).toBeDefined();
  await user.type(screen.getByLabelText('工单名称'), '编造的名称');
  await waitFor(() => {
    expect((screen.getByLabelText('工单名称') as HTMLInputElement).value).toBe('编造的名称');
  }, WAIT);
});
