import { ApiClientError, apiClientToken } from '@nocobase/app-client';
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

import zhCN from '../../client/locales/zh-CN.js';
import { ACTION_ICONS } from '../../client/lib/action-icons.js';
import WorkOrderDetailPage from '../../client/pages/work-orders/detail.js';
import WorkOrdersPage from '../../client/pages/work-orders/index.js';
import WorkOrderNewPage from '../../client/pages/work-orders/new.js';
import { dayText } from '../../client/pages/work-orders/dates.js';
import { ruleMessage, workOrderErrorText } from '../../client/pages/work-orders/model.js';

import { expectActionIcon } from './action-icon-assert.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-023 W3-3：工单三页的组件测试。夹具一律编造，HTTP 换掉，权限和路由是真的。
 * 请求体的键按服务端 CreateWorkOrderBody 逐项对齐；规则码逐条映射成中文提示。
 */
const T = 15_000;
const WAIT = { timeout: T };
const AT = '2026-11-28T10:30:00.000Z';

/** 从中文词条里按点分路径取值，验证页面真的把规则码翻成了中文。 */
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

const unrestricted: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const grants = (actions: readonly string[]): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'workOrders' }, actions: [...actions] },
  ],
});
const viewer = grants(['view']);
const noActions: AuthorizationSnapshot = { unrestricted: false, permissions: [] };

type Row = Record<string, unknown>;
const PAGE = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });

function workOrder(overrides: Row = {}): Row {
  return {
    id: 'wo1',
    docNo: 'GD-0001',
    salesOrderId: 'so1',
    salesOrder: { id: 'so1', orderNo: 'SO-0001', orderDate: '2026-11-01' },
    internalProductionOrderId: null,
    productId: 'item1',
    product: {
      id: 'item1',
      code: 'ITEM-1',
      name: '编造成品',
      spec: null,
      unitCode: 'PCS',
    },
    demandDate: '2026-11-10',
    planQty: 100,
    lockedBom: {
      bomId: 'bom1',
      docNo: 'BOM-0001',
      version: '1.0',
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
    },
    lockedBomVersion: '1.0',
    priority: null,
    status: 'issued',
    remark: '',
    createdAt: AT,
    updatedAt: AT,
    operations: [
      {
        id: 'woop1',
        workOrderId: 'wo1',
        operationId: 'op1',
        operation: { id: 'op1', code: 'OP-01', name: '编造工序' },
        stepNo: 1,
        planQty: 100,
        goodQty: 0,
        badQty: 0,
        reopenCount: 0,
        status: 'issued',
      },
    ],
    ...overrides,
  };
}

const SALES_ORDER = {
  id: 'so1',
  orderNo: 'SO-0001',
  orderDate: '2026-11-01',
  lines: [
    {
      id: 'sol1',
      itemId: 'item1',
      qty: 100,
      doneQty: 0,
      remainingQty: 100,
    },
  ],
};
const PROCESS_ROUTE = {
  id: 'pr1',
  docNo: 'GY-0001',
  name: '编造工艺流程',
  productId: 'item1',
  active: true,
};
const STEP = { id: 's1', routeId: 'pr1', operationId: 'op1', stepNo: 1, note: '' };
const OPERATION = {
  id: 'op1',
  code: 'OP-01',
  name: '编造工序',
  active: true,
};

let permissions: AuthorizationSnapshot;
let listRows: readonly Row[];
let detail: Row;
let writeCalls: ApiCall[];
let writeAnswer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));
let answer: (call: ApiCall) => unknown = notFound;

