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
import PurchaseRequestDetailPage from '../../client/pages/purchase-requests/detail.js';
import PurchaseRequestEditPage from '../../client/pages/purchase-requests/edit.js';
import PurchaseRequestsPage from '../../client/pages/purchase-requests/index.js';
import PurchaseRequestNewPage from '../../client/pages/purchase-requests/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-021 波 2：请购单页面。真实 hook 与路由容器，只把 HTTP 换成夹具；
 * 数据一律编造。表头字段照旧系统原字，合计由服务端算、页面只回显。
 */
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

const DEPARTMENT = { id: 'd1', name: 'Sample Planning Dept' };
const PERSON = {
  userId: 'u1',
  name: 'Sample Requester',
  departmentId: 'd1',
  departmentName: 'Sample Planning Dept',
};
const PROJECT = {
  id: 'pj1',
  dictType: 'project',
  code: 'PJ01',
  name: 'Sample Project',
  rate: null,
  isDefault: false,
  sort: 1,
};
const ITEM_A = {
  id: 'i1',
  code: 'M2611180001',
  name: 'Sample Steel Sheet',
  spec: null,
  itemType: 'material',
  categoryCode: null,
  unitCode: 'KG',
  status: 'active',
};
const ITEM_B = {
  ...ITEM_A,
  id: 'i2',
  code: 'M2611180002',
  name: 'Sample Aluminum Bar',
};
const L = enUS.purchaseRequests;

