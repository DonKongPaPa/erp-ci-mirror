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
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-099：工单详情的「完工检验并入库」按钮、确认框、仓库选择与做完后的检验/入库链接。
 * 假接口字段形状按服务端 detailWorkOrder 的 fqcReceipt 与 work-orders 路由对齐。
 */
const T = 15_000;
const WAIT = { timeout: T };
const AT = '2026-12-23T10:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const pageOf = <T,>(...items: T[]) => ({
  items: [...items], total: items.length, page: 1, pageSize: 20,
});
const zhText = (key: string): string =>
  String(
    key
      .split('.')
      .reduce(
        (acc: unknown, part) =>
          acc && typeof acc === 'object'
            ? (acc as Record<string, unknown>)[part]
            : undefined,
        zhCN as unknown,
      ) ?? key,
  );
const permission = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id }, actions,
});
const WAREHOUSE_ID = '00000000-0000-4000-8000-000000000001';
const full: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    permission('workOrders', ['view', 'fqcAndReceive']),
    permission('inventory', ['warehouseView']),
  ],
};
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [permission('workOrders', ['view'])],
};

const blockerText = (code: string): string => zhText(`workOrders.fqcReceipt.blockers.${code}`);
const workOrder = (fqcReceipt: Record<string, unknown>) => ({
  id: 'wo1',
  docNo: 'GD-0001',
  salesOrderId: null,
  salesOrder: null,
  internalProductionOrderId: null,
  productId: 'item1',
  product: { id: 'item1', code: 'ITEM-1', name: '编造成品', spec: null, unitCode: 'PCS' },
  demandDate: '2026-12-23',
  planQty: 100,
  lockedBom: { docNo: 'BOM-0001', version: '1.0', effectiveFrom: '2026-01-01' },
  lockedBomVersion: '1.0',
  priority: null,
  status: 'online',
  remark: '',
  createdAt: AT,
  updatedAt: AT,
  operations: [{
    id: 'woop1', workOrderId: 'wo1', operationId: 'op1',
    operation: { id: 'op1', code: 'OP-01', name: '编造工序' },
    stepNo: 1, planQty: 100, goodQty: 80, badQty: 0, reopenCount: 0, status: 'online',
  }],
  fqcReceipt,
});

let permissions: AuthorizationSnapshot;
let detail: ReturnType<typeof workOrder>;
let writes: ApiCall[];
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/work-orders' element={<WorkOrdersPage />}>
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

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  writes = [];
  detail = workOrder({ ready: true, blockers: [], lastGoodQty: 80, inspections: [], receipts: [] });
  answer = (call: ApiCall) => {
    if (call.method !== 'GET') {
      writes.push(call);
      if (call.path === 'work-orders/wo1/fqc-and-receive') {
        return {
          inspectionId: 'ins-new',
          inspectionDocNo: 'JY-FQC-0009',
          stockDocId: 'sd-new',
          stockDocNo: 'RK-0009',
        };
      }
      return { ...detail, ...call.json };
    }
    if (call.path === 'work-orders/wo1') return detail;
    if (call.path === 'work-orders') return pageOf(detail);
    if (call.path === 'operations') return pageOf([]);
    if (call.path === 'work-centers') return pageOf([]);
    if (call.path === 'items') return pageOf([]);
    if (call.path === 'sales-orders') return pageOf([]);
    if (call.path === 'process-routes') return pageOf([]);
    if (call.path === 'warehouses') {
      return pageOf({ id: WAREHOUSE_ID, code: 'WH01', name: '编造成品仓', status: 'active' });
    }
    return notFound();
  };
});