async function renderAt(
  route: string,
  grantsForSession: AuthorizationSnapshot,
) {
  permissions = grantsForSession;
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
  permissions = unrestricted;
  listRows = [
    workOrder({ id: 'wo1', docNo: 'GD-0001', status: 'issued' }),
    workOrder({ id: 'wo2', docNo: 'GD-0002', status: 'online' }),
    workOrder({ id: 'wo3', docNo: 'GD-0003', status: 'completed' }),
    workOrder({ id: 'wo4', docNo: 'GD-0004', status: 'closed' }),
  ];
  detail = workOrder();
  writeCalls = [];
  writeAnswer = (call) => ({ ...detail, ...call.json });
  answer = (call: ApiCall) => {
    if (call.method !== 'GET') {
      writeCalls.push(call);
      return writeAnswer(call);
    }
    if (call.path === 'work-orders') return PAGE(...listRows);
    if (call.path === 'work-orders/99999999')
      return Response.json(
        {
          error: {
            reason: 'WO_NOT_FOUND',
            message: 'Production rule violated: not-found',
            localizedMessage: {
              locale: 'zh-CN',
              message: 'Production rule violated: not-found',
            },
          },
        },
        { status: 404 },
      );
    if (call.path.startsWith('work-orders/')) return detail;
    if (call.path === 'sales-orders') return PAGE(SALES_ORDER);
    if (call.path === 'sales-orders/so1') return SALES_ORDER;
    // 服务端只认 active=active|inactive|all；非法值必须回 400，不能什么参数都给数据。
    if (call.path === 'process-routes') {
      if (call.query?.active !== 'active')
        return Response.json(
          {
            error: {
              reason: 'INVALID_ARGUMENT',
              message: 'Invalid active filter',
            },
          },
          { status: 400 },
        );
      return PAGE(PROCESS_ROUTE);
    }
    if (call.path.startsWith('process-routes/pr1/steps')) return PAGE(STEP);
    if (call.path === 'operations') return PAGE(OPERATION);
    if (call.path === 'items') return PAGE(workOrder().product);
    return notFound();
  };
});

describe('工单列表', () => {
  it('四态显示中文徽标，且不出现工价、单价、金额', async () => {
    await renderAt('/work-orders', unrestricted);
    await screen.findAllByText('GD-0001', {}, WAIT);
    for (const label of ['下达', '上线', '完成', '关闭'])
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    for (const label of ['工价', '单价', '金额', '加工单价'])
      expect(screen.queryByText(label), `列表不该出现 ${label}`).toBeNull();
  });

  it('没有工单 view 动作的会话看不到行', async () => {
    await renderAt('/work-orders', noActions);
    await screen.findByText('无权访问', {}, WAIT);
    expect(screen.queryByText('GD-0001')).toBeNull();
  });
});

describe('从销售订单建单', () => {
  it('带出成品与数量，工序行可改数量，请求体贴合服务端 schema', async () => {
    const user = userEvent.setup();
    await renderAt('/work-orders/new', unrestricted);
    const sales = await screen.findByRole('combobox', { name: '销售订单' }, WAIT);
    await user.click(sales);
    await user.click(await screen.findByRole('option', { name: /SO-0001/u }, WAIT));

    // 选销售订单后带出成品与数量：产品是只读摘要，计划数量可编辑且默认取订单余量。
    await screen.findByText(/ITEM-1/u, {}, WAIT);
    const qty = await screen.findByRole('textbox', { name: '计划数量' }, WAIT);
    await waitFor(() => expect((qty as HTMLInputElement).value).toBe('100'), WAIT);

    const route = screen.getByRole('combobox', { name: '工艺流程' });
    await user.click(route);
    await user.click(await screen.findByRole('option', { name: /GY-0001/u }, WAIT));
    const stepQty = await screen.findByRole('spinbutton', { name: /编造工序计划数量/u }, WAIT);
    await user.clear(stepQty);
    await user.type(stepQty, '80');
    const save = await screen.findByRole('button', { name: '保存' }, WAIT);
    expectActionIcon(save, ACTION_ICONS.save, '新建工单保存');
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(writeCalls.length).toBeGreaterThan(0), WAIT);
    const created = writeCalls.find((call) => call.path === 'work-orders' && call.method === 'POST');
    expect(created, '应发出 POST /work-orders').toBeDefined();
    const body = created!.json as Record<string, unknown>;
    // #613 给新建页加了名称、计划起止、负责人与优先级；按服务端 CreateWorkOrderBody
    // （productId / planQty 必填，其余可空）逐键断言，空值发 null 也不算缺键。
    expect(body).toEqual({
      productId: 'item1',
      planQty: 100,
      name: null,
      plannedStartAt: expect.any(String),
      plannedEndAt: expect.any(String),
      ownerUserId: null,
      priority: 'normal',
      salesOrderId: 'so1',
      processRouteId: 'pr1',
      operations: [{ operationId: 'op1', planQty: 80 }],
    });
    // 计划起止是新建页的默认值：UTC 零点的 ISO 串，结束比起始晚一天。
    for (const key of ['plannedStartAt', 'plannedEndAt'] as const) {
      expect(body[key], `${key} 必须是 UTC 零点的 ISO 串`).toMatch(
        /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/u,
      );
    }
    expect(
      new Date(String(body.plannedEndAt)).getTime() -
        new Date(String(body.plannedStartAt)).getTime(),
    ).toBe(24 * 60 * 60 * 1000);
  });

  it('uses the shared number field for the plan quantity', async () => {
    const user = userEvent.setup();
    await renderAt('/work-orders/new', unrestricted);
    const sales = await screen.findByRole('combobox', { name: '销售订单' }, WAIT);
    await user.click(sales);
    await user.click(await screen.findByRole('option', { name: /SO-0001/u }, WAIT));
    const qty = await screen.findByRole('textbox', { name: '计划数量' }, WAIT);
    await waitFor(() => expect((qty as HTMLInputElement).value).toBe('100'), WAIT);
    expect(qty).toHaveAttribute('inputmode', 'decimal');
    fireEvent.change(qty, { target: { value: '-2' } });
    expect(qty).toHaveValue('2');
    fireEvent.change(qty, { target: { value: '1.23456' } });
    expect(qty).toHaveValue('1.2345');
    fireEvent.keyDown(qty, { key: 'ArrowUp' });
    expect(qty).toHaveValue('2.2345');
  });
});

