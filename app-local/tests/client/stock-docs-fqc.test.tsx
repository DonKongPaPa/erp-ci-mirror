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
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import zhCN from '../../client/locales/zh-CN.js';
import InboundOrdersPage from '../../client/pages/inbound-orders/index.js';
import InboundOrderNewPage from '../../client/pages/inbound-orders/new.js';
import {
  emptyForm,
  emptyLine,
  inputOf,
} from '../../client/pages/stock-docs/model.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-070 加片二：完工入库从工单选择带出 FQC 可入库数量。
 * 假接口字段形状按 iqc-schemas.ts 的 FqcReceivableSchema 写，没有 remark / inspector / price。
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

const permission = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id }, actions,
});
const warehouse: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    permission('inventory', ['stockView', 'stockWrite', 'warehouseView']),
    permission('items', ['view']),
    permission('purchaseOrders', ['receive']),
    permission('workOrders', ['view']),
    permission('inspectionOrders', ['fqcReceiveView']),
  ],
};
const noNarrow: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    permission('inventory', ['stockView', 'stockWrite', 'warehouseView']),
    permission('items', ['view']),
    permission('purchaseOrders', ['receive']),
    permission('workOrders', ['view']),
  ],
};

const item = {
  id: 'i1', code: 'M001', name: '编造物料', spec: null, unitCode: 'PCS',
};
const warehouseRow = {
  id: 'w1', code: 'WH01', name: '编造仓库', status: 'active',
};
const workOrderRow = { id: 'wo1', docNo: 'GD-0001', status: 'online' };
const fqc = {
  id: 'fqc1', docNo: 'JY-FQC-0001', inspectionDate: '2026-11-29',
  status: 'passed', sourceId: 'sd1', workOrderId: 'wo1',
  lines: [{
    inspectionLineId: 'il1', itemId: 'i1', warehouseId: 'w1', batchNo: '',
    releasableQty: 7, remainQty: 7,
  }],
};
const saved = {
  id: 'd1', docNo: 'RK-20261129-0001', docType: 'in', reason: 'production_receipt',
  status: 'draft', remark: '', sourceType: null, sourceId: null,
  fqcInspectionId: 'fqc1', createdById: 'u1', postedAt: null, postedById: null,
  createdAt: AT, updatedAt: AT, lines: [],
};

let permissions: AuthorizationSnapshot;
let writes: ApiCall[];
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{location.pathname}</span>;
}

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/inbound-orders' element={<InboundOrdersPage />}>
          <Route path='new' element={<InboundOrderNewPage />} />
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

/** 打开完工入库原因；三种用例共用的前置动作。 */
async function chooseProductionReceipt(
  user: ReturnType<typeof userEvent.setup>,
): Promise<void> {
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
  answer = (call: ApiCall) => {
    if (call.method !== 'GET') {
      writes.push(call);
      return saved;
    }
    if (call.path === 'stock-docs') return pageOf();
    if (call.path === 'items') return pageOf(item);
    if (call.path === 'warehouses') return pageOf(warehouseRow);
    if (call.path === 'work-orders') return pageOf(workOrderRow);
    if (call.path === 'inspections/receivable-for-production') {
      if (call.query?.workOrderId !== 'wo1') return pageOf();
      return pageOf(fqc);
    }
    return notFound();
  };
});

