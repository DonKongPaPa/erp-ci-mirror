import { apiClientToken, ApiClientError } from '@nocobase/app-client';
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

import enUS from '../../client/locales/en-US.js';
import ShortageDetailPage from '../../client/pages/material-shortages/detail.js';
import ShortagesPage from '../../client/pages/material-shortages/index.js';
import { MaterialShortagesClient } from '../../client/pages/material-shortages/client.js';
import ShortageNewPage from '../../client/pages/material-shortages/new.js';
import {
  SHORTAGE_RULES,
  type ShortageRuleReason,
} from '../../client/pages/material-shortages/rules.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-019 波 3 加片二（W3-5）的缺料查询页面：真实 hook 与路由容器，只把 HTTP 换成夹具。
 * 断言照设计：列表/空态、加减行与重算请求体、缺口高亮与勾选、转请购请求体与确认、
 * 非草稿不可改、20 行上限、规则码中文化、没权限不发请求。数据全部编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-29T08:00:00.000Z';
const DOC = 'QL-20260315-0001';
const L = enUS.materialShortages;
const notFound = () => new Response(null, { status: 404 });
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});
type Raw = Record<string, unknown>;

const PRODUCT = {
  id: 'p1',
  code: 'P001',
  name: 'Sample Product',
  spec: null,
  itemType: 'product',
  categoryCode: null,
  unitCode: 'PCS',
  status: 'active',
};
const STEEL = {
  id: 'i1', code: 'M001', name: 'Sample Steel', spec: 'D10',
  itemType: 'material', unitCode: 'KG', status: 'active',
};
const BOLT = {
  id: 'i2', code: 'M002', name: 'Sample Bolt', spec: null,
  itemType: 'material', unitCode: 'PCS', status: 'active',
};
const WASHER = {
  id: 'i3', code: 'M003', name: 'Sample Washer', spec: null,
  itemType: 'material', unitCode: 'PCS', status: 'active',
};
const brief = (item: Raw) => ({
  id: item.id,
  code: item.code,
  name: item.name,
  spec: item.spec,
  unitCode: item.unitCode,
});

const summary = (overrides: Raw = {}): Raw => ({
  id: 'q1',
  docNo: DOC,
  queryDate: '2026-03-15',
  status: 'draft',
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
const productRow = (overrides: Raw = {}): Raw => ({
  id: 'pr1',
  productId: PRODUCT.id,
  sets: 2,
  lockedBomId: 'b1',
  lockedBomVersion: 'A',
  item: brief(PRODUCT),
  ...overrides,
});
const line = (overrides: Raw = {}): Raw => ({
  id: 'l1',
  productRowId: 'pr1',
  itemId: STEEL.id,
  sets: 2,
  demandQty: 6,
  onHandQty: 4,
  shortageQty: 2,
  selected: true,
  purchaseRequestId: null,
  item: brief(STEEL),
  ...overrides,
});
const detail = (overrides: Raw = {}): Raw => ({
  ...summary(),
  products: [productRow()],
  lines: [line()],
  ...overrides,
});

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const planner: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('materialShortages', ['view', 'create', 'update', 'convert', 'void']),
    grant('items', ['view']),
  ],
};
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('materialShortages', ['view']), grant('items', ['view'])],
};
/** 发起范围收窄后的 staff：能记缺料、看缺料，但没有 convert。 */
const staff: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('materialShortages', ['view', 'create', 'update', 'void']),
    grant('items', ['view']),
  ],
};
const nobody: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('items', ['view'])],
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

async function renderAt(route: string, grants: AuthorizationSnapshot = admin) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/material-shortages' element={<ShortagesPage />}>
          <Route path='new' element={<ShortageNewPage />} />
          <Route path=':shortageId' element={<ShortageDetailPage />} />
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
    'GET material-shortages': () => page(summary()),
    'GET material-shortages/q1': () => detail(),
    'GET items': () => page(PRODUCT),
    'GET department-options': () =>
      page({ id: 'd1', name: 'Planning department' }),
  };
});