describe('详情操作按钮按状态与权限显隐', () => {
  it.each([
    { status: 'issued', opStatus: 'issued', present: '上线', absent: ['完成', '关闭', '重开工序'] },
    { status: 'online', opStatus: 'completed', present: '完成', absent: ['上线', '关闭'] },
    { status: 'completed', opStatus: 'completed', present: '关闭', absent: ['上线', '完成'] },
  ])('$status 只显示 $present', async ({ status, opStatus, present, absent }) => {
    detail = workOrder({
      status,
      operations: [workOrder().operations![0] as Row].map((op) => ({
        ...op,
        status: opStatus,
      })),
    });
    await renderAt('/work-orders/wo1', unrestricted);
    await screen.findAllByText('GD-0001', {}, WAIT);
    expect(screen.getByRole('button', { name: present })).toBeVisible();
    for (const label of absent)
      expect(screen.queryByRole('button', { name: label }), `${status} 不该有 ${label}`).toBeNull();
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull();
  });

  it('完成按钮取映射表的过账图标，不是自绘 svg', async () => {
    detail = workOrder({
      status: 'online',
      operations: [workOrder().operations![0] as Row].map((op) => ({
        ...op,
        status: 'completed',
      })),
    });
    await renderAt('/work-orders/wo1', unrestricted);
    await screen.findAllByText('GD-0001', {}, WAIT);
    const complete = await screen.findByRole('button', { name: '完成' }, WAIT);
    expectActionIcon(complete, ACTION_ICONS.post, '工单详情完成');
  });

  it('没有 operate 动作的会话看不到任何操作按钮', async () => {
    detail = workOrder({ status: 'online' });
    await renderAt('/work-orders/wo1', viewer);
    await screen.findAllByText('GD-0001', {}, WAIT);
    for (const label of ['上线', '完成', '关闭', '重开工序', '删除'])
      expect(screen.queryByRole('button', { name: label }), `不该有 ${label}`).toBeNull();
  });

  it('操作先弹确认框，确认后才发请求', async () => {
    const user = userEvent.setup();
    await renderAt('/work-orders/wo1', unrestricted);
    await screen.findAllByText('GD-0001', {}, WAIT);
    await user.click(screen.getByRole('button', { name: '上线' }));
    const dialog = await screen.findByRole('alertdialog', WAIT);
    expect(
      await screen.findByRole('button', { name: '确认上线' }, WAIT),
    ).toBeVisible();
    await user.click(
      (await within(dialog).findByRole('button', { name: '确认上线' }, WAIT)),
    );
    await waitFor(
      () =>
        expect(
          writeCalls.some(
            (call) => call.path === 'work-orders/wo1/online' && call.method === 'POST',
          ),
        ).toBe(true),
      WAIT,
    );
  });
});

