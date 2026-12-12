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
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import MesOperationsPage from '../../client/pages/mes/operations/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-023 复刻补齐（第三批）RS-MFG-004：工序的勾选、统一配置与保存排序。
 * 只换掉 HTTP，权限与路由都是真的；请求体按服务端 OperationsBulkUpdateBody /
 * OperationsReorderBody 写。没有导入、导出按钮。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.mesSettings;
const AT = '2026-12-01T08:00:00.000Z';

const grant = (actions: readonly string[]): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'mesSettings' },
      actions: [...actions],
    },
  ],
});
const maintainer = grant(['view', 'maintain']);
const reader = grant(['view']);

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
  sortOrder: number,
): Record<string, unknown> {
  return {
    id,
    code,
    name,
    defaultWorkCenterId: null,
    sortOrder,
    unitHourlyCapacity: null,
    equipmentRequired: null,
    handoverConfirm: null,
    inspectionFree: null,
    autoComplete: null,
    currentReportLimit: null,
    previousReportLimit: null,
    displayStatus: 'active',
    active: true,
    createdBy: { userId: 'u1', name: 'Sample creator' },
    createdAt: AT,
    updatedAt: AT,
  };
}
let rows: Record<string, unknown>[];

let permissions: AuthorizationSnapshot;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));
let answer: (call: ApiCall) => unknown = notFound;

const calls = (): ApiCall[] => api.mock.calls.map(([call]) => call);
const writeCall = (path: string): ApiCall | undefined =>
  calls().find((call) => call.method === 'POST' && call.path === path);

async function renderAt(grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/mes/operations' element={<MesOperationsPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/mes/operations',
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
  rows = [
    operation('op1', 'OP-01', 'Alpha', 1),
    operation('op2', 'OP-02', 'Beta', 2),
  ];
  answer = (call: ApiCall) => {
    if (call.method === 'GET' && call.path === 'work-centers')
      return PAGE(...CENTERS);
    if (call.method === 'GET' && call.path === 'operations')
      return PAGE(...rows);
    if (call.method === 'POST' && call.path === 'operations/bulk-update') {
      const body = call.json as { ids: string[]; patch: Record<string, unknown> };
      rows = rows.map((row) =>
        body.ids.includes(String(row.id)) ? { ...row, ...body.patch } : row,
      );
      return { items: rows };
    }
    if (call.method === 'POST' && call.path === 'operations/reorder') {
      const body = call.json as { items: { id: string; sortOrder: number }[] };
      rows = [...rows].sort(
        (left, right) =>
          (body.items.find((one) => one.id === left.id)?.sortOrder ?? 0) -
          (body.items.find((one) => one.id === right.id)?.sortOrder ?? 0),
      );
      return { items: rows };
    }
    return notFound();
  };
});

describe('工序批量配置与保存排序', () => {
  it('勾选两道工序统一配置：只发选中行与填了的字段，保存后两行都更新', async () => {
    const user = userEvent.setup();
    await renderAt(maintainer);
    await screen.findByText('Alpha', {}, WAIT);

    await user.click(await screen.findByRole('checkbox', { name: L.bulk.selectRow
      .replace('{{name}}', 'Alpha') }, WAIT));
    await user.click(await screen.findByRole('checkbox', { name: L.bulk.selectRow
      .replace('{{name}}', 'Beta') }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.bulk.action }, WAIT));

    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.type(
      within(dialog).getByRole('spinbutton', { name: L.fields.unitHourlyCapacity }),
      '4.5',
    );
    await user.click(
      within(dialog).getByRole('combobox', { name: L.fields.defaultWorkCenter }),
    );
    await user.click(await screen.findByRole('option', { name: /WC-01 Center one/u }, WAIT));
    await user.click(within(dialog).getByRole('button', { name: L.bulk.save }));

    await waitFor(() => expect(writeCall('operations/bulk-update')).toBeDefined(), WAIT);
    expect(writeCall('operations/bulk-update')?.json).toEqual({
      ids: ['op1', 'op2'],
      patch: { defaultWorkCenterId: 'wc1', unitHourlyCapacity: 4.5 },
    });
    // 列表刷新后两行都显示新的工作中心。
    await waitFor(
      () => expect(screen.getAllByText('Center one')).toHaveLength(2),
      WAIT,
    );
  });

  it('拖动排序后保存，请求带新的 sortOrder 顺序', async () => {
    const user = userEvent.setup();
    await renderAt(maintainer);
    await screen.findByText('Alpha', {}, WAIT);

    await user.click(await screen.findByRole('button', { name: L.reorder.action }, WAIT));
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    const second = await within(dialog).findByTestId('reorder-row-op2', {}, WAIT);
    const first = within(dialog).getByTestId('reorder-row-op1');
    fireEvent.dragStart(second);
    fireEvent.dragOver(first);
    fireEvent.drop(first);
    await user.click(within(dialog).getByRole('button', { name: L.reorder.save }));

    await waitFor(() => expect(writeCall('operations/reorder')).toBeDefined(), WAIT);
    expect(writeCall('operations/reorder')?.json).toEqual({
      items: [
        { id: 'op2', sortOrder: 1 },
        { id: 'op1', sortOrder: 2 },
      ],
    });
  });

  it('导出随 view 出现；导入与批量、排序只给 maintain', async () => {
    await renderAt(reader);
    await screen.findByText('Alpha', {}, WAIT);
    // RS-MFG-004：导出是只读动作，随 view 出现；导入要 create/update 的 maintain。
    expect(screen.getByRole('button', { name: L.exportAction })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: L.import.action })).toBeNull();
    expect(screen.queryByRole('button', { name: L.reorder.action })).toBeNull();
    expect(screen.queryByRole('button', { name: L.bulk.action })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: L.bulk.selectAll })).toBeNull();
  });
});
