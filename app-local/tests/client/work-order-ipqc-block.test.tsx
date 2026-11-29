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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import zhCN from '../../client/locales/zh-CN.js';
import WorkOrderDetailPage from '../../client/pages/work-orders/detail.js';
import WorkOrdersPage from '../../client/pages/work-orders/index.js';
import WorkOrderNewPage from '../../client/pages/work-orders/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-070 加片二：工单详情的 IPQC 区块。权限按动作判定，提交体按 iqc-schemas.ts 逐键对齐；
 * 判 fail 只记录、不阻断工单流转。假接口不比真服务端宽松。
 */
const T = 15_000;
const WAIT = { timeout: T };
const AT = '2026-11-29T10:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const pageOf = <T,>(...items: T[]) => ({
  items: [...items], total: items.length, page: 1, pageSize: 20,
});

const text = (key: string): string =>
  String(
    key.split('.').reduce(
      (acc: unknown, part) =>
        acc && typeof acc === 'object'
          ? (acc as Record<string, unknown>)[part]
          : undefined,
      zhCN as unknown,
    ) ?? key,
  );

const grants = (resources: Record<string, string[]>): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: Object.entries(resources).map(([id, actions]) => ({
    resource: { type: 'composite', id }, actions: [...actions],
  })),
});
const reader = grants({ workOrders: ['view'], inspectionOrders: ['view'] });
const inspector = grants({
  workOrders: ['view'],
  inspectionOrders: ['view', 'create', 'update', 'complete', 'void'],
});
const createOnly = grants({
  workOrders: ['view'],
  inspectionOrders: ['view', 'create'],
});
const workOrder = {
  id: 'wo1', docNo: 'GD-0001',
  salesOrderId: 'so1',
  salesOrder: { id: 'so1', orderNo: 'SO-0001', orderDate: '2026-11-01' },
  internalProductionOrderId: null,
  productId: 'item1',
  product: { id: 'item1', code: 'ITEM-1', name: '编造成品', spec: null, unitCode: 'PCS' },
  demandDate: '2026-11-10', planQty: 100,
  lockedBom: { docNo: 'BOM-0001', version: '1.0', effectiveFrom: '2026-01-01' },
  lockedBomVersion: '1.0', priority: null, status: 'online', remark: '',
  createdAt: AT, updatedAt: AT,
  operations: [{
    id: 'woop1', workOrderId: 'wo1', operationId: 'op1',
    operation: { id: 'op1', code: 'OP-01', name: '编造工序' },
    stepNo: 1, planQty: 100, goodQty: 0, badQty: 0, reopenCount: 0, status: 'online',
  }],
};
const operation = { id: 'op1', code: 'OP-01', name: '编造工序', active: true };
const pendingRow = {
  id: 'ins-pending', docNo: 'JY-IPQC-0001', inspectionDate: '2026-11-29',
  scene: 'ipqc', sourceId: 'wo1', verdict: null, status: 'pending',
  purchaseOrder: null, workOrder: { id: 'wo1', docNo: 'GD-0001', status: 'online' },
  stockDoc: null, supplier: null, inspector: null, remark: '',
  createdAt: AT, updatedAt: AT,
};
const failedRow = {
  ...pendingRow, id: 'ins-failed', docNo: 'JY-IPQC-0002', verdict: 'fail', status: 'failed',
};
const created = {
  ...pendingRow, id: 'ins-created', docNo: 'JY-IPQC-0003',
};