describe('复制工单', () => {
  it('有 create 与 view 时显示复制，确认后发出 copy 并提示新单号', async () => {
    const user = userEvent.setup();
    const answerBefore = writeAnswer;
    writeAnswer = (call) =>
      call.path === 'work-orders/wo1/copy'
        ? { ...detail, id: 'wo9', docNo: 'GD-0009' }
        : { ...detail, ...call.json };
    try {
      await renderAt('/work-orders/wo1', grants(['view', 'create']));
      await screen.findAllByText('GD-0001', {}, WAIT);
      await user.click(await screen.findByRole('button', { name: '复制' }, WAIT));
      const dialog = await screen.findByRole('alertdialog', WAIT);
      await user.click(
        await within(dialog).findByRole('button', { name: '确认复制' }, WAIT),
      );
      await waitFor(
        () =>
          expect(
            writeCalls.some(
              (call) => call.path === 'work-orders/wo1/copy' && call.method === 'POST',
            ),
          ).toBe(true),
        WAIT,
      );
      expect(await screen.findByText('已复制工单 GD-0009', {}, WAIT)).toBeVisible();
    } finally {
      writeAnswer = answerBefore;
    }
  });

  it('没有 create 的会话看不到复制按钮', async () => {
    await renderAt('/work-orders/wo1', viewer);
    await screen.findAllByText('GD-0001', {}, WAIT);
    expect(screen.queryByRole('button', { name: '复制' })).toBeNull();
  });
});

describe('规则码提示', () => {
  const zh = (key: string): string =>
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

  it.each([
    ['WO_NOT_FOUND', '工单不存在或已删除'],
    ['WO_STATE_INVALID', '当前状态不允许该操作'],
    ['WO_BOM_NOT_EFFECTIVE', '下达日没有生效的 BOM 版本'],
    ['WO_NOT_EDITABLE', '已下达工单不能修改锁定的 BOM'],
    ['WO_OPERATION_NOT_IN_ROUTE', '工序不在所选工艺流程中'],
    ['WO_INVALID_INPUT', '填写的内容不合法'],
  ])('%s 映射成中文提示', (code, expected) => {
    expect(ruleMessage(code, zh)).toBe(expected);
  });
});

