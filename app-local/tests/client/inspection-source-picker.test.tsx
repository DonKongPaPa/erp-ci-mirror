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
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import InspectionDetailPage from '../../client/pages/inspections/detail.js';
import InspectionEditPage from '../../client/pages/inspections/edit.js';
import InspectionNewPage from '../../client/pages/inspections/new.js';
import InspectionsPage from '../../client/pages/inspections/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * IPQC / FQC / OQC 的来源单据选择器：每个场景点按钮 → 弹窄读选择器 → 选一张。
 * 表单存的是单据 id，回显的是单号；控件是按钮 + 只读回显，不是手输 UUID 的文本框。
 */
const T = 15_000;
const WAIT = { timeout: T };
const AT = '2026-12-04T10:00:00.000Z';
const L = enUS.inspections;
const notFound = () => new Response(null, { status: 404 });
const pageOf = <T,>(items: readonly T[]) => ({
  items: [...items], total: items.length, page: 1, pageSize: 20,
});
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const ITEM = {
  id: 'item1', code: 'ITEM-1', name: 'Sample product', spec: null, unit: 'PCS',
};

const CASES = [
  {
    scene: 'ipqc',
    path: 'inspections/source-work-orders',
    id: 'wo-1',
    docNo: 'GD-20261204-0001',
    option: {
      id: 'wo-1', docNo: 'GD-20261204-0001', status: 'online',
      product: { code: 'PRD-1', name: 'Sample product' },
    },
    field: L.fields.workOrder,
  },
  {
    scene: 'fqc',
    path: 'inspections/source-fqc-work-orders',
    id: 'wo-fqc-1',
    docNo: 'GD-20261204-0002',
    option: {
      id: 'wo-fqc-1', docNo: 'GD-20261204-0002', status: 'completed',
      product: { code: 'PRD-1', name: 'Sample product' },
    },
    field: L.fields.source,
  },
  {
    scene: 'oqc',
    path: 'inspections/source-sales-issues',
    id: 'ck-1',
    docNo: 'CK-20261204-0001',
    option: {
      id: 'ck-1', docNo: 'CK-20261204-0001', docDate: '2026-12-04',
      customerName: 'Sample customer',
    },
    field: L.fields.salesOut,
  },
] as const;

type Row = Record<string, unknown>;
let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : dispatch(call),
);
function dispatch(call: ApiCall): unknown {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
}
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string, locale: 'en-US' | 'zh-CN' = 'en-US') {
  permissions = admin;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/inspections' element={<InspectionsPage />}>
          <Route path='new' element={<InspectionNewPage />} />
          <Route path=':inspectionId' element={<InspectionDetailPage />} />
          <Route path=':inspectionId/edit' element={<InspectionEditPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: locale === 'zh-CN' ? zhCN : enUS },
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

const inspectionOf = (scene: string, sourceId: string): Row => ({
  id: 'ins-new', docNo: 'JY-20261204-0001', inspectionDate: '2026-12-04',
  scene, sourceId, verdict: null, status: 'pending',
  purchaseOrder: null, workOrder: null, stockDoc: null,
  supplier: null, inspector: null, remark: '', createdAt: AT, updatedAt: AT,
  lines: [], files: [],
});

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET inspections': () => pageOf([]),
    'GET person-options': () => pageOf([]),
    'GET inspections/order-options': () => pageOf([]),
    'GET items/options': () => pageOf([ITEM]),
    ...Object.fromEntries(CASES.map((item) => [
      `GET ${item.path}`, () => pageOf([item.option]),
    ])),
  };
});

