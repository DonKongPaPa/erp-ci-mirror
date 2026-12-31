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
import { type ReactElement } from 'react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import zhCN from '../../client/locales/zh-CN.js';
import InboundOrdersPage from '../../client/pages/inbound-orders/index.js';
import InboundOrderEditPage from '../../client/pages/inbound-orders/edit.js';
import InboundOrderNewPage from '../../client/pages/inbound-orders/new.js';
import ProductUnitsPage from '../../client/pages/product-units/index.js';
import { WorkReportForm } from '../../client/pages/work-reports/form.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-092 页面片：全部数据编造；探头的 localStorage 与摄像头能力都不进仓库。
 * 快照保留真实的应用 hook 与路由容器，只把 HTTP 换成夹具。
 */
const T = 15_000;
const WAIT = { timeout: T };
const AT = '2026-11-29T10:00:00.000Z';
// 选项端点缺行时旧代码会把这个 UUID 形状的物料 id 直接画到标签上。
const UUID_ITEM_ID = '21bc369e-6ddf-4430-9e93-abb0-000000000001';
const UUID_LIKE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu;
const notFound = () => new Response(null, { status: 404 });
const pageOf = <T,>(...items: T[]) => ({
  items: [...items], total: items.length, page: 1, pageSize: 20,
});

const text = (key: string): string => {
  const found = key.split('.').reduce(
    (acc: unknown, part) =>
      acc && typeof acc === 'object'
        ? (acc as Record<string, unknown>)[part]
        : undefined,
    zhCN as unknown,
  );
  return String(found ?? key);
};

const permission = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id }, actions,
});
const full: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    permission('productUnits', ['view', 'generate', 'void', 'lookup']),
    permission('workOrders', ['view']),
    permission('workReports', ['view']),
    permission('inventory', ['stockView', 'stockWrite', 'warehouseView']),
    permission('items', ['view']),
    permission('purchaseOrders', ['receive']),
    permission('inspectionOrders', ['fqcReceiveView']),
  ],
};
const noLookup: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    permission('productUnits', ['view']),
    permission('workOrders', ['view']),
    permission('workReports', ['view', 'create', 'post']),
    permission('inventory', ['stockView', 'stockWrite', 'warehouseView']),
    permission('items', ['view']),
    permission('purchaseOrders', ['receive']),
    permission('inspectionOrders', ['fqcReceiveView']),
  ],
};
const noView: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [permission('workOrders', ['view'])],
};
const noStockView: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    permission('productUnits', ['view']),
    permission('workOrders', ['view']),
    permission('workReports', ['view']),
    permission('items', ['view']),
    permission('inventory', ['warehouseView']),
  ],
};

const unit = {
  id: 'u1', unitCode: 'SN0001', itemId: UUID_ITEM_ID, workOrderId: 'wo1',
  status: 'generated', reportedAt: null, receivedAt: null,
  createdAt: AT, updatedAt: AT,
};
const item = { id: UUID_ITEM_ID, code: 'P1', name: '编造成品', spec: null, unitCode: 'PCS' };
const warehouseRow = { id: 'w1', code: 'WH01', name: '编造仓库', status: 'active' };
const workOrderRow = { id: 'wo1', docNo: 'GD-0001', status: 'online', product: { code: 'P1', name: '编造成品' } };
const shift = { id: 'EARLY', title: '编造班次', active: true };
const fqc = {
  id: 'fqc1', docNo: 'JY-FQC-0001', inspectionDate: '2026-11-29',
  inspectionLineId: 'il1', itemId: 'i1', warehouseId: 'w1', batchNo: '',
  status: 'passed', sourceId: 'sd1', workOrderId: 'wo1',
  lines: [{
    inspectionLineId: 'il1', itemId: 'i1', warehouseId: 'w1', batchNo: '',
    releasableQty: 7, remainQty: 7,
  }],
};
const lookup = {
  unitCode: 'SN0001', workOrderId: 'wo1', workOrderNo: 'GD-0001',
  status: 'generated',
  operations: [{
    workOrderOperationId: 'woop1', stepNo: 1,
    operationName: '编造工序', status: 'online',
  }],
};
const traceFull = {
  unitCode: 'SN0001',
  workOrder: { id: 'wo1', docNo: 'GD-0001', planQty: 100, status: 'online' },
  reports: [{
    id: 'r1', docNo: 'BG-0001', reportedAt: AT, shiftId: 'EARLY',
    employee: { userId: 'u9', name: '编造报工人' },
    goodQty: 10, badQty: 0, primary: true,
  }],
  batches: ['B-001'],
  receipt: { id: 'sd1', docNo: 'RK-0001', batchNo: 'B-001', receivedAt: AT },
};
const tracePartial = { unitCode: 'SN0001', workOrder: traceFull.workOrder };
const traceByBatchRows = [
  {
    unitCode: 'SN0002', workOrderId: 'wo1', workOrderNo: 'GD-0001',
    status: 'generated', batchNo: 'RK-0002',
  },
  {
    unitCode: 'SN0003', workOrderId: 'wo2', workOrderNo: 'GD-0002',
    status: 'received', batchNo: null,
  },
];

