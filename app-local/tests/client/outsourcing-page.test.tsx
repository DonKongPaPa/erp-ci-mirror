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
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { z } from 'zod';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import OutsourcingDetailPage from '../../client/pages/outsourcing-orders/detail.js';
import OutsourcingEditPage from '../../client/pages/outsourcing-orders/edit.js';
import OutsourcingListPage from '../../client/pages/outsourcing-orders/index.js';
import OutsourcingNewPage from '../../client/pages/outsourcing-orders/new.js';
import {
  CreateOutsourceBody,
  OutsourceSchema,
} from '../../server/routes/outsourcing-schemas.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-094 整单委外页面：真实 hook 与路由容器，HTTP 换成夹具；夹具形状照服务端 schemas 拼，
 * 不在测试里复刻服务端的校验逻辑。数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const AT = '2026-11-29T08:00:00.000Z';
const L = enUS.outsourcing;
const notFound = () => new Response(null, { status: 404 });
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

type Order = z.infer<typeof OutsourceSchema>;
const ITEM = {
  id: 'i1',
  code: 'M2611290001',
  name: 'Sample steel sheet',
  itemType: 'material',
  unitCode: 'KG',
  status: 'active',
};
const WAREHOUSE = {
  id: 'w1',
  code: 'WH01',
  name: 'Sample main warehouse',
  status: 'active',
};
const PARTNER = {
  id: 'p1',
  code: 'SUP01',
  name: 'Sample supplier',
  status: 'active',
};

function rawOrder(overrides: Partial<Order> = {}): Order {
  const line = {
    id: 'l1',
    orderId: 'o1',
    itemId: ITEM.id,
    batchNo: '',
    productionDate: null,
    expiryDate: null,
    qty: 12,
    note: null,
    item: ITEM,
  };
  return {
    id: 'o1',
    docNo: 'WW-20261129-0001',
    recordDate: '2026-11-29',
    sourceWarehouseId: WAREHOUSE.id,
    targetWarehouseId: 'w2',
    partnerId: PARTNER.id,
    status: 'draft',
    remark: 'Sample remark',
    createdAt: AT,
    updatedAt: AT,
    partner: { ...PARTNER },
    sourceWarehouse: { ...WAREHOUSE },
    targetWarehouse: { id: 'w2', name: 'Sample finished goods warehouse' },
    productLines: [{ ...line, id: 'pl1' }],
    materialLines: [{ ...line, id: 'ml1' }],
    processingFee: 1000,
    ...overrides,
  };
}
/** 列表端点按服务端 reader 的形状不回两区明细、也不回加工费。 */
function listRow(overrides: Partial<Order> = {}): Record<string, unknown> {
  const { productLines: _p, materialLines: _m, processingFee: _f, ...rest } =
    rawOrder(overrides);
  return rest;
}

const grant = (id: string, actions: readonly string[]) => ({
  resource: { type: 'composite', id },
  actions: [...actions],
});
/** 计划经理：建、改、完成，没有作废与加工费窄读。 */
const planner: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('outsourcingOrders', ['view', 'create', 'update', 'complete']),
  ],
};
/** 仓管：可读、可作废，不建单、不完成。 */
const warehouse: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('outsourcingOrders', ['view', 'void'])],
};
/** 采购：只读，没有完成、作废与加工费窄读。 */
const purchase: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('outsourcingOrders', ['view'])],
};
/** 财务：只读加工费。 */
const finance: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('outsourcingOrders', ['view', 'feeView'])],
};
/** 财务式建单人：既有建单权，又有加工费窄读，用来验字段出现。 */
const feeCreator: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('outsourcingOrders', ['view', 'create', 'feeView'])],
};
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };

let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const key = `${call.method} ${call.path.split('?')[0]}`;
  const handler = handlers[key];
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
        <Route path='/outsourcing-orders' element={<OutsourcingListPage />}>
          <Route path='new' element={<OutsourcingNewPage />} />
          <Route path=':orderId' element={<OutsourcingDetailPage />}>
            <Route path='edit' element={<OutsourcingEditPage />} />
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