let permissions: AuthorizationSnapshot;
let writes: ApiCall[];
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string, sessionGrants: AuthorizationSnapshot) {
  permissions = sessionGrants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/work-orders' element={<WorkOrdersPage />}>
          <Route path='new' element={<WorkOrderNewPage />} />
          <Route path=':workOrderId' element={<WorkOrderDetailPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      locale: 'zh-CN',
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: zhCN },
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
  writes.filter((call) => call.method === method && call.path === path);

/** 走完新建 IPQC 的填写并提交，只在各测试里复用，不改断言。 */
async function submitIpqc(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(
    await screen.findByRole('button', { name: text('workOrders.ipqc.new') }, WAIT),
  );
  const dialog = await screen.findByRole('dialog', WAIT);
  await user.click(
    within(dialog).getByRole('combobox', { name: text('workOrders.ipqc.operation') }),
  );
  await user.click(await screen.findByRole('option', { name: /OP-01/u }, WAIT));
  const inspected = await within(dialog).findByRole('spinbutton', {
    name: text('workOrders.ipqc.inspectionQty'),
  }, WAIT);
  await user.clear(inspected);
  await user.type(inspected, '8');
  const qualified = await within(dialog).findByRole('spinbutton', {
    name: text('workOrders.ipqc.qualifiedQty'),
  }, WAIT);
  await user.clear(qualified);
  await user.type(qualified, '7');
  await user.click(
    within(dialog).getByRole('button', { name: text('workOrders.ipqc.submit') }),
  );
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  writes = [];
  answer = (call: ApiCall) => {
    if (call.method !== 'GET') {
      writes.push(call);
      if (call.path === 'inspections' && call.method === 'POST') return created;
      return { ...pendingRow, status: 'passed' };
    }
    if (call.path === 'work-orders/wo1') return workOrder;
    if (call.path === 'work-orders') return pageOf(workOrder);
    if (call.path === 'operations') return pageOf(operation);
    if (call.path === 'work-centers') return pageOf([]);
    if (call.path === 'items') return pageOf(workOrder.product);
    if (call.path === 'sales-orders') return pageOf([]);
    if (call.path === 'process-routes') return pageOf([]);
    if (call.path === 'inspections') {
      const scene = call.query?.scene;
      const wo = call.query?.workOrderId;
      if (scene === 'ipqc' && wo === 'wo1') return pageOf(pendingRow, failedRow);
      return pageOf();
    }
    return notFound();
  };
});