let permissions: AuthorizationSnapshot;
let traceResponse: unknown;
let batchResponse: unknown;
let writes: ApiCall[];
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({
  data: { user: { id: 'u-self', name: '编造用户' }, session: { id: 'session-self' } },
}));

async function renderApp(
  children: ReactElement,
  route: string,
  grants: AuthorizationSnapshot,
) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>{children}</AuthenticationProvider>,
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

async function renderUnits(route = '/product-units', grants = full) {
  return renderApp(
    <Routes>
      <Route path='/product-units' element={<ProductUnitsPage />} />
    </Routes>,
    route,
    grants,
  );
}

async function renderReport(grants: AuthorizationSnapshot) {
  return renderApp(
    <Routes>
      <Route path='/' element={<WorkReportForm mode='create' />} />
    </Routes>,
    '/',
    grants,
  );
}

async function renderStockDoc(grants: AuthorizationSnapshot) {
  return renderApp(
    <Routes>
      <Route path='/inbound-orders' element={<InboundOrdersPage />}>
        <Route path='new' element={<InboundOrderNewPage />} />
      </Route>
      <Route path='/inbound-orders/:docId/edit' element={<InboundOrderEditPage />} />
    </Routes>,
    '/inbound-orders/new',
    grants,
  );
}

const calls = (method: string, path: string): ApiCall[] =>
  writes.filter((call) => call.method === method && call.path === path);

async function chooseProductionReceipt(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: text('stockDocs.in.newTitle') }, WAIT);
  await user.click(
    await screen.findByRole('combobox', { name: text('stockDocs.fields.reason') }, WAIT),
  );
  await user.click(
    await screen.findByRole('option', {
      name: text('stockDocs.reasons.production_receipt'),
    }, WAIT),
  );
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  writes = [];
  traceResponse = traceFull;
  batchResponse = pageOf(...traceByBatchRows);
  vi.stubGlobal('BarcodeDetector', undefined);
  answer = (call: ApiCall) => {
    if (call.method !== 'GET') {
      writes.push(call);
      if (call.path.startsWith('product-units/') && call.path.endsWith('/void'))
        return { ...unit, status: 'void' };
      if (call.path === 'work-reports') return { id: 'r-new' };
      return { codes: ['SN0002'] };
    }
    if (call.path === 'product-units') return pageOf(unit);
    if (call.path.startsWith('product-units/trace-by-batch')) return batchResponse;
    if (call.path.startsWith('product-units/') && call.path.endsWith('/trace'))
      return traceResponse;
    if (call.path.startsWith('product-units/lookup')) return lookup;
    if (call.path === 'items') return pageOf(item);
    if (call.path === 'warehouses') return pageOf(warehouseRow);
    if (call.path === 'work-orders') return pageOf(workOrderRow);
    if (call.path === 'work-orders/wo1') return { ...workOrderRow, operations: [{
      id: 'woop1', operationId: 'op1', operation: { code: 'OP1', name: '编造工序' },
      stepNo: 1, planQty: 100, goodQty: 10, badQty: 0, status: 'online',
    }] };
    if (call.path === 'shifts') return pageOf(shift);
    if (call.path === 'defect-items') return pageOf();
    if (call.path === 'inspections/receivable-for-production') return pageOf(fqc);
    return notFound();
  };
});

