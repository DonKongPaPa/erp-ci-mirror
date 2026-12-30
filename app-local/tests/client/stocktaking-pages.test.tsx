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
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import StocktakingDetailPage from '../../client/pages/stocktaking/detail.js';
import StocktakingEditPage from '../../client/pages/stocktaking/edit.js';
import StocktakingListPage from '../../client/pages/stocktaking/index.js';
import StocktakingNewPage from '../../client/pages/stocktaking/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/** R-020 波 2：盘点单页面。真实 hook 与路由容器，HTTP 用夹具；数据一律编造。 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-27T08:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

const WAREHOUSE = { id: 'w1', code: 'WH01', name: 'Sample Main Warehouse', status: 'active' };
const HANDLER = {
  userId: 'u1',
  name: 'Sample Handler',
  departmentId: 'd1',
  departmentName: 'Sample Dept',
};
const SUPERVISOR = {
  userId: 'u2',
  name: 'Sample Supervisor',
  departmentId: 'd1',
  departmentName: 'Sample Dept',
};
const ITEM = {
  id: 'i1',
  code: 'M2611180001',
  name: 'Sample Steel Sheet',
  spec: null,
  itemType: 'material',
  categoryCode: null,
  unitCode: 'KG',
  status: 'active',
};
const L = enUS.stocktaking;

type Raw = Record<string, unknown>;
function rawStocktaking(overrides: Raw = {}): Raw {
  return {
    id: 'r1',
    docNo: 'PD-20261127-0001',
    docDate: '2026-11-27',
    status: 'staging',
    warehouse: { id: WAREHOUSE.id, name: WAREHOUSE.name },
    handler: { userId: HANDLER.userId, name: HANDLER.name },
    supervisor: null,
    remark: 'Sample remark',
    createdAt: NOW,
    updatedAt: NOW,
    lines: [
      {
        id: 'l1',
        itemId: ITEM.id,
        systemQty: 10,
        actualQty: null,
        deltaQty: null,
        result: null,
        note: null,
        item: {
          id: ITEM.id, code: ITEM.code, name: ITEM.name,
          spec: null, unitCode: ITEM.unitCode, barcode: null,
        },
      },
    ],
    files: [],
    ...overrides,
  };
}
const listRow = (overrides: Raw = {}): Raw => {
  const { lines: _lines, files: _files, ...rest } = rawStocktaking(overrides);
  return rest;
};

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
/** 仓管：建、改、暂存、作废与读，没有结束盘点的 finish。 */
const warehouse: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('stocktakings', ['view', 'create', 'update', 'void']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView', 'stockView']),
    grant('bizOptions', ['view']),
  ],
};
/** 财务：读与监盘结束，没有建、改、作废。 */
const finance: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('stocktakings', ['view', 'finish']),
    grant('inventory', ['warehouseView']),
    grant('bizOptions', ['view']),
  ],
};

let storedFinish: Raw = {};
let storedVoid: Raw = {};
let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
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
        <Route path='/stocktakings' element={<StocktakingListPage />} />
        <Route path='/stocktakings/new' element={<StocktakingNewPage />} />
        <Route path='/stocktakings/:stocktakingId' element={<StocktakingDetailPage />} />
        <Route path='/stocktakings/:stocktakingId/edit' element={<StocktakingEditPage />} />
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
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

async function choose(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  option: string,
): Promise<void> {
  await user.click(await screen.findByRole('combobox', { name }, WAIT));
  await user.click(await screen.findByRole('option', { name: option }, WAIT));
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  storedVoid = {};
  handlers = {
    'GET items': () => page(ITEM),
    'GET warehouses': () => page(WAREHOUSE),
    'GET person-options': () => page(HANDLER, SUPERVISOR),
    'GET stock/balances': () =>
      page({ itemId: ITEM.id, warehouseId: WAREHOUSE.id, batchNo: '', qty: 10 }),
    'GET stocktakings': () => page(listRow()),
    'GET stocktakings/r1': () => rawStocktaking(),
  };
});

