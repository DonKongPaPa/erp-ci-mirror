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
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import MesOperationsPage from '../../client/pages/mes/operations/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-023 复刻补齐（第三批）RS-MFG-003：工序列表的工作中心与展示状态筛选。
 * 只换掉 HTTP，权限与路由都是真的；请求参数按服务端 MesListQuery 写。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.mesSettings;
const AT = '2026-12-01T08:00:00.000Z';

const view: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'mesSettings' },
      actions: ['view'],
    },
  ],
};

const PAGE = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 100,
});
const notFound = () => new Response(null, { status: 404 });

const CENTERS = [
  { id: 'wc1', code: 'WC-01', name: 'Center one', active: true },
  { id: 'wc2', code: 'WC-02', name: 'Center two', active: true },
];

function operation(
  id: string,
  code: string,
  name: string,
  workCenterId: string,
  displayStatus: string,
): Record<string, unknown> {
  return {
    id,
    code,
    name,
    defaultWorkCenterId: workCenterId,
    sortOrder: 1,
    unitHourlyCapacity: null,
    equipmentRequired: null,
    handoverConfirm: null,
    inspectionFree: null,
    autoComplete: null,
    currentReportLimit: null,
    previousReportLimit: null,
    displayStatus,
    active: true,
    createdBy: { userId: 'u1', name: 'Sample creator' },
    createdAt: AT,
    updatedAt: AT,
  };
}
const ROWS = [
  operation('op1', 'OP-01', 'Alpha', 'wc1', 'active'),
  operation('op2', 'OP-02', 'Beta', 'wc2', 'inactive'),
  operation('op3', 'OP-03', 'Gamma', 'wc1', 'inactive'),
];

let permissions: AuthorizationSnapshot;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));
let answer: (call: ApiCall) => unknown = notFound;

const calls = (): ApiCall[] => api.mock.calls.map(([call]) => call);
const operationCalls = (): ApiCall[] =>
  calls().filter((call) => call.method === 'GET' && call.path === 'operations');

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/mes/operations' element={<MesOperationsPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      locale: 'en-US',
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

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = (call: ApiCall) => {
    if (call.method === 'GET' && call.path === 'work-centers')
      return PAGE(...CENTERS);
    if (call.method === 'GET' && call.path === 'operations') {
      const workCenterId = call.query?.workCenterId;
      const displayStatus = call.query?.displayStatus;
      return PAGE(
        ...ROWS.filter(
          (row) =>
            (workCenterId === undefined || row.defaultWorkCenterId === workCenterId) &&
            (displayStatus === undefined || row.displayStatus === displayStatus),
        ),
      );
    }
    return notFound();
  };
});

describe('工序列表筛选', () => {
  it('筛选行有工作中心与展示状态下拉，按工作中心筛出对应工序', async () => {
    const user = userEvent.setup();
    await renderAt('/mes/operations', view);
    await screen.findByText('Alpha', {}, WAIT);
    // 不带筛选时行为不变：请求里没有这两个键。
    expect(operationCalls().at(-1)?.query).not.toHaveProperty('workCenterId');
    expect(operationCalls().at(-1)?.query).not.toHaveProperty('displayStatus');

    await user.click(
      await screen.findByRole('button', { name: 'Filters' }, WAIT),
    );
    const center = await screen.findByRole('combobox', { name: L.filters.workCenter }, WAIT);
    await user.click(center);
    await user.click(await screen.findByRole('option', { name: /WC-01 Center one/u }, WAIT));

    await waitFor(
      () => expect(operationCalls().at(-1)?.query?.workCenterId).toBe('wc1'),
      WAIT,
    );
    await screen.findByText('Alpha', {}, WAIT);
    await screen.findByText('Gamma', {}, WAIT);
    expect(screen.queryByText('Beta')).toBeNull();
  });

  it('工作中心与展示状态两个筛选同时生效', async () => {
    const user = userEvent.setup();
    await renderAt('/mes/operations', view);
    await screen.findByText('Alpha', {}, WAIT);
    await user.click(screen.getByRole('button', { name: 'Filters' }, WAIT));
    const center = await screen.findByRole('combobox', { name: L.filters.workCenter }, WAIT);
    await user.click(center);
    await user.click(await screen.findByRole('option', { name: /WC-01 Center one/u }, WAIT));
    const status = await screen.findByRole('combobox', { name: L.filters.displayStatus }, WAIT);
    await user.click(status);
    await user.click(await screen.findByRole('option', { name: L.fields.displayStatusOff }, WAIT));

    await waitFor(() => {
      const query = operationCalls().at(-1)?.query;
      expect(query?.workCenterId).toBe('wc1');
      expect(query?.displayStatus).toBe('inactive');
    }, WAIT);
    await screen.findByText('Gamma', {}, WAIT);
    expect(screen.queryByText('Alpha')).toBeNull();
    expect(screen.queryByText('Beta')).toBeNull();
  });
});