describe('单台码页：追溯分段与权限', () => {
  it('手输一个码后按段显示工单、报工、批次与入库单', async () => {
    const user = userEvent.setup();
    await renderUnits();
    expect(
      await screen.findByRole('heading', { name: text('productUnits.title') }, WAIT),
    ).toBeVisible();

    await user.type(
      await screen.findByRole('textbox', { name: text('productUnits.trace.label') }, WAIT),
      'SN0001',
    );
    await user.click(
      await screen.findByRole('button', { name: text('productUnits.trace.action') }, WAIT),
    );

    expect(await screen.findAllByText('GD-0001', {}, WAIT)).not.toHaveLength(0);
    expect(await screen.findByText('编造报工人', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('B-001', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('RK-0001', {}, WAIT)).toBeVisible();
    expect(screen.queryByText(/客户|金额|联系/u)).toBeNull();
  });

  it('端点没有某一段时写明没有权限查看，不显示客户字段', async () => {
    traceResponse = tracePartial;
    const user = userEvent.setup();
    await renderUnits();
    await user.type(
      await screen.findByRole('textbox', { name: text('productUnits.trace.label') }, WAIT),
      'SN0001',
    );
    await user.click(
      await screen.findByRole('button', { name: text('productUnits.trace.action') }, WAIT),
    );

    expect(await screen.findAllByText('GD-0001', {}, WAIT)).not.toHaveLength(0);
    await waitFor(
      () => expect(screen.getAllByText(text('productUnits.trace.noPermission'))).toHaveLength(4),
      WAIT,
    );
    expect(screen.queryByText('编造报工人')).toBeNull();
  });

  it('没有 view 动作的人不请求码列表，也不画任何按动作显隐的入口', async () => {
    await renderUnits('/product-units', noView);
    expect(
      await screen.findByRole('heading', { name: text('productUnits.title') }, WAIT),
    ).toBeVisible();
    // 等到列表区稳定之后才断言「没有」：无权的表体不会出现码行。
    await waitFor(
      () => expect(screen.queryByText('SN0001')).toBeNull(),
      WAIT,
    );
    expect(
      screen.queryByRole('button', { name: text('productUnits.actions.generate') }),
    ).toBeNull();
    expect(
      api.mock.calls.map(([call]) => call).some((call) => call.path.startsWith('product-units?')),
    ).toBe(false);
  });

  it('生成需要 generate，作废只给 generated 的码且先确认', async () => {
    const user = userEvent.setup();
    await renderUnits();
    expect(
      await screen.findByRole('button', { name: text('productUnits.actions.generate') }, WAIT),
    ).toBeVisible();

    await user.click(
      await screen.findByRole('button', {
        name: text('productUnits.actionsFor').replace('{{name}}', 'GD-0001'),
      }, WAIT),
    );
    await user.click(
      await screen.findByRole('menuitem', { name: text('productUnits.actions.void') }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(dialog).toBeVisible();
    await user.click(within(dialog).getByTestId('void-reason-quick-typo'));
    await user.click(within(dialog).getByTestId('void-reason-confirm'));
    await waitFor(() => expect(calls('POST', 'product-units/u1/void')).toHaveLength(1), WAIT);
    expect(calls('POST', 'product-units/u1/void')[0]?.json).toEqual({
      reason: zhCN.voidReason.quick.typo,
    });
  });

  it('持 generate 的人能填数量生成，请求体只带 qty', async () => {
    const user = userEvent.setup();
    await renderUnits();
    await user.click(
      await screen.findByRole('button', { name: text('productUnits.actions.generate') }, WAIT),
    );
    await user.click(
      await screen.findByRole('combobox', { name: text('productUnits.generate.workOrder') }, WAIT),
    );
    await user.click(
      await screen.findByRole('option', { name: /GD-0001/u }, WAIT),
    );
    const qty = await screen.findByRole('spinbutton', { name: text('productUnits.generate.qty') }, WAIT);
    await user.type(qty, '10');
    await user.click(
      await screen.findByRole('button', { name: text('productUnits.generate.submit') }, WAIT),
    );
    await waitFor(
      () => expect(calls('POST', 'work-orders/wo1/product-units')).toHaveLength(1),
      WAIT,
    );
    expect(calls('POST', 'work-orders/wo1/product-units')[0]!.json).toEqual({ qty: 10 });
  });

  it('打印标签显示码文本、工单号与产品编码、名称，不画二维码图形', async () => {
    const user = userEvent.setup();
    await renderUnits();
    await screen.findByText('SN0001', {}, WAIT);
    await user.click(
      await screen.findByRole('button', { name: text('productUnits.actions.print') }, WAIT),
    );
    expect(await screen.findByText('SN0001', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('GD-0001', {}, WAIT)).toBeVisible();
    expect(await screen.findByText(/P1 编造成品/u, {}, WAIT)).toBeVisible();
    expect(document.querySelector('canvas, svg[role="img"]')).toBeNull();
  });

  it('列表、打印标签与追溯各段都不显示 UUID 形状的标识', async () => {
    const user = userEvent.setup();
    await renderUnits();
    await screen.findByText('SN0001', {}, WAIT);
    // 等到产品摘要真的渲染出来，再断言「没有 UUID」；只等骨架会让断言落空。
    expect(await screen.findByText(/P1 编造成品/u, {}, WAIT)).toBeVisible();
    expect(document.body.textContent).not.toMatch(UUID_LIKE);

    await user.click(
      await screen.findByRole('button', { name: text('productUnits.actions.print') }, WAIT),
    );
    expect(await screen.findByText(/P1 编造成品/u, {}, WAIT)).toBeVisible();
    expect(document.body.textContent).not.toMatch(UUID_LIKE);

    await user.click(
      await screen.findByRole('button', { name: text('productUnits.actions.back') }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: text('productUnits.trace.label') }, WAIT),
      'SN0001',
    );
    await user.click(
      await screen.findByRole('button', { name: text('productUnits.trace.action') }, WAIT),
    );
    expect(await screen.findByText('B-001', {}, WAIT)).toBeVisible();
    expect(document.body.textContent).not.toMatch(UUID_LIKE);
  });
});

describe('单台码页：追溯框收窄成组、回车即查询', () => {
  it('查询框是常规宽度、与按钮同组，输入框回车等同点查询', async () => {
    const user = userEvent.setup();
    await renderUnits();
    const input = await screen.findByRole(
      'textbox', { name: text('productUnits.trace.label') }, WAIT,
    );
    const shell = input.closest<HTMLElement>('[data-testid="trace-scan"]');
    expect(shell, '收窄后的查询框要有可测的外壳').not.toBeNull();
    expect(shell).toHaveClass('max-w-xs');
    expect(
      screen.getByRole('button', { name: text('productUnits.trace.action') }).closest('[data-testid="trace-scan"]'),
    ).toBe(shell);

    await user.type(input, `SN0001{Enter}`);
    await waitFor(() => expect(traceCalls('SN0001').length).toBeGreaterThan(0), WAIT);
    expect(await screen.findByText('编造报工人', {}, WAIT)).toBeVisible();
  });
});

describe('单台码页：按原料批次反查成品（R-006）', () => {
  async function searchBatch(user: ReturnType<typeof userEvent.setup>) {
    await user.click(
      await screen.findByRole('combobox', { name: text('productUnits.traceBatch.item') }, WAIT),
    );
    await user.click(
      await screen.findByRole('option', { name: /P1 编造成品/u }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: text('productUnits.traceBatch.batchNo') }, WAIT),
      'CL-0001',
    );
    await user.click(
      await screen.findByRole('button', { name: text('productUnits.traceBatch.action') }, WAIT),
    );
  }

  it('反查入口列出成品码、工单号与状态，并写明结果只到工单这一层', async () => {
    const user = userEvent.setup();
    await renderUnits();
    expect(
      await screen.findByRole('heading', { name: text('productUnits.traceBatch.title') }, WAIT),
    ).toBeVisible();
    expect(await screen.findByText(/领料按工单记、不按单台记/u, {}, WAIT)).toBeVisible();
    expect(screen.getByText(/所有工单下的全部成品/u)).toBeVisible();

    await searchBatch(user);
    expect(await screen.findByText('SN0002', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('GD-0002', {}, WAIT)).toBeVisible();
    expect(await screen.findAllByText(text('productUnits.status.received'), {}, WAIT))
      .not.toHaveLength(0);
    expect(await screen.findByText('RK-0002', {}, WAIT)).toBeVisible();
    const calls = api.mock.calls.map(([call]) => call);
    const lookup = calls.find((call) => call.path.startsWith('product-units/trace-by-batch'));
    expect(lookup?.query?.batchNo).toBe('CL-0001');
    expect(lookup?.query?.itemId).toBe(UUID_ITEM_ID);
    expect(document.body.textContent).not.toMatch(/@example|email|customer/u);
  });

  it('没有 stockView 的人看不到反查入口，也不发反查请求', async () => {
    await renderUnits('/product-units', noStockView);
    await screen.findByRole('heading', { name: text('productUnits.title') }, WAIT);
    await screen.findByRole('heading', { name: text('productUnits.trace.title') }, WAIT);
    await waitFor(
      () => expect(
        screen.queryByRole('heading', { name: text('productUnits.traceBatch.title') }),
      ).toBeNull(),
      WAIT,
    );
    expect(
      api.mock.calls.map(([call]) => call).some((call) => call.path.startsWith('product-units/trace-by-batch')),
    ).toBe(false);
  });

  it('查不到领料记录时显示无结果，不显示编造成品码', async () => {
    batchResponse = pageOf();
    const user = userEvent.setup();
    await renderUnits();
    await searchBatch(user);
    expect(
      await screen.findByText(text('productUnits.traceBatch.empty'), {}, WAIT),
    ).toBeVisible();
    expect(screen.queryByText('SN0002')).toBeNull();
  });
});

describe('报工新建：扫（或手输）码定位工单与工序', () => {
  it('没有 BarcodeDetector 时出现手输框；手输带出工单与工序，提交带 productUnitCode', async () => {
    const user = userEvent.setup();
    await renderReport(full);
    const input = await screen.findByRole(
      'textbox', { name: text('workReports.productUnits.scanLabel') }, WAIT,
    );
    expect(input).toBeVisible();
    expect(
      screen.queryByRole('button', { name: text('productUnits.scan.camera') }),
    ).toBeNull();

    await user.type(input, 'SN0001');
    await user.click(
      await screen.findByRole('button', {
        name: text('workReports.productUnits.action'),
      }, WAIT),
    );
    expect(
      await screen.findByRole('combobox', { name: text('workReports.fields.workOrder') }, WAIT),
    ).toHaveTextContent('GD-0001');
    // 工序列表只列这个码所属工单的工序；选一道再提交。
    await user.click(
      await screen.findByRole('combobox', { name: text('workReports.fields.operation') }, WAIT),
    );
    await user.click(
      await screen.findByRole('option', { name: /编造工序/u }, WAIT),
    );
    expect(
      await screen.findByRole('combobox', { name: text('workReports.fields.operation') }, WAIT),
    ).toHaveTextContent('编造工序');
    expect(
      await screen.findByText(text('workReports.productUnits.found'), {}, WAIT),
    ).toBeVisible();

    await user.click(
      await screen.findByRole('combobox', { name: text('workReports.fields.shift') }, WAIT),
    );
    await user.click(await screen.findByRole('option', { name: '编造班次' }, WAIT));
    await user.type(
      await screen.findByRole('spinbutton', { name: text('workReports.fields.goodQty') }, WAIT),
      '1',
    );
    await user.click(
      await screen.findByRole('button', { name: text('workReports.actions.post') }, WAIT),
    );
    await waitFor(() => expect(calls('POST', 'work-reports')).toHaveLength(1), WAIT);
    expect(calls('POST', 'work-reports')[0]!.json).toMatchObject({
      productUnitCode: 'SN0001', workOrderOperationId: 'woop1', goodQty: 1,
    });
  });

  it('没有 lookup 的人看不到扫码块，提交体一个字节不带新键', async () => {
    const user = userEvent.setup();
    await renderReport(noLookup);
    await screen.findByRole(
      'combobox', { name: text('workReports.fields.workOrder') }, WAIT,
    );
    expect(
      screen.queryByRole('textbox', { name: text('workReports.productUnits.scanLabel') }),
    ).toBeNull();
    expect(
      api.mock.calls.map(([call]) => call).some((call) => call.path.startsWith('product-units/lookup')),
    ).toBe(false);

    await user.click(
      await screen.findByRole('combobox', { name: text('workReports.fields.workOrder') }, WAIT),
    );
    await user.click(
      await screen.findByRole('option', { name: /GD-0001/u }, WAIT),
    );
    await user.click(
      await screen.findByRole('combobox', { name: text('workReports.fields.operation') }, WAIT),
    );
    await user.click(await screen.findByRole('option', { name: /编造工序/u }, WAIT));
    await user.click(
      await screen.findByRole('combobox', { name: text('workReports.fields.shift') }, WAIT),
    );
    await user.click(await screen.findByRole('option', { name: '编造班次' }, WAIT));
    await user.type(
      await screen.findByRole('spinbutton', { name: text('workReports.fields.goodQty') }, WAIT),
      '1',
    );
    await user.click(
      await screen.findByRole('button', { name: text('workReports.actions.post') }, WAIT),
    );
    await waitFor(() => expect(calls('POST', 'work-reports')).toHaveLength(1), WAIT);
    expect(calls('POST', 'work-reports')[0]!.json).not.toHaveProperty('productUnitCode');
  });
});

describe('完工入库：扫 N 个码与数量一致才保存', () => {
  async function pickWorkOrderAndFqc(user: ReturnType<typeof userEvent.setup>) {
    await chooseProductionReceipt(user);
    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.pickWorkOrder') }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', {
        name: text('stockDocs.pickWorkOrderGo').replace('{{docNo}}', workOrderRow.docNo),
      }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', {
        name: text('stockDocs.pickFqc').replace('{{docNo}}', fqc.docNo),
      }, WAIT),
    );
    return screen.findByRole('textbox', {
      name: text('stockDocs.lineQty').replace('{{row}}', '1'),
    }, WAIT);
  }

  it('录入两个码、数量改成 2 后提交体带 productUnitCodes', async () => {
    const user = userEvent.setup();
    await renderStockDoc(full);
    const qty = await pickWorkOrderAndFqc(user);
    await user.clear(qty);
    await user.type(qty, '2');

    const input = await screen.findByRole(
      'textbox', { name: text('stockDocs.productUnits.scanLabel') }, WAIT,
    );
    await user.type(input, 'SN0001');
    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.productUnits.action') }, WAIT),
    );
    await user.type(input, 'SN0002');
    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.productUnits.action') }, WAIT),
    );
    expect(
      await screen.findByText(text('stockDocs.productUnits.count').replace('{{count}}', '2'), {}, WAIT),
    ).toBeVisible();

    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.saveDraft') }, WAIT),
    );
    await waitFor(() => expect(calls('POST', 'stock-docs')).toHaveLength(1), WAIT);
    const body = calls('POST', 'stock-docs')[0]!.json as Record<string, unknown>;
    expect(body).toMatchObject({
      docType: 'in', reason: 'production_receipt', workOrderId: 'wo1',
      productUnitCodes: ['SN0001', 'SN0002'],
    });
    expect(body.lines).toEqual([expect.objectContaining({ qty: 2 })]);
  });

  it('码数与明细合计不等时不许提交并说明原因', async () => {
    const user = userEvent.setup();
    await renderStockDoc(full);
    const qty = await pickWorkOrderAndFqc(user);
    await user.clear(qty);
    await user.type(qty, '3');

    const input = await screen.findByRole(
      'textbox', { name: text('stockDocs.productUnits.scanLabel') }, WAIT,
    );
    await user.type(input, 'SN0001');
    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.productUnits.action') }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.saveDraft') }, WAIT),
    );

    expect(
      await screen.findByRole('alert', {}, WAIT),
    ).toHaveTextContent(text('stockDocs.errors.unitQtyMismatch').replace('{{codes}}', '1').replace('{{qty}}', '3'));
    expect(calls('POST', 'stock-docs')).toHaveLength(0);
  });

  it('没有 lookup 时两块并列：扫码块不出现，FQC 选择照旧可用', async () => {
    const user = userEvent.setup();
    await renderStockDoc(noLookup);
    await chooseProductionReceipt(user);
    await screen.findByRole('button', { name: text('stockDocs.pickWorkOrder') }, WAIT);
    expect(
      screen.queryByRole('textbox', { name: text('stockDocs.productUnits.scanLabel') }),
    ).toBeNull();

    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.pickWorkOrder') }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', {
        name: text('stockDocs.pickWorkOrderGo').replace('{{docNo}}', workOrderRow.docNo),
      }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', {
        name: text('stockDocs.pickFqc').replace('{{docNo}}', fqc.docNo),
      }, WAIT),
    );
    expect(
      await screen.findByRole('textbox', {
        name: text('stockDocs.lineQty').replace('{{row}}', '1'),
      }, WAIT),
    ).toHaveValue('7');

    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.saveDraft') }, WAIT),
    );
    await waitFor(() => expect(calls('POST', 'stock-docs')).toHaveLength(1), WAIT);
    const body = calls('POST', 'stock-docs')[0]!.json as Record<string, unknown>;
    expect(body).toMatchObject({ fqcInspectionId: 'fqc1', workOrderId: 'wo1' });
    expect(body).not.toHaveProperty('productUnitCodes');
  });

  it('R-155 S4：挂了工单但不扫码时，不强制码数等于合计，提交体不带 productUnitCodes', async () => {
    const user = userEvent.setup();
    await renderStockDoc(full);
    const qty = await pickWorkOrderAndFqc(user);
    expect(qty).toHaveValue('7');

    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.saveDraft') }, WAIT),
    );
    await waitFor(() => expect(calls('POST', 'stock-docs')).toHaveLength(1), WAIT);
    const body = calls('POST', 'stock-docs')[0]!.json as Record<string, unknown>;
    expect(body).toMatchObject({
      docType: 'in', reason: 'production_receipt', workOrderId: 'wo1',
    });
    expect(body).not.toHaveProperty('productUnitCodes');
    expect(body.lines).toEqual([expect.objectContaining({ qty: 7 })]);
  });

  it('工单筛选是可搜索下拉，选中后把工单标识写进列表参数', async () => {
    const user = userEvent.setup();
    await renderUnits();
    await screen.findByRole('heading', { name: text('productUnits.title') }, WAIT);
    await user.click(await screen.findByRole('button', { name: text('erp.list.filters') }, WAIT));
    const picker = await screen.findByRole('combobox', { name: text('productUnits.filters.workOrder') }, WAIT);
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: /GD-0001/u }, WAIT));
    await waitFor(() => {
      const asked = api.mock.calls
        .map(([call]) => call)
        .some((call) => call.path === 'product-units'
          && call.method === 'GET' && call.query?.workOrderId === 'wo1');
      expect(asked, '筛选请求应带选中的工单标识').toBe(true);
    }, WAIT);
  });
});