/** jsdom 没有布局：按查询串回答断点，手机认 max-width。 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

describe('R-020 盘点单页面', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('新建提交契约里的仓库与实盘数量，系统数量只回显不由页面计算', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'GET items': () => page({ ...ITEM, spec: 'SPEC-A', categoryCode: 'CAT-01', barcode: 'BC-0001' }),
      'POST stocktakings': (call) => {
        stored.created = call.json;
        return rawStocktaking({ id: 'r9', docNo: 'PD-20261127-0002', ...(call.json as Raw) });
      },
      'GET stocktakings/r9': () => stored.request ?? rawStocktaking({ id: 'r9', docNo: 'PD-20261127-0002' }),
    };
    const view = await renderAt('/stocktakings/new', warehouse);

    await choose(user, L.fields.warehouse, WAREHOUSE.name);
    await user.click(await screen.findByRole('button', { name: L.actions.addLine }, WAIT));
    await choose(user, L.fields.itemLine.replace('{{n}}', '1'), `${ITEM.code} ${ITEM.name}`);
    // 选物料后带出规格 / 类目 / 条码只读摘要，提交体里不带这四个属性。
    expect(await screen.findByText('SPEC-A', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('CAT-01', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('BC-0001', {}, WAIT)).toBeVisible();
    fireEvent.change(
      await screen.findByRole('textbox', { name: L.fields.actualQtyLine.replace('{{n}}', '1') }, WAIT),
      { target: { value: '12' } },
    );
    await user.click(await screen.findByRole('button', { name: L.actions.stage }, WAIT));

    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created).toEqual({
      remark: '',
      fileIds: [],
      lines: [{ itemId: ITEM.id, actualQty: 12 }],
      warehouseId: WAREHOUSE.id,
    });
    expect(view.toasts()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'success' }),
      ]),
    );
  });

  it('实盘数量框带物料单位与步长，负号被拦、超小数位出红字且提交值仍是数字', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST stocktakings': (call) => {
        stored.created = call.json;
        return rawStocktaking({ id: 'r9', docNo: 'PD-20261127-0002' });
      },
      'GET stocktakings/r9': () => rawStocktaking({ id: 'r9', docNo: 'PD-20261127-0002' }),
    };
    await renderAt('/stocktakings/new', warehouse);
    await choose(user, L.fields.warehouse, WAREHOUSE.name);
    await user.click(await screen.findByRole('button', { name: L.actions.addLine }, WAIT));
    await choose(user, L.fields.itemLine.replace('{{n}}', '1'), `${ITEM.code} ${ITEM.name}`);

    const qtyName = L.fields.actualQtyLine.replace('{{n}}', '1');
    const qty = () => screen.findByRole('textbox', { name: qtyName }, WAIT);
    await qty();
    expect(await qty()).toHaveAttribute('inputmode', 'decimal');
    expect(
      await within((await qty()).parentElement as HTMLElement).findByText(ITEM.unitCode),
    ).toBeVisible();

    fireEvent.keyDown(await qty(), { key: 'ArrowUp' });
    expect(await qty()).toHaveValue('1');
    fireEvent.change(await qty(), { target: { value: '-3' } });
    expect(await qty()).toHaveValue('3');

    fireEvent.change(await qty(), { target: { value: '1.23456' } });
    await user.click(await screen.findByRole('button', { name: L.actions.stage }, WAIT));
    expect(await screen.findByText(L.errors.actualInvalid, {}, WAIT)).toBeVisible();
    expect(stored.created).toBeUndefined();

    fireEvent.change(await qty(), { target: { value: '2.5' } });
    await user.click(await screen.findByRole('button', { name: L.actions.stage }));
    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created.lines[0].actualQty).toBe(2.5);
  });

  // 缺陷 4：慢请求下守卫不能把「暂存成功」后的导航挡住。
  it('a slow staging still opens the detail without a discard prompt', async () => {
    const user = userEvent.setup();
    const saved = rawStocktaking({ id: 'r-slow', docNo: 'PD-20261127-0003', status: 'staging' });
    handlers = {
      ...handlers,
      'POST stocktakings': async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return saved;
      },
      'GET stocktakings/r-slow': () => saved,
    };
    await renderAt('/stocktakings/new', warehouse);
    await choose(user, L.fields.warehouse, WAREHOUSE.name);
    await user.click(await screen.findByRole('button', { name: L.actions.addLine }, WAIT));
    await choose(user, L.fields.itemLine.replace('{{n}}', '1'), `${ITEM.code} ${ITEM.name}`);
    fireEvent.change(
      await screen.findByRole('textbox', { name: L.fields.actualQtyLine.replace('{{n}}', '1') }, WAIT),
      { target: { value: '12' } },
    );
    await user.click(await screen.findByRole('button', { name: L.actions.stage }, WAIT));
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('/stocktakings/r-slow'),
      WAIT,
    );
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('列表的物品摘要列显示编码、名称、规格与条码', async () => {
    handlers = {
      ...handlers,
      'GET stocktakings': () => page(listRow({
        itemSummary: {
          id: ITEM.id, code: ITEM.code, name: ITEM.name,
          spec: 'SPEC-A', unitCode: ITEM.unitCode,
          barcode: 'BC-0001', categoryCode: 'CAT-01',
        },
      })),
    };
    await renderAt('/stocktakings', warehouse);
    expect(
      await screen.findByRole('columnheader', { name: L.columns.itemSummary }, WAIT),
    ).toBeVisible();
    const summary = await screen.findByText(
      `${ITEM.code} ${ITEM.name} SPEC-A BC-0001`,
      {},
      WAIT,
    );
    expect(summary).toBeVisible();
    // 摘要在列表行里，与单号同处一行。
    const row = summary.closest('tr');
    expect(row).not.toBeNull();
    expect(within(row!).getByText('PD-20261127-0001')).toBeVisible();
  });

  it('手机卡片：单号链接 + 状态 + 仓库/盘点日期上卡，行操作跟着卡走', async () => {
    viewport(375);
    await renderAt('/stocktakings', warehouse);

    const title = await screen.findByRole(
      'link',
      { name: 'PD-20261127-0001' },
      WAIT,
    );
    // 手机宽不吃表格，吃卡片；先等到真实记录（不是骨架卡）再断言。
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const card = title.closest('[data-slot="record-card"]');
    expect(card).not.toBeNull();
    expect(within(card!).getByText(L.columns.warehouse)).toBeVisible();
    expect(within(card!).getByText(WAREHOUSE.name)).toBeVisible();
    expect(within(card!).getByText(L.columns.docDate)).toBeVisible();
    expect(within(card!).getByText(L.status.staging)).toBeVisible();
    // staging 的单有行操作：卡上有同一套 ⋮ 菜单。
    expect(
      within(card!).getByRole('button', {
        name: enUS.erp.fields.actionsFor.replace(
          '{{name}}',
          'PD-20261127-0001',
        ),
      }),
    ).toBeVisible();
  });

  it('明细列出规格、单位、类目与条码四列，值来自物料主档', async () => {
    handlers = {
      ...handlers,
      'GET stocktakings/r1': () => rawStocktaking({
        lines: [{
          id: 'l1', itemId: ITEM.id, systemQty: 10, actualQty: 10,
          deltaQty: 0, result: 'balanced', note: null,
          item: {
            id: ITEM.id, code: ITEM.code, name: ITEM.name,
            spec: '0.5mm', unitCode: ITEM.unitCode,
            barcode: 'BC-0001', categoryCode: 'CAT-01',
          },
        }],
      }),
    };
    await renderAt('/stocktakings/r1', warehouse);
    for (const name of [L.fields.spec, L.fields.unit, L.fields.category, L.fields.barcode]) {
      expect(await screen.findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
    // 规格在物品摘要与新列里各出现一次，两处都来自同一条物料主档。
    expect((await screen.findAllByText('0.5mm', {}, WAIT)).length).toBeGreaterThan(0);
    expect(await screen.findByText('CAT-01', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('BC-0001', {}, WAIT)).toBeVisible();
  });

  it('结束按钮按会话实际持有的 finish 动作显隐：仓管看不到，财务看得到', async () => {
    await renderAt('/stocktakings/r1', warehouse);
    expect(await screen.findByText('PD-20261127-0001', {}, WAIT)).toBeVisible();
    // 已经等到单据落定，才断言没有这个按钮。
    expect(screen.queryByRole('button', { name: L.actions.finish })).not.toBeInTheDocument();
    // RS-INV-021：详情页的作废按钮按旧系统叫「取消」，仍是只有 void 动作的会话能看到。
    expect(screen.getByRole('button', { name: L.actions.cancel })).toBeInTheDocument();
  });

  it('财务在详情里能看到结束盘点并填监盘人后提交', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'POST stocktakings/r1/finish': (call) => {
        storedFinish = call.json;
        return {
          stocktaking: rawStocktaking({ status: 'finished' }),
          profitDocId: 'd1',
          lossDocId: 'd2',
        };
      },
      'GET stocktakings/r1': () => rawStocktaking({ status: 'staging' }),
    };
    await renderAt('/stocktakings/r1', finance);
    const finishButton = await screen.findByRole('button', { name: L.actions.finish }, WAIT);
    expect(screen.queryByRole('button', { name: L.actions.cancel })).not.toBeInTheDocument();
    await user.click(finishButton);
    await user.click(await screen.findByRole('combobox', { name: L.fields.supervisor }, WAIT));
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Supervisor',
    );
    await user.click(
      await screen.findByRole('option', { name: 'Sample Supervisor · Sample Dept' }, WAIT),
    );
    await user.click(
      screen.getAllByRole('button', { name: L.actions.finish }).at(-1)!,
    );
    await waitFor(() => expect(storedFinish).toEqual({ supervisorUserId: SUPERVISOR.userId }), WAIT);
  });

  it('新建盘点单的经办人下拉先输入再搜索，请求带 q', async () => {
    const user = userEvent.setup();
    await renderAt('/stocktakings/new', warehouse);
    const combo = await screen.findByRole('combobox', { name: L.fields.handler }, WAIT);
    const personCalls = (): { query?: Record<string, unknown> }[] =>
      api.mock.calls
        .map(([call]) => call as { path: string; query?: Record<string, unknown> })
        .filter((call) => call.path === 'person-options');
    await user.click(combo);
    expect(personCalls()).toHaveLength(0);
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sample',
    );
    await waitFor(() => expect(personCalls().at(-1)?.query?.q).toBe('Sample'), WAIT);
    await user.click(
      await screen.findByRole('option', { name: 'Sample Handler · Sample Dept' }, WAIT),
    );
  });

  it('RS-INV-021：暂存单有暂存/结束盘点/取消三个动作；取消走既有 void 后状态变 Void', async () => {
    const user = userEvent.setup();
    let voided = false;
    // 一个同时持有 finish 与 void 的会话：三个动作应当同屏出现。
    const both: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        grant('stocktakings', ['view', 'create', 'update', 'void', 'finish']),
        grant('items', ['view']),
        grant('inventory', ['warehouseView', 'stockView']),
        grant('bizOptions', ['view']),
      ],
    };
    handlers = {
      ...handlers,
      'POST stocktakings/r1/void': (call) => {
        storedVoid = call.json as Raw;
        voided = true;
        return rawStocktaking({ status: 'void' });
      },
      'GET stocktakings/r1': () => rawStocktaking({ status: voided ? 'void' : 'staging' }),
    };
    await renderAt('/stocktakings/r1', both);

    expect(
      await screen.findByRole('button', { name: L.actions.stage }, WAIT),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: L.actions.finish })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: L.actions.cancel }));

    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      L.cancelConfirm.title.replace('{{summary}}', 'PD-20261127-0001'),
    );
    expect(dialog).toHaveTextContent(L.cancelConfirm.description);
    await user.click(within(dialog).getByTestId('void-reason-quick-typo'));
    await user.click(within(dialog).getByTestId('void-reason-confirm'));

    // 取消就是既有的作废：原因必填，端点是 POST /stocktakings/:id/void。
    await waitFor(
      () => expect(storedVoid).toEqual({ reason: enUS.voidReason.quick.typo }),
      WAIT,
    );
    // 取消后状态是 Void，三个暂存动作都不再出现。
    await waitFor(
      () => expect(screen.getAllByText('Void').length).toBeGreaterThan(0),
      WAIT,
    );
    expect(screen.queryByRole('button', { name: L.actions.stage })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: L.actions.finish })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: L.actions.cancel })).not.toBeInTheDocument();
  });

  it('RS-INV-021：已结束的盘点单没有取消', async () => {
    handlers = {
      ...handlers,
      'GET stocktakings/r1': () => rawStocktaking({ status: 'finished' }),
      // 已结束的单会反查生成的盘盈盘亏单；这里给空页，不干扰断言。
      'GET stock-docs': () => page(),
    };
    await renderAt('/stocktakings/r1', warehouse);
    expect(await screen.findByText('PD-20261127-0001', {}, WAIT)).toBeVisible();
    // 已经等到单据落定，才断言没有这个按钮。
    expect(screen.queryByRole('button', { name: L.actions.cancel })).not.toBeInTheDocument();
  });

  it('已结束的详情按盘点单号反查并链接到盘盈入库单与盘亏出库单', async () => {
    handlers = {
      ...handlers,
      'GET stocktakings/r1': () => rawStocktaking({ status: 'finished' }),
      'GET stock-docs': (call) =>
        call.query?.docType === 'in'
          ? page({ id: 'd1', docNo: 'RK-0001', docType: 'in', reason: 'other_in', status: 'posted' })
          : page({ id: 'd2', docNo: 'CK-0001', docType: 'out', reason: 'other_out', status: 'posted' }),
    };
    await renderAt('/stocktakings/r1', warehouse);
    const profit = await screen.findByTestId('stocktaking-profit-doc', {}, WAIT);
    expect(profit).toHaveTextContent('RK-0001');
    expect(profit).toHaveAttribute('href', '/inbound-orders/d1');
    const loss = await screen.findByTestId('stocktaking-loss-doc', {}, WAIT);
    expect(loss).toHaveTextContent('CK-0001');
    expect(loss).toHaveAttribute('href', '/outbound-orders/d2');
    expect(screen.getByTestId('stocktaking-profit-total')).toBeInTheDocument();
    expect(screen.getByTestId('stocktaking-loss-total')).toBeInTheDocument();
  });
});