describe('三种场景的来源单据选择器', () => {
  for (const current of CASES) {
    it(`${current.scene}：按钮弹选择器，选中后存 id、显示单号，不是手输的文本框`, async () => {
      const user = userEvent.setup();
      let created: Row | undefined;
      handlers = {
        ...handlers,
        'POST inspections': (call) => {
          created = call.json as Row;
          return inspectionOf(current.scene, current.id);
        },
        'GET inspections/ins-new': () => inspectionOf(current.scene, current.id),
      };
      await renderAt(`/inspections/new?scene=${current.scene}`);

      // 断言 2：该位置是选择器入口，不是让手输 UUID 的文本框。
      const pickButton = await screen.findByRole(
        'button', { name: L.actions.pickSource }, WAIT,
      );
      expect(pickButton).toBeEnabled();
      expect(screen.queryByRole('textbox', { name: current.field })).toHaveValue('');

      await user.click(pickButton);
      expect(
        await screen.findByRole('columnheader', { name: L.fields.docNo }, WAIT),
      ).toBeVisible();
      if (current.scene === 'fqc') {
        const sourceType = screen.getByRole('combobox', { name: L.fields.sourceType });
        expect(sourceType).toHaveTextContent(L.sourceKind.workOrder);
        expect(sourceType).not.toHaveTextContent('work_order');
        expect(screen.queryByText('production_receipt')).not.toBeInTheDocument();
      }
      if (current.scene !== 'oqc') {
        const status = current.option.status;
        expect(screen.queryByText(status)).not.toBeInTheDocument();
        expect(
          screen.getByText(
            enUS.workOrders.status[status as keyof typeof enUS.workOrders.status],
          ),
        ).toBeVisible();
      }
      await user.click(
        await screen.findByRole('button', {
          name: L.pickSource.replace('{{docNo}}', current.docNo),
        }, WAIT),
      );

      // 断言 1：用户看到的是单号，不是 UUID；表单里存的是 id。
      expect(await screen.findByDisplayValue(current.docNo, {}, WAIT)).toBeVisible();
      expect(screen.queryByDisplayValue(current.id)).not.toBeInTheDocument();

      fireEvent.change(
        await screen.findByRole('textbox', { name: L.fields.inspectionDate }, WAIT),
        { target: { value: '2026-12-04' } },
      );
      await user.click(
        await screen.findByRole('combobox', { name: L.fields.item }, WAIT),
      );
      await user.click(await screen.findByRole('option', { name: /ITEM-1/u }, WAIT));
      await user.click(
        await screen.findByRole('button', { name: L.actions.addLine }, WAIT),
      );
      // R-070：手工加行的三个数量留空，保存前必须自己填。
      for (const name of [
        L.fields.receivedQtyLine,
        L.fields.inspectionQtyLine,
        L.fields.qualifiedQtyLine,
      ]) {
        fireEvent.change(
          await screen.findByRole('textbox', { name: name.replace('{{n}}', '1') }, WAIT),
          { target: { value: '1' } },
        );
      }
      await user.click(
        await screen.findByRole('button', { name: L.actions.save }, WAIT),
      );

      await waitFor(() => expect(created).toBeDefined(), WAIT);
      expect(created).toMatchObject({ scene: current.scene, sourceId: current.id });
      expect(created?.sourceId).not.toBe(current.docNo);
    });
  }

  it('fqc 可切换来源类型到已过账生产入库单，标签随来源显示', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET inspections/source-production-receipts': () => pageOf([{
        id: 'rk-1', docNo: 'RK-0001', docDate: '2026-12-04',
        warehouseName: 'Sample warehouse',
      }]),
    };
    await renderAt('/inspections/new?scene=fqc');
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    const sourceType = await screen.findByRole('combobox', { name: L.fields.sourceType }, WAIT);
    expect(sourceType).toHaveTextContent(L.sourceKind.workOrder);
    await user.click(sourceType);
    await user.click(await screen.findByRole('option', {
      name: L.sourceKind.productionReceipt,
    }, WAIT));
    expect(sourceType).toHaveTextContent(L.sourceKind.productionReceipt);
    expect(sourceType).not.toHaveTextContent('production_receipt');
    await user.click(await screen.findByRole('button', {
      name: L.pickSource.replace('{{docNo}}', 'RK-0001'),
    }, WAIT));
    expect(
      await screen.findByRole('textbox', { name: L.fields.stockDoc }, WAIT),
    ).toHaveValue('RK-0001');
    expect(screen.queryByDisplayValue('rk-1')).not.toBeInTheDocument();
  });

  it('fqc 来源类型与工单状态在中文界面也显示中文，不上屏原始键和枚举码', async () => {
    const user = userEvent.setup();
    await renderAt('/inspections/new?scene=fqc', 'zh-CN');
    await user.click(
      await screen.findByRole('button', { name: zhCN.inspections.actions.pickSource }, WAIT),
    );
    const sourceType = await screen.findByRole('combobox', {
      name: zhCN.inspections.fields.sourceType,
    }, WAIT);
    expect(sourceType).toHaveTextContent(zhCN.inspections.sourceKind.workOrder);
    expect(sourceType).not.toHaveTextContent('work_order');
    expect(
      screen.getByText(zhCN.workOrders.status.completed),
    ).toBeVisible();
    expect(screen.queryByText('completed')).not.toBeInTheDocument();
    expect(screen.queryByText('work_order')).not.toBeInTheDocument();
  });

  it('fqc 编辑历史入库单来源的待检单时标签显示完工入库单号', async () => {
    handlers = {
      ...handlers,
      'GET inspections/ins-hist': () => ({
        ...inspectionOf('fqc', 'rk-1'),
        id: 'ins-hist',
        docNo: 'JY-HIST-0001',
        stockDoc: { id: 'rk-1', docNo: 'RK-0001', status: 'posted' },
      }),
    };
    await renderAt('/inspections/ins-hist/edit');
    expect(
      await screen.findByRole('textbox', { name: L.fields.stockDoc }, WAIT),
    ).toHaveValue('RK-0001');
    expect(
      screen.queryByRole('textbox', { name: L.fields.workOrder }),
    ).not.toBeInTheDocument();
  });
});