describe('R-155 S4：生产入库客户端校验与服务端一致', () => {
  it('未挂工单时扫码输入禁用并给出可见说明', async () => {
    const user = userEvent.setup();
    await renderStockDoc(full);
    await chooseProductionReceipt(user);
    await screen.findByText(text('stockDocs.productUnits.title'), {}, WAIT);

    const scan = screen.queryByRole(
      'textbox', { name: text('stockDocs.productUnits.scanLabel') },
    );
    expect(scan, '未挂工单时扫码框仍在，只是禁用').not.toBeNull();
    expect(scan).toBeDisabled();
    const explanation = text('stockDocs.productUnits.workOrderRequired');
    expect(
      explanation,
      '不能用 hint 顶替，也不能只回落到词条键名',
    ).not.toBe('stockDocs.productUnits.workOrderRequired');
    expect(explanation).not.toBe(text('stockDocs.productUnits.hint'));
    expect(screen.getByText(explanation)).toBeVisible();
  });

  it('手工完工入库不挂工单、不带码：不被静默拦住，提交体不带 productUnitCodes 与 workOrderId', async () => {
    const user = userEvent.setup();
    const base = answer;
    answer = (call: ApiCall) =>
      call.method === 'GET' && call.path === 'items'
        ? pageOf({ ...item, status: 'active' })
        : base(call);
    await renderStockDoc(full);
    await chooseProductionReceipt(user);

    await user.click(
      await screen.findByRole(
        'combobox', { name: text('stockDocs.lineItem').replace('{{row}}', '1') }, WAIT,
      ),
    );
    await user.click(
      await screen.findByRole('option', { name: 'P1 编造成品' }, WAIT),
    );
    await user.click(
      await screen.findByRole(
        'combobox', { name: text('stockDocs.lineWarehouse').replace('{{row}}', '1') }, WAIT,
      ),
    );
    await user.click(await screen.findByRole('option', { name: '编造仓库' }, WAIT));
    await user.type(
      await screen.findByRole(
        'textbox', { name: text('stockDocs.lineQty').replace('{{row}}', '1') }, WAIT,
      ),
      '3',
    );

    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.saveDraft') }, WAIT),
    );
    await waitFor(() => expect(calls('POST', 'stock-docs')).toHaveLength(1), WAIT);
    const body = calls('POST', 'stock-docs')[0]!.json as Record<string, unknown>;
    expect(body).toEqual({
      docType: 'in',
      reason: 'production_receipt',
      remark: '',
      lines: [{ itemId: UUID_ITEM_ID, warehouseId: 'w1', batchNo: '', qty: 3 }],
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('未挂工单时错误仍然渲染：不绑 workOrderId 才显示（编辑态回显码数不符）', async () => {
    const user = userEvent.setup();
    answer = (call: ApiCall) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1') {
        return {
          id: 'd1', docNo: 'RK-20261129-0001', docType: 'in',
          reason: 'production_receipt', status: 'draft', remark: '',
          sourceType: null, sourceId: null, createdById: 'u1',
          postedAt: null, postedById: null, createdAt: AT, updatedAt: AT,
          workOrderId: null, productUnitCodes: ['SN0001'],
          lines: [{
            id: 'l1', docId: 'd1', itemId: UUID_ITEM_ID, warehouseId: 'w1',
            batchNo: '', qty: 3, unitRelation: null, baseQty: null, auxUnit: null,
            taxIncludedPrice: null, taxExcludedPrice: null, taxRate: null,
            productionDate: null, expiryDate: null, note: null,
          }],
        };
      }
      if (call.method === 'GET' && call.path === 'items') return pageOf(item);
      if (call.method === 'GET' && call.path === 'warehouses') return pageOf(warehouseRow);
      if (call.method === 'GET' && call.path === 'work-orders') return pageOf(workOrderRow);
      if (call.method === 'GET' && call.path === 'inspections/receivable-for-production') {
        return pageOf(fqc);
      }
      return notFound();
    };
    await renderApp(
      <Routes>
        <Route path='/inbound-orders/:docId/edit' element={<InboundOrderEditPage />} />
      </Routes>,
      '/inbound-orders/d1/edit',
      full,
    );
    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.saveDraft') }, WAIT),
    );
    expect(await screen.findByRole('alert', {}, WAIT)).toHaveTextContent(
      text('stockDocs.errors.unitQtyMismatch')
        .replace('{{codes}}', '1')
        .replace('{{qty}}', '3'),
    );
    expect(calls('POST', 'stock-docs')).toHaveLength(0);
    expect(calls('PATCH', 'stock-docs/d1')).toHaveLength(0);
  });
});

