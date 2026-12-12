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
import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';

import zhCN from '../../client/locales/zh-CN.js';
import WorkReportsPage from '../../client/pages/work-reports/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/** 复刻补齐 第 6 条：报工列表三列；示例全为编造数据。 */
const T = 15_000;
const WAIT = { timeout: T };
const unrestricted: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const row = {
  id: 'wr1', docNo: 'BG-TEST-0001', workOrderId: 'wo1', workOrderOperationId: 'woop1',
  shiftId: 'shift1', employee: { userId: 'u1', name: '编造的员工' },
  goodQty: 8, badQty: 2, goodRate: 0.8, defectItemId: null,
  simultaneousComplete: false, status: 'posted', reportedAt: '2026-11-30T10:00:00.000Z',
  createdAt: '2026-11-30T10:00:00.000Z', updatedAt: '2026-11-30T10:00:00.000Z',
  workCenter: { id: 'wc1', code: 'WC-TEST', name: '编造的工作中心' },
  equipment: 'DEV-001', note: '首件确认后报工', inspectionStatus: 'notInspected',
};

let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: unrestricted } : answer(call));
const getSession = vi.fn(async () => ({ data: null }));

beforeEach(() => {
  api.mockClear();
  answer = (call: ApiCall) => {
    if (call.method === 'GET' && call.path === 'work-reports')
      return { items: [row], total: 1, page: 1, pageSize: 20 };
    if (call.method === 'GET') return { items: [], total: 0, page: 1, pageSize: 20 };
    return new Response(null, { status: 404 });
  };
});

it('R-023 复刻补齐：报工列表能看到工作中心、设备与质检状态', async () => {
  await renderWithApp(
    <AuthenticationProvider>
      <Routes><Route path='/work-reports' element={<WorkReportsPage />} /></Routes>
    </AuthenticationProvider>,
    {
      route: '/work-reports',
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
  expect(await screen.findByText('BG-TEST-0001', {}, WAIT)).toBeDefined();
  expect(screen.getByRole('columnheader', { name: '工作中心' })).toBeDefined();
  expect(screen.getByRole('columnheader', { name: '设备' })).toBeDefined();
  expect(screen.getByRole('columnheader', { name: '备注' })).toBeDefined();
  expect(screen.getByRole('columnheader', { name: '质检状态' })).toBeDefined();
  expect(screen.getByText('编造的工作中心')).toBeDefined();
  expect(screen.getByText('DEV-001')).toBeDefined();
  expect(screen.getByText('首件确认后报工')).toBeDefined();
  expect(screen.getByText('未质检')).toBeDefined();
});
