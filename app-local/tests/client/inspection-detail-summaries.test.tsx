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
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import InspectionDetailPage from '../../client/pages/inspections/detail.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-070 加片二回写：检验单详情的工序摘要、引用清单与作废入口。
 * 接口形状按服务端详情回包写；不靠写路径、不连真服务。
 */
const T = 15_000;
const WAIT = { timeout: T };
const AT = '2026-11-29T10:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const text = (key: string): string =>
  String(
    key.split('.').reduce(
      (acc: unknown, part) =>
        acc && typeof acc === 'object'
          ? (acc as Record<string, unknown>)[part]
          : undefined,
      enUS as unknown,
    ) ?? key,
  );
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id }, actions,
});
const manager: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('inspectionOrders', ['view', 'void'])],
};
const inspector: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('inspectionOrders', ['view', 'complete'])],
};

const item = {
  id: 'item1', code: 'ITEM-1', name: 'Sample product', spec: null, unitCode: 'PCS',
};
const line = {
  id: 'il1', itemId: 'item1', item, purchaseQty: 0, inspectionTypeCode: 'full',
  receivedQty: 8, inspectionQty: 8, qualifiedQty: 7, unqualifiedQty: 1,
  releasableQty: 7, returnQty: 1, samplingQty: 0, samplingQualifiedQty: 0,
  lossQty: 0, retainedQty: 0, note: null,
  workOrderOperationId: 'woop-3', sourceLineId: null,
};
const ipqc = {
  id: 'ins-ipqc', docNo: 'JY-IPQC-0001', inspectionDate: '2026-11-29',
  scene: 'ipqc', sourceId: 'wo1', verdict: 'pass', status: 'pending',
  purchaseOrder: null,
  workOrder: { id: 'wo1', docNo: 'GD-0001', status: 'online' },
  stockDoc: null,
  workOrderOperation: { id: 'woop-3', stepNo: 3, name: 'Welding step' },
  referencedBy: [],
  supplier: null, inspector: { userId: 'u1', name: 'Sample inspector' },
  remark: '', createdAt: AT, updatedAt: AT, lines: [line], files: [],
};
const fqc = {
  id: 'ins-fqc', docNo: 'JY-FQC-0001', inspectionDate: '2026-11-29',
  scene: 'fqc', sourceId: 'sd1', verdict: 'pass', status: 'passed',
  purchaseOrder: null, workOrder: null,
  stockDoc: { id: 'sd1', docNo: 'RK-0001', status: 'posted' },
  workOrderOperation: null,
  referencedBy: [
    { stockDocId: 'sd2', docNo: 'RK-0002', status: 'posted' },
    { stockDocId: 'sd3', docNo: 'RK-0003', status: 'draft' },
  ],
  supplier: null, inspector: null, remark: '', createdAt: AT, updatedAt: AT,
  lines: [{ ...line, workOrderOperationId: null, sourceLineId: 'sdl-9' }], files: [],
};

let permissions: AuthorizationSnapshot;
let voided = false;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : dispatch(call),
);
function dispatch(call: ApiCall): unknown {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
}
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/inspections/:inspectionId' element={<InspectionDetailPage />} />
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

const calls = (method: string, path: string): ApiCall[] =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  voided = false;
  handlers = {
    'GET inspections/ins-ipqc': () => ({ ...ipqc, ...(voided ? { status: 'void' } : {}) }),
    'GET inspections/ins-fqc': () => ({ ...fqc }),
    'POST inspections/ins-ipqc/void': () => {
      voided = true;
      return { ...ipqc, status: 'void' };
    },
  };
});

describe('检验单详情摘要', () => {
  it('IPQC 显示工序的序号与名称，不再只回一串标识', async () => {
    await renderAt('/inspections/ins-ipqc', inspector);

    const summary = await screen.findByTestId('inspection-operation-summary', {}, WAIT);
    expect(summary).toHaveTextContent('3');
    expect(summary).toHaveTextContent('Welding step');
    expect(screen.getByText('GD-0001')).toBeVisible();
  });

  it('FQC 显示引用它的入库单号，链接指向入库单详情', async () => {
    await renderAt('/inspections/ins-fqc', manager);

    const first = await screen.findByRole('link', { name: 'RK-0002' }, WAIT);
    expect(first).toHaveAttribute('href', '/inbound-orders/sd2');
    const second = await screen.findByRole('link', { name: 'RK-0003' }, WAIT);
    expect(second).toHaveAttribute('href', '/inbound-orders/sd3');
    expect(screen.queryByTestId('inspection-operation-summary')).not.toBeInTheDocument();
  });
});

describe('检验单详情作废入口', () => {
  it('质量主管对 pending 的 IPQC 看到作废，点后发 void 并重读成已作废', async () => {
    const user = userEvent.setup();
    await renderAt('/inspections/ins-ipqc', manager);

    const button = await screen.findByRole('button', { name: text('inspections.actions.void') }, WAIT);
    await user.click(button);
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.click(within(dialog).getByTestId('void-reason-quick-typo'));
    await user.click(within(dialog).getByTestId('void-reason-confirm'));
    await waitFor(() => expect(calls('POST', 'inspections/ins-ipqc/void')).toHaveLength(1), WAIT);
    expect(calls('POST', 'inspections/ins-ipqc/void')[0]?.json).toEqual({
      reason: enUS.voidReason.quick.typo,
    });
    await waitFor(() => expect(calls('GET', 'inspections/ins-ipqc')).toHaveLength(2), WAIT);
    await waitFor(
      () => expect(screen.getByText(text('inspections.statusBar.void'))).toBeVisible(),
      WAIT,
    );
    expect(screen.queryByRole('button', { name: text('inspections.actions.void') })).not.toBeInTheDocument();
  });

  it('没有 void 动作的人看不到作废入口', async () => {
    await renderAt('/inspections/ins-ipqc', inspector);

    expect(await screen.findByText('JY-IPQC-0001', {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: text('inspections.actions.void') })).not.toBeInTheDocument();
  });

  it('非 pending 的检验单不画作废入口', async () => {
    handlers = {
      ...handlers,
      'GET inspections/ins-fqc': () => ({ ...fqc, status: 'failed' }),
    };
    await renderAt('/inspections/ins-fqc', manager);

    expect(await screen.findByText('JY-FQC-0001', {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: text('inspections.actions.void') })).not.toBeInTheDocument();
  });
});