/** 临时替换扫码能力与摄像头，finally 里还原；传 undefined 表示浏览器不支持。 */
async function withScanCapability(
  code: string | undefined,
  run: () => Promise<void>,
): Promise<void> {
  const detectorBefore = (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
  const playBefore = HTMLMediaElement.prototype.play;
  const mediaBefore = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  class FakeBarcodeDetector {
    static getSupportedFormats = async (): Promise<string[]> => ['qr_code'];
    readonly detect = vi.fn(async (): Promise<Array<{ rawValue: string }>> =>
      code === undefined ? [] : [{ rawValue: code }],
    );
    constructor(_options: unknown) {}
  }
  vi.stubGlobal('BarcodeDetector', code === undefined ? undefined : FakeBarcodeDetector);
  if (code !== undefined) {
    HTMLMediaElement.prototype.play = vi.fn(async (): Promise<void> => {});
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => ({
          getTracks: () => [{ stop: vi.fn() }],
        })),
      },
    });
  }
  try {
    await run();
  } finally {
    vi.stubGlobal('BarcodeDetector', detectorBefore);
    HTMLMediaElement.prototype.play = playBefore;
    if (mediaBefore)
      Object.defineProperty(navigator, 'mediaDevices', mediaBefore);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
  }
}

const traceCalls = (code: string): ApiCall[] =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.path === `product-units/${code}/trace`);