describe('界面检查退回的三处', () => {
  it('窄容器下列表走共享卡片渲染，骨架行不读空字段', async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answerBefore = answer;
    answer = (call: ApiCall) => {
      if (call.path === 'work-orders')
        return gate.then(() => PAGE(...listRows));
      return answerBefore(call);
    };
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(target: Element): void {
          this.callback(
            [
              { target, contentRect: { width: 420 } } as unknown as ResizeObserverEntry,
            ],
            this as unknown as ResizeObserver,
          );
        }
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    try {
      await renderAt('/work-orders', unrestricted);
      const list = await screen.findByRole('list', {}, WAIT);
      expect(within(list).getAllByRole('listitem').length).toBeGreaterThan(0);
      expect(screen.getAllByText(/加载中，第/u).length).toBeGreaterThan(0);
      expect(screen.queryByText(/无法加载页面/u)).toBeNull();
    } finally {
      release();
      vi.unstubAllGlobals();
      answer = answerBefore;
    }
  });

  it('工艺流程只请求 active=active 的启用路线', async () => {
    const user = userEvent.setup();
    await renderAt('/work-orders/new', unrestricted);
    // 成品未定时不列工艺流程；先选销售订单带出成品，再检查请求参数。
    await user.click(
      await screen.findByRole('combobox', { name: '销售订单' }, WAIT),
    );
    await user.click(
      await screen.findByRole('option', { name: /SO-0001/u }, WAIT),
    );
    await screen.findByText(/ITEM-1/u, {}, WAIT);
    await user.click(
      await screen.findByRole('combobox', { name: '工艺流程' }, WAIT),
    );
    expect(
      await screen.findByRole('option', { name: /GY-0001/u }, WAIT),
    ).toBeVisible();
    const calls = api.mock.calls.map(([call]) => call);
    const routeCall = calls.find((call) => call.path === 'process-routes');
    expect(routeCall, '工艺流程必须发请求').toBeDefined();
    expect(routeCall?.query?.active).toBe('active');
  });

  it('不存在的工单号显示中文提示，不端出服务端英文原话', async () => {
    await renderAt('/work-orders/99999999', unrestricted);
    expect(
      await screen.findByText(
        '这张工单不存在，请返回列表核对工单号。',
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(screen.queryByText(/Production rule violated/u)).toBeNull();
  });
});

describe('详情页规则码全部落中文', () => {
  it.each([
    ['WO_NOT_FOUND', '这张工单不存在，请返回列表核对工单号。'],
    ['WO_STATE_INVALID', '当前状态不允许该操作'],
    ['WO_BOM_NOT_EFFECTIVE', '下达日没有生效的 BOM 版本'],
    ['WO_NOT_EDITABLE', '已下达工单不能修改锁定的 BOM'],
    ['WO_OPERATION_NOT_IN_ROUTE', '工序不在所选工艺流程中'],
    ['WO_INVALID_INPUT', '填写的内容不合法'],
  ])('%s 在详情里显示中文而不是英文原话', (code, expected) => {
    const raw = `Production rule violated: ${code}`;
    const error = new ApiClientError(raw, {
      status: 422,
      reason: code,
      method: 'POST',
      url: '/api/work-orders/wo1/online',
      payload: {
        error: {
          message: raw,
          localizedMessage: { locale: 'zh-CN', message: raw },
        },
      },
    });
    const shown = workOrderErrorText(error, zhText);
    expect(shown).toBe(expected);
    expect(shown).not.toContain('Production rule violated');
  });
});

describe('新建工单的错误出口', () => {
  /** 先等到表单真的可用（销售订单带出成品与计划数），再点保存，避免空断言。 */
  const fillValid = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
    await renderAt('/work-orders/new', unrestricted);
    await user.click(await screen.findByRole('combobox', { name: '销售订单' }, WAIT));
    await user.click(await screen.findByRole('option', { name: /SO-0001/u }, WAIT));
    const qty = await screen.findByRole('textbox', { name: '计划数量' }, WAIT);
    await waitFor(() => expect((qty as HTMLInputElement).value).toBe('100'), WAIT);
  };

  it('规则码错误显示这条规则的中文说明，不是网络连接不上', async () => {
    const user = userEvent.setup();
    const answerBefore = answer;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'work-orders')
        return Response.json(
          {
            error: {
              reason: 'WO_INVALID_INPUT',
              message: 'Production rule violated: invalid-input',
              localizedMessage: {
                locale: 'zh-CN',
                message: 'Production rule violated: invalid-input',
              },
            },
          },
          { status: 400 },
        );
      return answerBefore(call);
    };
    try {
      await fillValid(user);
      await user.click(screen.getByRole('button', { name: '保存' }));
      await waitFor(
        () =>
          expect(
            api.mock.calls.some(
              ([call]) => call.path === 'work-orders' && call.method === 'POST',
            ),
          ).toBe(true),
        WAIT,
      );
      expect(await screen.findByText('填写的内容不合法', {}, WAIT)).toBeVisible();
      expect(screen.queryByText('网络连接不上，请重试。')).toBeNull();
      expect(screen.queryByText(/Production rule violated/u)).toBeNull();
    } finally {
      answer = answerBefore;
    }
  });

  it('500 没有规则码，只回通用提示，不端出英文原话', async () => {
    const user = userEvent.setup();
    const answerBefore = answer;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'work-orders')
        return Response.json(
          { error: { message: 'Internal Server Error' } },
          { status: 500 },
        );
      return answerBefore(call);
    };
    try {
      await fillValid(user);
      await user.click(screen.getByRole('button', { name: '保存' }));
      await waitFor(
        () =>
          expect(
            api.mock.calls.some(
              ([call]) => call.path === 'work-orders' && call.method === 'POST',
            ),
          ).toBe(true),
        WAIT,
      );
      expect(await screen.findByText(/操作失败/u, {}, WAIT)).toBeVisible();
      expect(screen.queryByText('填写的内容不合法')).toBeNull();
      expect(screen.queryByText('Internal Server Error')).toBeNull();
    } finally {
      answer = answerBefore;
    }
  });
});


it('计划起止默认日期按 Asia/Shanghai 取日（00:00–07:59 不早一天）', () => {
  // 2026-12-31 02:00 +08；UTC 取日会得到 12-30。
  expect(dayText(new Date('2026-12-30T18:00:00Z'))).toBe('2026-12-31');
});