describe('工单详情完工检验并入库', () => {
  it('满足条件时出现按钮，确认框说明后果并选仓库后发请求', async () => {
    const user = userEvent.setup();
    await renderAt('/work-orders/wo1', full);
    await screen.findAllByText('GD-0001', {}, WAIT);

    await user.click(
      await screen.findByRole('button', { name: zhText('workOrders.fqcReceipt.action') }, WAIT),
    );
    const dialog = await screen.findByRole('alertdialog', WAIT);
    expect(
      within(dialog).getByText(zhText('workOrders.fqcReceipt.confirmDescription')),
    ).toBeVisible();
    const warehouseSelect = within(dialog).getByRole('combobox', {
      name: zhText('workOrders.fqcReceipt.warehouse'),
    });
    await user.click(warehouseSelect);
    await user.click(await screen.findByRole('option', { name: '编造成品仓' }, WAIT));
    // 选完仓库后显示仓库名称，不能把内部 UUID 直接上屏。
    await waitFor(() => {
      expect(warehouseSelect).toHaveTextContent('编造成品仓');
      expect(within(dialog).queryByText(WAREHOUSE_ID)).toBeNull();
    }, WAIT);
    await user.click(
      within(dialog).getByRole('button', { name: zhText('workOrders.fqcReceipt.confirmAction') }),
    );

    await waitFor(
      () => expect(writes.some((call) => call.path === 'work-orders/wo1/fqc-and-receive')).toBe(true),
      WAIT,
    );
    const call = writes.find((entry) => entry.path === 'work-orders/wo1/fqc-and-receive')!;
    expect(call.method).toBe('POST');
    expect(call.json).toEqual({ warehouseId: WAREHOUSE_ID });
    expect(await screen.findByText(zhText('workOrders.fqcReceipt.done'), {}, WAIT)).toBeVisible();
  });

  it('未满足条件时不出现按钮；已有检验与入库时显示链接', async () => {
    detail = workOrder({
      ready: false,
      blockers: ['WO_ALREADY_INSPECTED', 'WO_HAS_RECEIPT_DOC'],
      lastGoodQty: 80,
      inspections: [{ id: 'ins1', docNo: 'JY-FQC-0001', status: 'passed', verdict: 'pass' }],
      receipts: [{ id: 'sd1', docNo: 'RK-0001', status: 'posted' }],
    });
    await renderAt('/work-orders/wo1', full);
    await screen.findAllByText('GD-0001', {}, WAIT);
    expect(
      screen.queryByRole('button', { name: zhText('workOrders.fqcReceipt.action') }),
    ).not.toBeInTheDocument();
    const inspectionLink = await screen.findByRole('link', { name: 'JY-FQC-0001' }, WAIT);
    expect(inspectionLink).toHaveAttribute('href', '/inspections/ins1');
    const receiptLink = await screen.findByRole('link', { name: 'RK-0001' }, WAIT);
    expect(receiptLink).toHaveAttribute('href', '/inbound-orders/sd1');
  });

  it('没有 workOrders.fqcAndReceive 的会话看不到按钮，但显示权限说明', async () => {
    await renderAt('/work-orders/wo1', viewer);
    await screen.findAllByText('GD-0001', {}, WAIT);
    expect(
      screen.queryByRole('button', { name: zhText('workOrders.fqcReceipt.action') }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByText(zhText('workOrders.fqcReceipt.noPermission'), {}, WAIT),
    ).toBeVisible();
  });

  it('旧的检验单创建与入库过账权限组合不再显示按钮，只认 fqcAndReceive', async () => {
    const legacyCombo: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        permission('workOrders', ['view']),
        permission('inspectionOrders', ['create']),
        permission('inventory', ['stockPost', 'warehouseView']),
      ],
    };
    await renderAt('/work-orders/wo1', legacyCombo);
    await screen.findAllByText('GD-0001', {}, WAIT);
    expect(
      screen.queryByRole('button', { name: zhText('workOrders.fqcReceipt.action') }),
    ).not.toBeInTheDocument();
  });

  it('已有未作废的入库单时列出缺项码，不只是藏起按钮', async () => {
    detail = workOrder({
      ready: false,
      blockers: ['WO_HAS_RECEIPT_DOC'],
      lastGoodQty: 80,
      inspections: [],
      receipts: [{ id: 'sd1', docNo: 'RK-0001', status: 'posted' }],
    });
    await renderAt('/work-orders/wo1', full);
    await screen.findAllByText('GD-0001', {}, WAIT);
    expect(
      screen.queryByRole('button', { name: zhText('workOrders.fqcReceipt.action') }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByText(blockerText('WO_HAS_RECEIPT_DOC'), {}, WAIT),
    ).toBeVisible();
    expect(screen.queryByText('WO_HAS_RECEIPT_DOC')).not.toBeInTheDocument();
  });

  it('缺项且没有关联单据时区块不消失，按固定顺序逐条列出缺项且不显示按钮', async () => {
    detail = workOrder({
      ready: false,
      blockers: ['WO_NO_OPERATIONS', 'WO_NO_GOOD_QTY', 'WO_NO_POSTED_REPORT'],
      lastGoodQty: 0,
      inspections: [],
      receipts: [],
    });
    await renderAt('/work-orders/wo1', full);
    await screen.findAllByText('GD-0001', {}, WAIT);
    const heading = await screen.findByRole(
      'heading',
      { name: zhText('workOrders.fqcReceipt.title') },
      WAIT,
    );
    const section = heading.closest('section');
    expect(section).not.toBeNull();
    const statuses = within(section as HTMLElement).getAllByRole('status');
    expect(statuses.map((one) => one.textContent)).toEqual([
      blockerText('WO_NO_OPERATIONS'),
      blockerText('WO_NO_GOOD_QTY'),
      blockerText('WO_NO_POSTED_REPORT'),
    ]);
    for (const code of ['WO_NO_OPERATIONS', 'WO_NO_GOOD_QTY', 'WO_NO_POSTED_REPORT']) {
      expect(statuses.some((one) => one.textContent?.includes(code))).toBe(false);
    }
    expect(
      screen.queryByRole('button', { name: zhText('workOrders.fqcReceipt.action') }),
    ).not.toBeInTheDocument();
  });

  it('缺项时没有权限也照常列出缺项，不显示权限说明', async () => {
    detail = workOrder({
      ready: false,
      blockers: ['WO_NO_OPERATIONS', 'WO_NO_GOOD_QTY', 'WO_NO_POSTED_REPORT'],
      lastGoodQty: 0,
      inspections: [],
      receipts: [],
    });
    await renderAt('/work-orders/wo1', viewer);
    await screen.findAllByText('GD-0001', {}, WAIT);
    expect(
      await screen.findByText(blockerText('WO_NO_OPERATIONS'), {}, WAIT),
    ).toBeVisible();
    expect(
      screen.queryByText(zhText('workOrders.fqcReceipt.noPermission')),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: zhText('workOrders.fqcReceipt.action') }),
    ).not.toBeInTheDocument();
  });
});