async function choose(
  user: ReturnType<typeof userEvent.setup>,
  name: string | RegExp,
  option: string,
): Promise<void> {
  await user.click(await screen.findByRole('combobox', { name }, WAIT));
  await user.click(await screen.findByRole('option', { name: option }, WAIT));
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET items': () => page(ITEM),
    'GET warehouses': () =>
      page(
        WAREHOUSE,
        {
          id: 'w2',
          code: 'WH02',
          name: 'Sample finished goods warehouse',
          status: 'active',
        },
      ),
    'GET suppliers/options': () => page(PARTNER),
    'GET outsourcing-orders': () =>
      page(
        listRow({ id: 'o1', status: 'draft', docNo: 'WW-20261129-0001' }),
        listRow({ id: 'o2', status: 'issued', docNo: 'WW-20261129-0002' }),
        listRow({ id: 'o3', status: 'completed', docNo: 'WW-20261129-0003' }),
        listRow({ id: 'o4', status: 'void', docNo: 'WW-20261129-0004' }),
      ),
    'GET outsourcing-orders/o1': () => rawOrder(),
    'GET outsourcing-orders/o2': () => rawOrder({ id: 'o2', status: 'issued' }),
    'GET stock-docs': () =>
      page({
        id: 'sd1',
        docNo: 'CK-20261129-0001',
        docType: 'out',
        reason: 'other_out',
        status: 'draft',
        sourceType: 'outsourcingOrder',
        sourceId: 'o1',
      }),
    'POST outsourcing-orders': () => rawOrder(),
  };
});

