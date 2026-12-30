// @pinned-source-test 本测试钉住下面 import 的 client 源文件；改这些源文件必须选到本测试。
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
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { createApplicationRoutes } from '../../client/routes.js';
import InspectionDetailPage from '../../client/pages/inspections/detail.js';
import InspectionEditPage from '../../client/pages/inspections/edit.js';
import InspectionsPage from '../../client/pages/inspections/index.js';
import InspectionNewPage from '../../client/pages/inspections/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-070 页面片：真实 hook 与路由容器，只把 HTTP 换成夹具；数据一律编造。
 * 算列由服务端给出，页面只回显；新建请求体不带算列与采购数量。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-28T08:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

const ITEM = {
  id: 'i1', code: 'M2611280001', name: 'Sample Steel Sheet',
  spec: null, unitCode: 'KG',
};
const SUPPLIER = { id: 's1', code: 'SU1', name: 'Sample Vendor' };
const ORDER = { id: 'po1', orderNo: 'CG-20261128-0001', orderDate: '2026-11-28' };
const INSPECTOR = { userId: 'u1', name: 'Sample Inspector' };
const CREATOR = { userId: 'u2', name: 'Sample Creator' };
const ITEM_SUMMARY = [{
  code: ITEM.code, name: ITEM.name, spec: ITEM.spec, unitCode: ITEM.unitCode,
}];

const LINE = {
  id: 'l1', itemId: ITEM.id, item: ITEM, purchaseQty: 10,
  inspectionTypeCode: 'full', receivedQty: 10, inspectionQty: 8,
  qualifiedQty: 7, unqualifiedQty: 1, releasableQty: 7, returnQty: 3,
  samplingQty: 2, samplingQualifiedQty: 2, lossQty: 0, retainedQty: 0,
  note: null,
};

type Raw = Record<string, unknown>;
function rawInspection(overrides: Raw = {}): Raw {
  return {
    id: 'ins1', docNo: 'JY-20261128-0001', inspectionDate: '2026-11-28',
    status: 'pending', purchaseOrder: ORDER, supplier: SUPPLIER,
    inspector: INSPECTOR, remark: 'Sample remark', createdAt: NOW, updatedAt: NOW,
    itemSummary: ITEM_SUMMARY, createdBy: CREATOR,
    lines: [LINE], files: [],
    ...overrides,
  };
}
const summary = (overrides: Raw = {}): Raw => {
  const { lines: _lines, files: _files, ...rest } = rawInspection();
  return { ...rest, ...overrides };
};
const orderOption = {
  id: 'po1', orderNo: ORDER.orderNo, orderDate: ORDER.orderDate,
  supplier: { id: SUPPLIER.id, code: SUPPLIER.code, name: SUPPLIER.name },
  lines: [{
    itemId: ITEM.id, item: ITEM, purchaseQty: 10, receivedRemainQty: 8,
  }],
};

const L = enUS.inspections;
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
/** 质量员：建、改、完成、读。 */
const inspector: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('inspectionOrders', ['view', 'create', 'update', 'complete'])],
};
/** 质量主管：读与作废。 */
const manager: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('inspectionOrders', ['view', 'void'])],
};
/** 采购：只读。 */
const buyer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('inspectionOrders', ['view'])],
};
/** 同时持建改完成与作废的会话：只用于列表行末三动作的显隐断言。 */
const fullWriter: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('inspectionOrders', ['view', 'create', 'update', 'complete', 'void'])],
};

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
        <Route path='/inspections' element={<InspectionsPage />}>
          <Route path='new' element={<InspectionNewPage />} />
          <Route path=':inspectionId' element={<InspectionDetailPage />}>
            <Route path='edit' element={<InspectionEditPage />} />
          </Route>
        </Route>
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

const calls = (method: string, path: string): ApiCall[] =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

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
  handlers = {
    'GET inspections': () => page(summary()),
    'GET inspections/order-options': () => page(orderOption),
    'GET inspections/ins1': () => rawInspection(),
  };
});