type Raw = Record<string, unknown>;
function rawRequest(overrides: Raw = {}): Raw {
  return {
    id: 'r1',
    docNo: 'QG-20261127-0001',
    requestDate: '2026-11-27',
    requiredDate: '2026-12-29',
    status: 'draft',
    department: DEPARTMENT,
    requester: { userId: PERSON.userId, name: PERSON.name },
    projectCode: PROJECT.code,
    projectLabel: PROJECT.name,
    customText1: 'Custom one',
    customText2: 'Custom two',
    description: 'Sample description',
    approvalId: null,
    convertedOrderId: null,
    totalQty: 20,
    estimatedTotal: 100,
    createdAt: NOW,
    updatedAt: NOW,
    lines: [
      {
        id: 'l1',
        itemId: ITEM_A.id,
        qty: 10,
        expectedPrice: 5,
        expectedAmount: 50,
        item: {
          id: ITEM_A.id,
          code: ITEM_A.code,
          name: ITEM_A.name,
          spec: null,
          unitCode: ITEM_A.unitCode,
        },
      },
      {
        id: 'l2',
        itemId: ITEM_B.id,
        qty: 10,
        expectedPrice: 5,
        expectedAmount: 50,
        item: {
          id: ITEM_B.id,
          code: ITEM_B.code,
          name: ITEM_B.name,
          spec: null,
          unitCode: ITEM_B.unitCode,
        },
      },
    ],
    files: [],
    ...overrides,
  };
}
const listRow = (overrides: Raw = {}): Raw => {
  const { lines: _lines, files: _files, ...rest } = rawRequest(overrides);
  return rest;
};

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
/** planning / staff 的会话：建改提交作废与读，没有转订单。 */
const writer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('purchaseRequests', ['view', 'create', 'update', 'submit', 'void']),
    grant('items', ['view']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
};
/** purchase 的会话：只读与转订单。 */
const buyer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('purchaseRequests', ['view', 'convert']),
    grant('items', ['view']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
};
/** 只被授予读的人：没有任何写入口。 */
const reader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('purchaseRequests', ['view']), grant('items', ['view'])],
};
/** 发起范围收窄后的 staff：只能看自己以前提的旧单，列表不再给新建入口。 */
const staff: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('purchaseRequests', ['view']),
    grant('items', ['view']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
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
        <Route path='/purchase-requests' element={<PurchaseRequestsPage />}>
          <Route path='new' element={<PurchaseRequestNewPage />} />
          <Route path=':purchaseRequestId' element={<PurchaseRequestDetailPage />}>
            <Route path='edit' element={<PurchaseRequestEditPage />} />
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

/** jsdom 没有布局：按查询串回答断点，手机认 max-width。 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

async function choosePerson(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  term: string,
  option: string,
): Promise<void> {
  await user.click(await screen.findByRole('combobox', { name }, WAIT));
  await user.type(
    await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
    term,
  );
  await user.click(await screen.findByRole('option', { name: option }, WAIT));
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
  handlers = {
    'GET items': () => page(ITEM_A, ITEM_B),
    'GET department-options': () => page(DEPARTMENT),
    'GET person-options': () => page(PERSON),
    'GET biz-dict/entries': () => page(PROJECT),
    'GET purchase-requests': () => page(listRow()),
    'GET purchase-requests/r1': () => rawRequest(),
  };
});

describe('R-021 请购单页面', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('列表按端点支持的筛选项取数：状态、请购部门与日期，不发明关键字参数', async () => {
    const user = userEvent.setup();
    await renderAt('/purchase-requests', writer);

    expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    expect(
      await screen.findByRole('button', { name: L.actions.new }, WAIT),
    ).toHaveAttribute('href', '/purchase-requests/new');
    // 端点没有 q：不画搜索框，也不往地址栏写 q。
    expect(calls('GET', 'purchase-requests').map((call) => call.query)).toEqual([
      { page: '1', pageSize: '20' },
    ]);

    await user.click(screen.getByRole('button', { name: /Filters/ }));
    await choose(user, L.filters.status, L.status.approved);
    await waitFor(
      () =>
        expect(calls('GET', 'purchase-requests').at(-1)?.query).toEqual({
          status: 'approved',
          page: '1',
          pageSize: '20',
        }),
      WAIT,
    );
    await choose(user, L.filters.department, DEPARTMENT.name);
    await waitFor(
      () =>
        expect(calls('GET', 'purchase-requests').at(-1)?.query).toEqual({
          status: 'approved',
          departmentId: DEPARTMENT.id,
          page: '1',
          pageSize: '20',
        }),
      WAIT,
    );
    const from = await screen.findByLabelText(L.filters.from, {}, WAIT);
    fireEvent.change(from, { target: { value: '2026-11-01' } });
    await waitFor(
      () =>
        expect(
          calls('GET', 'purchase-requests').at(-1)?.query?.from,
        ).toEqual(expect.any(String)),
      WAIT,
    );
    expect(
      screen.queryByRole('textbox', { name: /keyword/i }),
    ).not.toBeInTheDocument();
  });

  it('手机卡片：单号链接 + 状态 + 部门/日期上卡，行操作跟着卡走', async () => {
    viewport(375);
    await renderAt('/purchase-requests', writer);

    const title = await screen.findByRole(
      'link',
      { name: 'QG-20261127-0001' },
      WAIT,
    );
    // 手机宽不吃表格，吃卡片；先等到真实记录（不是骨架卡）再断言。
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const card = title.closest('[data-slot="record-card"]');
    expect(card).not.toBeNull();
    expect(within(card!).getByText(L.fields.department)).toBeVisible();
    expect(within(card!).getByText(DEPARTMENT.name)).toBeVisible();
    expect(within(card!).getByText(L.fields.requestDate)).toBeVisible();
    expect(within(card!).getByText('2026-11-27')).toBeVisible();
    expect(within(card!).getByText(L.fields.requiredDate)).toBeVisible();
    expect(within(card!).getByText('2026-12-29')).toBeVisible();
    expect(within(card!).getByText(L.status.draft)).toBeVisible();
    // 行操作没有静默丢：卡上有同一套 ⋮ 菜单。
    expect(
      within(card!).getByRole('button', {
        name: enUS.erp.fields.actionsFor.replace(
          '{{name}}',
          'QG-20261127-0001',
        ),
      }),
    ).toBeVisible();
  });

  it('selecting a value does not warn about an uncontrolled value becoming controlled', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const user = userEvent.setup();
      await renderAt('/purchase-requests/new', writer);
      await screen.findByRole('combobox', { name: L.fields.department }, WAIT);
      await choose(user, L.fields.department, DEPARTMENT.name);
      const messages = [...warn.mock.calls, ...error.mock.calls]
        .flat()
        .map((entry) => String(entry));
      expect(messages.filter((message) => /uncontrolled/i.test(message))).toEqual([]);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it('新建提交契约里的表头字段与明细，详情回显服务端算出的表尾合计', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      [`POST purchase-requests`]: (call) => {
        stored.created = call.json;
        stored.request = rawRequest({
          id: 'r9',
          docNo: 'QG-20261127-0002',
          ...(call.json as Raw),
          department: DEPARTMENT,
          requester: { userId: PERSON.userId, name: PERSON.name },
          projectLabel: PROJECT.name,
          status: 'draft',
          totalQty: 10,
          estimatedTotal: 50,
          lines: [
            {
              id: 'n1',
              itemId: ITEM_A.id,
              qty: 10,
              expectedPrice: 5,
              expectedAmount: 50,
              item: {
                id: ITEM_A.id,
                code: ITEM_A.code,
                name: ITEM_A.name,
                spec: null,
                unitCode: ITEM_A.unitCode,
              },
            },
          ],
          files: [],
        });
        return stored.request;
      },
      'GET purchase-requests/r9': () => stored.request,
      'POST purchase-requests/r9/lines': () => stored.request,
    };
    const view = await renderAt('/purchase-requests/new', writer);

    await choose(user, L.fields.department, DEPARTMENT.name);
    await choosePerson(user, L.fields.requester, 'Sample', 'Sample Requester · Sample Planning Dept');
    await choose(user, L.fields.project, PROJECT.name);
    const dateField = await screen.findByLabelText(/Request date/u, {}, WAIT);
    fireEvent.change(dateField, { target: { value: '2026-11-27' } });
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.customText1 }, WAIT),
      'C1',
    );
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.customText2 }, WAIT),
      'C2',
    );
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.description }, WAIT),
      'Sample description',
    );
    await user.click(
      await screen.findByRole('button', { name: L.actions.addLine }, WAIT),
    );
    await choose(
      user,
      L.fields.itemLine.replace('{{n}}', '1'),
      `${ITEM_A.code} ${ITEM_A.name}`,
    );
    await user.type(
      await screen.findByRole(
        'textbox',
        { name: L.fields.qtyLine.replace('{{n}}', '1') },
        WAIT,
      ),
      '10',
    );
    await user.type(
      await screen.findByRole(
        'textbox',
        { name: L.fields.expectedPriceLine.replace('{{n}}', '1') },
        WAIT,
      ),
      '5',
    );
    await user.click(
      await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT),
    );

    await waitFor(
      () =>
        expect(stored.created).toEqual({
          requestDate: '2026-11-27',
          departmentId: DEPARTMENT.id,
          requesterUserId: PERSON.userId,
          projectCode: PROJECT.code,
          customText1: 'C1',
          customText2: 'C2',
          description: 'Sample description',
          fileIds: [],
        }),
      WAIT,
    );
    expect(view.toasts()).toEqual([
      expect.objectContaining({
        type: 'success',
        title: L.toasts.created.replace('{{name}}', 'QG-20261127-0002'),
      }),
    ]);
    // 保存后到了这张单的详情：表尾只回显服务端算出来的两个合计，页面不自己加。
    expect(await screen.findByText('QG-20261127-0002', {}, WAIT)).toBeVisible();
    expect(screen.getByTestId('request-total-qty')).toHaveTextContent('10');
    expect(screen.getByTestId('request-estimated-total')).toHaveTextContent(
      '50.00',
    );
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/purchase-requests/r9',
    );
  });

  it('uses shared number fields in the purchase request lines', async () => {
    const user = userEvent.setup();
    await renderAt('/purchase-requests/new', writer);
    await user.click(
      await screen.findByRole('button', { name: L.actions.addLine }, WAIT),
    );
    await choose(
      user,
      L.fields.itemLine.replace('{{n}}', '1'),
      `${ITEM_A.code} ${ITEM_A.name}`,
    );
    const qtyName = L.fields.qtyLine.replace('{{n}}', '1');
    const qty = () => screen.getByRole('textbox', { name: qtyName });
    await screen.findByRole('textbox', { name: qtyName }, WAIT);
    expect(qty()).toHaveAttribute('inputmode', 'decimal');
    expect(
      within(qty().closest('[data-slot=input-group]')!).getByText(ITEM_A.unitCode),
    ).toBeInTheDocument();
    fireEvent.change(qty(), { target: { value: '-2' } });
    expect(qty()).toHaveValue('2');
    fireEvent.change(qty(), { target: { value: '1.23456' } });
    expect(qty()).toHaveValue('1.2345');
    fireEvent.keyDown(qty(), { key: 'ArrowUp' });
    expect(qty()).toHaveValue('2.2345');
    const priceName = L.fields.expectedPriceLine.replace('{{n}}', '1');
    const price = await screen.findByRole('textbox', { name: priceName }, WAIT);
    fireEvent.change(price, { target: { value: '1.234' } });
    expect(
      await screen.findByRole('textbox', { name: priceName }, WAIT),
    ).toHaveValue('1.23');

  });

  it('uses the application DatePicker for the request date, blocks an empty date and submits YYYY-MM-DD', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST purchase-requests': (call) => {
        stored.created = call.json;
        stored.request = rawRequest({
          id: 'r9', docNo: 'QG-20261127-0009', ...(call.json as Raw),
          department: DEPARTMENT,
          requester: { userId: PERSON.userId, name: PERSON.name },
          status: 'draft', totalQty: 10, estimatedTotal: 50, lines: [], files: [],
        });
        return stored.request;
      },
      'GET purchase-requests/r9': () => stored.request,
      'POST purchase-requests/r9/lines': () => stored.request,
    };

    await renderAt('/purchase-requests/new', writer);
    await choose(user, L.fields.department, DEPARTMENT.name);
    await choosePerson(user, L.fields.requester, 'Sample', 'Sample Requester · Sample Planning Dept');
    await user.click(await screen.findByRole('button', { name: L.actions.addLine }, WAIT));
    await choose(user, L.fields.itemLine.replace('{{n}}', '1'), `${ITEM_A.code} ${ITEM_A.name}`);
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.qtyLine.replace('{{n}}', '1') }, WAIT),
      '10',
    );
    const dateInput = await screen.findByLabelText(/Request date/u, {}, WAIT);
    expect(dateInput).toHaveAttribute('type', 'text');
    expect((dateInput as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/u);

    // 清空必填日期：提示出现，且不发 POST。
    fireEvent.change(dateInput, { target: { value: '' } });
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));
    expect(await screen.findByText(L.errors.dateRequired, {}, WAIT)).toBeVisible();
    expect(stored.created).toBeUndefined();

    fireEvent.change(dateInput, { target: { value: '2026-12-17' } });
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));
    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created).toMatchObject({ requestDate: '2026-12-17' });
  });

  // 缺陷 4：服务端慢一点时，FeedbackForm 的「保存中」先结束，离开守卫会把成功后的导航挡住。
  it('a slow save still navigates to the detail without a discard prompt', async () => {
    const user = userEvent.setup();
    const saved = rawRequest({
      id: 'r-slow',
      docNo: 'QG-20261127-0003',
      status: 'draft',
      lines: [],
      totalQty: 0,
      estimatedTotal: 0,
    });
    handlers = {
      ...handlers,
      'POST purchase-requests': async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return saved;
      },
      'POST purchase-requests/r-slow/lines': () => saved,
      'GET purchase-requests/r-slow': () => saved,
    };
    await renderAt('/purchase-requests/new', writer);
    await choose(user, L.fields.department, DEPARTMENT.name);
    await choosePerson(user, L.fields.requester, 'Sample', 'Sample Requester · Sample Planning Dept');
    const dateField = await screen.findByLabelText(/Request date/u, {}, WAIT);
    fireEvent.change(dateField, { target: { value: '2026-11-27' } });
    await user.click(await screen.findByRole('button', { name: L.actions.addLine }, WAIT));
    await choose(user, L.fields.itemLine.replace('{{n}}', '1'), `${ITEM_A.code} ${ITEM_A.name}`);
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.qtyLine.replace('{{n}}', '1') }, WAIT),
      '10',
    );
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));

    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('/purchase-requests/r-slow'),
      WAIT,
    );
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it.each([
    ['draft', 'draft', true, false],
    ['approving', 'approving', false, false],
    ['approved', 'approved', false, false],
    ['rejected', 'rejected', true, false],
  ] as const)(
    '详情按状态显隐写动作：%s',
    async (status, label, editable, _unknown) => {
      handlers = {
        ...handlers,
        'GET purchase-requests/r1': () => rawRequest({ status }),
      };
      await renderAt('/purchase-requests/r1', writer);

      expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
      expect(screen.getByText(L.status[label])).toBeInTheDocument();
      for (const name of [L.actions.edit, L.actions.submit, L.actions.void]) {
        const button =
          screen.queryByRole('button', { name }) ??
          screen.queryByRole('link', { name });
        if (editable) expect(button).toBeInTheDocument();
        else expect(button).not.toBeInTheDocument();
      }
      // writer 没有 convert 动作：任何一种状态都不画转采购订单。
      expect(
        screen.queryByRole('button', { name: L.actions.convert }),
      ).not.toBeInTheDocument();
    },
  );

  it('R-134：详情提交审批先弹确认框，取消不发请求，确认才提交', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET purchase-requests/r1': () => rawRequest({ status: 'draft' }),
      'POST purchase-requests/r1/submit': () => rawRequest({ status: 'approving' }),
    };
    await renderAt('/purchase-requests/r1', writer);
    expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: L.actions.submit }, WAIT),
    );
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      L.submitConfirm.title.replace('{{name}}', 'QG-20261127-0001'),
    );
    expect(dialog).toHaveTextContent(L.submitConfirm.description);
    expect(calls('POST', 'purchase-requests/r1/submit')).toHaveLength(0);
    await user.click(
      within(dialog).getByRole('button', { name: enUS.settings.cancel }),
    );
    await waitFor(
      () => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(calls('POST', 'purchase-requests/r1/submit')).toHaveLength(0);
    await user.click(
      await screen.findByRole('button', { name: L.actions.submit }, WAIT),
    );
    const reopened = await screen.findByRole('alertdialog', {}, WAIT);
    await user.click(
      within(reopened).getByRole('button', { name: L.actions.submit }),
    );
    await waitFor(
      () => expect(calls('POST', 'purchase-requests/r1/submit')).toHaveLength(1),
      WAIT,
    );
  });

  it('R-134：详情转采购订单点取消不发请求', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET purchase-requests/r1': () => rawRequest({ status: 'approved' }),
      'POST purchase-requests/r1/create-order': () => ({
        request: rawRequest({ status: 'converted', convertedOrderId: 'o2' }),
        purchaseOrderId: 'o2',
      }),
    };
    await renderAt('/purchase-requests/r1', buyer);
    await user.click(
      await screen.findByRole('button', { name: L.actions.convert }, WAIT),
    );
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      L.convertConfirm.title.replace('{{name}}', 'QG-20261127-0001'),
    );
    expect(dialog).toHaveTextContent(L.convertConfirm.description);
    expect(calls('POST', 'purchase-requests/r1/create-order')).toHaveLength(0);
    await user.click(
      within(dialog).getByRole('button', { name: enUS.settings.cancel }),
    );
    await waitFor(
      () => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(calls('POST', 'purchase-requests/r1/create-order')).toHaveLength(0);
  });

  it('R-134：列表提交审批先弹确认框，取消不发请求，确认才提交', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET purchase-requests': () => page(listRow({ status: 'draft' })),
      'POST purchase-requests/r1/submit': () => rawRequest({ status: 'approving' }),
    };
    await renderAt('/purchase-requests', writer);
    expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', {
        name: enUS.erp.fields.actionsFor.replace('{{name}}', 'QG-20261127-0001'),
      }, WAIT),
    );
    await user.click(
      await screen.findByRole('menuitem', { name: L.actions.submit }, WAIT),
    );
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      L.submitConfirm.title.replace('{{name}}', 'QG-20261127-0001'),
    );
    expect(dialog).toHaveTextContent(L.submitConfirm.description);
    expect(calls('POST', 'purchase-requests/r1/submit')).toHaveLength(0);
    await user.click(
      within(dialog).getByRole('button', { name: enUS.settings.cancel }),
    );
    await waitFor(
      () => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(calls('POST', 'purchase-requests/r1/submit')).toHaveLength(0);
    await user.click(
      await screen.findByRole('button', {
        name: enUS.erp.fields.actionsFor.replace('{{name}}', 'QG-20261127-0001'),
      }, WAIT),
    );
    await user.click(
      await screen.findByRole('menuitem', { name: L.actions.submit }, WAIT),
    );
    const reopened = await screen.findByRole('alertdialog', {}, WAIT);
    await user.click(
      within(reopened).getByRole('button', { name: L.actions.submit }),
    );
    await waitFor(
      () => expect(calls('POST', 'purchase-requests/r1/submit')).toHaveLength(1),
      WAIT,
    );
  });

  it('R-134：列表转采购订单先弹确认框，取消不发请求，确认才提交', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET purchase-requests': () => page(listRow({ status: 'approved' })),
      'POST purchase-requests/r1/create-order': () => ({
        request: rawRequest({ status: 'converted', convertedOrderId: 'o2' }),
        purchaseOrderId: 'o2',
      }),
    };
    await renderAt('/purchase-requests', buyer);
    expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', {
        name: enUS.erp.fields.actionsFor.replace('{{name}}', 'QG-20261127-0001'),
      }, WAIT),
    );
    await user.click(
      await screen.findByRole('menuitem', { name: L.actions.convert }, WAIT),
    );
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      L.convertConfirm.title.replace('{{name}}', 'QG-20261127-0001'),
    );
    expect(dialog).toHaveTextContent(L.convertConfirm.description);
    expect(calls('POST', 'purchase-requests/r1/create-order')).toHaveLength(0);
    await user.click(
      within(dialog).getByRole('button', { name: enUS.settings.cancel }),
    );
    await waitFor(
      () => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(calls('POST', 'purchase-requests/r1/create-order')).toHaveLength(0);
    await user.click(
      await screen.findByRole('button', {
        name: enUS.erp.fields.actionsFor.replace('{{name}}', 'QG-20261127-0001'),
      }, WAIT),
    );
    await user.click(
      await screen.findByRole('menuitem', { name: L.actions.convert }, WAIT),
    );
    const reopened = await screen.findByRole('alertdialog', {}, WAIT);
    await user.click(
      within(reopened).getByRole('button', { name: L.actions.convert }),
    );
    await waitFor(
      () =>
        expect(calls('POST', 'purchase-requests/r1/create-order')).toHaveLength(1),
      WAIT,
    );
    await waitFor(
      () =>
        expect(screen.getByTestId('location')).toHaveTextContent(
          '/purchase-orders/o2',
        ),
      WAIT,
    );
  });

  it('purchase 会话只在已通过时看到转采购订单，跳到生成的草稿订单', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET purchase-requests/r1': () => rawRequest({ status: 'approved' }),
      'POST purchase-requests/r1/create-order': () => ({
        request: rawRequest({ status: 'converted', convertedOrderId: 'o2' }),
        purchaseOrderId: 'o2',
      }),
    };
    const view = await renderAt('/purchase-requests/r1', buyer);

    expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: L.actions.edit }),
    ).not.toBeInTheDocument();
    const convert = await screen.findByRole(
      'button',
      { name: L.actions.convert },
      WAIT,
    );
    await user.click(convert);
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      L.convertConfirm.title.replace('{{name}}', 'QG-20261127-0001'),
    );
    expect(dialog).toHaveTextContent(L.convertConfirm.description);
    expect(calls('POST', 'purchase-requests/r1/create-order')).toHaveLength(0);
    await user.click(
      within(dialog).getByRole('button', { name: L.actions.convert }),
    );
    await waitFor(
      () =>
        expect(calls('POST', 'purchase-requests/r1/create-order')).toHaveLength(
          1,
        ),
      WAIT,
    );
    await waitFor(
      () =>
        expect(screen.getByTestId('location')).toHaveTextContent(
          '/purchase-orders/o2',
        ),
      WAIT,
    );
    expect(view.toasts()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'success' }),
      ]),
    );
  });

  it('详情有审批单时「打开审批单」带来源参数返回原单', async () => {
    handlers = {
      ...handlers,
      'GET purchase-requests/r1': () => rawRequest({ approvalId: 'a1' }),
    };
    await renderAt('/purchase-requests/r1', buyer);

    expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    expect(
      await screen.findByRole('link', { name: L.actions.openApproval }, WAIT),
    ).toHaveAttribute(
      'href',
      '/approvals/a1?from=purchaseRequests&fromId=r1',
    );
  });

  it('只读会话不画新建、编辑、提交、作废与转采购订单', async () => {
    await renderAt('/purchase-requests/r1', reader);

    expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: L.actions.edit }) ??
        screen.queryByRole('link', { name: L.actions.edit }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: L.actions.submit }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: L.actions.void }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: L.actions.convert }),
    ).not.toBeInTheDocument();
  });

  // SIMU-F10：请购单转采购订单后，详情页要有与订单详情同一套的操作记录区，
  // 服务端已记的「转为采购订单 …」一行在请购单这一侧也能看到。
  it('详情挂操作记录区：只调这张单自己的操作记录端点', async () => {
    handlers = {
      ...handlers,
      'GET operation-logs/doc/purchaseRequests/r1': () =>
        page({
          id: 'log1',
          at: '2026-11-27T09:00:00.000Z',
          actor: { actorId: 'u9', actorName: 'Sample Buyer' },
          docType: 'purchaseRequests',
          docId: 'r1',
          docNo: 'QG-20261127-0001',
          action: 'convert',
          changeSummary: {
            changed: [{ field: 'status', before: 'approved', after: 'converted' }],
          },
          reason: '转为采购订单 CG-20261127-0009',
          requestId: 'req-1',
        }),
    };
    await renderAt('/purchase-requests/r1', reader);

    expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    expect(await screen.findByText(enUS.operationLog.tab, {}, WAIT)).toBeVisible();
    expect(
      await screen.findByText('转为采购订单 CG-20261127-0009', {}, WAIT),
    ).toBeVisible();
    // 页面只调这一个端点：分页参数与面板默认一致，没有别的 operation-logs 调用。
    const oplogCalls = api.mock.calls
      .map(([call]) => call)
      .filter((call) => call.path.startsWith('operation-logs'));
    expect(oplogCalls).toHaveLength(1);
    expect(oplogCalls[0]).toMatchObject({
      method: 'GET',
      path: 'operation-logs/doc/purchaseRequests/r1',
      query: { page: '1', pageSize: '20' },
    });
  });

  it('操作记录端点 404 时只留一句说明，不渲染任何记录内容', async () => {
    handlers = {
      ...handlers,
      'GET operation-logs/doc/purchaseRequests/r1': () => notFound(),
    };
    await renderAt('/purchase-requests/r1', reader);

    expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    expect(
      await screen.findByText(enUS.operationLog.notFound, {}, WAIT),
    ).toBeVisible();
    expect(screen.queryByText(/转为采购订单/u)).not.toBeInTheDocument();
  });

  it('staff 会话读得到旧单，但列表不画「新建请购单」入口', async () => {
    await renderAt('/purchase-requests', staff);

    // 先等到列表真的渲染出数据，再断言入口不存在。
    expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: L.actions.new })).not.toBeInTheDocument();
  });

  it('gives the cancel button on the new page an icon', async () => {
    // 2026-11-29 界面检查：别的表单的「取消」都是图标加名称，请购新建页漏了。
    await renderAt('/purchase-requests/new', writer);
    const cancel = await screen.findByRole('button', { name: L.actions.cancel }, WAIT);
    expect(cancel.querySelector('svg')).not.toBeNull();
  });

  it('列表显示需求日期列；空值画横线', async () => {
    handlers = {
      ...handlers,
      'GET purchase-requests': () => page(listRow({ requiredDate: null })),
    };
    await renderAt('/purchase-requests', writer);
    expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByText(L.fields.requiredDate)).toBeVisible();
    // 空需求日期的行画 —，不把字面 null 放上屏。
    expect(screen.queryByText('null')).not.toBeInTheDocument();
  });

  it('详情显示需求日期', async () => {
    handlers = {
      ...handlers,
      'GET purchase-requests/r1': () => rawRequest({ requiredDate: '2026-12-29' }),
    };
    await renderAt('/purchase-requests/r1', writer);
    expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    // 详情是列表的子路由，列表表头也在 DOM 里：按 dt 找详情字段再查值。
    const label = screen.getAllByText(L.fields.requiredDate)
      .find((element) => element.tagName === 'DT');
    expect(label).toBeDefined();
    expect(label!.nextElementSibling).toHaveTextContent('2026-12-29');
  });

  it('新建请购单的需求日期为空可填，提交带 requiredDate', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST purchase-requests': (call) => {
        stored.created = call.json;
        stored.request = rawRequest({
          id: 'r9', docNo: 'QG-20261127-0011', ...(call.json as Raw),
          department: DEPARTMENT,
          requester: { userId: PERSON.userId, name: PERSON.name },
          projectLabel: PROJECT.name,
          status: 'draft', totalQty: 10, estimatedTotal: 50, lines: [], files: [],
        });
        return stored.request;
      },
      'GET purchase-requests/r9': () => stored.request,
      'POST purchase-requests/r9/lines': () => stored.request,
    };
    await renderAt('/purchase-requests/new', writer);
    const requiredDate = await screen.findByLabelText(
      new RegExp(L.fields.requiredDate, 'u'),
      {},
      WAIT,
    );
    expect(requiredDate).toHaveValue('');
    await choose(user, L.fields.department, DEPARTMENT.name);
    await choosePerson(user, L.fields.requester, 'Sample', 'Sample Requester · Sample Planning Dept');
    await user.click(await screen.findByRole('button', { name: L.actions.addLine }, WAIT));
    await choose(user, L.fields.itemLine.replace('{{n}}', '1'), `${ITEM_A.code} ${ITEM_A.name}`);
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.qtyLine.replace('{{n}}', '1') }, WAIT),
      '10',
    );
    fireEvent.change(requiredDate, { target: { value: '2026-12-29' } });
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));
    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created).toMatchObject({ requiredDate: '2026-12-29' });
  });

  it('编辑请购单可改需求日期，请求体带新值', async () => {
    const user = userEvent.setup();
    const patched: Raw[] = [];
    let current = rawRequest({ requiredDate: '2026-12-29' });
    handlers = {
      ...handlers,
      'GET purchase-requests/r1': () => current,
      'PATCH purchase-requests/r1': (call) => {
        patched.push({ ...(call.json as Raw) });
        current = rawRequest({ ...(call.json as Raw), requiredDate: current.requiredDate });
        return current;
      },
      'POST purchase-requests/r1/lines': () => current,
    };
    await renderAt('/purchase-requests/r1/edit', writer);
    const requiredDate = await screen.findByLabelText(
      new RegExp(L.fields.requiredDate, 'u'),
      {},
      WAIT,
    );
    expect(requiredDate).toHaveValue('2026-12-29');
    fireEvent.change(requiredDate, { target: { value: '2026-12-30' } });
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));
    await waitFor(() => expect(patched).toHaveLength(1), WAIT);
    expect(patched[0]).toMatchObject({ requiredDate: '2026-12-30' });
  });
});

describe('R-021 请购单校验定位与明细卡列名（r9 片 B）', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('保存被本地校验拦住：滚到第一个出错字段并聚焦、标 aria-invalid；补齐后旧错清除', async () => {
    const scroll = vi.fn();
    const proto = HTMLElement.prototype as { scrollIntoView?: unknown };
    const previous = proto.scrollIntoView;
    proto.scrollIntoView = scroll;
    try {
      const user = userEvent.setup();
      await renderAt('/purchase-requests/new', writer);
      await user.click(
        await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT),
      );
      const message = L.errors.departmentRequired;
      await screen.findByText(message, {}, WAIT);
      await waitFor(() => {
        const department = screen.getByRole('combobox', { name: L.fields.department });
        expect(department).toHaveFocus();
        expect(department).toHaveAttribute('aria-invalid', 'true');
        const described = (department.getAttribute('aria-describedby') ?? '')
          .split(/\s+/u)
          .filter(Boolean);
        expect(
          described.some((id) =>
            document.getElementById(id)?.textContent?.includes(message),
          ),
        ).toBe(true);
        expect(scroll).toHaveBeenCalledWith(
          expect.objectContaining({ block: 'center' }),
        );
      }, WAIT);
      expect(calls('POST', 'purchase-requests')).toHaveLength(0);

      await choose(user, L.fields.department, DEPARTMENT.name);
      await waitFor(() => {
        expect(screen.queryByText(message)).not.toBeInTheDocument();
        expect(
          screen.getByRole('combobox', { name: L.fields.department }),
        ).not.toHaveAttribute('aria-invalid', 'true');
      }, WAIT);
    } finally {
      if (previous === undefined) delete proto.scrollIntoView;
      else proto.scrollIntoView = previous;
    }
  });

  it('详情明细卡给请购数量与空的预计单价 / 预计金额都带列名', async () => {
    handlers = {
      ...handlers,
      'GET purchase-requests/r1': () => rawRequest({
        lines: [{
          id: 'l1',
          itemId: ITEM_A.id,
          qty: 10,
          expectedPrice: null,
          expectedAmount: null,
          item: {
            id: ITEM_A.id,
            code: ITEM_A.code,
            name: ITEM_A.name,
            spec: null,
            unitCode: ITEM_A.unitCode,
          },
        }],
      }),
    };
    viewport(375);
    await renderAt('/purchase-requests/r1', writer);
    expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    await waitFor(
      () => expect(
        document.querySelector('[data-slot="data-table-card-body"]'),
      ).not.toBeNull(),
      WAIT,
    );
    const card = document.querySelector(
      '[data-slot="data-table-card-body"]',
    ) as HTMLElement;
    expect(within(card).getByText(L.fields.qty).parentElement).toHaveTextContent('10');
    expect(within(card).getByText(L.fields.expectedPrice).parentElement)
      .toHaveTextContent('—');
    expect(within(card).getByText(L.fields.expectedAmount).parentElement)
      .toHaveTextContent('—');
  });

  it('新建表单明细卡给请购数量、预计单价与空的预计金额都带列名', async () => {
    viewport(375);
    const user = userEvent.setup();
    await renderAt('/purchase-requests/new', writer);
    await user.click(
      await screen.findByRole('button', { name: L.actions.addLine }, WAIT),
    );
    await waitFor(
      () => expect(
        document.querySelector('[data-slot="data-table-card-body"]'),
      ).not.toBeNull(),
      WAIT,
    );
    const card = document.querySelector(
      '[data-slot="data-table-card-body"]',
    ) as HTMLElement;
    expect(within(card).getByText(L.fields.qty)).toBeVisible();
    expect(within(card).getByText(L.fields.expectedPrice)).toBeVisible();
    expect(within(card).getByText(L.fields.expectedAmount)).toBeVisible();
  });
});