describe('RS-MFG-012：工单导出与打印', () => {
  it('列表按当前筛选导出工单行，逐页取完再下载 CSV', async () => {
    const createObjectURL = vi.fn(() => 'blob:work-orders');
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    await renderAt('/work-orders?status=online', viewer);
    await screen.findByText('GD-0002', {}, WAIT);
    await userEvent.click(screen.getByRole('button', { name: '导出' }));
    await waitFor(
      () =>
        expect(
          api.mock.calls.filter(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'work-orders' &&
              call.query?.status === 'online' &&
              String(call.query?.page) === '1',
          ).length,
        ).toBeGreaterThan(0),
      WAIT,
    );
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1), WAIT);
  });

  it('详情出现打印入口，指向 doc-print 的 work-order 版式', async () => {
    await renderAt('/work-orders/wo1', viewer);
    await screen.findAllByText('GD-0001', {}, WAIT);
    const label = await screen.findByText('打印', {}, WAIT);
    expect(label.closest('a')?.getAttribute('href')).toBe(
      '/doc-print/work-order/GD-0001',
    );
  });
});

describe('R028-02 工单负责人下拉', () => {
  it('先输入再搜索：输入前不发人员请求，请求带 q', async () => {
    answer = (call) =>
      call.path === 'person-options'
        ? (() => {
            const q = String(call.query?.q ?? '');
            const items =
              q === ''
                ? []
                : [{ userId: 'u-1', name: '张三', departmentId: null, departmentName: null }];
            return { items, total: items.length, page: 1, pageSize: 20 };
          })()
        : notFound();
    const user = userEvent.setup();
    await renderAt('/work-orders/new', unrestricted);
    const combo = await screen.findByRole(
      'combobox',
      { name: zhCN.workOrders.fields.owner },
      WAIT,
    );
    const personCalls = (): { query?: Record<string, unknown> }[] =>
      api.mock.calls
        .map(([call]) => call as ApiCall)
        .filter((call) => call.path === 'person-options');
    await user.click(combo);
    expect(personCalls()).toHaveLength(0);
    await user.type(
      await screen.findByPlaceholderText(zhCN.erp.archiveSelect.search, {}, WAIT),
      '张',
    );
    await waitFor(() => expect(personCalls().at(-1)?.query?.q).toBe('张'), WAIT);
  });
});