describe('完工入库带出 FQC 可入库数量', () => {
  it('从工单选择后带出余额，请求体带 fqcInspectionId 与行 fqcInspectionLineId', async () => {
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', warehouse);
    await chooseProductionReceipt(user);

    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.pickWorkOrder') }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', {
        name: text('stockDocs.pickWorkOrderGo').replace('{{docNo}}', workOrderRow.docNo),
      }, WAIT),
    );
    expect(
      await screen.findByText(fqc.docNo, {}, WAIT),
    ).toBeVisible();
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
    const narrowCall = api.mock.calls
      .map(([call]) => call)
      .find((call) => call.path === 'inspections/receivable-for-production');
    expect(narrowCall?.query?.workOrderId).toBe('wo1');

    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.saveDraft') }, WAIT),
    );
    await waitFor(() => expect(calls('POST', 'stock-docs')).toHaveLength(1), WAIT);
    const body = calls('POST', 'stock-docs')[0]!.json as Record<string, unknown>;
    expect(body).toMatchObject({
      docType: 'in', reason: 'production_receipt',
      fqcInspectionId: 'fqc1', workOrderId: 'wo1',
    });
    expect(body.lines).toEqual([expect.objectContaining({
      itemId: 'i1', warehouseId: 'w1', qty: 7, fqcInspectionLineId: 'il1',
    })]);
    expect(body).not.toHaveProperty('inspectionId');
  });

  it('数量超过可入库余额时不让提交并说明原因', async () => {
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', warehouse);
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
    const qty = await screen.findByRole('textbox', {
      name: text('stockDocs.lineQty').replace('{{row}}', '1'),
    }, WAIT);
    await user.clear(qty);
    await user.type(qty, '8');
    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.saveDraft') }, WAIT),
    );

    expect(await screen.findByRole('alert', WAIT)).toHaveTextContent(
      text('stockDocs.errors.fqcExceed').replace('{{qty}}', '7'),
    );
    expect(calls('POST', 'stock-docs')).toHaveLength(0);
  });

  it('没有 fqcReceiveView 的人看不到从工单选择入口，原有路径不带 FQC 键', async () => {
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', noNarrow);
    await chooseProductionReceipt(user);
    await screen.findByRole('heading', { name: text('stockDocs.in.newTitle') }, WAIT);

    expect(
      screen.queryByRole('button', { name: text('stockDocs.pickWorkOrder') }),
    ).not.toBeInTheDocument();
    expect(
      api.mock.calls.some(
        ([call]) => call.path === 'inspections/receivable-for-production',
      ),
    ).toBe(false);

    // 老路径的请求体在纯函数这一层逐键核对：没有 FQC 时三个键都不出现。
    const body = inputOf({
      ...emptyForm('production_receipt'),
      lines: [{ ...emptyLine(), itemId: 'i1', warehouseId: 'w1', qty: '1' }],
    });
    expect(body).not.toHaveProperty('fqcInspectionId');
    expect(body).not.toHaveProperty('workOrderId');
    expect(body.lines[0]).not.toHaveProperty('fqcInspectionLineId');
  });
});

describe('R-150：FQC 选单弹窗点「筛选」不提交外层表单', () => {
  async function openFqcPicker(
    user: ReturnType<typeof userEvent.setup>,
  ): Promise<HTMLElement> {
    await user.click(
      await screen.findByRole('button', { name: text('stockDocs.pickWorkOrder') }, WAIT),
    );
    expect(await screen.findByRole('dialog', {}, WAIT)).toBeVisible();
    return screen.getByRole('dialog');
  }

  async function showFqcSearch(
    user: ReturnType<typeof userEvent.setup>,
  ): Promise<HTMLElement> {
    const search = screen.queryByRole('textbox', {
      name: text('stockDocs.pickInspectionSearch'),
    });
    if (search !== null) return search;
    await user.click(
      await screen.findByRole('button', {
        name: text('stockDocs.pickWorkOrderGo').replace('{{docNo}}', workOrderRow.docNo),
      }, WAIT),
    );
    return screen.findByRole('textbox', {
      name: text('stockDocs.pickInspectionSearch'),
    }, WAIT);
  }

  it('空表单：点「筛选」不触发外层校验，也不保存', async () => {
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', warehouse);
    await chooseProductionReceipt(user);
    await openFqcPicker(user);
    const search = await showFqcSearch(user);
    await user.type(search, 'JY-FQC');
    await user.click(await screen.findByRole('button', { name: text('erp.list.filters') }, WAIT));

    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'inspections/receivable-for-production' &&
              call.query?.q === 'JY-FQC',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(screen.queryByText(text('erp.form.required'))).not.toBeInTheDocument();
    expect(calls('POST', 'stock-docs')).toHaveLength(0);
  });

  it('已选 FQC：点「筛选」不提交外层表单，已填内容不丢', async () => {
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', warehouse);
    await chooseProductionReceipt(user);
    await openFqcPicker(user);
    await showFqcSearch(user);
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

    await openFqcPicker(user);
    const search = await showFqcSearch(user);
    await user.type(search, 'JY-FQC');
    await user.click(await screen.findByRole('button', { name: text('erp.list.filters') }, WAIT));

    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'inspections/receivable-for-production' &&
              call.query?.q === 'JY-FQC',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(calls('POST', 'stock-docs')).toHaveLength(0);
    expect(screen.queryByText(text('erp.form.required'))).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: text('actions.close') }));
    expect(
      await screen.findByRole('textbox', {
        name: text('stockDocs.lineQty').replace('{{row}}', '1'),
      }, WAIT),
    ).toHaveValue('7');
  });
});