describe('R-150：检验单选单弹窗点「筛选」不提交外层表单', () => {
  const postCalls = () =>
    api.mock.calls.filter(([call]) => call.method === 'POST' && call.path === 'inspections');

  it('来源弹窗空表单：点「筛选」不触发外层校验，也不保存', async () => {
    const user = userEvent.setup();
    await renderAt('/inspections/new?scene=ipqc');
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: L.pickSourceSearch }, WAIT),
      'GD',
    );
    await user.click(await screen.findByRole('button', { name: enUS.erp.list.filters }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'inspections/source-work-orders' &&
              call.query?.q === 'GD',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(screen.queryByText(enUS.erp.form.required)).not.toBeInTheDocument();
    expect(postCalls()).toEqual([]);
  });

  it('来源弹窗已选：点「筛选」不提交外层表单，已选来源不丢', async () => {
    const user = userEvent.setup();
    const current = CASES[0]!;
    await renderAt('/inspections/new?scene=ipqc');
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.click(
      await screen.findByRole('button', {
        name: L.pickSource.replace('{{docNo}}', current.docNo),
      }, WAIT),
    );
    expect(await screen.findByDisplayValue(current.docNo, {}, WAIT)).toBeVisible();

    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: L.pickSourceSearch }, WAIT),
      'GD',
    );
    await user.click(await screen.findByRole('button', { name: enUS.erp.list.filters }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'inspections/source-work-orders' &&
              call.query?.q === 'GD',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(postCalls()).toEqual([]);
    expect(screen.queryByText(enUS.erp.form.required)).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: enUS.actions.close }));
    expect(await screen.findByDisplayValue(current.docNo, {}, WAIT)).toBeVisible();
  });

  it('采购订单弹窗（IQC）空表单与已选：点「筛选」不提交外层表单', async () => {
    const ORDER_OPTION = {
      id: 'po1',
      orderNo: 'PO-0001',
      orderDate: '2026-11-27',
      supplier: { name: 'Sample Supplier' },
      lines: [{
        itemId: 'i1',
        item: { code: 'P1', name: 'Sample Part', unitCode: 'PCS' },
        purchaseQty: 10,
        receivedRemainQty: 8,
      }],
    };
    handlers = {
      ...handlers,
      'GET inspections/order-options': () => pageOf([ORDER_OPTION]),
    };
    const user = userEvent.setup();
    await renderAt('/inspections/new');
    await user.click(await screen.findByRole('button', { name: L.actions.pickOrder }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: L.pickOrderSearch }, WAIT),
      'PO',
    );
    await user.click(await screen.findByRole('button', { name: enUS.erp.list.filters }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'inspections/order-options' &&
              call.query?.q === 'PO',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(screen.queryByText(enUS.erp.form.required)).not.toBeInTheDocument();
    expect(postCalls()).toEqual([]);
    await user.click(
      await screen.findByRole('button', {
        name: L.pickOrder.replace('{{orderNo}}', ORDER_OPTION.orderNo),
      }, WAIT),
    );
    expect(await screen.findByDisplayValue(ORDER_OPTION.orderNo, {}, WAIT)).toBeVisible();

    await user.click(await screen.findByRole('button', { name: L.actions.pickOrder }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: L.pickOrderSearch }, WAIT),
      'PO',
    );
    await user.click(await screen.findByRole('button', { name: enUS.erp.list.filters }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.filter(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'inspections/order-options' &&
              call.query?.q === 'PO',
          ).length,
        ).toBeGreaterThan(1),
      WAIT,
    );
    expect(postCalls()).toEqual([]);
    await user.click(await screen.findByRole('button', { name: enUS.actions.close }));
    expect(await screen.findByDisplayValue(ORDER_OPTION.orderNo, {}, WAIT)).toBeVisible();
  });
});