describe('缺料查询页面（R-019 W3-5）', () => {
  it('空列表写清下一步并给新建入口；有行时显示单号、日期、状态与创建人列', async () => {
    handlers = { ...handlers, 'GET material-shortages': () => page() };
    await renderAt('/material-shortages', planner);
    expect(await screen.findByText(L.empty, {}, WAIT)).toBeVisible();
    expect(
      screen.getAllByRole('button', { name: L.actions.new }).length,
    ).toBeGreaterThan(0);
    expect(calls('GET', 'material-shortages').at(-1)?.query).toMatchObject({
      page: '1',
      pageSize: '20',
    });

    handlers = {
      ...handlers,
      'GET material-shortages': () =>
        page(summary(), summary({ id: 'q2', docNo: 'QL-20260315-0002', status: 'converted' })),
    };
    await renderAt('/material-shortages', planner);
    expect(await screen.findByText(DOC, {}, WAIT)).toBeVisible();
    expect(screen.getAllByText('2026-03-15').length).toBeGreaterThan(0);
    expect(screen.getAllByText(L.status.draft).length).toBeGreaterThan(0);
    expect(
      screen.getAllByRole('columnheader', { name: L.columns.creator }).length,
    ).toBeGreaterThan(0);
  });

  it('作废先弹确认，标题点名单号，确认后才发 void 请求', async () => {
    const user = userEvent.setup();
    await renderAt('/material-shortages', planner);
    expect(await screen.findByText(DOC, {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: L.actionsFor.replace('{{name}}', DOC) }, WAIT),
    );
    await user.click(await screen.findByRole('menuitem', { name: L.actions.void }, WAIT));
    const dialog = await screen.findByRole('dialog', {
      name: `Void ${DOC}?`,
    }, WAIT);
    expect(dialog).toBeInTheDocument();
    expect(calls('POST', `material-shortages/q1/void`)).toHaveLength(0);
    await user.click(within(dialog).getByTestId('void-reason-quick-typo'));
    await user.click(within(dialog).getByTestId('void-reason-confirm'));
    await waitFor(
      () => expect(calls('POST', 'material-shortages/q1/void')).toHaveLength(1),
      WAIT,
    );
    expect(calls('POST', 'material-shortages/q1/void')[0]?.json).toEqual({
      reason: enUS.voidReason.quick.typo,
    });
  });

  it('新建页加行减行，「重新计算」按成品与组数发建单请求', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST material-shortages': (call) => {
        stored.created = call.json;
        return detail();
      },
    };
    await renderAt('/material-shortages/new', planner);
    await choose(user, L.fields.product.replace('{{row}}', '1'), `${PRODUCT.code} ${PRODUCT.name}`);
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.sets.replace('{{row}}', '1') }, WAIT),
      '2',
    );
    await user.click(await screen.findByRole('button', { name: L.actions.addLine }, WAIT));
    await choose(user, L.fields.product.replace('{{row}}', '2'), `${PRODUCT.code} ${PRODUCT.name}`);
    await user.click(
      await screen.findByRole('button', { name: L.actions.removeLine.replace('{{row}}', '2') }, WAIT),
    );
    await user.click(await screen.findByRole('button', { name: L.actions.recalculate }, WAIT));

    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created).toEqual({ products: [{ productId: PRODUCT.id, sets: 2 }] });
    expect(stored.created).not.toHaveProperty('status');
    expect(stored.created).not.toHaveProperty('docNo');
  });

  it('详情的成品下拉显示单据自带的名字，成品不在已加载选项里也不显示原始 ID', async () => {
    // 选项端点只回另一页的成品；详情里的成品只能靠单据自带的物料摘要取名字。
    handlers = {
      ...handlers,
      'GET items': () =>
        page({ ...PRODUCT, id: 'p-other', code: 'P999', name: 'Other product' }),
    };
    await renderAt('/material-shortages/q1', planner);
    const combo = await screen.findByRole(
      'combobox',
      { name: L.fields.product.replace('{{row}}', '1') },
      WAIT,
    );
    expect(combo).toHaveTextContent('P001 Sample Product');
    expect(combo).not.toHaveTextContent('p1');
  });

  it('草稿详情的「重新计算」只 PATCH 已有草稿，不另建单', async () => {
    const user = userEvent.setup();
    const patches: unknown[] = [];
    handlers = {
      ...handlers,
      'PATCH material-shortages/q1': (call) => {
        patches.push(call.json);
        return detail();
      },
    };
    await renderAt('/material-shortages/q1', planner);
    expect(await screen.findByText(DOC, {}, WAIT)).toBeVisible();

    const button = await screen.findByRole(
      'button',
      { name: L.actions.recalculate },
      WAIT,
    );
    await user.click(button);
    await waitFor(() => expect(patches).toHaveLength(1), WAIT);
    await waitFor(
      () =>
        expect(
          screen.getByRole('button', { name: L.actions.recalculate }),
        ).toBeEnabled(),
      WAIT,
    );
    await user.click(screen.getByRole('button', { name: L.actions.recalculate }));
    await waitFor(() => expect(patches).toHaveLength(2), WAIT);

    expect(patches[0]).toEqual({
      products: [{ id: 'pr1', productId: PRODUCT.id, sets: 2 }],
    });
    expect(calls('POST', 'material-shortages')).toHaveLength(0);
    expect(screen.getByText(DOC)).toBeVisible();
  });

  it('新建页：重算按钮未填完也可见禁用、无假加载；请求在途禁用可见并有说明，返回后出结果', async () => {
    const user = userEvent.setup();
    let release!: (value: unknown) => void;
    const held = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    handlers = { ...handlers, 'POST material-shortages': () => held };
    try {
      await renderAt('/material-shortages/new', planner);

      // 没选成品之前按钮就应该在页面上（禁用），结果区也不是无请求的「加载中」。
      const idle = await screen.findByRole('button', { name: L.actions.recalculate }, WAIT);
      expect(idle).toBeVisible();
      expect(idle).toBeDisabled();
      expect(await screen.findByText(L.resultHint, {}, WAIT)).toBeVisible();
      expect(screen.queryByRole('status', { name: '加载中' })).toBeNull();

      await choose(user, L.fields.product.replace('{{row}}', '1'), `${PRODUCT.code} ${PRODUCT.name}`);
      await user.type(
        await screen.findByRole('textbox', { name: L.fields.sets.replace('{{row}}', '1') }, WAIT),
        '88',
      );
      await user.click(idle);
      await waitFor(
        () => expect(calls('POST', 'material-shortages')).toHaveLength(1),
        WAIT,
      );

      const during = await screen.findByRole('button', { name: L.actions.recalculate }, WAIT);
      expect(during).toBeVisible();
      expect(during).toBeDisabled();
      expect(await screen.findByText(L.progress.calculating, {}, WAIT)).toBeVisible();
      expect(screen.queryByTestId('shortage-line')).toBeNull();

      release(detail());
      const table = await screen.findByTestId('shortage-table', {}, WAIT);
      expect(within(table).getAllByTestId('shortage-line')).toHaveLength(1);
    } finally {
      release(detail());
    }
  });

  it('结果表：缺口大于零的行高亮且可勾选，缺料为零不可勾，已转出显示请购单链接', async () => {
    handlers = {
      ...handlers,
      'GET material-shortages/q1': () =>
        detail({
          lines: [
            line(),
            line({
              id: 'l2',
              productRowId: 'pr1',
              itemId: BOLT.id,
              item: brief(BOLT),
              sets: 1,
              demandQty: 1,
              onHandQty: 1,
              shortageQty: 0,
            }),
            line({
              id: 'l3',
              itemId: WASHER.id,
              item: brief(WASHER),
              shortageQty: 3,
              selected: false,
              purchaseRequestId: 'pr1',
            }),
          ],
        }),
    };
    await renderAt('/material-shortages/q1', planner);
    expect(await screen.findByText(DOC, {}, WAIT)).toBeVisible();

    const table = within(await screen.findByTestId('shortage-table', {}, WAIT));
    const rows = await table.findAllByTestId('shortage-line');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveClass('bg-destructive/10');
    expect(rows[1]).not.toHaveClass('bg-destructive/10');
    const boxes = table.getAllByRole('checkbox', { name: L.fields.selectLine });
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toBeEnabled();
    expect(table.getAllByText('6.0000').length).toBeGreaterThan(0);
    expect(table.getAllByText('4.0000').length).toBeGreaterThan(0);
    expect(
      table.getByRole('link', { name: L.fields.purchaseRequest }),
    ).toHaveAttribute('href', expect.stringContaining('/purchase-requests/pr1'));
    expect(screen.getAllByTestId('shortage-card')).toHaveLength(3);
  });

  it('staff 会话仍可新建缺料单，列表给新建入口', async () => {
    await renderAt('/material-shortages', staff);
    expect(await screen.findByText(DOC, {}, WAIT)).toBeVisible();
    expect(
      screen.getAllByRole('button', { name: L.actions.new }).length,
    ).toBeGreaterThan(0);
  });

  it('staff 会话的缺料详情不画「转请购」按钮', async () => {
    await renderAt('/material-shortages/q1', staff);
    // 先等到单据真的渲染出来，再断言按钮不存在。
    expect(await screen.findByText(DOC, {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: L.actions.convert })).not.toBeInTheDocument();
  });

  it('转请购：勾选行写进 PATCH、部门写进 convert 请求体，确认框点名单号', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'GET material-shortages/q1': () =>
        detail({ lines: [line({ selected: false })] }),
      'PATCH material-shortages/q1': (call) => {
        stored.patch = call.json;
        return detail();
      },
      'POST material-shortages/q1/convert': (call) => {
        stored.convert = call.json;
        return { shortageQueryId: 'q1', purchaseRequestIds: ['pr1'] };
      },
    };
    await renderAt('/material-shortages/q1', planner);
    expect(await screen.findByText(DOC, {}, WAIT)).toBeVisible();
    const table = within(await screen.findByTestId('shortage-table', {}, WAIT));
    await user.click(
      await table.findByRole('checkbox', { name: L.fields.selectLine }, WAIT),
    );
    await choose(user, L.fields.department, 'Planning department');
    await user.click(await screen.findByRole('button', { name: L.actions.convert }, WAIT));
    const dialog = await screen.findByRole('alertdialog', {
      name: L.convertTitle.replace('{{name}}', DOC),
    }, WAIT);
    expect(calls('POST', 'material-shortages/q1/convert')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: L.actions.convert }));
    await waitFor(() => expect(stored.convert).toBeDefined(), WAIT);
    expect(stored.convert).toEqual({ departmentId: 'd1' });
    expect(stored.patch).toEqual({ selectedLineIds: ['l1'] });
  });

  it.each(['converted', 'void'] as const)(
    '非草稿（%s）不可改、不可再转，页面确实读到了单据',
    async (status) => {
      handlers = {
        ...handlers,
        'GET material-shortages/q1': () => detail({ status }),
      };
      await renderAt('/material-shortages/q1', planner);
      expect(await screen.findByText(L.status[status], {}, WAIT)).toBeVisible();
      expect(screen.queryByRole('button', { name: L.actions.recalculate })).toBeNull();
      expect(screen.queryByRole('button', { name: L.actions.addLine })).toBeNull();
      expect(screen.queryByRole('checkbox', { name: L.fields.selectLine })).toBeNull();
      expect(screen.queryByRole('button', { name: L.actions.convert })).toBeNull();
      expect(calls('GET', 'material-shortages/q1')).toHaveLength(1);
    },
  );

  it('草稿上表最多 20 个成品行，满了加行按钮禁用', async () => {
    handlers = {
      ...handlers,
      'GET material-shortages/q1': () =>
        detail({
          products: Array.from({ length: 20 }, (_, index) =>
            productRow({ id: `pr${index + 1}` }),
          ),
        }),
    };
    await renderAt('/material-shortages/q1', planner);
    expect(await screen.findByText(L.hints.maxRows, {}, WAIT)).toBeVisible();
    await waitFor(
      () => expect(screen.getByRole('button', { name: L.actions.addLine })).toBeDisabled(),
      WAIT,
    );
  });

  it('规则码逐条映射中文，界面不出现内部码；服务端拒绝时显示映射后的话', async () => {
    const codes = Object.keys(SHORTAGE_RULES) as ShortageRuleReason[];
    expect(codes).toEqual([
      'SHORTAGE_INVALID_INPUT',
      'SHORTAGE_NOT_FOUND',
      'SHORTAGE_NOT_DRAFT',
      'SHORTAGE_CONVERTED',
      'SHORTAGE_TOO_MANY_PRODUCTS',
      'SHORTAGE_BOM_NOT_EFFECTIVE',
      'BOM_CYCLE',
      'SHORTAGE_NO_SELECTED',
      'SHORTAGE_DEPARTMENT_INVALID',
      'SHORTAGE_PRODUCT_INVALID',
      'SHORTAGE_CONVERT_FAILED',
    ]);
    for (const reason of codes) {
      const message = L.rules[SHORTAGE_RULES[reason]] as string;
      expect(message?.length).toBeGreaterThan(0);
      expect(message).not.toContain(reason);
    }

    const user = userEvent.setup();
    const rejected = vi.spyOn(MaterialShortagesClient.prototype, 'create')
      .mockRejectedValue(new ApiClientError('server rejected', {
        status: 422,
        reason: 'SHORTAGE_BOM_NOT_EFFECTIVE',
        method: 'POST',
        url: '/api/material-shortages',
      }));
    try {
      await renderAt('/material-shortages/new', planner);
      await choose(user, L.fields.product.replace('{{row}}', '1'), `${PRODUCT.code} ${PRODUCT.name}`);
      await user.type(
        await screen.findByRole('textbox', { name: L.fields.sets.replace('{{row}}', '1') }, WAIT),
        '2',
      );
      await user.click(await screen.findByRole('button', { name: L.actions.recalculate }, WAIT));
      const alerts = await screen.findAllByRole('alert', {}, WAIT);
      expect(
        alerts.some((alert) =>
          (alert.textContent ?? '').includes(L.rules.bomNotEffective as string),
        ),
      ).toBe(true);
      for (const alert of alerts)
        expect(alert).not.toHaveTextContent('SHORTAGE_BOM_NOT_EFFECTIVE');
    } finally {
      rejected.mockRestore();
    }
  });

  it('没有业务动作的人不发取数请求，也看不到新建入口；只读的人没有写入口', async () => {
    await renderAt('/material-shortages', nobody);
    // 先等到「无权访问」稳定出现，再断言没有请求和入口；否则请求还没发出来就会误判为绿。
    expect(await screen.findByText('Access denied', {}, WAIT)).toBeVisible();
    expect(calls('GET', 'material-shortages')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: L.actions.new })).toBeNull();

    await renderAt('/material-shortages', viewer);
    expect(await screen.findByText(DOC, {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: L.actions.new })).toBeNull();
    expect(screen.queryByRole('button', { name: L.actionsFor.replace('{{name}}', DOC) })).toBeNull();
  });
});