describe('R-155 S2 工单工序', () => {
  it('手工建单选流程：工序行默认跟随计划数量，提交带 processRouteId 与 operations', async () => {
    const user = userEvent.setup();
    await renderAt('/work-orders/new', unrestricted);
    await user.click(await screen.findByRole('combobox', { name: '建单方式' }, WAIT));
    await user.click(await screen.findByRole('option', { name: '手工建单' }, WAIT));
    await user.click(await screen.findByRole('combobox', { name: '成品' }, WAIT));
    await user.click(await screen.findByRole('option', { name: /ITEM-1/u }, WAIT));
    const qty = await screen.findByRole('textbox', { name: '计划数量' }, WAIT);
    fireEvent.change(qty, { target: { value: '30' } });
    await user.click(await screen.findByRole('combobox', { name: '工艺流程' }, WAIT));
    await user.click(await screen.findByRole('option', { name: /GY-0001/u }, WAIT));
    const stepQty = await screen.findByRole('spinbutton', { name: /编造工序计划数量/u }, WAIT);
    await waitFor(() => expect(stepQty).toHaveValue(30), WAIT);

    await user.click(await screen.findByRole('button', { name: '保存' }, WAIT));
    await waitFor(() => expect(writeCalls.length).toBeGreaterThan(0), WAIT);
    const created = writeCalls.find((call) => call.path === 'work-orders' && call.method === 'POST');
    expect(created, '应发出 POST /work-orders').toBeDefined();
    expect(created!.json as Record<string, unknown>).toMatchObject({
      productId: 'item1',
      planQty: 30,
      processRouteId: 'pr1',
      operations: [{ operationId: 'op1', planQty: 30 }],
    });
  });

  it('成品没有匹配的启用工艺流程时显示空态警告', async () => {
    const answerBefore = answer;
    answer = (call) => {
      if (call.path === 'process-routes')
        return PAGE({
          ...PROCESS_ROUTE,
          id: 'pr2',
          docNo: 'GY-0002',
          name: '别的成品的工艺流程',
          productId: 'other-item',
        });
      return answerBefore(call);
    };
    try {
      const user = userEvent.setup();
      await renderAt('/work-orders/new', unrestricted);
      await user.click(await screen.findByRole('combobox', { name: '销售订单' }, WAIT));
      await user.click(await screen.findByRole('option', { name: /SO-0001/u }, WAIT));
      await screen.findByText(/ITEM-1/u, {}, WAIT);
      const warning = await screen.findByText(/没有启用且成品匹配的工艺流程/u, {}, WAIT);
      expect(warning).toBeVisible();
      expect(warning.textContent).toContain('也不能上线');
    } finally {
      answer = answerBefore;
    }
  });

  it('有匹配流程时不显示空态警告（对照组）', async () => {
    const user = userEvent.setup();
    await renderAt('/work-orders/new', unrestricted);
    await user.click(await screen.findByRole('combobox', { name: '销售订单' }, WAIT));
    await user.click(await screen.findByRole('option', { name: /SO-0001/u }, WAIT));
    await screen.findByText(/ITEM-1/u, {}, WAIT);
    await user.click(await screen.findByRole('combobox', { name: '工艺流程' }, WAIT));
    expect(await screen.findByRole('option', { name: /GY-0001/u }, WAIT)).toBeVisible();
    expect(screen.queryByText(/没有启用且成品匹配的工艺流程/u)).toBeNull();
  });

  it('0 工序上线规则码映射成中文提示', () => {
    const message = ruleMessage('WO_NO_OPERATIONS', zhText);
    expect(message).toContain('工序');
    expect(message).toContain('上线');
    expect(message).not.toContain('WO_NO_OPERATIONS');
  });

  it('0 工序工单上线被拒后确认框保留并显示 role=alert 中文原因，状态不变', async () => {
    const user = userEvent.setup();
    detail = workOrder({ status: 'issued', operations: [] });
    const answerBefore = answer;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'work-orders/wo1/online')
        return Response.json(
          {
            error: {
              reason: 'WO_NO_OPERATIONS',
              message: 'Production rule violated: WO_NO_OPERATIONS',
              localizedMessage: {
                locale: 'zh-CN',
                message: 'Production rule violated: WO_NO_OPERATIONS',
              },
            },
          },
          { status: 422 },
        );
      return answerBefore(call);
    };
    try {
      await renderAt('/work-orders/wo1', unrestricted);
      await screen.findAllByText('GD-0001', {}, WAIT);
      await user.click(await screen.findByRole('button', { name: '上线' }, WAIT));
      const dialog = await screen.findByRole('alertdialog', WAIT);
      await user.click(
        await within(dialog).findByRole('button', { name: '确认上线' }, WAIT),
      );
      const alert = await screen.findByRole('alert', {}, WAIT);
      expect(alert).toBeVisible();
      expect(alert.textContent).toContain(
        '工单没有工序，不能上线；请重新建单并从工艺流程带出工序。',
      );
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
      expect(screen.queryByText('工单已上线')).not.toBeInTheDocument();
      expect(screen.getAllByText('下达').length).toBeGreaterThan(0);
      expect(screen.queryByText(/Production rule violated/u)).not.toBeInTheDocument();
    } finally {
      answer = answerBefore;
    }
  });

  it('上线成功路径不受影响：关闭确认框、提示已上线并刷新为上线状态', async () => {
    const user = userEvent.setup();
    detail = workOrder({ status: 'issued' });
    const answerBefore = answer;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'work-orders/wo1/online') {
        detail = workOrder({ status: 'online' });
        return detail;
      }
      return answerBefore(call);
    };
    try {
      await renderAt('/work-orders/wo1', unrestricted);
      await screen.findAllByText('GD-0001', {}, WAIT);
      await user.click(await screen.findByRole('button', { name: '上线' }, WAIT));
      const dialog = await screen.findByRole('alertdialog', WAIT);
      await user.click(
        await within(dialog).findByRole('button', { name: '确认上线' }, WAIT),
      );
      await waitFor(
        () => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
        WAIT,
      );
      expect(await screen.findByText('工单已上线', {}, WAIT)).toBeVisible();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getAllByText('上线').length).toBeGreaterThan(0);
    } finally {
      answer = answerBefore;
    }
  });
});