describe('R-094 委外加工单页面', () => {
  // 放在本文件第一条：Base UI 的受控/非受控警告每条消息只打一次，
  // 必须让本用例先触发，才能断言「选择供应商时没有 console.error」。
  it('新建委外单选供应商不会把 Select 从非受控切成受控', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const user = userEvent.setup();
      await renderAt('/outsourcing-orders/new', admin);
      expect(await screen.findByTestId('outsourcing-form', {}, WAIT)).toBeInTheDocument();

      const partner = await screen.findByRole('combobox', { name: L.fields.partner }, WAIT);
      await user.click(partner);
      await user.click(await screen.findByRole('option', { name: PARTNER.name }, WAIT));
      // 等到选择真的落到表单上，空断言才有意义。
      await waitFor(() => expect(partner.textContent).toContain(PARTNER.name), WAIT);

      const messages = errors.mock.calls
        .map((args) => args.map((arg) => String(arg)).join(' '))
        .join('\n');
      expect(messages).not.toContain('uncontrolled value state');
    } finally {
      errors.mockRestore();
    }
  });

  it('数量框带单位与步长、负号与超小数位被拦，加工费显示千分位', async () => {
    const user = userEvent.setup();
    await renderAt('/outsourcing-orders/new', admin);
    expect(await screen.findByTestId('outsourcing-form', {}, WAIT)).toBeInTheDocument();

    const recordDate = await screen.findByLabelText(L.fields.recordDate);
    await user.clear(recordDate);
    await user.type(recordDate, '2026-11-29');
    await choose(user, L.fields.partner, PARTNER.name);
    await choose(user, L.fields.sourceWarehouse, WAREHOUSE.name);
    await choose(user, L.fields.targetWarehouse, 'Sample finished goods warehouse');

    await user.click(
      await screen.findByRole('button', { name: L.lines.addProduct }, WAIT),
    );
    const productItem = (
      await screen.findAllByRole('combobox', { name: L.fields.item }, WAIT)
    )[0];
    await user.click(productItem);
    await user.click(
      await screen.findByRole('option', { name: `${ITEM.code} ${ITEM.name}` }, WAIT),
    );

    const qty = async () => (await screen.findAllByLabelText(L.fields.qty))[0];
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
    await user.click(
      await screen.findByRole('button', { name: L.actions.create }, WAIT),
    );
    expect(await screen.findByText(L.errors.qtyPositive, {}, WAIT)).toBeVisible();
    expect(
      api.mock.calls.some(([call]) => call.method === 'POST' && call.path === 'outsourcing-orders'),
    ).toBe(false);

    const fee = await screen.findByLabelText(L.fields.processingFee);
    fireEvent.change(fee, { target: { value: '1234567.5' } });
    fireEvent.blur(fee);
    expect(fee).toHaveValue('1,234,567.50');

    await user.click(
      await screen.findByRole('button', { name: L.lines.addMaterial }, WAIT),
    );
    const materialItem = (
      await screen.findAllByRole('combobox', { name: L.fields.item }, WAIT)
    )[1];
    await user.click(materialItem);
    await user.click(
      await screen.findByRole('option', { name: `${ITEM.code} ${ITEM.name}` }, WAIT),
    );
    fireEvent.change((await screen.findAllByLabelText(L.fields.qty))[1], {
      target: { value: '8' },
    });

    fireEvent.change(await qty(), { target: { value: '12' } });
    await user.click(await screen.findByRole('button', { name: L.actions.create }));
    await waitFor(() => {
      expect(
        api.mock.calls.some(([call]) => call.method === 'POST' && call.path === 'outsourcing-orders'),
      ).toBe(true);
    }, WAIT);
    const submitted = api.mock.calls
      .map(([call]) => call)
      .find((call) => call.method === 'POST' && call.path === 'outsourcing-orders')!;
    expect(submitted.json.productLines[0].qty).toBe(12);
    expect(submitted.json.processingFee).toBe(1234567.5);
  });

  it('列表显示四种状态的中文徽标，且不出现加工费', async () => {
    await renderAt('/outsourcing-orders', planner);

    // 等到稳定态：四张单的第一张链接出现后才断言同屏的徽标。
    expect(
      await screen.findByRole('link', { name: 'WW-20261129-0001' }, WAIT),
    ).toBeInTheDocument();
    for (const label of [
      L.status.draft,
      L.status.issued,
      L.status.completed,
      L.status.void,
    ])
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    expect(screen.queryByText(L.fields.processingFee)).toBeNull();
  });

  it('有建单权但没有 feeView 的会话不出现加工费字段', async () => {
    await renderAt('/outsourcing-orders/new', planner);
    expect(await screen.findByTestId('outsourcing-form', {}, WAIT)).toBeInTheDocument();
    expect(screen.queryByText(L.fields.processingFee)).toBeNull();
  });

  it('持 feeView 的建单会话出现加工费字段', async () => {
    await renderAt('/outsourcing-orders/new', feeCreator);
    expect(await screen.findByText(L.fields.processingFee, {}, WAIT)).toBeInTheDocument();
  });

  it('计划经理在已发料单上看到完成，看不到作废', async () => {
    await renderAt('/outsourcing-orders/o2', planner);
    expect(
      await screen.findByRole('button', { name: L.actions.complete }, WAIT),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: L.actions.void })).toBeNull();
  });

  it('仓管在草稿上看到作废，看不到完成', async () => {
    await renderAt('/outsourcing-orders/o1', warehouse);
    expect(
      await screen.findByRole('button', { name: L.actions.void }, WAIT),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: L.actions.complete })).toBeNull();
  });

  it('草稿之外看不到作废', async () => {
    await renderAt('/outsourcing-orders/o2', warehouse);
    expect(await screen.findByText(L.status.issued, {}, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: L.actions.void })).toBeNull();
  });

  it('只有 view 动作的会话看不到完成与作废', async () => {
    await renderAt('/outsourcing-orders/o1', purchase);
    expect(await screen.findByText(rawOrder().docNo, {}, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: L.actions.complete })).toBeNull();
    expect(screen.queryByRole('button', { name: L.actions.void })).toBeNull();
  });

  it('财务在详情看到加工费', async () => {
    await renderAt('/outsourcing-orders/o1', finance);
    expect(await screen.findByText(L.fields.processingFee, {}, WAIT)).toBeInTheDocument();
  });

  it('采购在详情看不到加工费', async () => {
    await renderAt('/outsourcing-orders/o1', purchase);
    expect(await screen.findByText(rawOrder().docNo, {}, WAIT)).toBeInTheDocument();
    expect(screen.queryByText(L.fields.processingFee)).toBeNull();
  });

  it('详情给出自动生成的领料出库单链接', async () => {
    await renderAt('/outsourcing-orders/o1', planner);
    expect(
      await screen.findByRole('link', { name: 'CK-20261129-0001' }, WAIT),
    ).toHaveAttribute('href', expect.stringContaining('/outbound-orders/sd1'));
  });

  it('提交的请求体直接通过服务端的 CreateOutsourceBody', async () => {
    const user = userEvent.setup();
    await renderAt('/outsourcing-orders/new', admin);
    expect(await screen.findByTestId('outsourcing-form', {}, WAIT)).toBeInTheDocument();

    const recordDate = screen.getByLabelText(L.fields.recordDate);
    await user.clear(recordDate);
    await user.type(recordDate, '2026-11-29');
    await choose(user, L.fields.partner, PARTNER.name);
    await choose(user, L.fields.sourceWarehouse, WAREHOUSE.name);
    await choose(user, L.fields.targetWarehouse, 'Sample finished goods warehouse');

    const itemOption = `${ITEM.code} ${ITEM.name}`;
    await user.click(
      await screen.findByRole('button', { name: L.lines.addProduct }, WAIT),
    );
    const productItem = (
      await screen.findAllByRole('combobox', { name: L.fields.item }, WAIT)
    )[0];
    await user.click(productItem);
    await user.click(await screen.findByRole('option', { name: itemOption }, WAIT));
    fireEvent.change(screen.getAllByLabelText(L.fields.qty)[0], {
      target: { value: '12' },
    });

    await user.click(
      await screen.findByRole('button', { name: L.lines.addMaterial }, WAIT),
    );
    const materialItem = (
      await screen.findAllByRole('combobox', { name: L.fields.item }, WAIT)
    )[1];
    await user.click(materialItem);
    await user.click(await screen.findByRole('option', { name: itemOption }, WAIT));
    fireEvent.change(screen.getAllByLabelText(L.fields.qty)[1], {
      target: { value: '8' },
    });

    const fee = await screen.findByLabelText(L.fields.processingFee, {}, WAIT);
    await user.type(fee, '1000');

    await user.click(
      await screen.findByRole('button', { name: L.actions.create }, WAIT),
    );

    await waitFor(() => {
      const calls = api.mock.calls.map(([call]) => call);
      expect(calls.some((call) => call.method === 'POST' && call.path === 'outsourcing-orders')).toBe(true);
    }, WAIT);
    const submitted = api.mock.calls
      .map(([call]) => call)
      .find((call) => call.method === 'POST' && call.path === 'outsourcing-orders')!;
    const parsed = CreateOutsourceBody.safeParse(submitted.json);
    if (!parsed.success)
      throw new Error(
        `提交体不合 schemas: ${JSON.stringify(parsed.error.issues)} body=${JSON.stringify(submitted.json)}`,
      );
    expect(parsed.success).toBe(true);
    expect(submitted.json).toMatchObject({
      recordDate: '2026-11-29',
      partnerId: PARTNER.id,
      sourceWarehouseId: WAREHOUSE.id,
      productLines: [{ itemId: ITEM.id, qty: 12 }],
      materialLines: [{ itemId: ITEM.id, qty: 8 }],
      processingFee: 1000,
    });
  });
});