describe('R-070 来料检验页面', () => {
  it('列表按端点支持的筛选项取数，不发明参数', async () => {
    const user = userEvent.setup();
    await renderAt('/inspections', inspector);

    expect(await screen.findByText('JY-20261128-0001', {}, WAIT)).toBeVisible();
    expect(
      await screen.findByRole('button', { name: L.actions.new }, WAIT),
    ).toHaveAttribute('href', '/inspections/new');
    expect(calls('GET', 'inspections').map((call) => call.query)).toEqual([
      { page: '1', pageSize: '20' },
    ]);

    await user.click(screen.getByRole('button', { name: /Filters/ }));
    await choose(user, L.filters.status, L.status.partial);
    await waitFor(
      () =>
        expect(calls('GET', 'inspections').at(-1)?.query).toEqual({
          status: 'partial',
          page: '1',
          pageSize: '20',
        }),
      WAIT,
    );
    await choose(user, L.filters.purchaseOrder, ORDER.orderNo);
    await waitFor(
      () =>
        expect(calls('GET', 'inspections').at(-1)?.query?.purchaseOrderId).toBe(
          'po1',
        ),
      WAIT,
    );
    await choose(user, L.filters.supplier, SUPPLIER.name);
    await waitFor(
      () =>
        expect(calls('GET', 'inspections').at(-1)?.query?.supplierId).toBe('s1'),
      WAIT,
    );
    const from = await screen.findByLabelText(L.filters.from, {}, WAIT);
    fireEvent.change(from, { target: { value: '2026-11-01' } });
    await waitFor(
      () =>
        expect(
          calls('GET', 'inspections').at(-1)?.query?.from,
        ).toEqual(expect.any(String)),
      WAIT,
    );
  });

  it('新建：从采购订单选行，提交体只带原始输入，不带算列与采购数量', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      [`POST inspections`]: (call) => {
        stored.created = call.json;
        return rawInspection({
          id: 'ins9',
          docNo: 'JY-20261128-0002',
          ...(call.json as Raw),
          purchaseOrder: ORDER,
          supplier: SUPPLIER,
          inspector: INSPECTOR,
          files: [],
          lines: [],
        });
      },
      'GET inspections/ins9': () => stored.created as Raw,
    };
    await renderAt('/inspections/new', inspector);

    const dateField = await screen.findByLabelText(
      new RegExp(L.fields.inspectionDate, 'u'),
      {},
      WAIT,
    );
    // 日期走应用级 DatePicker：可打字的文本框，点按钮开日历。
    expect(dateField).toHaveAttribute('type', 'text');
    expect(
      screen.getByRole('textbox', { name: L.fields.inspectionDate }),
    ).toBeVisible();
    fireEvent.change(dateField, { target: { value: '2026-11-28' } });
    await user.click(
      await screen.findByRole('button', { name: L.actions.pickOrder }, WAIT),
    );
    expect(
      await screen.findByRole('columnheader', { name: L.fields.purchaseOrder }, WAIT),
    ).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: L.pickOrder.replace('{{orderNo}}', ORDER.orderNo) }, WAIT),
    );

    // 从订单带出一行，收货与检验默认填尚可收货数量 8，合格留空；填了合格后算列照旧回显。
    expect(await screen.findByRole('textbox', { name: L.fields.receivedQtyLine.replace('{{n}}', '1') }, WAIT)).toHaveValue('8');
    expect(screen.getByRole('textbox', { name: L.fields.inspectionQtyLine.replace('{{n}}', '1') })).toHaveValue('8');
    expect(screen.getByRole('textbox', { name: L.fields.qualifiedQtyLine.replace('{{n}}', '1') })).toHaveValue('');

    // 改合格数量为 7、抽检为 2：提交体里没有 unqualified/releasable/return/purchaseQty。
    await user.type(
      screen.getByRole('textbox', { name: L.fields.qualifiedQtyLine.replace('{{n}}', '1') }),
      '7',
    );
    expect(await screen.findByTestId('unqualified-0', {}, WAIT)).toHaveTextContent('1');
    expect(screen.getByTestId('releasable-0')).toHaveTextContent('7');
    expect(screen.getByTestId('return-0')).toHaveTextContent('1');
    await user.clear(
      screen.getByRole('textbox', { name: L.fields.samplingQtyLine.replace('{{n}}', '1') }),
    );
    await user.type(
      screen.getByRole('textbox', { name: L.fields.samplingQtyLine.replace('{{n}}', '1') }),
      '2',
    );
    await user.click(
      await screen.findByRole('button', { name: L.actions.save }, WAIT),
    );

    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created).toEqual({
      inspectionDate: '2026-11-28',
      purchaseOrderId: 'po1',
      // #850（R-117）：新建 IQC 单带 scene，标识检验场景；仍逐字段精确比对。
      scene: 'iqc',
      fileIds: [],
      lines: [{
        itemId: 'i1',
        inspectionTypeCode: 'full',
        receivedQty: 8,
        inspectionQty: 8,
        qualifiedQty: 7,
        samplingQty: 2,
        samplingQualifiedQty: 0,
        lossQty: 0,
        retainedQty: 0,
      }],
    });
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('/inspections/ins9'),
      WAIT,
    );
  });

  it('检验损耗与留样数量：明细可录、默认 0，提交带值且三个算列不受影响', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST inspections': (call) => {
        stored.created = call.json;
        return rawInspection({ id: 'ins9', docNo: 'JY-20261128-0002', lines: [] });
      },
      'GET inspections/ins9': () => rawInspection({ id: 'ins9', docNo: 'JY-20261128-0002', lines: [] }),
    };
    await renderAt('/inspections/new', inspector);
    await user.click(await screen.findByRole('button', { name: L.actions.pickOrder }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: L.pickOrder.replace('{{orderNo}}', ORDER.orderNo) }, WAIT),
    );

    await user.type(
      await screen.findByRole('textbox', { name: L.fields.qualifiedQtyLine.replace('{{n}}', '1') }, WAIT),
      '8',
    );
    const lossName = L.fields.lossQtyLine.replace('{{n}}', '1');
    const retainedName = L.fields.retainedQtyLine.replace('{{n}}', '1');
    const loss = () => screen.findByRole('textbox', { name: lossName }, WAIT);
    const retained = () => screen.findByRole('textbox', { name: retainedName }, WAIT);
    expect(await loss()).toHaveValue('0');
    expect(await retained()).toHaveValue('0');
    expect(await screen.findByRole('columnheader', { name: L.fields.lossQty }, WAIT)).toBeVisible();
    expect(await screen.findByRole('columnheader', { name: L.fields.retainedQty }, WAIT)).toBeVisible();

    fireEvent.change(await loss(), { target: { value: '1.25' } });
    fireEvent.change(await retained(), { target: { value: '0.5' } });
    // 损耗与留样只记录，不参与三个算列（数量只少算）。
    expect(await screen.findByTestId('unqualified-0', {}, WAIT)).toHaveTextContent('0');
    expect(await screen.findByTestId('releasable-0', {}, WAIT)).toHaveTextContent('8');
    expect(await screen.findByTestId('return-0', {}, WAIT)).toHaveTextContent('0');

    fireEvent.change(screen.getByRole('textbox', { name: L.fields.inspectionDate }), {
      target: { value: '2026-11-28' },
    });
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));
    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created.lines[0]).toMatchObject({ lossQty: 1.25, retainedQty: 0.5 });
    expect(stored.created.lines[0]).not.toHaveProperty('unqualifiedQty');
  });

  it('数量框带物料单位与步长，负号被拦、超小数位出红字且提交值仍是数字', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST inspections': (call) => {
        stored.created = call.json;
        return rawInspection({ id: 'ins9', docNo: 'JY-20261128-0002', lines: [] });
      },
      'GET inspections/ins9': () => rawInspection({ id: 'ins9', docNo: 'JY-20261128-0002', lines: [] }),
    };
    await renderAt('/inspections/new', inspector);
    await user.click(await screen.findByRole('button', { name: L.actions.pickOrder }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: L.pickOrder.replace('{{orderNo}}', ORDER.orderNo) }, WAIT),
    );

    const qtyName = L.fields.receivedQtyLine.replace('{{n}}', '1');
    const qty = () => screen.findByRole('textbox', { name: qtyName }, WAIT);
    await qty();
    expect(await qty()).toHaveAttribute('inputmode', 'decimal');
    expect(
      await within((await qty()).parentElement as HTMLElement).findByText(ITEM.unitCode),
    ).toBeVisible();

    fireEvent.keyDown(await qty(), { key: 'ArrowUp' });
    expect(await qty()).toHaveValue('9');
    fireEvent.change(await qty(), { target: { value: '-5' } });
    expect(await qty()).toHaveValue('5');

    fireEvent.change(await qty(), { target: { value: '1.23456' } });
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));
    expect(stored.created).toBeUndefined();
    expect(await screen.findByText(L.errors.qtyPositive, {}, WAIT)).toBeVisible();

    await user.type(
      await screen.findByRole('textbox', { name: L.fields.qualifiedQtyLine.replace('{{n}}', '1') }, WAIT),
      '8',
    );
    fireEvent.change(await qty(), { target: { value: '8.5' } });
    await user.click(await screen.findByRole('button', { name: L.actions.save }));
    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created.lines[0].receivedQty).toBe(8.5);
  });

  it('检验日期为空：提交被拦下并给出必填提示', async () => {
    await renderAt('/inspections/new', inspector);
    const dateField = await screen.findByLabelText(
      new RegExp(L.fields.inspectionDate, 'u'),
      {},
      WAIT,
    );
    expect(dateField).toHaveAttribute('type', 'text');
    fireEvent.change(dateField, { target: { value: '' } });
    await userEvent.click(
      await screen.findByRole('button', { name: L.actions.save }, WAIT),
    );

    expect(await screen.findByText(L.errors.dateRequired, {}, WAIT)).toBeVisible();
    expect(calls('POST', 'inspections')).toHaveLength(0);
  });

  it('详情回显服务端算出的算列与可入库数量', async () => {
    await renderAt('/inspections/ins1', inspector);

    expect(await screen.findByText('JY-20261128-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByTestId('detail-releasable-0')).toHaveTextContent('7');
    expect(screen.getByTestId('inspection-total-releasable')).toHaveTextContent('7');
  });

  it.each([
    ['inspector', inspector, true, false],
    ['manager', manager, false, true],
    ['buyer', buyer, false, false],
  ] as const)('详情按角色显隐完成与作废：%s', async (_name, grants, canComplete, canVoid) => {
    await renderAt('/inspections/ins1', grants);

    expect(await screen.findByText('JY-20261128-0001', {}, WAIT)).toBeVisible();
    const complete = screen.queryByRole('button', { name: L.actions.complete });
    const voidButton = screen.queryByRole('button', { name: L.actions.void });
    const edit =
      screen.queryByRole('button', { name: L.actions.edit }) ??
      screen.queryByRole('link', { name: L.actions.edit });
    expect(Boolean(complete)).toBe(canComplete);
    expect(Boolean(voidButton)).toBe(canVoid);
    expect(Boolean(edit)).toBe(canComplete);
  });

  it('非 pending 的单据不画任何写动作', async () => {
    handlers = {
      ...handlers,
      'GET inspections/ins1': () => rawInspection({ status: 'passed' }),
    };
    await renderAt('/inspections/ins1', inspector);

    expect(await screen.findByText('JY-20261128-0001', {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: L.actions.complete })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: L.actions.void })).not.toBeInTheDocument();
  });

  it('点完成检验先弹确认框，写明判定与可入库数，确认后才发 POST', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'POST inspections/ins1/complete': () =>
        rawInspection({ status: 'partial' }),
    };
    await renderAt('/inspections/ins1', inspector);

    const button = await screen.findByRole(
      'button',
      { name: L.actions.complete },
      WAIT,
    );
    await user.click(button);
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      L.completeConfirm.title.replace('{{name}}', 'JY-20261128-0001'),
    );
    expect(dialog).toHaveTextContent(
      L.completeConfirm.description
        .replace('{{verdict}}', L.status.partial)
        .replace('{{qty}}', '7'),
    );
    expect(calls('POST', 'inspections/ins1/complete')).toHaveLength(0);

    await user.click(
      within(dialog).getByRole('button', { name: enUS.settings.cancel }),
    );
    await waitFor(
      () => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(calls('POST', 'inspections/ins1/complete')).toHaveLength(0);
    await user.click(button);
    const reopened = await screen.findByRole('alertdialog', {}, WAIT);
    await user.click(within(reopened).getByRole('button', { name: L.actions.complete }));
    await waitFor(
      () => expect(calls('POST', 'inspections/ins1/complete')).toHaveLength(1),
      WAIT,
    );
    await waitFor(
      () => expect(calls('GET', 'inspections/ins1')).toHaveLength(2),
      WAIT,
    );
  });

  it('只读会话在列表上不画新建按钮', async () => {
    await renderAt('/inspections', buyer);
    expect(await screen.findByText('JY-20261128-0001', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: L.actions.new }),
    ).not.toBeInTheDocument();
  });

  it('列表出现物品概要、新建人、备注三列，pending 行末是修改/完成/作废', async () => {
    const user = userEvent.setup();
    await renderAt('/inspections', fullWriter);

    expect(await screen.findByText('JY-20261128-0001', {}, WAIT)).toBeVisible();
    // 物品概要显示该单明细的编码与名称；新建人只显示姓名；备注原样回显。
    expect(screen.getByText(`${ITEM.code} ${ITEM.name}`)).toBeVisible();
    expect(screen.getByText(CREATOR.name)).toBeVisible();
    expect(screen.getByText('Sample remark')).toBeVisible();

    await user.click(
      screen.getByRole('button', {
        name: L.actionsFor.replace('{{name}}', 'JY-20261128-0001'),
      }),
    );
    expect(
      await screen.findByRole('menuitem', { name: L.actions.edit }, WAIT),
    ).toBeVisible();
    expect(
      screen.getByRole('menuitem', { name: L.actions.complete }),
    ).toBeVisible();
    expect(
      screen.getByRole('menuitem', { name: L.actions.void }),
    ).toBeVisible();
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent ?? '');
    expect(labels.some((label) => /delete|删除/iu.test(label)), '不提供删除').toBe(false);
  });

  it('passed 的行末只有查看，没有写动作与删除', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET inspections': () => page(summary({ status: 'passed' })),
    };
    await renderAt('/inspections', inspector);

    expect(await screen.findByText('JY-20261128-0001', {}, WAIT)).toBeVisible();
    await user.click(
      screen.getByRole('button', {
        name: L.actionsFor.replace('{{name}}', 'JY-20261128-0001'),
      }),
    );
    expect(
      await screen.findByRole('menuitem', { name: L.actions.view }, WAIT),
    ).toHaveAttribute('href', '/inspections/ins1');
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent ?? '');
    expect(labels).toEqual([L.actions.view]);
    expect(labels.some((label) => /delete|删除/iu.test(label)), '不提供删除').toBe(false);
  });

  it('RS-IQC-009：路由里没有 OQC 与自由质检单入口', () => {
    const walk = (routes: readonly any[]): any[] =>
      routes.flatMap((route) => [route, ...walk(route.children ?? [])]);
    const routes = walk(
      createApplicationRoutes().flatMap((contribution) => contribution.routes ?? []),
    );
    expect(
      routes.filter((route) =>
        /oqc|free.?inspection/iu.test(
          `${String(route.name ?? '')} ${String(route.path ?? '')}`,
        ),
      ),
    ).toEqual([]);
  });

  it('R-070 默认数量：从订单带出时合格数量留空、收货提示可见，保存前必须填合格数量', async () => {
    const user = userEvent.setup();
    await renderAt('/inspections/new', inspector);
    await user.click(await screen.findByRole('button', { name: L.actions.pickOrder }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: L.pickOrder.replace('{{orderNo}}', ORDER.orderNo) }, WAIT),
    );

    expect(await screen.findByRole('textbox', {
      name: L.fields.receivedQtyLine.replace('{{n}}', '1'),
    }, WAIT)).toHaveValue('8');
    expect(screen.getByRole('textbox', {
      name: L.fields.inspectionQtyLine.replace('{{n}}', '1'),
    })).toHaveValue('8');
    expect(screen.getByRole('textbox', {
      name: L.fields.qualifiedQtyLine.replace('{{n}}', '1'),
    })).toHaveValue('');
    expect(await screen.findByText(L.form.receivedQtyHint, {}, WAIT)).toBeVisible();

    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));
    expect(await screen.findByText(
      L.errors.qtyRequired
        .replace('{{line}}', '1')
        .replace('{{field}}', L.fields.qualifiedQty),
      {},
      WAIT,
    )).toBeVisible();
    expect(calls('POST', 'inspections')).toHaveLength(0);
  });

  it('R-070 手工加行：三个数量留空，保存时提示第几行的哪一项必填', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET items/options': () => page({
        id: ITEM.id, code: ITEM.code, name: ITEM.name, spec: null, unit: ITEM.unitCode,
      }),
    };
    await renderAt('/inspections/new?scene=free', inspector);
    await user.click(await screen.findByRole('combobox', { name: L.fields.item }, WAIT));
    await user.click(await screen.findByRole('option', { name: new RegExp(ITEM.code, 'u') }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.actions.addLine }, WAIT));

    expect(await screen.findByRole('textbox', {
      name: L.fields.receivedQtyLine.replace('{{n}}', '1'),
    }, WAIT)).toHaveValue('');
    expect(screen.getByRole('textbox', {
      name: L.fields.inspectionQtyLine.replace('{{n}}', '1'),
    })).toHaveValue('');
    expect(screen.getByRole('textbox', {
      name: L.fields.qualifiedQtyLine.replace('{{n}}', '1'),
    })).toHaveValue('');

    await user.click(screen.getByRole('button', { name: L.actions.save }));
    for (const field of [L.fields.receivedQty, L.fields.inspectionQty, L.fields.qualifiedQty]) {
      expect(await screen.findByText(
        L.errors.qtyRequired.replace('{{line}}', '1').replace('{{field}}', field),
        {},
        WAIT,
      )).toBeVisible();
    }
    expect(calls('POST', 'inspections')).toHaveLength(0);
  });

  it('R-070 撤回完成：已完成且有权限才出现入口，必须填原因并重读', async () => {
    const user = userEvent.setup();
    let revoked = false;
    handlers = {
      ...handlers,
      'GET inspections/ins1': () => rawInspection({
        status: revoked ? 'pending' : 'passed',
        verdict: revoked ? null : 'pass',
      }),
      'POST inspections/ins1/revoke-complete': () => {
        revoked = true;
        return rawInspection({ status: 'pending', verdict: null });
      },
    };
    await renderAt('/inspections/ins1', manager);

    const button = await screen.findByRole(
      'button', { name: L.actions.revokeComplete }, WAIT,
    );
    await user.click(button);
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      enUS.revokeCompleteReason.title.replace('{{summary}}', 'JY-20261128-0001'),
    );
    expect(within(dialog).getByTestId('void-reason-confirm')).toBeDisabled();
    await user.click(within(dialog).getByTestId('void-reason-quick-typo'));
    await user.click(within(dialog).getByTestId('void-reason-confirm'));
    await waitFor(
      () => expect(calls('POST', 'inspections/ins1/revoke-complete')).toHaveLength(1),
      WAIT,
    );
    expect(calls('POST', 'inspections/ins1/revoke-complete')[0]?.json).toEqual({
      reason: enUS.voidReason.quick.typo,
    });
    await waitFor(
      () => expect(calls('GET', 'inspections/ins1')).toHaveLength(2),
      WAIT,
    );
    await waitFor(
      () => expect(screen.queryByRole('button', { name: L.actions.revokeComplete }))
        .not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('R-070 撤回完成：没有 void 权限或单据还是待检验时不出入口', async () => {
    handlers = {
      ...handlers,
      'GET inspections/ins1': () => rawInspection({ status: 'passed', verdict: 'pass' }),
    };
    const first = await renderAt('/inspections/ins1', inspector);
    // 先等当前渲染稳定，再核对无撤回完成按钮。
    await screen.findByText('JY-20261128-0001', {}, WAIT);
    expect(screen.queryByRole('button', { name: L.actions.revokeComplete }))
      .not.toBeInTheDocument();
    first.unmount();

    handlers = {
      ...handlers,
      'GET inspections/ins1': () => rawInspection({ status: 'pending' }),
    };
    await renderAt('/inspections/ins1', manager);
    await screen.findByText('JY-20261128-0001', {}, WAIT);
    expect(screen.queryByRole('button', { name: L.actions.revokeComplete }))
      .not.toBeInTheDocument();
  });

  it('R-070 详情不再有申请更正入口', async () => {
    const grants: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        grant('inspectionOrders', ['view', 'void']),
        grant('documentCorrections', ['view', 'request']),
      ],
    };
    handlers = {
      ...handlers,
      'GET inspections/ins1': () => rawInspection({ status: 'passed', verdict: 'pass' }),
    };
    await renderAt('/inspections/ins1', grants);
    expect(await screen.findByText('JY-20261128-0001', {}, WAIT)).toBeVisible();
    expect(screen.queryByTestId('correction-request-button')).not.toBeInTheDocument();
    const correctionCalls = api.mock.calls
      .map(([call]) => call)
      .filter((call) => call.path.startsWith('document-corrections'));
    expect(correctionCalls).toHaveLength(0);
  });

});