describe('工单详情 IPQC 区块', () => {
  it('列出本工单的 IPQC，判定不通过写明不阻断工单流转', async () => {
    await renderAt('/work-orders/wo1', reader);
    expect(await screen.findByText('JY-IPQC-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByText('JY-IPQC-0002')).toBeVisible();
    expect(
      screen.getAllByText(text('workOrders.ipqc.nonBlocking')).length,
    ).toBeGreaterThan(0);
    const listCall = api.mock.calls
      .map(([call]) => call)
      .find((call) => call.method === 'GET' && call.path === 'inspections');
    expect(listCall?.query).toMatchObject({ scene: 'ipqc', workOrderId: 'wo1' });
  });

  it('没有建单权限的人只读，没有新建与作废入口', async () => {
    await renderAt('/work-orders/wo1', reader);
    await screen.findByText('JY-IPQC-0001', {}, WAIT);

    expect(
      screen.queryByRole('button', { name: text('workOrders.ipqc.new') }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: text('inspections.actions.void') }),
    ).not.toBeInTheDocument();
  });

  it('有建单权限时新建并完成，请求体按 ipqc 场景逐键发出', async () => {
    const user = userEvent.setup();
    await renderAt('/work-orders/wo1', inspector);

    await user.click(
      await screen.findByRole('button', { name: text('workOrders.ipqc.new') }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', WAIT);
    await user.click(
      within(dialog).getByRole('combobox', { name: text('workOrders.ipqc.operation') }),
    );
    await user.click(
      await screen.findByRole('option', { name: /OP-01/u }, WAIT),
    );
    await user.clear(
      within(dialog).getByRole('spinbutton', { name: text('workOrders.ipqc.inspectionQty') }),
    );
    await user.type(
      within(dialog).getByRole('spinbutton', { name: text('workOrders.ipqc.inspectionQty') }),
      '8',
    );
    await user.clear(
      within(dialog).getByRole('spinbutton', { name: text('workOrders.ipqc.qualifiedQty') }),
    );
    await user.type(
      within(dialog).getByRole('spinbutton', { name: text('workOrders.ipqc.qualifiedQty') }),
      '7',
    );
    await user.click(
      within(dialog).getByRole('button', { name: text('workOrders.ipqc.submit') }),
    );

    await waitFor(() => expect(calls('POST', 'inspections')).toHaveLength(1), WAIT);
    const body = calls('POST', 'inspections')[0]!.json as Record<string, unknown>;
    expect(body).toMatchObject({
      scene: 'ipqc', sourceId: 'wo1', verdict: 'pass',
    });
    expect(body.lines).toEqual([expect.objectContaining({
      itemId: 'item1', inspectionTypeCode: 'full',
      inspectionQty: 8, qualifiedQty: 7, receivedQty: 8,
      workOrderOperationId: 'woop1',
    })]);
    await waitFor(
      () => expect(calls('POST', 'inspections/ins-created/complete')).toHaveLength(1),
      WAIT,
    );
  });

  it('有建单权限但没有作废权限时只出现新建入口', async () => {
    await renderAt('/work-orders/wo1', createOnly);
    await screen.findByText('JY-IPQC-0001', {}, WAIT);
    expect(
      screen.getByRole('button', { name: text('workOrders.ipqc.new') }),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: text('inspections.actions.void') }),
    ).not.toBeInTheDocument();
  });

  it('持 inspectionOrders.void 的人能看到作废入口', async () => {
    await renderAt('/work-orders/wo1', inspector);
    expect(
      await screen.findByRole('button', { name: text('inspections.actions.void') }, WAIT),
    ).toBeVisible();
  });

  it('IPQC 建单请求体不带 IQC 专用的 purchaseOrderId，也没有别的空串键', async () => {
    const user = userEvent.setup();
    await renderAt('/work-orders/wo1', inspector);
    await submitIpqc(user);

    await waitFor(() => expect(calls('POST', 'inspections')).toHaveLength(1), WAIT);
    const body = calls('POST', 'inspections')[0]!.json as Record<string, unknown>;
    expect(body).not.toHaveProperty('purchaseOrderId');
    for (const [key, value] of Object.entries(body)) {
      expect(value, `表头 ${key} 不该是空串`).not.toBe('');
    }
    for (const line of body.lines as Record<string, unknown>[]) {
      for (const [key, value] of Object.entries(line)) {
        expect(value, `明细 ${key} 不该是空串`).not.toBe('');
      }
    }
  });

  it('服务端回 400 字段错误时按码说中文并指到字段，不露出英文原文', async () => {
    const ok = answer;
    answer = (call) => {
      if (call.path === 'inspections' && call.method === 'POST') {
        writes.push(call);
        return Response.json(
          {
            error: {
              message: 'The request contains invalid fields.',
              reason: 'INVALID_INPUT',
              domain: 'app',
              fieldViolations: [
                {
                  field: 'lines.0.qualifiedQty',
                  description: 'Number must be at least 1 (too_small)',
                },
              ],
            },
          },
          { status: 400 },
        );
      }
      return ok(call);
    };

    const user = userEvent.setup();
    await renderAt('/work-orders/wo1', inspector);
    await submitIpqc(user);

    const dialog = await screen.findByRole('dialog', WAIT);
    const alert = await within(dialog).findByRole('alert', {}, WAIT);
    expect(alert).toHaveTextContent(text('inspections.errors.invalidInput'));
    const qualified = within(dialog).getByRole('spinbutton', {
      name: text('workOrders.ipqc.qualifiedQty'),
    });
    const label = qualified.closest('label');
    expect(label).not.toBeNull();
    expect(
      within(label as HTMLLabelElement).getByText(text('inspections.errors.qtyInvalid')),
    ).toBeVisible();
    const pageText = document.body.textContent ?? '';
    expect(pageText).not.toContain('too_small');
    expect(pageText).not.toContain('INVALID_INPUT');
    expect(pageText).not.toContain('Number must be at least 1');
  });
});