describe('追溯码：扫码与手输都直接触发查询', () => {
  it('没有 BarcodeDetector 时出现手输框；手输点查询发出 trace 请求', async () => {
    const user = userEvent.setup();
    await withScanCapability(undefined, async () => {
      await renderUnits();
      const input = await screen.findByRole(
        'textbox', { name: text('productUnits.trace.label') }, WAIT,
      );
      expect(input).toBeVisible();
      expect(
        screen.queryByRole('button', { name: text('productUnits.scan.camera') }),
      ).toBeNull();

      await user.type(input, 'SN0001');
      await user.click(
        await screen.findByRole('button', { name: text('productUnits.trace.action') }, WAIT),
      );
      await waitFor(() => expect(traceCalls('SN0001').length).toBeGreaterThan(0), WAIT);
      expect(await screen.findByText('编造报工人', {}, WAIT)).toBeVisible();
    });
  });

  it('扫到码后立即触发查询，不再需要点查询按钮', async () => {
    const user = userEvent.setup();
    await withScanCapability('SN0001', async () => {
      await renderUnits();
      const input = await screen.findByRole(
        'textbox', { name: text('productUnits.trace.label') }, WAIT,
      );
      // 先放一个占位值：扫到码后输入框被清空，这是 onCode 跑过的真实信号。
      await user.type(input, 'SENTINEL');
      await user.click(
        await screen.findByRole('button', { name: text('productUnits.scan.camera') }, WAIT),
      );
      await waitFor(() => expect(input).toHaveValue(''), { timeout: 10_000 });

      await waitFor(() => expect(traceCalls('SN0001').length).toBeGreaterThan(0), WAIT);
      expect(traceCalls('SENTINEL')).toHaveLength(0);
      expect(await screen.findByText('编造报工人', {}, WAIT)).toBeVisible();
    });
  }, 20_000);
});