describe('小修片 A：检验单数量校验、完成确认与时间显示', () => {
  it('合格数量大于检验数量时立即提示、不合格不为负且保存被拦', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET inspections/order-options': () => page({
        ...orderOption,
        lines: [{ ...orderOption.lines[0]!, receivedRemainQty: 10 }],
      }),
    };
    await renderAt('/inspections/new?purchaseOrderId=po1', inspector);

    const qualified = await screen.findByRole(
      'textbox',
      { name: L.fields.qualifiedQtyLine.replace('{{n}}', '1') },
      WAIT,
    );
    const inspection = (): HTMLElement => screen.getByRole('textbox', {
      name: L.fields.inspectionQtyLine.replace('{{n}}', '1'),
    });
    expect(inspection()).toBeInTheDocument();
    expect(screen.queryByText(L.errors.qualifiedExceed)).not.toBeInTheDocument();
    fireEvent.change(qualified, { target: { value: '9' } });
    expect(
      await screen.findByRole(
        'textbox',
        { name: L.fields.qualifiedQtyLine.replace('{{n}}', '1') },
        WAIT,
      ),
    ).toHaveValue('9');
    expect(screen.queryByText(L.errors.qualifiedExceed)).not.toBeInTheDocument();
    fireEvent.change(inspection(), { target: { value: '8' } });
    expect(await screen.findByText(L.errors.qualifiedExceed, {}, WAIT)).toBeVisible();
    expect(await screen.findByTestId('unqualified-0', {}, WAIT)).toHaveTextContent('0');

    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));
    expect(calls('POST', 'inspections')).toHaveLength(0);
  });

  it('详情创建时间按固定时区显示，不回显 UTC ISO 串', async () => {
    handlers = {
      ...handlers,
      'GET inspections/ins1': () => rawInspection({ createdAt: '2026-12-21T12:39:37.404Z' }),
    };
    await renderAt('/inspections/ins1', inspector);
    expect(await screen.findByText('Dec 21, 2026, 8:39 PM', {}, WAIT)).toBeVisible();
    expect(screen.queryByText('2026-12-21T12:39:37.404Z')).not.toBeInTheDocument();
  });

  it('列表行完成检验同样先弹确认框', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET inspections': () => page(summary({ status: 'pending' })),
      'GET inspections/ins1': () => rawInspection(),
      'POST inspections/ins1/complete': () => rawInspection({ status: 'partial' }),
    };
    await renderAt('/inspections', inspector);
    expect(await screen.findByText('JY-20261128-0001', {}, WAIT)).toBeVisible();
    await user.click(screen.getByRole('button', {
      name: L.actionsFor.replace('{{name}}', 'JY-20261128-0001'),
    }));
    await user.click(await screen.findByRole('menuitem', { name: L.actions.complete }, WAIT));
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      L.completeConfirm.description
        .replace('{{verdict}}', L.status.partial)
        .replace('{{qty}}', '7'),
    );
    expect(calls('POST', 'inspections/ins1/complete')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: L.actions.complete }));
    await waitFor(
      () => expect(calls('POST', 'inspections/ins1/complete')).toHaveLength(1),
      WAIT,
    );
  });
});
