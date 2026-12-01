import { apiClientToken } from '@nocobase/app-client';
import { authenticationClientToken } from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { endOfDay, startOfDay } from '../../client/pages/stock/format.js';
import StockPage from '../../client/pages/stock/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-INV-028：库存查询的批次号筛选。现存量与流水都能按物料、仓库、批次号筛，
 * 流水保留时间范围；组合筛选同时生效（一次请求带全部键）；清空筛选回到第一页。
 * 批次号是精确匹配，由服务端保证；这里钉住页面把筛选值原样发给端点。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.stock;

const unrestricted: AuthorizationSnapshot = { unrestricted: true, permissions: [] };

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
const OTHER = { ...ITEM, id: 'i2', code: 'M2611180002', name: 'Sample Rod' };
const WAREHOUSE = { id: 'w1', code: 'WH01', name: 'Sample Main Warehouse', status: 'active' };
const OTHER_WAREHOUSE = { ...WAREHOUSE, id: 'w2', code: 'WH02', name: 'Sample Backup Warehouse' };
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

const BALANCES = [
  { itemId: ITEM.id, warehouseId: WAREHOUSE.id, batchNo: 'B1', qty: 10 },
  { itemId: ITEM.id, warehouseId: WAREHOUSE.id, batchNo: 'B12', qty: 20 },
];
const TRANSACTIONS = [
  {
    id: 't1', docId: 'd1', docLineId: 'l1', docNo: 'RK-20261201-0001',
    itemId: ITEM.id, warehouseId: WAREHOUSE.id, batchNo: 'B1',
    qtyDelta: 10, balanceAfter: 10, at: '2026-12-01T08:00:00.000Z', byUserId: 'u1',
  },
];

let calls: ApiCall[] = [];

function LocationProbe(): ReactElement {
  return <span data-testid='location' />;
}

async function renderStock() {
  calls = [];
  return renderWithApp(
    <>
      <LocationProbe />
      <Routes>
        <Route path='/stock' element={<StockPage />} />
      </Routes>
    </>,
    {
      route: '/stock',
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi((call: ApiCall) => {
        calls.push(call);
        if (call.path === 'authorization/permissions') return { data: unrestricted };
        if (call.path === 'items') return page(ITEM, OTHER);
        if (call.path === 'warehouses') return page(WAREHOUSE, OTHER_WAREHOUSE);
        if (call.path === 'stock/balances') return page(...BALANCES);
        if (call.path === 'stock/transactions') return page(...TRANSACTIONS);
        return new Response(null, { status: 404 });
      }),
      services: (app) => {
        app.container.instance(authenticationClientToken, {});
        app.container.singleton(
          authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const gets = (path: string) => calls.filter((call) => call.method === 'GET' && call.path === path);

beforeEach(() => {
  sessionStorage.clear();
});

describe('RS-INV-028 库存查询的批次号筛选', () => {
  it('现存量按批次号筛，与物料、仓库组合同时生效；清空筛选回到第一页', async () => {
    const user = userEvent.setup();
    await renderStock();

    // 第一页数据到位（B1 的行先画出）。
    expect(await screen.findByText('B1', {}, WAIT)).toBeVisible();
    expect(gets('stock/balances').at(-1)?.query).toMatchObject({ page: '1' });

    await user.click(
      await screen.findByRole('button', { name: 'Filters' }, WAIT),
    );
    const batch = await screen.findByRole(
      'textbox',
      { name: L.filters.batchNo },
      WAIT,
    );
    await user.type(batch, 'B1');

    // 批次号原样进请求；页码清掉回到第一页。
    await waitFor(
      () => expect(gets('stock/balances').at(-1)?.query).toMatchObject({
        batchNo: 'B1',
      }),
      WAIT,
    );
    expect(gets('stock/balances').at(-1)?.query).toMatchObject({ page: '1' });

    // 组合：再选物料与仓库，三个筛选同时出现在同一次请求里。
    await user.click(
      await screen.findByRole('combobox', { name: L.filters.item }, WAIT),
    );
    await user.click(
      await screen.findByRole('option', { name: 'M2611180001 Sample Steel Sheet' }, WAIT),
    );
    await user.click(
      await screen.findByRole('combobox', { name: L.filters.warehouse }, WAIT),
    );
    await user.click(
      await screen.findByRole('option', { name: WAREHOUSE.name }, WAIT),
    );
    await waitFor(
      () => expect(gets('stock/balances').at(-1)?.query).toMatchObject({
        itemId: ITEM.id,
        warehouseId: WAREHOUSE.id,
        batchNo: 'B1',
        page: '1',
      }),
      WAIT,
    );

    // 清空：batchNo 从请求里消失，回到第一页。
    await user.click(
      await screen.findByRole('button', { name: 'Clear filters' }, WAIT),
    );
    await waitFor(
      () => {
        const query = gets('stock/balances').at(-1)?.query;
        expect(query).toMatchObject({ page: '1' });
        expect(query?.batchNo).toBeUndefined();
        expect(query?.itemId).toBeUndefined();
        expect(query?.warehouseId).toBeUndefined();
      },
      WAIT,
    );
  });

  it('流水按批次号与时间范围一起筛', async () => {
    const user = userEvent.setup();
    await renderStock();

    await user.click(
      await screen.findByRole('button', { name: 'Filters' }, WAIT),
    );
    const batch = await screen.findByRole(
      'textbox',
      { name: L.filters.batchNo },
      WAIT,
    );
    await user.type(batch, 'B1');
    await waitFor(
      () => expect(gets('stock/balances').at(-1)?.query).toMatchObject({ batchNo: 'B1' }),
      WAIT,
    );

    // 切到流水标签：换标签清掉地址栏里的筛选，之后发出的流水请求不带批次号
    // （两个标签的列表同时订阅地址栏，切换前可能已有带筛选的后台请求，只看切换后的最后一发）；
    // 展开着的筛选面板留在页上，直接填流水的批次号与起止时间。
    await user.click(
      await screen.findByRole('tab', { name: L.tabs.ledger }, WAIT),
    );
    await waitFor(
      () => expect(gets('stock/transactions').at(-1)?.query.batchNo).toBeUndefined(),
      WAIT,
    );

    await user.type(
      await screen.findByRole('textbox', { name: L.filters.batchNo }, WAIT),
      'B1',
    );
    // 日期字段整值灌入（与 reports 夹具同一写法），不逐键触发中间请求。
    fireEvent.change(
      await screen.findByRole('textbox', { name: L.filters.from }, WAIT),
      { target: { value: '2026-12-01' } },
    );
    fireEvent.change(
      await screen.findByRole('textbox', { name: L.filters.to }, WAIT),
      { target: { value: '2026-12-02' } },
    );
    await waitFor(
      () => expect(gets('stock/transactions').at(-1)?.query).toMatchObject({
        batchNo: 'B1',
      }),
      WAIT,
    );
    const query = gets('stock/transactions').at(-1)?.query ?? {};
    // 页面把日期按本地时区的全天边界换成带时区的 ISO 串；用同一个换算钉住值，不依赖测试机时区。
    expect(query.from).toBe(startOfDay('2026-12-01'));
    expect(query.to).toBe(endOfDay('2026-12-02'));
  });
});
